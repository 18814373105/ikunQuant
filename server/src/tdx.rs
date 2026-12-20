use anyhow::{ensure, Context, Result};
use chrono::NaiveDate;
use reqwest::blocking::Client;
use std::{
    collections::BTreeMap,
    io::{BufReader, Read},
    sync::{Arc, Mutex},
    time::Duration,
};

pub type Signals = BTreeMap<String, bool>;
const ARCHIVE: &str = "https://www.tdx.com.cn/products/data/data/vipdoc/shzsday.zip";
static CACHE: Mutex<Option<Arc<Signals>>> = Mutex::new(None);

fn signals(bytes: &[u8]) -> Result<Signals> {
    ensure!(
        !bytes.is_empty() && bytes.len() % 32 == 0,
        "通达信指数日线长度异常"
    );
    let mut result = Signals::new();
    let mut previous = None;
    for row in bytes.chunks_exact(32) {
        let raw = u32::from_le_bytes(row[..4].try_into()?);
        let date = NaiveDate::from_ymd_opt((raw / 10000) as i32, raw / 100 % 100, raw % 100)
            .context("通达信交易日期异常")?;
        let close = u32::from_le_bytes(row[16..20].try_into()?);
        let up = u16::from_le_bytes(row[28..30].try_into()?);
        let down = u16::from_le_bytes(row[30..32].try_into()?);
        ensure!(close > 0, "通达信 {date} 收盘价异常");
        if let Some((last_date, last_close)) = previous {
            ensure!(date > last_date, "通达信交易日期乱序");
            if up != 0 || down != 0 {
                result.insert(date.to_string(), close > last_close && up > down);
            }
        }
        previous = Some((date, close));
    }
    Ok(result)
}

pub fn load(http: &Client, asof: &str) -> Result<Arc<Signals>> {
    let mut cache = CACHE
        .lock()
        .map_err(|_| anyhow::anyhow!("通达信缓存锁异常"))?;
    if let Some(days) = cache.as_ref().filter(|days| days.contains_key(asof)) {
        return Ok(days.clone());
    }
    let response = http
        .get(ARCHIVE)
        .timeout(Duration::from_secs(120))
        .send()?
        .error_for_status()?;
    let mut archive = BufReader::new(response);
    while let Some(mut file) = zip::read::read_zipfile_from_stream(&mut archive)? {
        if file.name() == "sh000001.day" {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            let days = Arc::new(signals(&bytes)?);
            ensure!(
                days.contains_key(asof),
                "通达信缺少 {asof} 的上证指数涨跌家数"
            );
            *cache = Some(days.clone());
            return Ok(days);
        }
    }
    anyhow::bail!("通达信日线包缺少 sh000001.day")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_close_and_breadth() {
        let mut bytes = Vec::new();
        for (i, (close, up, down)) in [
            (100u32, 2u16, 1u16),
            (101, 2, 1),
            (102, 1, 1),
            (102, 3, 1),
            (101, 3, 1),
            (102, 1, 2),
            (103, 0, 0),
        ]
        .into_iter()
        .enumerate()
        {
            let mut row = [0; 32];
            row[..4].copy_from_slice(&(20261101 + i as u32).to_le_bytes());
            row[16..20].copy_from_slice(&close.to_le_bytes());
            row[28..30].copy_from_slice(&up.to_le_bytes());
            row[30..].copy_from_slice(&down.to_le_bytes());
            bytes.extend(row);
        }
        let days = signals(&bytes).unwrap();
        assert_eq!(
            days.values().copied().collect::<Vec<_>>(),
            [true, false, false, false, false]
        );
        assert!(!days.contains_key("2026-11-07"));
    }
    #[test]
    #[ignore = "requires network"]
    fn official_archive() {
        let days = load(&crate::market::client().unwrap(), "2026-11-27").unwrap();
        assert_eq!(days.get("2026-11-27"), Some(&true));
        assert!(days.contains_key("2016-11-28"));
    }
}
