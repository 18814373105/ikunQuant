use crate::market;
use anyhow::{ensure, Result};
use chrono::NaiveDateTime;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
pub struct SpotQuote {
    price: f64,
    previous: Option<f64>,
    at: String,
}

fn parse(line: &str) -> Option<(&str, SpotQuote)> {
    let (key, payload) = line.trim().strip_prefix("v_")?.split_once("=\"")?;
    let fields: Vec<_> = payload
        .trim_end_matches(';')
        .trim_end_matches('"')
        .split('~')
        .collect();
    let code = *fields.get(2)?;
    if market::symbol(code).ok()? != key {
        return None;
    }
    let positive = |i: usize| {
        fields
            .get(i)?
            .parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v > 0.)
    };
    let time = NaiveDateTime::parse_from_str(fields.get(30)?, "%Y%m%d%H%M%S").ok()?;
    Some((
        code,
        SpotQuote {
            price: positive(3)?,
            previous: positive(4),
            at: time.format("%Y-%m-%d %H:%M:%S").to_string(),
        },
    ))
}

pub fn quotes(codes: Vec<String>) -> Result<BTreeMap<String, SpotQuote>> {
    let wanted: BTreeSet<_> = codes.into_iter().collect();
    let symbols: Vec<_> = wanted
        .iter()
        .map(|code| market::symbol(code))
        .collect::<Result<_>>()?;
    let mut out = BTreeMap::new();
    let http = market::client()?;
    for chunk in symbols.chunks(60) {
        let data = http
            .get(format!("https://qt.gtimg.cn/q={}", chunk.join(",")))
            .send()?
            .error_for_status()?
            .bytes()?;
        // All consumed fields are ASCII; the vendor sends security names in GBK.
        for line in String::from_utf8_lossy(&data).lines() {
            if let Some((code, quote)) = parse(line) {
                if wanted.contains(code) {
                    out.insert(code.to_owned(), quote);
                }
            }
        }
    }
    ensure!(wanted.is_empty() || !out.is_empty(), "行情源未返回有效报价");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_identity_price_and_exchange_timestamp() {
        let mut fields = vec![""; 31];
        fields[2] = "159740";
        fields[3] = "0.447";
        fields[4] = "0.424";
        fields[30] = "20261127145958";
        let line = format!("v_sz159740=\"{}\";", fields.join("~"));
        let (code, q) = parse(&line).unwrap();
        assert_eq!(
            (code, q.price, q.previous, q.at.as_str()),
            ("159740", 0.447, Some(0.424), "2026-11-27 14:59:58")
        );
        assert!(parse(&line.replace("v_sz", "v_sh")).is_none());
        assert!(parse(&line.replace("0.447", "0")).is_none());
        assert!(parse(&line.replace("20261127", "20261340")).is_none());
    }
    #[test]
    #[ignore = "requires live quote service"]
    fn real_stock_and_etf_quotes() {
        let result = quotes(vec!["600519".into(), "159740".into()]).unwrap();
        assert_eq!(result.len(), 2);
        for (code, q) in result {
            println!("{code} {} {}", q.price, q.at);
        }
    }
}
