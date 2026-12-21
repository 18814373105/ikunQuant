use super::{obtain, replay_window, BatchContext, QuoteUse};
use crate::{experiments, market, model::*, store};
use anyhow::{ensure, Context, Result};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub fn run_member(
    path: &Path,
    context: &BatchContext,
    draft: &ExperimentDraft,
    member: &DraftMember,
) -> Result<Report<ExperimentDraft>> {
    run_member_with(path, context, draft, member, market::fetch)
}

pub(super) fn run_member_with(
    path: &Path,
    context: &BatchContext,
    draft: &ExperimentDraft,
    member: &DraftMember,
    fetch: market::Fetch,
) -> Result<Report<ExperimentDraft>> {
    ensure!(
        context.version == EXPERIMENT_VERSION,
        "批次的回测口径已变更，请重新运行整批"
    );
    // Don't clone the entire pool or start a portfolio's four fetch workers
    // inside a batch worker. Each member gets the full starting cash.
    let code = &member.code;
    let quote = obtain(
        &store::db(path)?,
        &market::client()?,
        &market::symbol(code)?,
        context.warm,
        context.asof,
        QuoteUse::Backtest {
            since: &context.begin.to_string(),
        },
        fetch,
    )
    .with_context(|| format!("{code} 行情失败"))?;
    let single = ExperimentDraft {
        name: draft.name.clone(),
        members: vec![member.clone()],
        capital: draft.capital,
        cap: draft.cap,
        years: draft.years,
        filters: draft.filters,
        giveback: draft.giveback,
    };
    let replay = replay_window(
        &ResearchDraft::Reversal(single.clone()),
        None,
        context,
        vec![(code.clone(), Ok(quote))],
    )?;
    Ok(Report {
        portfolio: single,
        replay,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StockSummary {
    pub total: f64,
    pub annual: Option<f64>,
    pub drawdown: f64,
    pub win_rate: Option<f64>,
    pub trade_count: usize,
    pub closed: usize,
    pub fill_count: usize,
    pub trend: Vec<f64>,
    pub warning_count: usize,
    #[serde(default)]
    pub insufficient_lot: bool,
}

pub fn summarize(report: &Report<ExperimentDraft>) -> Result<StockSummary> {
    let replay = &report.replay;
    let capital = report.portfolio.capital;
    let equity = &replay.equity;
    let first = equity.first().context("回测权益为空")?;
    let last = equity.last().unwrap();
    let days = (last.date.parse::<NaiveDate>()? - first.date.parse::<NaiveDate>()?).num_days();
    let ratio = last.value / capital;
    let annual = (days > 0 && ratio >= 0.)
        .then(|| ratio.powf(365. / days as f64) - 1.)
        .filter(|v| v.is_finite());
    let closed_trades = replay.trades.iter().filter(|t| t.sold.is_some());
    let closed = closed_trades.clone().count();
    let wins = closed_trades.filter(|t| t.pnl() > 0.).count();
    // A position carried into the window counts as a trade. Its historical
    // purchase is not a fill inside this period.
    let fill_count = closed
        + replay
            .trades
            .iter()
            .filter(|t| t.bought >= first.date)
            .count();
    let samples = equity.len().min(36);
    let trend = (0..samples)
        .map(|i| {
            let index = i * (equity.len() - 1) / (samples - 1).max(1);
            equity[index].value / capital - 1.
        })
        .collect();
    Ok(StockSummary {
        total: ratio - 1.,
        annual,
        drawdown: experiments::max_drawdown(equity),
        win_rate: (closed > 0).then(|| wins as f64 / closed as f64),
        trade_count: replay.trades.len(),
        closed,
        fill_count,
        trend,
        warning_count: experiments::warning_count(replay),
        insufficient_lot: replay.trades.is_empty()
            && replay.skipped.iter().any(|e| e.kind == "资金不足"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine;
    use chrono::Days;

    fn example(rows: &[(f64, f64, f64)], capital: f64) -> Result<Report<ExperimentDraft>> {
        let code = "600001";
        let portfolio = ExperimentDraft {
            name: "单只摘要".into(),
            members: vec![DraftMember {
                code: code.into(),
                name: "A".into(),
            }],
            capital,
            cap: 1000.,
            years: 1,
            filters: [false; 2],
            giveback: 0,
        };
        let from = "2025-10-10";
        let day: NaiveDate = from.parse()?;
        let index: Vec<_> = rows
            .iter()
            .enumerate()
            .map(|(i, &(open, close, volume))| Bar {
                date: (day + Days::new(i as u64)).to_string(),
                open,
                close,
                volume,
                low: open.min(close) - 0.1,
                high: open.max(close) + 0.1,
            })
            .collect();
        let series = index.iter().filter(|bar| bar.open > 0.).cloned().collect();
        let replay = engine::replay(
            &portfolio,
            History::from([(code.to_string(), series)]),
            &index,
            from,
            None,
            &Default::default(),
            Default::default(),
        )?;
        Ok(Report { portfolio, replay })
    }

    #[test]
    fn one_session_without_a_fill_stays_in_cash() -> Result<()> {
        let tiny = example(&[(10., 15., 100.)], 999.)?;
        let metric = summarize(&tiny)?;
        assert_eq!(metric.trend, [0.]);
        assert!(metric.annual.is_none() && metric.win_rate.is_none());
        assert_eq!(metric.fill_count, 0);
        Ok(())
    }

    #[test]
    fn daily_summary_counts_both_fills_and_samples_first_and_last_returns() -> Result<()> {
        let mut rows = vec![
            (11., 10., 100.),
            (10., 9., 100.),
            (9., 10.5, 100.),
            (10., 10.5, 100.),
            (10.6, 9.3, 100.),
            (11., 11., 100.),
        ];
        rows.resize(75, (10., 10., 100.));
        let report = example(&rows, 2505.)?;
        let metric = summarize(&report)?;
        assert_eq!(
            (metric.trade_count, metric.fill_count, metric.closed),
            (1, 2, 1)
        );
        assert_eq!(metric.win_rate, Some(1.));
        assert_eq!(metric.total, 2605. / 2505. - 1.);
        assert_eq!(
            metric.annual,
            Some((2605.0_f64 / 2505.).powf(365. / 74.) - 1.)
        );
        assert_eq!(metric.drawdown, 120. / 2555.);
        assert_eq!(metric.trend.len(), 36);
        assert_eq!(metric.trend[0], 0.);
        assert_eq!(metric.trend[35], metric.total);
        Ok(())
    }
}
