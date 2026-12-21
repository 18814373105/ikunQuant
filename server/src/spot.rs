use crate::{fuyao, market};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
#[derive(Serialize)]
pub struct SpotQuote {
    price: f64,
    previous: Option<f64>,
    at: String,
}

#[derive(Deserialize)]
struct Snapshot {
    timestamp: Option<i64>,
    item: Vec<Price>,
}
#[derive(Deserialize)]
struct Price {
    thscode: String,
    ticker: String,
    last_price: Option<f64>,
    prev_price: Option<f64>,
}

fn insert(
    out: &mut BTreeMap<String, SpotQuote>,
    data: Snapshot,
    requested: &[String],
) -> Result<()> {
    if data.item.is_empty() {
        return Ok(());
    }
    let at = fuyao::time(data.timestamp.context("扶摇快照缺少时间")?)?
        .format("%Y-%m-%d %H:%M:%S")
        .to_string();
    for p in data.item {
        ensure!(
            requested.contains(&p.thscode) && fuyao::code(&market::symbol(&p.ticker)?) == p.thscode,
            "扶摇快照代码不符"
        );
        if let Some(price) = p.last_price.filter(|x| *x > 0.) {
            out.insert(
                p.ticker,
                SpotQuote {
                    price,
                    previous: p.prev_price.filter(|x| *x > 0.),
                    at: at.clone(),
                },
            );
        }
    }
    Ok(())
}

pub fn quotes(codes: Vec<String>) -> Result<BTreeMap<String, SpotQuote>> {
    let mut out = BTreeMap::new();
    let mut stocks = vec![];
    let mut funds = vec![];
    for code in codes.into_iter().collect::<BTreeSet<_>>() {
        let s = market::symbol(&code)?;
        let group = if market::is_fund(&s) {
            &mut funds
        } else {
            &mut stocks
        };
        group.push(fuyao::code(&s));
    }
    let c = market::client()?;
    for (group, path, key) in [
        (&stocks, "a-share/prices/snapshot", "thscodes"),
        (&funds, "fund/market/snapshot", "thscode"),
    ] {
        for chunk in group.chunks(100) {
            let data = fuyao::get(&c, path, &[(key, &chunk.join(","))])?;
            insert(&mut out, data, chunk)?;
        }
    }
    ensure!(
        (stocks.is_empty() && funds.is_empty()) || !out.is_empty(),
        "扶摇没有返回有效报价"
    );
    Ok(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn snapshot_uses_shanghai_time_and_exchange() -> Result<()> {
        let snapshot = || {
            serde_json::from_str::<Snapshot>(r#"{"timestamp":0,"item":[{"ticker":"000001","thscode":"000001.SZ","last_price":11.8,"prev_price":11.7}]}"#).unwrap()
        };
        let mut out = BTreeMap::new();
        assert!(insert(&mut out, snapshot(), &["000001.SH".into()]).is_err());
        insert(&mut out, snapshot(), &["000001.SZ".into()])?;
        assert_eq!(out["000001"].at, "1970-01-01 08:00:00");
        Ok(())
    }
}
