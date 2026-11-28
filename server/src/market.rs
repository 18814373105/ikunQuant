use crate::model::{clean_code, Bar};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{Days, NaiveDate};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, time::Duration};
#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct QuoteSet {
    pub symbol: String,
    pub name: String,
    pub source: String,
    #[serde(default)]
    pub invalid_days: Vec<String>,
    pub from: String,
    pub through: String,
    pub bars: Vec<Bar>,
}
pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .user_agent("Mozilla/5.0 PortfolioDesk/0.1")
        .timeout(Duration::from_secs(12))
        .build()?)
}
pub fn symbol(code: &str) -> Result<String> {
    ensure!(clean_code(code), "证券代码应为六位数字");
    let exchange = match code.as_bytes()[0] {
        b'5' | b'6' | b'9' => "sh",
        b'0' | b'1' | b'2' | b'3' => "sz",
        _ => bail!("目前支持沪深 A 股和 ETF"),
    };
    Ok(format!("{exchange}{code}"))
}
fn valid(b: &Bar) -> bool {
    [b.open, b.high, b.low, b.close]
        .iter()
        .all(|n| n.is_finite() && *n > 0.)
        && b.volume.is_finite()
        && b.volume >= 0.
        && b.high >= b.low
        && NaiveDate::parse_from_str(&b.date, "%Y-%m-%d").is_ok()
}
fn parse(fields: &[&str]) -> Result<Bar> {
    ensure!(fields.len() >= 6, "日线字段不完整");
    Ok(Bar {
        date: fields[0].into(),
        open: fields[1].parse()?,
        close: fields[2].parse()?,
        high: fields[3].parse()?,
        low: fields[4].parse()?,
        volume: fields[5].parse()?,
    })
}
fn tencent(c: &Client, s: &str, start: &str, end: &str) -> Result<(String, Vec<Bar>)> {
    let data: Value = c
        .get("https://web.ifzq.gtimg.cn/appstock/app/fqkline/get")
        .query(&[("param", format!("{s},day,{start},{end},640,qfq"))])
        .send()?
        .error_for_status()?
        .json()?;
    tencent_payload(&data, s)
}
fn tencent_payload(data: &Value, s: &str) -> Result<(String, Vec<Bar>)> {
    let item = &data["data"][s];
    let raw = item["qfqday"]
        .as_array()
        .or_else(|| {
            if matches!(s, "sh000001" | "sh000300") {
                item["day"].as_array()
            } else {
                None
            }
        })
        .context("腾讯未返回前复权序列")?;
    let name = item["qt"][s][1].as_str().unwrap_or("").to_string();
    let mut bars = vec![];
    for row in raw {
        let v = row.as_array().context("腾讯日线格式异常")?;
        let f: Vec<_> = v.iter().take(6).map(|x| x.as_str().unwrap_or("")).collect();
        bars.push(parse(&f)?)
    }
    Ok((name, bars))
}
fn east(c: &Client, s: &str, start: &str, end: &str) -> Result<(String, Vec<Bar>)> {
    let secid = format!("{}.{}", if s.starts_with("sh") { 1 } else { 0 }, &s[2..]);
    let data: Value = c
        .get("https://push2his.eastmoney.com/api/qt/stock/kline/get")
        .query(&[
            ("secid", secid.as_str()),
            ("klt", "101"),
            ("fqt", "1"),
            ("beg", &start.replace('-', "")),
            ("end", &end.replace('-', "")),
            ("fields1", "f1,f2,f3,f4,f5,f6"),
            ("fields2", "f51,f52,f53,f54,f55,f56"),
        ])
        .send()?
        .error_for_status()?
        .json()?;
    let item = &data["data"];
    ensure!(item["code"].as_str() == Some(&s[2..]), "东财证券代码不符");
    let bars = item["klines"]
        .as_array()
        .context("东财未返回前复权日线")?
        .iter()
        .map(|v| {
            parse(
                &v.as_str()
                    .context("日线格式错误")?
                    .split(',')
                    .collect::<Vec<_>>(),
            )
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((item["name"].as_str().unwrap_or("").into(), bars))
}
/// Full chart history is read-only. Forward-adjusted older bars may be negative.
pub fn stock_history(code: &str, end: NaiveDate) -> Result<Vec<Bar>> {
    let symbol = symbol(code)?;
    let end = end
        .min(crate::service::close_cutoff(crate::model::now()))
        .to_string();
    let (_, bars) =
        east(&client()?, &symbol, "1990-01-01", &end).context("读取完整前复权日线失败")?;
    let mut history = BTreeMap::new();
    for bar in bars {
        if bar.date <= end
            && NaiveDate::parse_from_str(&bar.date, "%Y-%m-%d").is_ok()
            && [bar.open, bar.close, bar.high, bar.low, bar.volume]
                .iter()
                .all(|v| v.is_finite())
            && bar.low <= bar.open.min(bar.close)
            && bar.high >= bar.open.max(bar.close)
            && bar.volume >= 0.0
        {
            history.insert(bar.date.clone(), bar);
        }
    }
    ensure!(!history.is_empty(), "截至所选日期没有可用日线");
    Ok(history.into_values().collect())
}

fn fetch(c: &Client, s: &str, from: NaiveDate, end: NaiveDate, source: &str) -> Result<QuoteSet> {
    let mut start = from;
    let mut all = BTreeMap::new();
    let mut name = String::new();
    let mut invalid = Vec::new();
    while start <= end {
        let to = if source == "东方财富" {
            end
        } else {
            (start + Days::new(710)).min(end)
        };
        let (n, rows) = if source == "腾讯" {
            tencent(c, s, &start.to_string(), &to.to_string())?
        } else {
            east(c, s, &start.to_string(), &to.to_string())?
        };
        if !n.is_empty() {
            name = n
        }
        for b in rows {
            if !valid(&b) {
                invalid.push(b.date.clone());
                continue;
            }
            if b.date >= start.to_string() && b.date <= to.to_string() {
                all.insert(b.date.clone(), b);
            }
        }
        start = to + Days::new(1);
    }

    ensure!(!all.is_empty(), "所选区间没有日线");
    Ok(QuoteSet {
        symbol: s.into(),
        name,
        source: source.into(),
        invalid_days: invalid,
        from: from.to_string(),
        through: end.to_string(),
        bars: all.into_values().collect(),
    })
}
fn changed_basis(matching: &[(&Bar, &Bar)]) -> bool {
    matching.is_empty() || matching.iter().any(|(old, new)| old != new)
}
pub fn refresh(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    cache: Option<&QuoteSet>,
) -> Result<QuoteSet> {
    if let Some(q) = cache {
        if q.from <= start.to_string()
            && q.through == end.to_string()
            && q.bars.last().is_some_and(|b| b.date == q.through)
        {
            return Ok(q.clone());
        }
    }
    let mut errors = vec![];
    for source in ["腾讯", "东方财富"] {
        let compatible = cache.filter(|q| q.source == source && q.from <= start.to_string());
        let first = compatible
            .and_then(|q| q.bars.iter().rev().nth(5))
            .and_then(|b| b.date.parse::<NaiveDate>().ok())
            .unwrap_or(start);
        let obtain = || -> Result<QuoteSet> {
            let mut fresh = fetch(c, s, first, end, source)?;
            if let Some(old) = compatible {
                let prices: BTreeMap<_, _> = old.bars.iter().map(|b| (&b.date, b)).collect();
                let overlap: Vec<_> = fresh
                    .bars
                    .iter()
                    .filter_map(|b| prices.get(&b.date).map(|prev| (*prev, b)))
                    .collect();
                if changed_basis(&overlap) {
                    return fetch(c, s, start, end, source);
                }
                let mut prior: Vec<_> = old
                    .bars
                    .iter()
                    .filter(|b| b.date < first.to_string())
                    .cloned()
                    .collect();
                prior.append(&mut fresh.bars);
                fresh.bars = prior;
                fresh.from = old.from.clone();
                fresh.invalid_days.extend(
                    old.invalid_days
                        .iter()
                        .filter(|d| *d < &first.to_string())
                        .cloned(),
                );
            }
            Ok(fresh)
        };
        match obtain().or_else(|e| {
            if e.chain().any(|e| {
                e.downcast_ref::<reqwest::Error>()
                    .is_some_and(|r| r.is_timeout() || r.is_connect())
            }) {
                obtain()
            } else {
                Err(e)
            }
        }) {
            Ok(q) => return Ok(q),
            Err(e) => errors.push(format!("{source}: {e:#}")),
        }
    }
    Err(anyhow!("{}", errors.join("；")))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_raw_stock_or_etf() {
        let j = serde_json::json!({"data":{"sz159919":{"day":[["2026-11-25","4.18","4.14","4.19","4.13","200"]]}}});
        assert!(tencent_payload(&j, "sz159919").is_err());
    }
    #[test]
    fn adjustment_change_requires_replacement() {
        let b = parse(&["2026-11-25", "4.18", "4.14", "4.19", "4.13", "200"]).unwrap();
        let mut corrected = b.clone();
        corrected.high = 4.17;
        assert!(changed_basis(&[(&b, &corrected)]));
        assert!(changed_basis(&[]));
        assert!(!changed_basis(&[(&b, &b)]));
    }
    #[test]
    fn shanghai_index_and_shenzhen_stock_have_separate_keys() {
        assert_eq!(symbol("000001").unwrap(), "sz000001");
        assert_ne!(symbol("000001").unwrap(), "sh000001");
    }
}
