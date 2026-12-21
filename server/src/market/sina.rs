use super::{parse, Bar, Distribution};
use anyhow::{ensure, Context, Result};
use chrono::NaiveDate;
use reqwest::blocking::Client;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

// The daily endpoint returns the latest N sessions, including any intraday bar.
const LIMIT: usize = 1970;

#[derive(Deserialize)]
struct FactorTable {
    total: usize,
    data: Vec<Factor>,
}

#[derive(Deserialize)]
struct Factor {
    d: NaiveDate,
    f: String,
    s: Option<String>,
    u: Option<String>,
}

fn factors(body: &str, symbol: &str) -> Result<Vec<Factor>> {
    let json = body
        .trim_start()
        .strip_prefix(&format!("var {symbol}qfq="))
        .context("前复权因子代码不符")?;
    let table = serde_json::Deserializer::from_str(json)
        .into_iter::<FactorTable>()
        .next()
        .context("缺少前复权因子")??;
    let rows = table.data;
    ensure!(
        table.total == rows.len()
            && rows
                .last()
                .is_some_and(|r| r.d == NaiveDate::from_ymd_opt(1900, 1, 1).unwrap())
            && rows.windows(2).all(|w| w[0].d > w[1].d)
            && rows[0].f.parse::<f64>()? == 1.,
        "前复权因子不完整"
    );
    Ok(rows)
}

pub(super) fn adjust(c: &Client, symbol: &str, bars: &mut [Bar]) -> Result<Option<String>> {
    let last = bars.last().context("缺少复权日线")?.date.clone();
    let etf = symbol[2..].starts_with(['1', '5']);
    let load = || -> Result<Vec<Factor>> {
        let body = c
            .get(format!(
                "https://finance.sina.com.cn/realstock/company/{symbol}/qfq.js"
            ))
            .send()?
            .error_for_status()?
            .text()?;
        factors(&body, symbol)
    };
    if etf {
        let events = load().and_then(|rows| fund_events(&rows)).or_else(|e| {
            super::fund_history(c, &symbol[2..])
                .with_context(|| format!("新浪因子不可用（{e}），读取基金分红折算记录失败"))
        })?;
        adjust_fund(bars, &events)?;
        Ok(events.range(..=last).next_back().map(|(d, _)| d.clone()))
    } else {
        let rows = load()?;
        adjust_stock(bars, &rows)?;
        let end = last.parse::<NaiveDate>()?;
        Ok(rows
            .iter()
            .find(|row| row.d <= end)
            .map(|row| row.d.to_string()))
    }
}

fn fund_events(rows: &[Factor]) -> Result<BTreeMap<String, Distribution>> {
    let mut events = BTreeMap::new();
    let mut split = 1.;
    let mut offset = 0.;
    for (i, row) in rows.iter().enumerate() {
        let s: f64 = row.s.as_deref().context("缺少折算比例")?.parse()?;
        let u: f64 = row.u.as_deref().context("缺少累计派息")?.parse()?;
        ensure!(
            row.f.parse::<f64>()? == 1. && s.is_finite() && s > 0. && u.is_finite() && u >= offset,
            "基金复权因子异常"
        );
        if i == 0 {
            ensure!(s == 1. && u == 0., "基金复权基准异常");
        } else {
            ensure!(
                u == offset || (s == 1. && split == 1.),
                "基金派息与折算因子重叠"
            );
            events.insert(
                rows[i - 1].d.to_string(),
                Distribution {
                    cash: u - offset,
                    bonus: s / split - 1.,
                    ..Default::default()
                },
            );
        }
        split = s;
        offset = u;
    }
    Ok(events)
}

fn scale(bar: &mut Bar, ratio: f64) -> Result<()> {
    ensure!(
        ratio.is_finite() && ratio > 0.,
        "{} 等比复权因子异常",
        bar.date
    );
    for price in [&mut bar.open, &mut bar.high, &mut bar.low, &mut bar.close] {
        *price *= ratio;
    }
    Ok(())
}

fn adjust_fund(bars: &mut [Bar], events: &BTreeMap<String, Distribution>) -> Result<()> {
    let Some(last) = bars.last() else {
        return Ok(());
    };
    let mut events = events.range(..=last.date.clone()).rev().peekable();
    let mut ratio = 1.;
    for bar in bars.iter_mut().rev() {
        // At the last close before each ex-date, convert cash and splits to a multiplier.
        let mut reference = bar.close;
        while events.peek().is_some_and(|(date, _)| **date > bar.date) {
            reference = events.next().unwrap().1.price(reference);
        }
        ratio *= reference / bar.close;
        scale(bar, ratio)?;
    }
    Ok(())
}

fn adjust_stock(bars: &mut [Bar], rows: &[Factor]) -> Result<()> {
    // Stock f is the cumulative divisor. Rebase it to the requested end date.
    let mut i = 0;
    let mut base = None;
    for bar in bars.iter_mut().rev() {
        let day = bar.date.parse::<NaiveDate>()?;
        while rows[i].d > day {
            i += 1;
            ensure!(i < rows.len(), "前复权因子未覆盖所选区间");
        }
        let row = &rows[i];
        let f = row.f.parse::<f64>()?;
        ensure!(
            row.s.is_none() && row.u.is_none() && f.is_finite() && f > 0.,
            "股票复权因子异常"
        );
        scale(bar, *base.get_or_insert(f) / f)?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct Daily {
    day: String,
    open: String,
    close: String,
    high: String,
    low: String,
    volume: String,
}

fn series(data: &Value, start: &str, end: &str, limit: usize) -> Result<Vec<Bar>> {
    let result = &data["result"];
    ensure!(result["status"]["code"] == 0, "新浪日线请求失败");
    let rows = result["data"].as_array().context("新浪未返回日线")?;
    ensure!(
        rows.len() < limit || rows[0]["day"].as_str().is_some_and(|d| d <= start),
        "新浪日线未覆盖起始日 {start}"
    );
    let mut bars = Vec::new();
    for row in rows {
        let d = Daily::deserialize(row)?;
        if d.day.as_str() < start || d.day.as_str() > end {
            continue;
        }
        let mut bar = parse(&[&d.day, &d.open, &d.close, &d.high, &d.low, &d.volume])?;
        ensure!(
            bars.last().is_none_or(|p: &Bar| p.date < bar.date),
            "新浪日线日期异常"
        );
        bar.volume /= 100.;
        bars.push(bar);
    }
    Ok(bars)
}

pub(super) fn unadjusted(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<Vec<Bar>> {
    let limit =
        ((crate::model::now().date_naive() - start).num_days() + 2).clamp(2, LIMIT as i64) as usize;
    let data: Value = c
        .get("https://quotes.sina.cn/cn/api/openapi.php/CN_MarketDataService.getKLineData")
        .query(&[
            ("symbol", s),
            ("scale", "240"),
            ("ma", "no"),
            ("datalen", &limit.to_string()),
        ])
        .send()?
        .error_for_status()?
        .json()?;
    series(&data, &start.to_string(), &end.to_string(), limit)
}

pub(super) fn daily(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<(String, Vec<Bar>)> {
    let mut bars = unadjusted(c, s, start, end)?;
    if super::is_index(s) {
        for bar in &mut bars {
            for value in [&mut bar.open, &mut bar.close, &mut bar.high, &mut bar.low] {
                *value = (*value * 100.).round() / 100.;
            }
        }
    }
    Ok((String::new(), bars))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stock_divisors_are_rebased_to_the_last_bar() -> Result<()> {
        let body = r#"var sh601318qfq={"total":3,"data":[
            {"d":"2026-09-10","f":"1"},
            {"d":"2026-06-10","f":"1.0177279305355000"},
            {"d":"1900-01-01","f":"1.0518602394361000"}]}"#;
        let rows = factors(body, "sh601318")?;
        assert!(factors(body, "sh601319").is_err());
        assert!(factors(&body.replace("1900", "2027"), "sh601318").is_err());
        let mut bars = [
            parse(&["2026-06-09", "51", "53.93", "54", "51", "210"])?,
            parse(&["2026-06-10", "52", "53", "54", "52", "310"])?,
            parse(&["2026-09-09", "55", "56.26", "57", "54", "410"])?,
            parse(&["2026-09-10", "55", "55.28", "56", "54", "610"])?,
        ];
        let mut cut = bars[..3].to_vec();
        adjust_stock(&mut cut, &rows)?;
        assert!((cut[0].close - 52.18).abs() < 1e-9);
        assert_eq!(cut[2], bars[2]);
        adjust_stock(&mut bars, &rows)?;
        assert!((bars[2].close - 55.28).abs() < 1e-9);
        assert!((bars[0].close - 52.18 * 55.28 / 56.26).abs() < 1e-9);
        assert!((bars[0].open / bars[0].close - 51. / 53.93).abs() < 1e-12);
        assert_eq!(bars[3].close, 55.28);
        Ok(())
    }

    #[test]
    fn fund_split_and_dividends_compound_without_future_events() -> Result<()> {
        let rows = factors(
            r#"var sh510300qfq={"total":4,"data":[
            {"d":"2026-12-01","f":"1","s":"1","u":"0"},
            {"d":"2026-09-10","f":"1","s":"1","u":"0.6"},
            {"d":"2026-05-01","f":"1","s":"1","u":"1.6"},
            {"d":"1900-01-01","f":"1","s":"2","u":"1.6"}]}"#,
            "sh510300",
        )?;
        let mut bars = [
            parse(&["2026-04-30", "16", "18", "20", "15", "100"])?,
            parse(&["2026-09-09", "9", "10", "10", "9", "200"])?,
            parse(&["2026-09-10", "9", "9", "10", "8", "300"])?,
        ];
        adjust_fund(&mut bars, &fund_events(&rows)?)?;
        assert!((bars[0].close - 8.1).abs() < 1e-12);
        assert_eq!(bars[1].close, 9.);
        assert_eq!(bars[2].close, 9.);
        Ok(())
    }

    #[test]
    fn dividends_adjust_only_sessions_before_ex_date() -> Result<()> {
        let data = json!({"result":{"status":{"code":0},"data":[
            {"day":"2026-10-15","open":"1.400","close":"1.405","high":"1.408","low":"1.395","volume":"21000"},
            {"day":"2026-10-16","open":"1.345","close":"1.350","high":"1.355","low":"1.341","volume":"25000"}
        ]}});
        let mut bars = series(&data, "2026-10-15", "2026-10-16", 2)?;
        let factors = json!({"total":2,"data":[
            {"d":"2026-10-16","f":"1","s":"1.0000000000000000","u":"0"},
            {"d":"1900-01-01","f":"1","s":"1.0000000000000000","u":"0.061"}
        ]});
        let rows = self::factors(&format!("var sh515180qfq={factors}"), "sh515180")?;
        adjust_fund(&mut bars, &fund_events(&rows)?)?;
        let ratio = 1.344 / 1.405;
        assert!((bars[0].open - 1.400 * ratio).abs() < 1e-12);
        assert!((bars[0].close - 1.344).abs() < 1e-12);
        assert!((bars[0].high - 1.408 * ratio).abs() < 1e-12);
        assert!((bars[0].low - 1.395 * ratio).abs() < 1e-12);
        assert_eq!(bars[0].volume, 210.);
        assert_eq!(bars[1].open, 1.345);
        let mut split = factors;
        split["data"][1]["s"] = json!("0.5");
        let rows = self::factors(&format!("var sh515180qfq={split}"), "sh515180")?;
        assert!(fund_events(&rows).is_err());
        // A page filled to its limit cannot establish the date of listing.
        assert!(series(&data, "2016-10-15", "2026-10-16", 2).is_err());
        assert_eq!(series(&data, "2016-10-15", "2026-10-15", 3)?.len(), 1);
        Ok(())
    }
}
