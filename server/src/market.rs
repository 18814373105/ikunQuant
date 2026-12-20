use crate::model::{clean_code, Bar};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{Days, NaiveDate};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, time::Duration};
mod sina;

fn is_index(s: &str) -> bool {
    matches!(s, "sh000001" | "sh000300")
}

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
impl QuoteSet {
    pub fn retains_history(&self, old: &Self) -> bool {
        self.from <= old.from
            && self.through >= old.through
            && old.bars.iter().all(|bar| {
                self.bars
                    .binary_search_by(|next| next.date.cmp(&bar.date))
                    .is_ok()
            })
    }

    // Restrict the in-memory replay input, never the series stored in the shared cache.
    pub fn restrict(&mut self, from: &str, through: &str) {
        let within = |date: &str| date >= from && date <= through;
        self.bars.retain(|bar| within(&bar.date));
        self.invalid_days.retain(|date| within(date));
        self.invalid_days.sort_unstable();
        self.invalid_days.dedup();
    }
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
// Tencent can return only "day" for an ETF without any adjustments.
// Accept that series only with a matching, identity-only forward factor history.
fn identity_history(body: &str, symbol: &str) -> Result<()> {
    let data = sina::factor_data(body, symbol)?;
    ensure!(
        data["total"] == 1 && data["data"][0]["f"] == "1",
        "未确认该 ETF 的前复权因子恒为 1"
    );
    Ok(())
}

fn tencent(
    c: &Client,
    s: &str,
    start: &str,
    end: &str,
    verified: &mut bool,
) -> Result<(String, Vec<Bar>)> {
    let data: Value = c
        .get("https://web.ifzq.gtimg.cn/appstock/app/fqkline/get")
        .query(&[("param", format!("{s},day,{start},{end},640,qfq"))])
        .send()?
        .error_for_status()?
        .json()?;
    tencent_payload(&data, s, || {
        if !*verified {
            identity_history(&sina::factors(c, s)?, s)?;
            *verified = true;
        }
        Ok(())
    })
}
fn tencent_payload(
    data: &Value,
    s: &str,
    verify: impl FnOnce() -> Result<()>,
) -> Result<(String, Vec<Bar>)> {
    let item = &data["data"][s];
    let name = item["qt"][s][1].as_str().unwrap_or("").to_string();
    let raw = if let Some(rows) = item["qfqday"].as_array() {
        rows
    } else {
        let rows = item["day"].as_array().context("腾讯未返回日线")?;
        if !is_index(s) {
            ensure!(
                (s.starts_with("sz159") || s.starts_with("sh5"))
                    && name.contains("ETF")
                    && item["qt"][s][2] == s[2..],
                "腾讯未返回前复权序列"
            );
            verify().context("腾讯仅返回普通日线，无法确认 ETF 无复权调整")?;
        }
        rows
    };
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

pub type Fetch = fn(&Client, &str, NaiveDate, NaiveDate, &str) -> Result<QuoteSet>;
pub fn fetch(
    c: &Client,
    s: &str,
    from: NaiveDate,
    end: NaiveDate,
    source: &str,
) -> Result<QuoteSet> {
    let mut start = from;
    let mut all = BTreeMap::new();
    let mut name = String::new();
    let mut invalid = Vec::new();
    let mut verified = false;
    while start <= end {
        let to = if source != "腾讯" {
            end
        } else {
            (start + Days::new(710)).min(end)
        };
        let (n, rows) = if source == "腾讯" {
            tencent(c, s, &start.to_string(), &to.to_string(), &mut verified)?
        } else if source == "新浪" {
            sina::daily(c, s, start, to)?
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
    refresh_with(c, s, start, end, cache, fetch)
}
pub fn refresh_with(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    cache: Option<&QuoteSet>,
    fetch: Fetch,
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
    let index = is_index(s);
    let sina = index || s.starts_with("sh5") || s.starts_with("sz159");
    for source in ["腾讯", "东方财富"]
        .into_iter()
        .chain(sina.then_some("新浪"))
    {
        let compatible =
            cache.filter(|q| (q.source == source || index) && q.from <= start.to_string());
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
                // Index levels are unadjusted. Providers may report volume
                // in different units, so validate the overlapping closes.
                let changed = if index {
                    overlap.is_empty()
                        || overlap.iter().any(|(a, b)| {
                            ((a.close * 100.).round() - (b.close * 100.).round()).abs() > 1.
                        })
                } else {
                    changed_basis(&overlap)
                };
                if changed {
                    return fetch(c, s, start, end, source);
                }
                // The overlap verifies continuity when an index source changes.
                // Keep the original closes and append only new sessions.
                if index && old.source != source {
                    let last = &old.bars.last().context("缺少指数收盘")?.date;
                    fresh.bars.retain(|b| b.date > *last);
                    fresh.invalid_days.retain(|d| d > last);
                    let mut extended = old.clone();
                    extended.bars.append(&mut fresh.bars);
                    extended.invalid_days.append(&mut fresh.invalid_days);
                    extended.through = fresh.through;
                    extended.source = fresh.source;
                    return Ok(extended);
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
            Err(e) => {
                let detail = match e.downcast_ref::<reqwest::Error>() {
                    Some(r) if r.is_timeout() => "请求超时".into(),
                    Some(r) => match r.status() {
                        Some(status) => format!("HTTP {}", status.as_u16()),
                        None if r.is_decode() => "行情响应格式异常".into(),
                        None => "行情连接失败".into(),
                    },
                    None => format!("{e:#}"),
                };
                errors.push(format!("{source}：{detail}"));
            }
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
        assert!(tencent_payload(&j, "sz159919", || panic!()).is_err());
    }
    #[test]
    fn day_only_etf_needs_verified_identity_factors() {
        let s = "sz159755";
        let j = serde_json::json!({"data":{s:{"qt":{s:["51","电池ETF广发","159755"]},"day":[["2026-12-18","0.701","0.687","0.706","0.686","2155121"]]}}});
        let identity = r#"var sz159755qfq={"total":1,"data":[{"d":"1900-01-01","f":"1","s":"1.0000000000000000","u":"0.0000000000000000"}]}
/* signature */"#;
        let (_, bars) = tencent_payload(&j, s, || identity_history(identity, s)).unwrap();
        assert_eq!(bars[0].close, 0.687);
        for bad in [
            "",
            &identity.replace("159755", "159919"),
            &identity.replace("1900", "2025"),
            &identity.replace("1.000", "0.900"),
            &identity.replace(":1,", ":2,"),
        ] {
            assert!(tencent_payload(&j, s, || identity_history(bad, s)).is_err());
        }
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
    fn index_can_extend_cached_closes_across_sources() -> Result<()> {
        let start: NaiveDate = "2026-11-16".parse()?;
        let end: NaiveDate = "2026-11-27".parse()?;
        fn sample(s: &str, from: NaiveDate, through: NaiveDate, source: &str) -> Result<QuoteSet> {
            let bars = from
                .iter_days()
                .take_while(|d| *d <= through)
                .map(|d| parse(&[&d.to_string(), "3990", "3990.70", "4000", "3980", "1000"]))
                .collect::<Result<Vec<_>>>()?;
            Ok(QuoteSet {
                symbol: s.into(),
                name: String::new(),
                source: source.into(),
                invalid_days: vec![],
                from: from.to_string(),
                through: through.to_string(),
                bars,
            })
        }
        let c = client()?;
        let mut cached = sample("sh000300", start, end, "东方财富")?;
        cached.from = "2016-11-28".into();
        let out = refresh_with(
            &c,
            "sh000300",
            start,
            end + Days::new(3),
            Some(&cached),
            |_, s, from, through, source| {
                assert_eq!(from.to_string(), "2026-11-22");
                ensure!(source == "新浪", "行情中断");
                let mut q = sample(s, from, through, source)?;
                for b in &mut q.bars {
                    b.close = 3990.69;
                    b.volume = 999.;
                }
                Ok(q)
            },
        )?;
        assert!(out.retains_history(&cached));
        assert!(out.bars.starts_with(&cached.bars));
        assert_eq!(out.bars.len(), cached.bars.len() + 3);
        assert_eq!(out.bars.last().unwrap().date, "2026-11-30");
        Ok(())
    }
    #[test]
    fn shanghai_index_and_shenzhen_stock_have_separate_keys() {
        assert_eq!(symbol("000001").unwrap(), "sz000001");
        assert_ne!(symbol("000001").unwrap(), "sh000001");
    }
}
