use crate::market;
use anyhow::{bail, ensure, Context, Result};
use chrono::{DateTime, FixedOffset, NaiveDate};
use reqwest::{blocking::Client, header::HeaderValue};
use serde::{de::DeserializeOwned, Deserialize};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

static KEY: OnceLock<HeaderValue> = OnceLock::new();
pub fn configure(key: &str) -> Result<()> {
    ensure!(!key.trim().is_empty(), "请在服务配置中设置 fuyao_api_key");
    let mut value = HeaderValue::from_str(key.trim()).context("扶摇密钥格式错误")?;
    value.set_sensitive(true);
    KEY.set(value).map_err(|_| anyhow::anyhow!("扶摇已初始化"))
}

#[derive(Deserialize)]
struct Reply<T> {
    code: i64,
    data: Option<T>,
    message: String,
}
pub fn get<T: DeserializeOwned>(c: &Client, path: &str, args: &[(&str, &str)]) -> Result<T> {
    query(c, path, args)?.context("扶摇没有返回数据")
}
pub fn query<T: DeserializeOwned>(
    c: &Client,
    path: &str,
    args: &[(&str, &str)],
) -> Result<Option<T>> {
    let key = KEY.get().context("未配置扶摇密钥")?;
    for retry in 0..=2 {
        let response = c
            .get(format!("https://fuyao.aicubes.cn/api/{path}"))
            .header("X-api-key", key.clone())
            .query(args)
            .send()
            .context("连接同花顺扶摇失败")?;
        let status = response.status();
        let r: Reply<T> = response
            .json()
            .with_context(|| format!("扶摇 {path} 响应格式异常（{status}）"))?;
        if status.is_success() && r.code == 0 {
            return Ok(Some(r.data.context("扶摇没有返回数据")?));
        }
        if r.code == 3002
            && path == "a-share/corporate-actions/adjustment-factors"
            && r.message.starts_with("No adjustment events for thscode=")
        {
            return Ok(None);
        }
        if r.code == 4001 && r.message == "rate_limited" && retry < 2 {
            std::thread::sleep(Duration::from_secs(1 << retry));
            continue;
        }
        let msg = match (r.code, r.message.as_str()) {
            (2001 | 2003, _) => "请检查服务端密钥及接口权限",
            (4001, "daily_limited") => "今日调用额度已用完",
            (4001, _) => "请求过于频繁",
            _ => "查询失败",
        };
        bail!(
            "同花顺扶摇 {path} {msg}（HTTP {status}，业务码 {}）",
            r.code
        );
    }
    unreachable!()
}
pub fn code(s: &str) -> String {
    format!("{}.{}", &s[2..], s[..2].to_ascii_uppercase())
}
pub fn time(ms: i64) -> Result<DateTime<FixedOffset>> {
    Ok(DateTime::from_timestamp_millis(ms)
        .context("扶摇时间戳无效")?
        .with_timezone(&FixedOffset::east_opt(8 * 3600).unwrap()))
}
pub fn millis(d: NaiveDate) -> String {
    d.and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(FixedOffset::east_opt(8 * 3600).unwrap())
        .unwrap()
        .timestamp_millis()
        .to_string()
}

#[derive(Deserialize)]
pub struct Items<T> {
    pub item: Vec<T>,
}
#[derive(Deserialize)]
struct Listing {
    thscode: String,
    ticker: String,
    name: String,
    asset_type: String,
    list_date: Option<NaiveDate>,
    end_date: Option<NaiveDate>,
}
type Catalog = BTreeMap<String, String>;
static CATALOG: Mutex<Option<(Instant, Arc<Catalog>)>> = Mutex::new(None);

pub fn catalog() -> Result<Arc<Catalog>> {
    let mut guard = CATALOG
        .lock()
        .map_err(|_| anyhow::anyhow!("证券目录锁异常"))?;
    if let Some((stamp, rows)) = guard.as_ref() {
        if stamp.elapsed() < Duration::from_secs(3600) {
            return Ok(rows.clone());
        }
    }
    let c = market::client()?;
    let today = crate::model::now().date_naive();
    let mut names = Catalog::new();
    let mut offset = 0;
    loop {
        let page: Items<Listing> = get(
            &c,
            "meta/tickers/list",
            &[
                ("asset_type", "a-share,fund-etf"),
                ("limit", "10000"),
                ("offset", &offset.to_string()),
            ],
        )?;
        let count = page.item.len();
        for row in page.item {
            let Ok(symbol) = market::symbol(&row.ticker) else {
                continue;
            };
            if code(&symbol) != row.thscode
                || row.list_date.is_some_and(|d| d > today)
                || row.end_date.is_some_and(|d| d <= today)
                || !matches!(row.asset_type.as_str(), "a-share" | "fund-etf")
                || row.name.trim().is_empty()
            {
                continue;
            }
            names.insert(row.ticker, row.name.trim().to_owned());
        }
        if count < 10000 {
            break;
        }
        offset += count;
    }
    ensure!(!names.is_empty(), "扶摇证券目录为空");
    let names = Arc::new(names);
    *guard = Some((Instant::now(), names.clone()));
    Ok(names)
}

#[cfg(test)]
pub fn init_live_test() {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        configure(
            &std::env::var("HITHINK_FINANCE_API_KEY")
                .expect("live test requires HITHINK_FINANCE_API_KEY"),
        )
        .unwrap()
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires live market services"]
    fn live_stock_history() -> Result<()> {
        init_live_test();
        let end = crate::service::close_cutoff(crate::model::now());
        for code in ["300750", "688981", "600036"] {
            let path =
                std::env::temp_dir().join(format!("stock-history-{}.db", std::process::id()));
            crate::store::init(&path)?;
            let bars = crate::service::stock_history(&path, code, end)?;
            let local = crate::service::stock_history(&path, code, end)?;
            ensure!(bars == local, "行情图本地数据不一致");
            std::fs::remove_file(path)?;
            println!("{code} {} {}", bars[0].date, bars.last().unwrap().date);
            ensure!(bars.len() > 500, "完整日线过短");
            let q = market::fetch(
                &market::client()?,
                &market::symbol(code)?,
                end - chrono::Days::new(14),
                end,
            )?;
            ensure!(bars.last() == q.bars.last(), "近期行情不一致");
        }
        Ok(())
    }
    #[test]
    #[ignore = "requires live market services"]
    fn live_mixed_market() -> Result<()> {
        init_live_test();
        let c = market::client()?;
        let names = catalog()?;
        ensure!(
            names["600036"].contains("招商")
                && names["510300"].contains("ETF")
                && !names.contains_key("000024"),
            "证券目录无效"
        );
        ensure!(
            crate::spot::quotes(vec!["600036".into(), "510300".into()])?.len() == 2,
            "缺少混合报价"
        );
        let end = crate::service::close_cutoff(crate::model::now());
        for s in [
            "sh000001", "sh000300", "sh600036", "sz300750", "sh510300", "sh512100", "sh513100",
            "sz159915",
        ] {
            let q = market::fetch(
                &c,
                s,
                end - chrono::Months::new(120) - chrono::Days::new(150),
                end,
            )?;
            println!(
                "{s} {} {} {} {}",
                q.source,
                q.bars.len(),
                q.bars[0].date,
                q.bars.last().unwrap().date
            );
            ensure!(
                q.bars.len() > 1300 && q.bars.iter().all(|b| b.low > 0.),
                "缺少长期日线"
            );
            if !market::is_index(s) {
                let raw = market::fetch(&c, s, end - chrono::Days::new(365), end)?;
                ensure!(raw.bars.last() == q.bars.last(), "未复权末日价格不符");
            }
        }
        Ok(())
    }
}
