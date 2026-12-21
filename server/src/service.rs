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
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
};

mod stock;
pub use stock::{buy_and_hold, reversal_hold, run_member, summarize, StockSummary};

const WARMUP: Days = Days::new(150);

enum QuoteUse<'a> {
    Preview,
    Research,
    Backtest {
        since: &'a str,
    },
    Monitor {
        first: &'a str,
        prior: Vec<&'a str>,
        actions: Option<&'a BTreeMap<String, market::Distribution>>,
    },
}

fn obtain(
    c: &Connection,
    http: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    purpose: QuoteUse<'_>,
    fetch: market::Fetch,
) -> Result<(QuoteSet, Option<String>)> {
    let raw = s != "sh000001" && matches!(purpose, QuoteUse::Monitor { .. });
    let key = if raw {
        format!("raw:{s}")
    } else {
        s.to_owned()
    };
    let through_day = end.to_string();
    // A later ex-date must not rebase a historical batch or retry.
    let old = store::cache(c, &key)?
        .filter(|q| q.latest_ex_date.as_ref().is_none_or(|d| d <= &through_day));
    let mut cache = old.as_ref();
    let research = matches!(purpose, QuoteUse::Research | QuoteUse::Backtest { .. });
    let since = match purpose {
        QuoteUse::Backtest { since } => Some(since),
        _ => None,
    };
    let usable = |q: &QuoteSet| {
        since.is_none_or(|since| {
            q.bars.iter().any(|bar| {
                bar.date.as_str() >= since
                    && bar.date <= through_day
                    && bar.volume > 0.
                    && bar.open > 0.
            })
        })
    };
    let mut from = start;
    let mut through = end;
    if let Some(q) = old.as_ref().filter(|_| research) {
        // A short replay must not shrink the shared cache on a source or adjustment change.
        // Historic full-window caches may start in 1990. Never widen a new request past ten years.
        from = start
            .min(q.from.parse()?)
            .max(end - Months::new(120) - WARMUP);
        through = end.max(q.through.parse()?);
        if !usable(q) {
            if q.from <= start.to_string()
                && q.bars.last().is_some_and(|b| b.date >= through_day)
                && q.bars.iter().any(|b| b.volume > 0.)
            {
                anyhow::bail!("{s} 在回测区间内没有可成交日线");
            }
            // Do not let a cached placeholder series short-circuit a retry
            // when no tradable open was returned for this particular window.
            cache = None;
        } else if q.from <= start.to_string()
            && q.bars.last().is_some_and(|b| b.date >= through_day)
        {
            return Ok((old.unwrap(), None));
        }
    }
    // A complete latest close is not enough when rebuilding an active round.
    // An earlier missing row can remove a fill or change a confirmed plan.
    let contains = |q: &QuoteSet, day: &str| {
        q.bars
            .binary_search_by(|b| b.date.as_str().cmp(day))
            .is_ok()
    };
    let mut required = Vec::new();
    let mut confirmed = None;
    if let QuoteUse::Monitor {
        first,
        prior,
        actions,
    } = purpose
    {
        confirmed = actions.map(|events| (first, events));
        let last = end.to_string();
        let in_window = |d: &&str| *d >= first && *d <= last.as_str();
        required.extend(prior.into_iter().filter(in_window));
        // If another query already shortened the cache, a tail refresh cannot
        // repair the missing sessions. Fetch the requested range in full.
        cache = cache.filter(|q| required.iter().all(|d| contains(q, d)));
        if let Some(q) = &old {
            required.extend(q.bars.iter().map(|b| b.date.as_str()).filter(in_window));
        }
    }
    // Raw monitoring bars can seed the new cache, but never mix their cash events into a replay.
    let seed = if since.is_some() && cache.is_none_or(|q| q.from > start.to_string()) {
        store::cache(c, &format!("raw:{s}"))?.filter(|q| {
            q.from <= from.to_string()
                && q.bars.last().is_some_and(|b| b.date >= through_day)
                && usable(q)
        })
    } else {
        None
    };
    let refreshed = if let Some(mut q) = seed {
        q.symbol = key;
        let first = from.to_string();
        q.restrict(&first, &through_day);
        q.from = first;
        q.through = through_day.clone();
        q.source = "本地日线转等比前复权".into();
        q.into_ratio(http)
    } else if raw {
        fetch(http, s, from, through, "未复权").map(|mut q| {
            q.symbol = key;
            q
        })
    } else {
        market::refresh_with(http, s, from, through, cache, fetch)
    };
    match refreshed {
        Ok(mut new) => {
            ensure!(usable(&new), "{s} 在回测区间内没有可成交日线");
            if let Some(day) = required.into_iter().find(|d| !contains(&new, d)) {
                anyhow::bail!("{s} 缺少本轮历史日线 {day}，监控快照未更新");
            }
            if let Some((first, events)) = confirmed {
                for (day, event) in events.range(first.to_string()..) {
                    ensure!(
                        new.actions.get(day) == Some(event),
                        "{s} {day} 分红送转记录缺失或变动，监控快照未更新"
                    );
                }
            }
            // Only the index can safely retain a prefix across a change of source.
            // Keep the older prefix and still check the overlap for missing sessions.
            if let Some(q) = old.as_ref().filter(|q| {
                research
                    && s == "sh000001"
                    && q.from < new.from
                    && new.from == from.to_string()
                    && q.through >= new.from
            }) {
                let prefix = q.bars.partition_point(|b| b.date < new.from);
                new.bars.splice(..0, q.bars[..prefix].iter().cloned());
                new.actions.extend(
                    q.actions
                        .range(..new.from.clone())
                        .map(|(d, a)| (d.clone(), a.clone())),
                );
                new.invalid_days.extend(
                    q.invalid_days
                        .iter()
                        .filter(|day| **day < new.from)
                        .cloned(),
                );
                new.from.clone_from(&q.from);
            }
            // Switching providers for a short ETF window must not replace
            // long research history. The dashboard needs the current calendar.
            if old.as_ref().is_some_and(|q| {
                (raw || research || (s != "sh000001" && new.source != q.source))
                    && !new.retains_history(q)
            }) {
                return Ok((
                    new,
                    research.then(|| format!("{s} 返回的历史日线不完整，未覆盖已有缓存")),
                ));
            }
            if research {
                new.invalid_days.sort_unstable();
                new.invalid_days.dedup();
            }
            if old.as_ref() != Some(&new) {
                store::cache_put(c, &new, old.as_ref())?
            }
            Ok((new, None))
        }
        Err(e) => {
            if research {
                if let Some(q) = old.filter(|q| q.from <= start.to_string() && usable(q)) {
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
        QuoteUse::Preview,
        market::fetch,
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
        // Only extend an index when the requested first session is already
        // present. Older comparisons must not pull unrelated cache dates.
        let tail = cached.as_ref().filter(|q| {
            q.bars.binary_search_by(|b| b.date.cmp(&first)).is_ok()
                && q.bars.last().is_some_and(|b| b.date < last)
        });
        let q = market::refresh(&market::client()?, symbol, start, end, tail)?;
        // A partial vendor response is still usable for display, but must not erase other dates.
        if cached.as_ref().is_none_or(|old| q.retains_history(old)) {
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

pub fn monitor(path: &Path, p: Portfolio) -> Result<Report<Portfolio>> {
    let replay = calculate(
        path,
        &ResearchDraft::from(&p),
        Some(&p),
        close_cutoff(now()),
        market::fetch,
    )?;
    Ok(Report {
        portfolio: p,
        replay,
    })
}

pub(crate) fn round_start(p: &Portfolio) -> Result<NaiveDate> {
    let round = p.started.as_deref().context("组合未启动监控")?;
    let stamp = chrono::DateTime::parse_from_rfc3339(round)
        .context("监控启动时间无效")?
        .with_timezone(now().offset());
    // A new round may use only opens (balance) or closes (reversal) strictly
    // after activation. The exchange calendar skips intervening non-trading days.
    let boundary = match p.strategy {
        Strategy::Balance { .. } => (9, 30),
        Strategy::Reversal { .. } => (15, 0),
    };
    let passed = (stamp.hour(), stamp.minute()) >= boundary;
    Ok(stamp.date_naive() + Days::new(u64::from(passed)))
}

pub fn run_experiment(path: &Path, draft: ResearchDraft) -> Result<Report<ResearchDraft>> {
    let replay = calculate(path, &draft, None, close_cutoff(now()), market::fetch)?;
    Ok(Report {
        portfolio: draft,
        replay,
    })
}

// Freeze the actual exchange sessions and breadth readings once. A retry
// must never advance to a later close or read a different G6 snapshot.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BatchContext {
    pub asof: NaiveDate,
    pub begin: NaiveDate,
    #[serde(default)]
    pub g6_delayed: bool,
    warm: NaiveDate,
    version: u32,
    index: Vec<Bar>,
    signals: crate::tdx::Signals,
    notes: Vec<String>,
    sources: BTreeMap<String, String>,
}

pub fn prepare(path: &Path, draft: &ExperimentDraft) -> Result<BatchContext> {
    ensure!(draft.years > 0, "批量回测年限无效");
    draft.validate()?;
    let research = ResearchDraft::Reversal(draft.clone());
    prepare_with(
        path,
        &research,
        None,
        close_cutoff(now()),
        market::fetch,
        crate::tdx::load,
    )
}

fn prepare_with(
    path: &Path,
    p: &ResearchDraft,
    active: Option<(&Portfolio, Option<&Report<Portfolio>>)>,
    end: NaiveDate,
    fetch: market::Fetch,
    load_g6: fn(&Client, &str) -> Result<Arc<crate::tdx::Signals>>,
) -> Result<BatchContext> {
    let portfolio = active.map(|(p, _)| p);
    let previous = active.and_then(|(_, r)| r);
    let monitor = portfolio.is_some();
    let balance = matches!(p, ResearchDraft::Balance(_));
    let years = p.years();
    ensure!(monitor || matches!(years, 1 | 3 | 5 | 10), "回测年限无效");
    let start = if let Some(p) = portfolio {
        round_start(p)?
    } else {
        end - Months::new(years * 12)
    };
    let history_start = if let Some(p) = portfolio.filter(|_| !balance) {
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
    let mut warm = history_start - WARMUP;
    let http = market::client()?;
    let conn = store::db(path)?;
    let protected_from = if balance { start } else { warm }.to_string();
    let calendar = |from, through| {
        let purpose = if monitor {
            // Balance equity is sampled only on the index calendar.
            let prior = previous
                .filter(|_| balance)
                .into_iter()
                .flat_map(|r| r.replay.equity.iter().map(|point| point.date.as_str()))
                .collect();
            QuoteUse::Monitor {
                first: &protected_from,
                prior,
                actions: None,
            }
        } else {
            QuoteUse::Research
        };
        obtain(&conn, &http, "sh000001", from, through, purpose, fetch).context("获取上证交易日历")
    };
    let (mut index, mut index_warning) = calendar(warm, end)?;
    let cutoff = end.to_string();
    let latest: NaiveDate = index
        .bars
        .iter()
        .rev()
        .find(|bar| bar.date <= cutoff)
        .context("上证日历为空")?
        .date
        .parse()?;
    let prior_close = monitor && latest < start;
    let breadth = if matches!(p, ResearchDraft::Reversal(draft) if draft.filters[1]) && !prior_close
    {
        Some(load_g6(&http, &latest.to_string()).context("获取 G6 通达信上证指数数据")?)
    } else {
        None
    };
    // The breadth archive can lag the close. Anchor both bounds before loading
    // stock prices. Live monitoring must still wait for the requested session.
    let asof = if let Some(days) = breadth.as_ref().filter(|_| !monitor) {
        index
            .bars
            .iter()
            .rev()
            .find(|bar| bar.date <= cutoff && days.contains_key(&bar.date))
            .context("上证交易日历与 G6 涨跌家数没有共同交易日")?
            .date
            .parse()?
    } else {
        latest
    };
    let begin = if monitor {
        index.bars.retain(|bar| bar.date <= cutoff);
        start
    } else {
        let begin = asof - Months::new(years * 12);
        warm = begin - WARMUP;
        // A weekend or exchange holiday moves both bounds back. Fill the earlier
        // days before clipping so a wide cache and a cold request see the same bars.
        if index.from > warm.to_string() {
            (index, index_warning) = calendar(warm, asof)?;
        }
        index.restrict(&warm.to_string(), &asof.to_string());
        ensure!(
            index
                .bars
                .last()
                .is_some_and(|b| b.date == asof.to_string()),
            "上证指数缺少估值日 {asof} 的收盘"
        );
        begin
    };
    let mut notes: Vec<String> = index_warning.into_iter().collect();
    let mut sources = BTreeMap::from([("上证指数".into(), index.source)]);
    if latest < end {
        notes.push(format!("最近可核验的上证收盘为 {latest}"));
    }
    if asof < latest {
        notes.push(format!(
            "通达信 G6 涨跌家数尚未更新至 {latest}，本次回测截至 {asof}"
        ));
    }
    if !monitor && !index.invalid_days.is_empty() {
        notes.push(format!(
            "上证指数剔除 {} 根异常 K 线（首日 {}）",
            index.invalid_days.len(),
            index.invalid_days[0]
        ));
    }
    let signals = if let Some(days) = breadth {
        sources.insert("G6 普涨".into(), "通达信上证指数日线".into());
        let start = begin;
        // Every replay checks G6 on the exchange calendar, even when a stock
        // is suspended. Don't freeze an incomplete shared snapshot for retries.
        let first = start.to_string();
        for bar in index.bars.iter().filter(|b| b.date >= first) {
            ensure!(
                days.contains_key(&bar.date),
                "通达信缺少 {} 的上证指数涨跌家数",
                bar.date
            );
        }
        days.range(first..=asof.to_string())
            .map(|(d, v)| (d.clone(), *v))
            .collect()
    } else {
        Default::default()
    };
    Ok(BatchContext {
        asof,
        g6_delayed: asof < latest,
        begin,
        warm,
        version: EXPERIMENT_VERSION,
        index: index.bars,
        notes,
        sources,
        signals,
    })
}

fn calculate(
    path: &Path,
    p: &ResearchDraft,
    portfolio: Option<&Portfolio>,
    end: NaiveDate,
    fetch: market::Fetch,
) -> Result<Replay> {
    let previous = if let Some(p) = portfolio {
        store::latest_monitor(
            &store::db(path)?,
            p.id,
            p.started.as_deref().context("组合未启动监控")?,
        )?
    } else {
        None
    };
    let window = prepare_with(
        path,
        p,
        portfolio.map(|p| (p, previous.as_ref())),
        end,
        fetch,
        crate::tdx::load,
    )?;
    let protected_from = if portfolio.is_none() || matches!(p, ResearchDraft::Balance(_)) {
        window.begin
    } else {
        window.warm
    }
    .to_string();
    let purpose = |code: &str| {
        if portfolio.is_none() {
            return QuoteUse::Backtest {
                since: &protected_from,
            };
        }
        let prior = previous
            .as_ref()
            .and_then(|r| r.replay.bars.get(code))
            .into_iter()
            .flatten()
            .map(|b| b.date.as_str())
            .collect();
        QuoteUse::Monitor {
            first: &protected_from,
            prior,
            actions: previous.as_ref().and_then(|r| r.replay.actions.get(code)),
        }
    };
    let http = market::client()?;
    let warm = window.warm;
    let through = if portfolio.is_some() {
        end
    } else {
        window.asof
    };
    let jobs = Arc::new(Mutex::new(
        p.members()
            .iter()
            .map(|m| m.code.clone())
            .collect::<Vec<_>>(),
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
                    let symbol = market::symbol(&code)?;
                    let c = store::db(path)?;
                    obtain(&c, http, &symbol, warm, through, purpose(&code), fetch)
                })();
                results.lock().unwrap().push((code, data));
            });
        }
    });
    replay_window(p, portfolio, &window, results.into_inner().unwrap())
}

type MemberQuote = (String, Result<(QuoteSet, Option<String>)>);

fn replay_window(
    p: &ResearchDraft,
    portfolio: Option<&Portfolio>,
    window: &BatchContext,
    mut results: Vec<MemberQuote>,
) -> Result<Replay> {
    let monitor = portfolio.is_some();
    let balance = matches!(p, ResearchDraft::Balance(_));
    let (warm, asof, begin) = (window.warm, window.asof, window.begin);
    let mut sources = window.sources.clone();
    let mut notes = window.notes.clone();
    let mut bars = History::new();
    if !monitor {
        results.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    }
    let mut begin = begin.to_string();
    let mut distributions = BTreeMap::new();
    let warm_day = warm.to_string();
    let through = asof.to_string();
    for (code, out) in results {
        match out {
            Ok((mut q, note)) => {
                // An empty per-symbol entry keeps fees and trading limits enabled.
                // Forward-adjusted bars already include corporate actions.
                if !monitor {
                    q.actions.clear();
                }
                q.actions
                    .retain(|day, _| day >= &warm_day && day <= &through);
                // Ex-open holdings equal record-close holdings only across adjacent sessions.
                for (day, event) in q.actions.range(begin.clone()..) {
                    if event.cash == 0. {
                        continue;
                    }
                    let i = window
                        .index
                        .binary_search_by(|bar| bar.date.cmp(day))
                        .map_err(|_| anyhow::anyhow!("{code} 除息日 {day} 缺少交易日历"))?;
                    if i > 0 && day > &begin {
                        ensure!(
                            event.record_date.as_ref() == Some(&window.index[i - 1].date),
                            "{code} 除息日 {day} 与登记日不连续，无法核实分红持仓"
                        );
                    }
                }
                distributions.insert(code.clone(), std::mem::take(&mut q.actions));
                if !monitor || balance {
                    q.restrict(&warm_day, &through);
                }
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
                let mut v = q.bars;
                if !monitor {
                    ensure!(
                        v.iter()
                            .any(|b| b.date >= begin && b.volume > 0. && b.open > 0.),
                        "{code} 在回测区间内没有可成交日线"
                    );
                }
                if monitor && !balance {
                    let last = asof.to_string();
                    v.retain(|b| b.date <= last);
                }
                if let Some(last) = v.last() {
                    if last.date < asof.to_string() {
                        ensure!(!monitor, "{code} 最新日线 {}，监控快照未更新", last.date);
                        notes.push(format!("{code} 行情截至 {}", last.date));
                    }
                    sources.insert(code.clone(), q.source);
                    bars.insert(code, v);
                } else {
                    anyhow::bail!("{code} 无当期日线")
                }
            }
            Err(e) => anyhow::bail!("{code} 行情失败：{e:#}"),
        }
    }
    if !monitor {
        // Only a common tradable session may start the portfolio clock. Earlier
        // bars can warm indicators but cannot place orders or earn returns.
        begin = window
            .index
            .iter()
            .filter(|session| session.date >= begin)
            .find(|session| {
                bars.values().all(|series| {
                    series
                        .binary_search_by(|b| b.date.cmp(&session.date))
                        .is_ok_and(|i| {
                            series[i].volume > 0. && series[i].open > 0. && series[i].close > 0.
                        })
                })
            })
            .context("所选区间内所有标的没有共同可交易的 K 线，无法开始回测")?
            .date
            .clone();
    }
    let mut r = match p {
        ResearchDraft::Balance(p) => {
            crate::balance::replay(p, bars, &window.index, &begin, monitor, distributions)?
        }
        ResearchDraft::Reversal(p) => {
            if monitor && asof < window.begin {
                notes.push("本轮从空仓开始，等待启动后的首次收盘确认信号".into());
            }
            engine::replay(
                p,
                bars,
                &window.index,
                &begin,
                portfolio.map(|p| p.members.as_slice()),
                &window.signals,
                distributions,
            )?
        }
    };
    notes.append(&mut r.notes);
    if !monitor {
        let first = &r.equity.first().context("回测区间内无权益数据")?.date;
        let benchmark: BTreeMap<_, _> = window
            .index
            .iter()
            .filter(|bar| bar.date >= *first)
            .map(|bar| (bar.date.clone(), bar.close))
            .collect();
        if !benchmark.contains_key(first) {
            notes.push(format!("上证指数缺少起始日 {first} 收盘，无法比较"));
        } else if benchmark.len() != r.equity.len() {
            notes.push("上证指数部分交易日缺少收盘".into());
        }
        r.basis = Some(ResearchBasis {
            version: window.version,
            warmup_start: warm.to_string(),
            start: first.clone(),
            benchmark,
        });
    }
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
    use crate::balance::{PlanKind, Status};

    fn tracked(started: &str) -> Portfolio {
        serde_json::from_value(serde_json::json!({
            "id":0, "revision":0, "name":"正式平衡测试", "capital":100000., "years":1,
            "members":[
                {"code":"600001","name":"A","joined":"2026-11-24"},
                {"code":"600002","name":"B","joined":"2026-11-24"}
            ],
            "started": started, "ended":null, "mode":"full",
            "allocations":{
                "600001":{"target":50., "threshold":5.},
                "600002":{"target":50., "threshold":5.}
            }
        }))
        .unwrap()
    }

    fn sessions(
        c: &Client,
        symbol: &str,
        from: NaiveDate,
        through: NaiveDate,
        source: &str,
    ) -> Result<QuoteSet> {
        let mut q = sample(c, symbol, from, through, source)?;
        q.invalid_days.clear();
        q.bars = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30"]
            .into_iter()
            .filter(|&day| q.from.as_str() <= day && day <= q.through.as_str())
            .map(|day| {
                let (open, close): (f64, f64) = match (symbol, day) {
                    ("sh600001", "2026-11-27") => (10., 15.),
                    ("sh600002", "2026-11-27") => (10., 5.),
                    ("sh600001", "2026-11-30") => (15.6, 15.6),
                    ("sh600002", "2026-11-30") => (5.2, 5.2),
                    ("sh600003", "2026-11-25") => (11., 10.),
                    ("sh600003", "2026-11-26") => (10., 9.),
                    ("sh600003", "2026-11-27") => (9., 10.5),
                    _ => (10., 10.),
                };
                Bar {
                    date: day.into(),
                    open,
                    close,
                    low: open.min(close) - 0.1,
                    high: open.max(close) + 0.1,
                    volume: 10000.,
                }
            })
            .collect();
        Ok(q)
    }

    #[test]
    fn balance_round_uses_only_opens_after_activation_and_resets_on_restart() -> Result<()> {
        let path = std::env::temp_dir().join(format!("round-balance-{}.db", std::process::id()));
        store::init(&path)?;
        let run = |p: &Portfolio, end: &str| {
            calculate(
                &path,
                &ResearchDraft::from(p),
                Some(p),
                end.parse()?,
                sessions,
            )
        };
        let morning = tracked("2026-11-27T09:29:59+08:00");
        let restart = tracked("2026-11-27T09:30:00+08:00");
        let friday = run(&morning, "2026-11-27")?;
        let plans = friday.balance.unwrap().plans;
        assert_eq!(plans[0].date, "2026-11-27");
        assert_eq!(plans[1].status, Status::Pending);
        assert_eq!(plans[0].orders[0].qty, 4900);
        assert!((plans[1].orders[0].amount + 23_529.4).abs() < 1e-8);
        let waiting = run(&restart, "2026-11-29")?;
        assert_eq!(waiting.asof, "2026-11-27");
        assert_eq!(waiting.equity[0].cash, restart.capital);
        assert!(waiting.balance.unwrap().plans.is_empty());
        assert_eq!(
            round_start(&tracked("2026-11-27T01:30:00Z"))?,
            round_start(&restart)?
        );
        let original = run(&morning, "2026-11-30")?;
        let paid = &original.balance.unwrap().plans[1];
        assert_eq!(paid.status, Status::Filled);
        assert_eq!(paid.orders[0].day.as_deref(), Some("2026-11-30"));
        let monday = run(&restart, "2026-11-30")?;
        let fresh = monday.balance.unwrap();
        assert_eq!(fresh.plans.len(), 1);
        assert_eq!(fresh.plans[0].kind, PlanKind::Initial);
        assert_eq!(fresh.plans[0].date, "2026-11-30");
        assert_eq!(fresh.plans[0].cash_before, restart.capital);
        assert_eq!(fresh.plans[0].orders[0].shares_before, 0);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn reversal_cannot_replay_a_signal_at_or_before_activation() -> Result<()> {
        let path = std::env::temp_dir().join(format!("round-reversal-{}.db", std::process::id()));
        store::init(&path)?;
        let mut p = tracked("2026-11-27T14:59:59+08:00");
        p.members.truncate(1);
        p.members[0].code = "600003".into();
        p.strategy = Strategy::Reversal {
            cap: 20_000.,
            filters: [false; 2],
            giveback: 0,
        };
        let mut late = p.clone();
        late.started = Some("2026-11-27T15:00:00+08:00".into());
        let run = |p: &Portfolio, end: &str| {
            calculate(
                &path,
                &ResearchDraft::from(p),
                Some(p),
                end.parse()?,
                sessions,
            )
        };
        let friday = run(&p, "2026-11-27")?;
        assert_eq!(friday.events[0].kind, "买点成立");
        let waiting = run(&late, "2026-11-27")?;
        assert!(waiting.events.is_empty());
        assert_eq!(waiting.equity[0].cash, p.capital);
        let monday = run(&p, "2026-11-30")?;
        assert_eq!(monday.trades[0].bought, "2026-11-30");
        let restarted = run(&late, "2026-11-30")?;
        assert!(restarted.events.is_empty());
        assert!(restarted.trades.is_empty());
        assert_eq!(restarted.equity[0].date, "2026-11-30");
        assert_eq!(restarted.equity[0].cash, p.capital);
        std::fs::remove_file(path)?;
        Ok(())
    }

    fn complete(
        c: &Client,
        symbol: &str,
        from: NaiveDate,
        through: NaiveDate,
        source: &str,
    ) -> Result<QuoteSet> {
        let mut q = sample(c, symbol, from, through, source)?;
        q.invalid_days.clear();
        q.bars = (0..=6)
            .rev()
            .map(|n| through - Days::new(n))
            .filter(|day| *day >= from)
            .map(|day| Bar {
                date: day.to_string(),
                open: 10.,
                close: 10.,
                high: 10.,
                low: 10.,
                volume: 1000.,
            })
            .collect();
        Ok(q)
    }

    #[test]
    fn monitor_replays_pending_and_paid_dividends_once_and_rejects_lost_events() -> Result<()> {
        fn with_dividend(
            c: &Client,
            symbol: &str,
            from: NaiveDate,
            through: NaiveDate,
            source: &str,
        ) -> Result<QuoteSet> {
            let mut q = complete(c, symbol, from, through, source)?;
            if symbol == "sh600001" {
                ensure!(source == "未复权", "监控必须用未复权价");
                let ex = from + WARMUP + Days::new(1);
                q.actions.insert(
                    ex.to_string(),
                    market::Distribution {
                        cash: 1.,
                        bonus: 0.,
                        record_date: Some((ex - Days::new(1)).to_string()),
                        pay_date: Some((ex + Days::new(1)).to_string()),
                    },
                );
                for bar in &mut q.bars {
                    if bar.date >= ex.to_string() {
                        bar.open = 9.;
                        bar.close = 9.;
                        bar.low = 9.;
                        bar.high = 9.;
                    }
                }
            }
            Ok(q)
        }
        let path = std::env::temp_dir().join(format!("round-dividend-{}.db", std::process::id()));
        store::init(&path)?;
        let mut c = store::db(&path)?;
        let mut portfolio = tracked("");
        if let Strategy::Balance { allocations, .. } = &mut portfolio.strategy {
            for allocation in allocations.values_mut() {
                allocation.threshold = 0.;
            }
        }
        let (p, _) = store::save(&mut c, portfolio, true)?;
        let first = round_start(&p)?;
        let run = |end, fetch| calculate(&path, &ResearchDraft::from(&p), Some(&p), end, fetch);
        let ex = first + Days::new(1);
        let pay = first + Days::new(2);
        for end in [ex, ex, pay, pay] {
            let r = run(end, with_dividend)?;
            let opening = &r.equity[0];
            let last = r.equity.last().unwrap();
            let qty = r.balance.as_ref().unwrap().plans[0].orders[0].qty as f64;
            assert!(qty > 0.);
            assert_eq!(last.receivable, if end == ex { qty } else { 0. });
            assert_eq!(last.dividends_paid, if end == pay { qty } else { 0. });
            assert!((last.value - opening.value).abs() < 1e-7);
            assert!((last.cash - opening.cash - last.dividends_paid).abs() < 1e-7);
            store::commit_monitor(
                &mut c,
                &Report {
                    portfolio: p.clone(),
                    replay: r,
                },
            )?;
        }
        assert!(run(pay, complete)
            .unwrap_err()
            .to_string()
            .contains("分红送转记录缺失"));
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn active_round_rejects_missing_history_but_ignores_pre_activation_gaps() -> Result<()> {
        fn gap(
            c: &Client,
            symbol: &str,
            from: NaiveDate,
            through: NaiveDate,
            source: &str,
        ) -> Result<QuoteSet> {
            let mut q = complete(c, symbol, from, through, source)?;
            if symbol == "sh600002" {
                let hole = (through - Days::new(2)).to_string();
                q.bars.retain(|bar| bar.date != hole);
            }
            Ok(q)
        }
        let path = std::env::temp_dir().join(format!("round-history-{}.db", std::process::id()));
        store::init(&path)?;
        let mut c = store::db(&path)?;
        let (p, _) = store::save(&mut c, tracked(""), true)?;
        let start = round_start(&p)?;
        let day = start + Days::new(2);
        let next = day + Days::new(1);
        let hole = (start + Days::new(1)).to_string();
        let run = |end, fetch| calculate(&path, &ResearchDraft::from(&p), Some(&p), end, fetch);
        let original = Report {
            portfolio: p.clone(),
            replay: run(day, complete)?,
        };
        store::commit_monitor(&mut c, &original)?;
        let index = store::cache(&c, "sh000001")?.unwrap();
        let missing_index = run(next, |c, s, from, through, source| {
            let mut q = complete(c, s, from, through, source)?;
            if s == "sh000001" {
                let hole = (through - Days::new(2)).to_string();
                q.bars.retain(|bar| bar.date != hole);
            }
            Ok(q)
        })
        .unwrap_err();
        assert!(format!("{missing_index:#}").contains(&hole));
        assert!(store::cache(&c, "sh000001")?.unwrap() == index);
        let old = store::cache(&c, "raw:sh600002")?.unwrap();
        let failure = run(next, gap).unwrap_err().to_string();
        assert!(failure.contains("600002") && failure.contains(&hole));
        assert!(store::cache(&c, "raw:sh600002")?.unwrap() == old);

        // A different reader can have replaced the shared cache. The prior
        // committed round remains authoritative for which sessions are required.
        let mut shortened = old.clone();
        shortened.bars.retain(|bar| bar.date != hole);
        store::cache_put(&c, &shortened, Some(&old))?;
        assert!(run(next, gap).unwrap_err().to_string().contains(&hole));
        let round = p.started.as_deref().unwrap();
        let saved = store::latest_monitor(&c, p.id, round)?.unwrap();
        assert_eq!(
            serde_json::to_value(saved)?,
            serde_json::to_value(original)?
        );
        let repaired = run(next, |c, s, from, through, source| {
            let mut q = complete(c, s, from, through, source)?;
            let outside = (through - Days::new(4)).to_string();
            q.bars.retain(|bar| bar.date != outside);
            Ok(q)
        })?;
        assert_eq!(repaired.asof, next.to_string());
        let series = &repaired.bars["600002"];
        assert!(series.iter().any(|b| b.date == hole));
        let previous = (start - Days::new(1)).to_string();
        assert!(!series.iter().any(|b| b.date == previous));
        assert_eq!(repaired.balance.unwrap().plans[0].date, start.to_string());
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn missing_latest_member_keeps_the_persisted_snapshot_until_recovery() -> Result<()> {
        let path = std::env::temp_dir().join(format!("round-recovery-{}.db", std::process::id()));
        store::init(&path)?;
        let mut c = store::db(&path)?;
        let (p, _) = store::save(&mut c, tracked(""), true)?;
        let round = p.started.as_deref().unwrap();
        let first = round_start(&p)? + Days::new(2);
        let next = first + Days::new(1);
        let refresh = |c: &mut Connection, end, fetch| -> Result<()> {
            let replay = calculate(&path, &ResearchDraft::from(&p), Some(&p), end, fetch)?;
            store::commit_monitor(
                c,
                &Report {
                    portfolio: p.clone(),
                    replay,
                },
            )?;
            Ok(())
        };
        refresh(&mut c, first, complete)?;
        let original = store::latest_monitor(&c, p.id, round)?.unwrap();
        assert_eq!(original.replay.asof, first.to_string());
        let failure = refresh(&mut c, next, |c, s, from, through, source| {
            let mut q = complete(c, s, from, through, source)?;
            if s == "sh600002" {
                q.bars.pop();
            }
            Ok(q)
        })
        .unwrap_err()
        .to_string();
        assert!(failure.contains("600002") && failure.contains("监控快照未更新"));
        store::check_status(&c, &p, now().date_naive(), &failure)?;
        let saved = store::latest_monitor(&c, p.id, round)?.unwrap();
        assert_eq!(
            serde_json::to_value(saved)?,
            serde_json::to_value(original)?
        );
        let dashboard = store::dashboard(&c)?;
        let stale = dashboard
            .iter()
            .find(|view| view.portfolio.id == p.id)
            .unwrap();
        assert_eq!(stale.error.as_ref(), Some(&failure));
        assert_eq!(stale.asof.as_ref(), Some(&first.to_string()));
        refresh(&mut c, next, complete)?;
        let dashboard = store::dashboard(&c)?;
        let current = dashboard
            .iter()
            .find(|view| view.portfolio.id == p.id)
            .unwrap();
        assert!(current.error.is_none());
        assert_eq!(current.asof.as_ref(), Some(&next.to_string()));
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
    }

    // A deterministic venue with a weekend cutoff, a non-trading anniversary
    // and a position whose first anchor depends on the first day of warm-up.
    fn sample(
        _: &Client,
        symbol: &str,
        from: NaiveDate,
        through: NaiveDate,
        source: &str,
    ) -> Result<QuoteSet> {
        let from = from.to_string();
        let through = through.to_string();
        let within = |d: &str| d >= from.as_str() && d <= through.as_str();
        let bars = [
            ("2016-12-01", 11., 10.),
            ("2016-12-02", 10., 9.),
            ("2016-12-05", 9., 10.5),
            ("2016-12-06", 10., 10.),
            ("2025-06-30", 11., 10.),
            ("2025-07-01", 10., 9.),
            ("2025-07-02", 9., 10.5),
            ("2025-07-03", 10.6, 10.4),
            ("2025-11-28", 10.5, 10.45),
            ("2026-11-27", 11., 12.),
            ("2026-11-30", 12., 13.),
        ]
        .into_iter()
        .filter(|(d, _, _)| within(d))
        .map(|(date, open, close)| Bar {
            date: date.into(),
            open,
            close,
            low: open.min(close) - 0.1,
            high: open.max(close) + 0.1,
            volume: 100.,
        })
        .collect();
        Ok(QuoteSet {
            symbol: symbol.into(),
            name: symbol.into(),
            source: source.into(),
            actions: Default::default(),
            latest_ex_date: None,
            invalid_days: ["2016-12-07", "2025-07-04"]
                .into_iter()
                .filter(|d| within(d))
                .map(String::from)
                .collect(),
            from,
            through,
            bars,
        })
    }

    #[test]
    fn batch_member_matches_standalone_even_after_failure_and_retry() -> Result<()> {
        let path = std::env::temp_dir().join(format!("stocks-retry-{}.db", std::process::id()));
        store::init(&path)?;
        let draft = ExperimentDraft {
            name: "独立资金".into(),
            years: 1,
            capital: 2505.,
            cap: 1000.,
            giveback: 2,
            filters: [false; 2],
            members: tracked("")
                .members
                .into_iter()
                .map(|m| DraftMember {
                    code: m.code,
                    name: m.name,
                })
                .collect(),
        };
        let day = "2026-11-29".parse()?;
        let context = prepare_with(
            &path,
            &ResearchDraft::Reversal(draft.clone()),
            None,
            day,
            sample,
            |_, _| panic!("G6 disabled"),
        )?;
        let [a, b] = draft.members.as_slice() else {
            unreachable!()
        };
        let first = stock::run_member_with(&path, &context, &draft, a, sample)?;
        assert_eq!(first.replay.bars.len(), 1);
        assert_eq!(first.portfolio.members.len(), 1);
        assert!(first.replay.trades.is_empty());
        let summary = summarize(&first)?;
        assert_eq!(
            (summary.trade_count, summary.closed, summary.fill_count),
            (0, 0, 0)
        );
        assert!(summary.win_rate.is_none());
        assert_eq!(summary.total, 0.);
        assert_eq!(summary.hold_return, 2654.36 / draft.capital - 1.);
        assert_eq!(summary.warning_count, 2); // one bad bar each in index and stock
        let failure = stock::run_member_with(&path, &context, &draft, b, |_, _, _, _, _| {
            anyhow::bail!("测试断网")
        })
        .unwrap_err();
        assert!(format!("{failure:#}").contains("测试断网"));

        // Simulate a restart and a new trading day. A different query may have
        // extended both ends of the shared quote cache in the meantime.
        let frozen: BatchContext = serde_json::from_str(&serde_json::to_string(&context)?)?;
        let wide = ExperimentDraft {
            years: 10,
            ..draft.clone()
        };
        calculate(
            &path,
            &ResearchDraft::Reversal(wide),
            None,
            "2026-11-30".parse()?,
            sample,
        )?;
        for member in [b, a] {
            let only = ExperimentDraft {
                members: vec![member.clone()],
                ..draft.clone()
            };
            let reference = calculate(
                &path,
                &ResearchDraft::Reversal(only.clone()),
                None,
                day,
                sample,
            )?;
            for pool in [&draft, &only] {
                let mut result =
                    stock::run_member_with(&path, &frozen, pool, member, |_, _, _, _, _| {
                        panic!("should reuse cached member quotes")
                    })?;
                assert_eq!(result.replay.asof, "2026-11-27");
                assert_eq!(result.replay.bars[&member.code][0].date, "2025-06-30");
                assert_eq!(
                    serde_json::to_value(summarize(&result)?)?,
                    serde_json::to_value(&summary)?
                );
                result.replay.checked.clone_from(&reference.checked);
                assert_eq!(
                    serde_json::to_value(result.replay)?,
                    serde_json::to_value(&reference)?
                );
            }
        }
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn batch_freezes_g6_and_rejects_untradable_members_individually() -> Result<()> {
        let path = std::env::temp_dir().join(format!("stocks-breadth-{}.db", std::process::id()));
        store::init(&path)?;
        let draft = ExperimentDraft {
            name: "固定日历".into(),
            years: 1,
            capital: 5000.,
            cap: 2000.,
            giveback: 0,
            filters: [false, true],
            members: ["600003", "600002", "600001"]
                .map(|code| DraftMember {
                    code: code.into(),
                    name: code.into(),
                })
                .to_vec(),
        };
        let day = "2026-11-30".parse()?;
        let research = ResearchDraft::Reversal(draft.clone());
        let failure = prepare_with(&path, &research, None, day, sessions, |_, _| {
            Ok(Arc::default())
        })
        .unwrap_err();
        assert!(failure.to_string().contains("没有共同交易日"));
        let delayed = |_: &Client, _: &str| {
            Ok(Arc::new(
                ["2026-11-25", "2026-11-26", "2026-11-27"]
                    .into_iter()
                    .map(|date| (date.to_owned(), false))
                    .collect(),
            ))
        };
        let prior = prepare_with(&path, &research, None, day, sessions, delayed)?;
        assert!(prior.g6_delayed);
        assert_eq!(prior.asof.to_string(), "2026-11-27");
        assert_eq!(prior.begin.to_string(), "2025-11-27");
        assert_eq!(prior.warm, prior.begin - WARMUP);
        assert_eq!(prior.index.last().unwrap().date, "2026-11-27");
        assert_eq!(prior.signals.len(), 3);
        assert!(prior
            .notes
            .iter()
            .any(|n| n.contains("G6") && n.contains("2026-11-27")));
        let gap = prepare_with(&path, &research, None, day, sessions, |_, _| {
            Ok(Arc::new(BTreeMap::from([
                ("2026-11-25".into(), true),
                ("2026-11-27".into(), false),
            ])))
        })
        .unwrap_err();
        assert!(gap.to_string().contains("2026-11-26"));

        let context = prepare_with(&path, &research, None, day, sessions, |_, asof| {
            assert_eq!(asof, "2026-11-30");
            Ok(Arc::new(
                [
                    "2026-11-25",
                    "2026-11-26",
                    "2026-11-27",
                    "2026-11-30",
                    "2026-12-01",
                ]
                .into_iter()
                .map(|d| (d.to_owned(), d != "2026-11-27"))
                .collect(),
            ))
        })?;
        let stored: BatchContext = serde_json::from_slice(&serde_json::to_vec(&context)?)?;
        assert_eq!(stored.signals.len(), 4);
        let [a, b, c] = draft.members.as_slice() else {
            unreachable!()
        };
        let stopped =
            stock::run_member_with(&path, &stored, &draft, b, |client, s, from, end, source| {
                let mut q = sessions(client, s, from, end, source)?;
                for bar in &mut q.bars {
                    bar.volume = 0.;
                }
                Ok(q)
            })
            .unwrap_err();
        assert!(format!("{stopped:#}").contains("没有可成交日线"));
        let db = store::db(&path)?;
        assert!(store::cache(&db, "sh600002")?.is_none());
        // An older preview may already have populated the cache with valid
        // dates but no tradable opens. It must not make a retry fail forever.
        let mut placeholders = sessions(&market::client()?, "sh600002", stored.warm, day, "腾讯")?;
        for bar in &mut placeholders.bars {
            bar.volume = 0.;
        }
        store::cache_put(&db, &placeholders, None)?;
        stock::run_member_with(&path, &stored, &draft, b, sessions)?;
        assert!(store::cache(&db, "sh600002")?
            .unwrap()
            .bars
            .iter()
            .all(|b| b.volume > 0.));
        drop(db);
        let result = stock::run_member_with(&path, &stored, &draft, a, sessions)?;
        assert!(result.replay.trades.is_empty());
        assert_eq!(result.replay.skipped[0].kind, "G6");
        let other = stock::run_member_with(&path, &stored, &draft, c, sessions)?;
        assert_eq!(other.replay.equity.len(), 4);
        assert!(other.replay.skipped.is_empty());
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn cold_and_ten_year_cache_replay_the_same_research_window() -> Result<()> {
        let db_path = |label| {
            let path =
                std::env::temp_dir().join(format!("research-{label}-{}.db", std::process::id()));
            store::init(&path)?;
            Ok::<_, anyhow::Error>(path)
        };
        let cold = db_path("cold")?;
        let hot = db_path("hot")?;
        let db = store::db(&hot)?;
        let mut p = store::get(&db, 1)?;
        p.members.truncate(1);
        p.members[0].joined = "2025-11-27".into();
        p.started = Some("2025-11-27T00:00:00+08:00".into());
        let Strategy::Reversal { filters, .. } = &mut p.strategy else {
            unreachable!()
        };
        *filters = [false; 2];
        p.years = 1;
        let ResearchDraft::Reversal(draft) = ResearchDraft::from(&p) else {
            unreachable!()
        };
        let long = ExperimentDraft {
            years: 10,
            ..draft.clone()
        };
        let draft = ResearchDraft::Reversal(draft);
        let long = ResearchDraft::Reversal(long);
        let cutoff = "2026-11-29".parse()?;
        let monday = "2026-11-30".parse()?;
        let code = &p.members[0].code;
        let symbol = market::symbol(code)?;
        let reference = calculate(&cold, &draft, None, cutoff, sample)?;
        let basis = reference.basis.as_ref().unwrap();
        assert_eq!(basis.version, EXPERIMENT_VERSION);
        assert_eq!(basis.warmup_start, "2025-06-30");
        assert_eq!(basis.start, "2025-11-28");
        assert_eq!(reference.asof, "2026-11-27");
        assert_eq!(reference.equity[0].date, "2025-11-28");
        assert_eq!(
            basis.benchmark,
            BTreeMap::from([("2025-11-28".into(), 10.45), ("2026-11-27".into(), 12.)])
        );
        assert!(reference.trades.is_empty());
        assert_eq!(reference.bars[code][0].date, basis.warmup_start);
        assert_eq!(reference.bars[code].last().unwrap().date, reference.asof);
        assert!(reference
            .notes
            .iter()
            .any(|note| note.contains("剔除 1 根")));
        let check = |mut result: Replay| {
            result.checked.clone_from(&reference.checked);
            assert_eq!(
                serde_json::to_value(result).unwrap(),
                serde_json::to_value(&reference).unwrap()
            );
        };
        for end in [cutoff, monday] {
            let wide = calculate(&hot, &long, None, end, sample)?;
            assert_eq!(wide.trades[0].bought, "2016-12-06");
            assert!(wide.trades[0].buy_cost > 0.);
            assert!(wide.actions[code].is_empty());
            assert!(store::cache(&db, &format!("raw:{symbol}"))?.is_none());
            let cached = |s: &str| store::cache(&db, s).unwrap().unwrap();
            let before = [cached("sh000001"), cached(&symbol)];
            check(calculate(&hot, &draft, None, cutoff, sample)?);
            assert!(before == [cached("sh000001"), cached(&symbol)]);
        }
        let monitor = calculate(&hot, &draft, Some(&p), monday, sample)?;
        assert_eq!(monitor.asof, "2026-11-30");
        assert!(monitor.trades.is_empty());
        assert!(monitor.bars[code][0].date.as_str() >= "2025-06-30");
        assert!(serde_json::to_value(monitor)?.get("basis").is_none());
        drop(db);
        std::fs::remove_file(cold)?;
        std::fs::remove_file(hot)?;
        Ok(())
    }

    #[test]
    fn refresh_caps_legacy_history_and_reuses_new_close() -> Result<()> {
        let c = Connection::open_in_memory()?;
        c.execute_batch("CREATE TABLE quotes(symbol TEXT PRIMARY KEY, body TEXT NOT NULL)")?;
        let client = market::client()?;
        let mut old = sample(
            &client,
            "sh000001",
            market::HISTORY_START,
            "2026-11-27".parse()?,
            "腾讯",
        )?;
        let mut early = old.bars[0].clone();
        early.date = "2001-01-05".into();
        old.bars.insert(0, early);
        store::cache_put(&c, &old, None)?;
        let run = |fetch| {
            obtain(
                &c,
                &client,
                "sh000001",
                "2016-07-03".parse()?,
                "2026-11-30".parse()?,
                QuoteUse::Research,
                fetch,
            )
        };
        let (updated, note) = run(|client, s, from, end, source| {
            assert!(from >= end - Months::new(120) - WARMUP);
            sample(client, s, from, end, source)
        })?;
        assert!(note.is_none());
        assert_eq!(updated.bars[0].date, "2001-01-05");
        let (cached, _) = run(|_, _, _, _, _| panic!("new close should be cached"))?;
        assert!(cached == updated);
        Ok(())
    }

    #[test]
    fn research_refresh_preserves_long_history_on_gaps_and_repricing() -> Result<()> {
        let c = Connection::open_in_memory()?;
        c.execute_batch("CREATE TABLE quotes(symbol TEXT PRIMARY KEY, body TEXT NOT NULL)")?;
        let client = market::client()?;
        let symbol = "sh600000";
        let first = "2016-11-01".parse()?;
        let warm = "2025-06-30".parse()?;
        let end = "2026-11-30".parse()?;
        let old = sample(&client, symbol, first, "2026-11-27".parse()?, "腾讯")?;
        store::cache_put(&c, &old, None)?;
        let (short, _) = obtain(
            &c,
            &client,
            symbol,
            warm,
            end,
            QuoteUse::Monitor {
                first: "2025-06-30",
                prior: vec![],
                actions: None,
            },
            |c, s, start, end, source| {
                ensure!(source != "腾讯", "行情中断");
                sample(c, s, start, end, source)
            },
        )?;
        assert_eq!(short.source, "未复权");
        assert_eq!(short.bars.last().unwrap().date, "2026-11-30");
        assert!(store::cache(&c, symbol)?.unwrap() == old);
        let refresh = |fetch| obtain(&c, &client, symbol, warm, end, QuoteUse::Research, fetch);
        let (_, note) = refresh(|c, s, start, end, source| {
            let mut q = sample(c, s, start, end, source)?;
            q.bars.retain(|b| b.date != "2025-11-28");
            Ok(q)
        })?;
        assert!(note.unwrap().contains("未覆盖已有缓存"));
        assert!(store::cache(&c, symbol)?.unwrap() == old);
        let (updated, note) = refresh(|c, s, start, end, source| {
            let mut q = sample(c, s, start, end, source)?;
            for bar in &mut q.bars {
                bar.high += 1.;
            }
            Ok(q)
        })?;
        assert!(note.is_none());
        assert_eq!(updated.from, old.from);
        assert_eq!(updated.bars[0].high, old.bars[0].high + 1.);
        assert_eq!(updated.bars.last().unwrap().date, "2026-11-30");
        assert!(store::cache(&c, symbol)?.unwrap() == updated);
        Ok(())
    }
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
        let db = store::db(&path).unwrap();
        let mut p = store::get(&db, 1).unwrap();
        p.years = 1;
        let report = run_experiment(&path, ResearchDraft::from(&p)).unwrap();
        let r = &report.replay;
        assert_eq!(r.bars.len(), p.members.len(), "{:?}", r.notes);
        assert!(r.equity.len() > 180);
        assert!(!r.trades.is_empty());
        for v in &r.equity {
            assert!(v.cash >= -0.00001 && v.value.is_finite());
        }
        let id = crate::experiments::save(&db, &report).unwrap();
        drop(db);
        let db = store::db(&path).unwrap();
        let restored = crate::experiments::get(&db, id).unwrap().report.replay;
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
