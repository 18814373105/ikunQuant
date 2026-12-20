use super::{parse, Bar};
use anyhow::{ensure, Context, Result};
use chrono::NaiveDate;
use reqwest::blocking::Client;
use serde::Deserialize;
use serde_json::Value;

// The daily endpoint returns the latest N sessions, including any intraday bar.
const LIMIT: usize = 1970;

pub(super) fn factors(c: &Client, s: &str) -> Result<String> {
    Ok(c.get(format!(
        "https://finance.sina.com.cn/realstock/company/{s}/qfq.js"
    ))
    .send()?
    .error_for_status()?
    .text()?)
}

pub(super) fn factor_data(body: &str, symbol: &str) -> Result<Value> {
    let json = body
        .trim_start()
        .strip_prefix(&format!("var {symbol}qfq="))
        .context("前复权因子代码不符")?;
    let data = serde_json::Deserializer::from_str(json)
        .into_iter::<Value>()
        .next()
        .context("缺少前复权因子")??;
    let rows = data["data"].as_array().context("缺少前复权因子")?;
    ensure!(
        !rows.is_empty()
            && data["total"] == rows.len()
            && rows.last().unwrap()["d"] == "1900-01-01"
            && rows[0]["s"] == "1.0000000000000000"
            && rows[0]["u"] == "0.0000000000000000",
        "前复权因子不完整"
    );
    Ok(data)
}

// For cash distributions, u is the cumulative dividend after this session.
// A split needs a different adjustment. Never substitute unadjusted prices.
fn adjust(bars: &mut [Bar], data: &Value) -> Result<()> {
    let mut prev = None;
    let mut dividend = 0.;
    let mut days = bars.iter_mut().rev().peekable();
    for row in data["data"].as_array().context("缺少前复权因子")? {
        let date = row["d"].as_str().context("缺少除息日")?;
        NaiveDate::parse_from_str(date, "%Y-%m-%d")?;
        let offset: f64 = row["u"].as_str().context("缺少分红数据")?.parse()?;
        ensure!(
            prev.is_none_or(|d| date < d) && offset.is_finite() && offset >= dividend,
            "前复权因子异常"
        );
        prev = Some(date);
        dividend = offset;
        while days.peek().is_some_and(|bar| bar.date.as_str() >= date) {
            ensure!(
                row["s"] == "1.0000000000000000" && row["f"] == "1",
                "区间包含非现金复权调整"
            );
            let bar = days.next().unwrap();
            for value in [&mut bar.open, &mut bar.close, &mut bar.high, &mut bar.low] {
                *value = ((*value - offset) * 1000.).round() / 1000.;
            }
        }
    }
    ensure!(days.next().is_none(), "前复权因子未覆盖所选区间");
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

pub(super) fn daily(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<(String, Vec<Bar>)> {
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
    let mut bars = series(&data, &start.to_string(), &end.to_string(), limit)?;
    if super::is_index(s) {
        for bar in &mut bars {
            for value in [&mut bar.open, &mut bar.close, &mut bar.high, &mut bar.low] {
                *value = (*value * 100.).round() / 100.;
            }
        }
    } else if !bars.is_empty() {
        adjust(&mut bars, &factor_data(&factors(c, s)?, s)?)?;
    }
    Ok((String::new(), bars))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dividends_adjust_only_sessions_before_ex_date() -> Result<()> {
        let data = json!({"result":{"status":{"code":0},"data":[
            {"day":"2026-10-15","open":"1.400","close":"1.405","high":"1.408","low":"1.395","volume":"21000"},
            {"day":"2026-10-16","open":"1.345","close":"1.350","high":"1.355","low":"1.341","volume":"25000"}
        ]}});
        let mut bars = series(&data, "2026-10-15", "2026-10-16", 2)?;
        let factors = json!({"data":[
            {"d":"2026-10-16","f":"1","s":"1.0000000000000000","u":"0"},
            {"d":"1900-01-01","f":"1","s":"1.0000000000000000","u":"0.061"}
        ]});
        adjust(&mut bars, &factors)?;
        assert_eq!(
            [
                bars[0].open,
                bars[0].close,
                bars[0].high,
                bars[0].low,
                bars[0].volume
            ],
            [1.339, 1.344, 1.347, 1.334, 210.]
        );
        assert_eq!(bars[1].open, 1.345);
        let mut split = factors;
        split["data"][1]["s"] = json!("0.5");
        assert!(adjust(&mut bars, &split).is_err());
        // A page filled to its limit cannot establish the date of listing.
        assert!(series(&data, "2016-10-15", "2026-10-16", 2).is_err());
        assert_eq!(series(&data, "2016-10-15", "2026-10-15", 3)?.len(), 1);
        Ok(())
    }
}
