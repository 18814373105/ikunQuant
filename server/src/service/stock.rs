use super::{obtain, replay_window, BatchContext, QuoteUse};
use crate::{engine, execution, experiments, market, model::*, store};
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

// The passive account starts with cash on the first equity date, without
// carrying a warm-up trade or applying the reversal strategy's position cap.
pub fn buy_and_hold(report: &Report<ExperimentDraft>) -> Result<Vec<Point>> {
    let [member] = report.portfolio.members.as_slice() else {
        anyhow::bail!("持有对照需要一只标的")
    };
    hold_member(&report.replay, member, report.portfolio.capital)
}

#[derive(Serialize)]
pub struct HoldPoint<'a> {
    date: &'a str,
    value: f64,
}

// Each member has a separate opening budget. Unallocated capital and lot
// remainders stay in cash, even if a different member cannot buy on day one.
pub fn reversal_hold<'a>(p: &ExperimentDraft, replay: &'a Replay) -> Result<Vec<HoldPoint<'a>>> {
    ensure!(!p.members.is_empty(), "没有可对照的标的");
    let budget = (p.capital / p.members.len() as f64).min(p.cap);
    let mut curve: Vec<_> = replay
        .equity
        .iter()
        .map(|point| HoldPoint {
            date: &point.date,
            value: p.capital,
        })
        .collect();
    for member in &p.members {
        let held = hold_member(replay, member, budget)
            .with_context(|| format!("{} 持有对照不可用", member.code))?;
        for (total, point) in curve.iter_mut().zip(held) {
            total.value += point.value - budget;
        }
    }
    Ok(curve)
}

fn hold_member(replay: &Replay, member: &DraftMember, mut cash: f64) -> Result<Vec<Point>> {
    let bars = replay.bars.get(&member.code).context("缺少标的行情")?;
    let mut ledger = crate::dividends::Ledger::default();
    let mut shares = None;
    let mut mark = 0.;
    let mut hold = Vec::with_capacity(replay.equity.len());
    for point in &replay.equity {
        if let Some(action) = replay
            .actions
            .get(&member.code)
            .and_then(|a| a.get(&point.date))
        {
            if let Some(qty) = shares {
                if replay.basis.as_ref().is_some_and(|b| b.version >= 4) {
                    ledger.accrue(&member.code, &point.date, qty, action)?;
                } else {
                    cash += qty as f64 * action.cash;
                }
                shares = Some(action.units(qty));
                mark = action.price(mark);
            }
        }
        if let Ok(i) = bars.binary_search_by(|bar| bar.date.cmp(&point.date)) {
            let bar = &bars[i];
            if bar.volume > 0. && bar.open > 0. {
                if shares.is_none() {
                    let open = execution::opening(&member.code, bars, i, &replay.actions);
                    if open.buy_limit > 0 {
                        let qty = if open.charge {
                            execution::affordable(&member.code, &point.date, bar.open, cash)
                                .min(open.buy_limit)
                        } else {
                            engine::round_lot(cash, bar.open)
                        };
                        let gross = qty as f64 * bar.open;
                        if open.charge {
                            cash -= execution::costs(&member.code, &point.date, false, gross);
                        }
                        cash = (cash - gross).max(0.);
                        ledger.buy(&member.code, &point.date, qty);
                        shares = Some(qty);
                    }
                }
                mark = bar.close;
            }
        }
        cash += ledger.settle(&point.date, true);
        hold.push(
            ledger.mark(engine::mark_to_market(
                &point.date,
                cash,
                shares
                    .into_iter()
                    .map(|qty| (member.code.as_str(), qty, mark)),
            )),
        );
    }
    ensure!(shares.is_some(), "回测区间内没有可成交日线");
    Ok(hold)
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
    pub hold_return: f64,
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
    let hold = buy_and_hold(report)?;
    Ok(StockSummary {
        total: ratio - 1.,
        annual,
        drawdown: experiments::max_drawdown(equity),
        win_rate: (closed > 0).then(|| wins as f64 / closed as f64),
        trade_count: replay.trades.len(),
        closed,
        fill_count,
        hold_return: hold.last().unwrap().value / capital - 1.,
        trend,
        warning_count: experiments::warning_count(replay),
        insufficient_lot: replay.trades.is_empty()
            && replay.skipped.iter().any(|e| e.kind == "资金不足"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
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
    fn hold_waits_for_first_open_includes_cash_and_marks_suspensions() -> Result<()> {
        let report = example(
            &[
                (0., 0., 0.),
                (9., 9., 0.),
                (10., 11., 100.),
                (0., 0., 0.),
                (15., 13., 0.),
                (12., 12., 100.),
            ],
            2505.,
        )?;
        let hold = buy_and_hold(&report)?;
        assert!(hold
            .iter()
            .map(|p| &p.date)
            .eq(report.replay.equity.iter().map(|p| &p.date)));
        assert_eq!(
            hold.iter().map(|p| p.value).collect::<Vec<_>>(),
            [2505., 2505., 2705., 2705., 2705., 2905.]
        );
        assert_eq!(hold[1].cash, 2505.);
        assert!(hold[1].held.is_empty());
        assert_eq!(hold[2].cash, 505.);
        assert_eq!(hold[2].held, ["600001"]);
        assert_eq!(summarize(&report)?.hold_return, 2905. / 2505. - 1.);

        // A one-session account unable to buy one lot remains entirely in cash.
        let tiny = example(&[(10., 15., 100.)], 999.)?;
        let metric = summarize(&tiny)?;
        assert_eq!(metric.hold_return, 0.);
        assert_eq!(metric.trend, [0.]);
        assert!(metric.annual.is_none() && metric.win_rate.is_none());
        assert_eq!(metric.fill_count, 0);
        Ok(())
    }

    #[test]
    fn passive_portfolio_splits_cash_obeys_cap_and_never_rebalances() -> Result<()> {
        let mut report = example(&[(10., 11., 500.), (11., 12., 500.)], 6100.)?;
        let p = &mut report.portfolio;
        let r = &mut report.replay;
        p.members.push(DraftMember {
            code: "600002".into(),
            name: "乙".into(),
        });
        r.bars.insert("600002".into(), r.bars["600001"].clone());
        r.bars.get_mut("600002").unwrap()[0].volume = 0.;
        // The second member cannot spend the first member's cash while suspended.
        p.cap = 2500.;
        let held = reversal_hold(p, r)?;
        assert_eq!(held[0].date, r.equity[0].date);
        assert_eq!(held[0].value, 6300.);
        assert_eq!(held[1].value, 6700.);
        p.cap = 6100.;
        let equal = reversal_hold(p, r)?;
        assert_eq!(equal[0].value, 6400.);
        assert_eq!(equal[1].value, 6900.);
        p.cap = 900.;
        assert!(reversal_hold(p, r)?.iter().all(|day| day.value == 6100.));
        r.bars.remove("600002");
        assert!(reversal_hold(p, r).is_err());
        Ok(())
    }

    #[test]
    fn passive_curve_uses_snapshot_costs_splits_and_dividend_payments() -> Result<()> {
        let mut report = example(
            &[(10., 10., 500.), (4.5, 4.5, 500.), (4.5, 5., 500.)],
            2500.,
        )?;
        report.portfolio.cap = 2500.;
        let r = &mut report.replay;
        let dates: Vec<_> = r.equity.iter().map(|p| p.date.clone()).collect();
        r.basis = Some(ResearchBasis {
            version: EXPERIMENT_VERSION,
            start: dates[0].clone(),
            warmup_start: dates[0].clone(),
            benchmark: Default::default(),
        });
        r.actions.entry("600001".into()).or_default().insert(
            dates[1].clone(),
            market::Distribution {
                record_date: Some(dates[0].clone()),
                pay_date: Some(dates[2].clone()),
                cash: 1.,
                bonus: 1.,
            },
        );
        let held = reversal_hold(&report.portfolio, r)?;
        let initial = 2500. - execution::costs("600001", &dates[0], false, 2000.);
        assert_eq!(held[0].value, initial);
        assert_eq!(held[1].value, initial);
        assert_eq!(held[2].value, initial + 200.);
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
