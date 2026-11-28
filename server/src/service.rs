use crate::{
    engine,
    market::{self, QuoteSet},
    model::*,
    store,
};
use anyhow::{ensure, Context, Result};
use chrono::{Days, Months, NaiveDate, Timelike};
use reqwest::blocking::Client;
use rusqlite::Connection;
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
};
fn obtain(
    c: &Connection,
    http: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    research: bool,
) -> Result<(QuoteSet, Option<String>)> {
    let old = store::cache(c, s)?;
    match market::refresh(http, s, start, end, old.as_ref()) {
        Ok(new) => {
            if old.as_ref().is_none_or(|q| {
                q.through != new.through
                    || q.from != new.from
                    || q.source != new.source
                    || q.bars != new.bars
            }) {
                store::cache_put(c, &new, old.as_ref())?
            }
            Ok((new, None))
        }
        Err(e) => {
            if research {
                if let Some(q) = old {
                    let d = q.bars.last().context("空缓存")?.date.clone();
                    return Ok((q, Some(format!("{s} 使用截至 {d} 的缓存：{e}"))));
                }
            }
            Err(e)
        }
    }
}
pub(crate) fn close_cutoff(stamp: chrono::DateTime<chrono::FixedOffset>) -> NaiveDate {
    stamp.date_naive() - Days::new(u64::from(stamp.hour() < 15))
}

fn recent_bars(quote: QuoteSet, end: NaiveDate) -> Vec<Bar> {
    let last = end.to_string();
    let mut bars = quote.bars;
    bars.retain(|b| b.date <= last);
    bars.split_off(bars.len().saturating_sub(60))
}

pub fn member_cache(path: &Path, id: i64) -> Result<History> {
    let c = store::db(path)?;
    let p = store::get(&c, id)?;
    let end = close_cutoff(now());
    let mut prices = History::new();
    for member in p.members {
        if let Some(q) = store::cache(&c, &market::symbol(&member.code)?)? {
            prices.insert(member.code, recent_bars(q, end));
        }
    }
    Ok(prices)
}

pub fn member_quote(path: &Path, code: &str) -> Result<Vec<Bar>> {
    let end = close_cutoff(now());
    let c = store::db(path)?;
    let (quote, _) = obtain(
        &c,
        &market::client()?,
        &market::symbol(code)?,
        end - Days::new(150),
        end,
        false,
    )?;
    Ok(recent_bars(quote, end))
}

pub fn benchmark_closes(
    path: &Path,
    symbol: &str,
    start: NaiveDate,
    end: NaiveDate,
) -> Result<BTreeMap<String, f64>> {
    ensure!(matches!(symbol, "sh000300" | "sh000001"), "未知基准指数");
    ensure!(
        start <= end && (end - start).num_days() <= 3700,
        "无效对比区间"
    );
    let db = store::db(path)?;
    let first = start.to_string();
    let last = end.to_string();
    let cached = store::cache(&db, symbol)?;
    let covered = cached.as_ref().is_some_and(|q| {
        q.bars.binary_search_by(|b| b.date.cmp(&first)).is_ok()
            && q.bars.binary_search_by(|b| b.date.cmp(&last)).is_ok()
    });
    let quote = if covered {
        cached.unwrap()
    } else {
        // Historical comparisons must preserve newer quotes used by the monitor.
        let from = cached
            .as_ref()
            .map(|q| q.from.parse())
            .transpose()?
            .unwrap_or(start)
            .min(start);
        let through = cached
            .as_ref()
            .map(|q| q.through.parse())
            .transpose()?
            .unwrap_or(end)
            .max(end);
        let q = market::refresh(&market::client()?, symbol, from, through, None)?;
        // A partial vendor response is still usable for display, but must not erase other dates.
        if cached.as_ref().is_none_or(|old| {
            old.bars
                .iter()
                .all(|b| q.bars.binary_search_by(|v| v.date.cmp(&b.date)).is_ok())
        }) {
            store::cache_put(&db, &q, cached.as_ref())?;
        }
        q
    };
    Ok(quote
        .bars
        .into_iter()
        .filter(|b| b.date >= first && b.date <= last)
        .map(|b| (b.date, b.close))
        .collect())
}

pub fn calculate(path: &Path, p: Portfolio, years: u32, monitor: bool) -> Result<Report> {
    ensure!([1, 3, 5, 10].contains(&years), "无效回测区间");
    let end = close_cutoff(now());
    let start = if monitor {
        p.started.as_ref().context("组合未跟踪")?[..10].parse()?
    } else {
        end - Months::new(years * 12)
    };
    let history_start = if monitor {
        p.members
            .iter()
            .map(|m| m.joined.parse::<NaiveDate>())
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .min()
            .unwrap_or(start)
            .min(start)
    } else {
        start
    };
    let warm = history_start - Days::new(150);
    let http = market::client()?;
    let conn = store::db(path)?;
    let (index, index_warning) =
        obtain(&conn, &http, "sh000001", warm, end, !monitor).context("获取上证交易日历")?;
    let asof: NaiveDate = index.bars.last().context("上证日历为空")?.date.parse()?;
    ensure!(
        asof >= start,
        "等待本轮首个完整交易日，最近可用收盘为 {asof}"
    );
    let begin = if monitor {
        start
    } else {
        asof - Months::new(years * 12)
    };
    let mut notes: Vec<String> = index_warning.into_iter().collect();
    let mut sources = BTreeMap::from([("上证指数".into(), index.source)]);
    if asof < end {
        notes.push(format!("最近可核验的上证收盘为 {asof}"));
    }
    let jobs = Arc::new(Mutex::new(
        p.members.iter().map(|m| m.code.clone()).collect::<Vec<_>>(),
    ));
    let results = Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..4 {
            let jobs = &jobs;
            let results = &results;
            let http = &http;
            scope.spawn(move || loop {
                let Some(code) = jobs.lock().unwrap().pop() else {
                    break;
                };
                let data = (|| {
                    let c = store::db(path)?;
                    obtain(&c, http, &market::symbol(&code)?, warm, end, !monitor)
                })();
                results.lock().unwrap().push((code, data));
            });
        }
    });
    let mut bars = History::new();
    for (code, out) in results.into_inner().unwrap() {
        match out {
            Ok((q, note)) => {
                if let Some(w) = note {
                    notes.push(w)
                }
                if !q.invalid_days.is_empty() {
                    notes.push(format!(
                        "{code} 剔除 {} 根异常 K 线（首日 {}）",
                        q.invalid_days.len(),
                        q.invalid_days[0]
                    ));
                }
                let v: Vec<_> = q
                    .bars
                    .into_iter()
                    .filter(|b| b.date <= asof.to_string())
                    .collect();
                if let Some(last) = v.last() {
                    if last.date < asof.to_string() {
                        ensure!(!monitor, "{code} 最新日线 {}，监控快照未更新", last.date);
                        notes.push(format!("{code} 行情截至 {}", last.date));
                    }
                    sources.insert(code.clone(), q.source);
                    bars.insert(code, v);
                } else if monitor {
                    anyhow::bail!("{code} 无当期日线")
                } else {
                    notes.push(format!("{code} 无当期日线"))
                }
            }
            Err(e) => {
                ensure!(!monitor, "{code} 行情失败：{e:#}");
                notes.push(format!("{code} 未参与回测：{e:#}"))
            }
        }
    }
    ensure!(!bars.is_empty(), "组合行情全部失败：{}", notes.join("；"));
    let mut snapshot = p;
    snapshot.years = years;
    let mut r = engine::replay(snapshot, bars, &index.bars, &begin.to_string(), monitor)?;
    r.notes = notes;
    r.sources = sources;
    Ok(r)
}
pub fn confirmed_session() -> Result<NaiveDate> {
    let end = close_cutoff(now());
    let q = market::refresh(
        &market::client()?,
        "sh000001",
        end - Days::new(25),
        end,
        None,
    )?;
    q.bars
        .last()
        .context("未找到已收盘指数日线")?
        .date
        .parse()
        .map_err(Into::into)
}
#[cfg(test)]
mod integration {
    use super::*;
    #[test]
    fn switches_daily_bar_cutoff_at_shanghai_close() {
        for (time, expected) in [("14:59:59", "2026-11-26"), ("15:00:00", "2026-11-27")] {
            let stamp = format!("2026-11-27T{time}+08:00").parse().unwrap();
            assert_eq!(close_cutoff(stamp).to_string(), expected);
        }
    }
    #[test]
    #[ignore = "requires live market services"]
    fn live_benchmark_and_cached_subrange() {
        let path = std::env::temp_dir().join(format!("benchmark-test-{}.db", std::process::id()));
        store::init(&path).unwrap();
        let from = "2025-12-01".parse().unwrap();
        let end = "2025-12-05".parse().unwrap();
        for symbol in ["sh000300", "sh000001"] {
            let prices = benchmark_closes(&path, symbol, from, end).unwrap();
            assert_eq!(prices.len(), 5);
            let one = benchmark_closes(&path, symbol, end, end).unwrap();
            assert_eq!(one.len(), 1);
            assert_eq!(one["2025-12-05"], prices["2025-12-05"]);
            if symbol == "sh000300" {
                assert_eq!(prices["2025-12-01"], 4576.49);
            }
        }
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    #[ignore = "requires live market services"]
    fn real_etf_restart() {
        let path = std::env::temp_dir().join(format!("portfolio-smoke-{}.db", std::process::id()));
        store::init(&path).unwrap();
        let mut db = store::db(&path).unwrap();
        let p = store::get(&db, 1).unwrap();
        let r = calculate(&path, p, 1, false).unwrap();
        assert_eq!(r.bars.len(), 15);
        assert!(r.equity.len() > 180);
        assert!(!r.trades.is_empty());
        for v in &r.equity {
            assert!(v.cash >= -0.00001 && v.value.is_finite());
        }
        store::commit(&mut db, &r).unwrap();
        drop(db);
        let db = store::db(&path).unwrap();
        let restored = store::latest(&db, 1, "research", "").unwrap().unwrap();
        assert_eq!(
            r.equity.last().unwrap().value,
            restored.equity.last().unwrap().value
        );
        eprintln!(
            "{} 成分, {} 日, {} 笔, 截至 {}, 来源 {:?}",
            r.bars.len(),
            r.equity.len(),
            r.trades.len(),
            r.asof,
            r.sources
        );
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
