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

fn fields(line: &str) -> Option<Vec<&str>> {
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
    Some(fields)
}

fn parse(line: &str) -> Option<(&str, SpotQuote)> {
    let fields = fields(line)?;
    let code = fields[2];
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

fn fetch(wanted: &BTreeSet<String>) -> Result<String> {
    let symbols: Vec<_> = wanted
        .iter()
        .map(|code| market::symbol(code))
        .collect::<Result<_>>()?;
    let mut out = String::new();
    let http = market::client()?;
    for chunk in symbols.chunks(60) {
        let data = http
            .get(format!("https://qt.gtimg.cn/q={}", chunk.join(",")))
            .send()?
            .error_for_status()?
            .bytes()?;
        // All consumed fields are ASCII; the vendor sends security names in GBK.
        out.push_str(&String::from_utf8_lossy(&data));
        out.push('\n');
    }
    Ok(out)
}

// Tencent keeps a last price even for delisted securities. Field 40 carries
// the delisting flag, whereas suspended securities can simply have zero volume.
fn listing(line: &str) -> Option<(&str, bool)> {
    let fields = fields(line)?;
    Some((fields[2], *fields.get(40)? != "D"))
}

pub fn listed_codes(codes: Vec<String>) -> Result<BTreeSet<String>> {
    let wanted: BTreeSet<_> = codes.into_iter().collect();
    if wanted.is_empty() {
        return Ok(wanted);
    }
    let data = fetch(&wanted)?;
    let mut rows = data
        .lines()
        .filter_map(listing)
        .filter(|(code, _)| wanted.contains(*code))
        .peekable();
    ensure!(rows.peek().is_some(), "暂时无法核实上市状态，请稍后重试");
    Ok(rows
        .filter(|(_, listed)| *listed)
        .map(|(code, _)| code.to_owned())
        .collect())
}

pub fn quotes(codes: Vec<String>) -> Result<BTreeMap<String, SpotQuote>> {
    let wanted: BTreeSet<_> = codes.into_iter().collect();
    let out: BTreeMap<_, _> = fetch(&wanted)?
        .lines()
        .filter_map(parse)
        .filter(|(code, _)| wanted.contains(*code))
        .map(|(code, q)| (code.to_owned(), q))
        .collect();
    ensure!(wanted.is_empty() || !out.is_empty(), "行情源未返回有效报价");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excluded_delistings_are_not_confused_with_suspensions() {
        let mut fields = vec![""; 41];
        fields[2] = "000024";
        fields[3] = "40.50";
        fields[6] = "0";
        fields[40] = "D";
        let row = |f: &[&str]| format!("v_sz000024=\"{}\";", f.join("~"));
        assert_eq!(listing(&row(&fields)), Some(("000024", false)));
        fields[40] = "S";
        assert_eq!(listing(&row(&fields)), Some(("000024", true)));
        fields[40] = "";
        assert_eq!(listing(&row(&fields)), Some(("000024", true)));
        assert_eq!(listing(&row(&fields[..39])), None);
        assert_eq!(listing(&row(&fields).replace("v_sz", "v_sh")), None);
    }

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
