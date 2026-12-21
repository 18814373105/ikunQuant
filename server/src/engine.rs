use crate::{
    execution::{self, Actions},
    model::*,
};
use anyhow::{ensure, Result};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct State {
    prev_low: Option<f64>,
    anchor: Option<Bar>,
    pending: Option<(Bar, Bar)>,
    position: Option<usize>,
    last_bearish_low: Option<f64>,
}
pub(crate) const LOT: u64 = 100;

pub(crate) fn round_lot(amount: f64, price: f64) -> u64 {
    let lots = (amount / price / LOT as f64).floor() as u64;
    lots.min(u64::MAX / LOT) * LOT
}

fn lots(budget: f64, cash: f64, price: f64) -> u64 {
    // The reversal strategy can exceed its target to buy one lot, but never its cash.
    round_lot(budget, price)
        .max(LOT)
        .min(round_lot(cash, price))
}

pub(crate) fn mark_to_market<'a>(
    date: &str,
    cash: f64,
    positions: impl Iterator<Item = (&'a str, u64, f64)>,
) -> Point {
    let mut value = cash;
    let mut held = Vec::new();
    for (code, qty, mark) in positions {
        if qty > 0 {
            value += mark * qty as f64;
            held.push(code.to_string());
        }
    }
    Point {
        date: date.into(),
        value,
        cash,
        receivable: 0.,
        dividends_paid: 0.,
        dividend_tax: 0.,
        held,
    }
}
fn filter_failures(
    bars: &[Bar],
    i: usize,
    g6: bool,
    actions: Option<&BTreeMap<String, crate::market::Distribution>>,
) -> [bool; 2] {
    let mut sum = 0.;
    let mut count = 0;
    for b in bars[..i].iter().rev().filter(|b| b.volume > 0.).take(20) {
        // Compare like units across a split, using only events known by this close.
        let mut volume = b.volume;
        if let Some(actions) = actions {
            for (_, event) in actions.range::<String, _>((
                std::ops::Bound::Excluded(&b.date),
                std::ops::Bound::Included(&bars[i].date),
            )) {
                volume *= 1. + event.bonus;
            }
        }
        sum += volume;
        count += 1;
    }
    let low = if count < 20 {
        actions.is_some()
    } else {
        bars[i].volume < sum / 20. * 1.2
    };
    [low, !g6]
}
fn event(code: &str, b: &Bar, kind: &str, price: f64, qty: u64, why: &str) -> Event {
    Event {
        code: code.into(),
        day: b.date.clone(),
        kind: kind.into(),
        price,
        qty,
        why: why.into(),
    }
}
fn qualifies_as_rising_anchor(b: &Bar) -> bool {
    if b.close <= b.open {
        return b.close == b.open && b.low < b.close && b.high == b.close;
    }
    let body = b.close - b.open;
    let shadows = (b.high - b.close) + (b.open - b.low);
    // Decimal quote subtraction can round either way at the two-body cutoff.
    shadows + 4. * f64::EPSILON * b.high < 2. * body
}

fn check_exit(t: &mut Trade, b: &Bar, give: u32) -> Option<&'static str> {
    // Compare against completed bars before including this candle's high.
    let basis = t.stop_basis.unwrap_or(t.price);
    if b.close > t.high && qualifies_as_rising_anchor(b) {
        t.exit_anchor = b.clone();
    }
    t.high = t.high.max(b.high);
    t.highest_close = t.highest_close.max(b.close);
    t.mark = b.close;
    if b.close < b.open && b.close < t.exit_anchor.low {
        Some("ANCHOR")
    } else if b.close <= basis * 0.95 {
        Some("HARD_STOP")
    } else if give > 0
        && t.highest_close > basis
        && b.close <= t.highest_close * (1. - give as f64 / 100.)
    {
        Some("GIVEBACK")
    } else {
        None
    }
}
pub fn replay(
    p: &ExperimentDraft,
    bars: History,
    index: &[Bar],
    begin: &str,
    monitoring_members: Option<&[Member]>,
    signals: &crate::tdx::Signals,
    actions: Actions,
) -> Result<Replay> {
    let monitor = monitoring_members.is_some();
    let mut calendar: BTreeSet<&str> = index.iter().map(|b| b.date.as_str()).collect();
    for v in bars.values() {
        calendar.extend(v.iter().map(|b| b.date.as_str()))
    }
    let mut states: BTreeMap<&str, State> = bars
        .keys()
        .map(|k| (k.as_str(), State::default()))
        .collect();
    let members: BTreeMap<_, _> = monitoring_members
        .into_iter()
        .flatten()
        .map(|m| (m.code.as_str(), m.joined.as_str()))
        .collect();
    let mut cash = p.capital;
    let mut ledger = crate::dividends::Ledger::default();
    let (mut trades, mut equity, mut events, mut skipped) =
        (Vec::<Trade>::new(), Vec::new(), Vec::new(), Vec::new());
    for date in calendar {
        let live = date >= begin;
        cash += ledger.settle(date, false);
        for (&code, s) in &mut states {
            let Some(action) = actions.get(code).and_then(|m| m.get(date)) else {
                continue;
            };
            s.prev_low = s.prev_low.map(|v| action.price(v));
            s.last_bearish_low = s.last_bearish_low.map(|v| action.price(v));
            if let Some(anchor) = &mut s.anchor {
                action.adjust_bar(anchor);
            }
            if let Some((_, signal)) = &mut s.pending {
                action.adjust_bar(signal);
            }
            if let Some(j) = s.position {
                let t = &mut trades[j];
                let units = t.units();
                let income = ledger.accrue(code, date, units, action)?;
                t.adjustments.push(Entitlement {
                    date: date.into(),
                    units: action.units(units),
                    income,
                });
                t.mark = action.price(t.mark);
                if t.exit_signal.is_none() {
                    t.stop_basis = Some(action.price(t.stop_basis.unwrap_or(t.price)));
                    t.high = action.price(t.high);
                    t.highest_close = action.price(t.highest_close);
                    action.adjust_bar(&mut t.exit_anchor);
                }
            }
        }
        let mut today = BTreeMap::new();
        for (code, series) in &bars {
            if let Ok(i) = series.binary_search_by(|b| b.date.as_str().cmp(date)) {
                if series[i].volume > 0. {
                    today.insert(code.as_str(), i);
                }
            }
        }
        let g6 = !live
            || !p.filters[1]
            || *signals
                .get(date)
                .ok_or_else(|| anyhow::anyhow!("通达信缺少 {date} 的上证指数涨跌家数"))?;
        // Execute confirmed exits first so their opening proceeds are available to entries.
        for (&code, &i) in &today {
            let s = states.get_mut(code).unwrap();
            let Some(j) = s.position else { continue };
            let t = &mut trades[j];
            if t.exit_signal.is_none() {
                continue;
            }
            let b = &bars[code][i];
            let opening = execution::opening(code, &bars[code], i, &actions);
            if opening.sell_blocked {
                skipped.push(event(
                    code,
                    b,
                    "跌停顺延",
                    b.open,
                    0,
                    "开盘触及跌停，等待下次可卖开盘",
                ));
                continue;
            }
            t.sold = Some(date.into());
            t.exit = b.open;
            t.mark = b.open;
            let gross = b.open * t.units() as f64;
            if opening.charge {
                t.sell_cost = execution::costs(code, date, true, gross);
            }
            t.sell_cost += ledger.sell(code, date, t.units())?;
            cash += gross - t.sell_cost;
            events.push(event(code, b, "模拟卖出", b.open, t.units(), &t.reason));
            s.position = None;
        }
        for (&code, &i) in &today {
            let s = states.get_mut(code).unwrap();
            let Some((anchor, signal)) = s.pending.take() else {
                continue;
            };
            let b = &bars[code][i];
            let opening = execution::opening(code, &bars[code], i, &actions);
            if opening.buy_limit == 0 {
                skipped.push(event(
                    code,
                    b,
                    "未能买入",
                    b.open,
                    0,
                    "开盘涨停或前一交易日成交量不足",
                ));
                continue;
            }
            let qty = if opening.charge {
                execution::affordable(code, date, b.open, cash.min(p.cap)).min(opening.buy_limit)
            } else {
                lots(p.cap, cash, b.open)
            };
            if qty == 0 {
                skipped.push(event(code, b, "资金不足", b.open, 0, &signal.date));
                continue;
            }
            let buy_cost = if opening.charge {
                execution::costs(code, date, false, qty as f64 * b.open)
            } else {
                0.
            };
            ledger.buy(code, date, qty);
            let t = Trade {
                buy_cost,
                sell_cost: 0.,
                adjustments: vec![],
                stop_basis: None,
                code: code.into(),
                anchor: anchor.clone(),
                signal: signal.clone(),
                bought: date.into(),
                price: b.open,
                qty,
                available: cash,
                exit_anchor: signal.clone(),
                exit_day_entry_anchor_high: None,
                exit_signal: None,
                sold: None,
                exit: 0.,
                reason: String::new(),
                high: signal.high,
                highest_close: b.close,
                mark: b.close,
            };
            cash = (cash - qty as f64 * b.open - buy_cost).max(0.);
            s.position = Some(trades.len());
            events.push(event(
                code,
                b,
                "模拟买入",
                b.open,
                qty,
                &format!("{} 收盘确认，下一交易日开盘买入", signal.date),
            ));
            trades.push(t);
        }
        for (&code, &i) in &today {
            let b = &bars[code][i];
            let s = states.get_mut(code).unwrap();
            let previous_bearish_low = s.last_bearish_low;
            if b.close < b.open {
                s.last_bearish_low = Some(b.low);
            }
            let position_at_close = s.position;
            if let Some(j) = position_at_close {
                let t = &mut trades[j];
                if t.exit_signal.is_some() {
                    t.mark = b.close;
                    continue;
                }
                let Some(reason) = check_exit(t, b, p.giveback) else {
                    continue;
                };
                t.exit_signal = Some(b.clone());
                t.reason = reason.into();
                events.push(event(code, b, "卖点成立", b.close, t.units(), reason));
                s.prev_low = previous_bearish_low;
                s.anchor = None;
                // The sell signal close may also establish the first anchor of the next trade.
            }
            let Some(anchor) = &s.anchor else {
                if b.close < b.open {
                    if s.prev_low.is_some_and(|low| b.close < low) {
                        s.anchor = Some(b.clone());
                        if let Some(j) = position_at_close {
                            trades[j].exit_day_entry_anchor_high = Some(b.high);
                        }
                    }
                    s.prev_low = Some(b.low);
                }
                continue;
            };
            if b.close < anchor.low {
                s.anchor = Some(b.clone());
            } else if b.close > b.open && b.close > anchor.high {
                let a = s.anchor.take().unwrap();
                s.prev_low = None;
                // Warm-up may establish anchors, never orders or positions.
                if !live || (monitor && date < members[code]) {
                    continue;
                }
                let fails = filter_failures(&bars[code], i, g6, actions.get(code));
                let mut rejected = false;
                for n in 0..fails.len() {
                    if fails[n] && p.filters[n] {
                        rejected = true;
                        skipped.push(event(code, b, ["量比", "G6"][n], b.close, 0, &a.date))
                    }
                }
                if !rejected {
                    events.push(event(
                        code,
                        b,
                        "买点成立",
                        b.close,
                        0,
                        &format!("收盘突破 {} 锚点高点 {:.3}", a.date, a.high),
                    ));
                    s.pending = Some((a, b.clone()));
                }
            }
        }
        if live {
            cash += ledger.settle(date, true);
            equity.push(ledger.mark(mark_to_market(
                date,
                cash,
                states.iter().filter_map(|(&code, s)| {
                    s.position.map(|j| {
                        let t = &trades[j];
                        (code, t.units(), t.mark)
                    })
                }),
            )));
        }
    }
    if monitor && equity.is_empty() {
        if let Some(last) = index.last() {
            equity.push(mark_to_market(&last.date, p.capital, std::iter::empty()));
        }
    }
    ensure!(!equity.is_empty(), "所选区间没有可用日线");
    Ok(Replay {
        actions,
        asof: equity.last().unwrap().date.clone(),
        kind: if monitor { "monitor" } else { "research" }.into(),
        checked: now().to_rfc3339(),
        basis: None,
        balance: None,
        bars,
        equity,
        trades,
        events,
        skipped,
        notes: vec![],
        sources: BTreeMap::new(),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn b(day: &str, o: f64, h: f64, l: f64, c: f64) -> Bar {
        Bar {
            date: day.into(),
            open: o,
            high: h,
            low: l,
            close: c,
            volume: 10.,
        }
    }
    fn position() -> Trade {
        let a = b("2026-11-20", 31., 32., 30.26, 30.5);
        let signal = b("2026-11-23", 31., 33., 30.35, 32.1);
        Trade {
            buy_cost: 0.,
            sell_cost: 0.,
            adjustments: vec![],
            stop_basis: None,
            code: "600612".into(),
            anchor: a.clone(),
            signal: signal.clone(),
            bought: "2026-11-24".into(),
            price: 31.62,
            qty: 100,
            available: 100000.,
            exit_anchor: signal,
            exit_day_entry_anchor_high: None,
            exit_signal: None,
            sold: None,
            exit: 0.,
            reason: String::new(),
            high: 33.,
            highest_close: 32.1,
            mark: 32.1,
        }
    }
    #[test]
    fn initial_lines() {
        let t = position();
        assert_eq!(t.exit_anchor, t.signal);
        assert!((t.price * 0.95 - 30.039).abs() < 1e-9)
    }
    #[test]
    fn bullish_close_must_clear_every_prior_high() {
        let mut t = position();
        let candles = [
            b("08-06", 8.880, 8.905, 8.783, 8.795),
            b("08-07", 8.775, 8.892, 8.774, 8.892),
            b("08-10", 8.940, 9.005, 8.908, 9.005),
            b("08-11", 9.130, 9.163, 9.001, 9.009),
            b("08-12", 9.070, 9.121, 9.051, 9.103),
            b("08-13", 9.126, 9.144, 9.016, 9.042),
        ];
        t.price = 8.880;
        t.signal = b("08-05", 8.459, 8.644, 8.442, 8.640);
        t.exit_anchor = t.signal.clone();
        t.high = t.signal.high;
        for (i, bar) in candles.iter().enumerate() {
            assert_eq!(check_exit(&mut t, bar, 0), None);
            assert_eq!(t.exit_anchor.date, if i < 2 { "08-05" } else { "08-10" });
        }
        assert_eq!(t.high, 9.163);
        check_exit(&mut t, &b("equal", 9.1, 9.18, 9.0, 9.163), 0);
        assert_eq!(t.exit_anchor.date, "08-10");
        check_exit(&mut t, &b("doji", 9.15, 9.21, 9.1, 9.15), 0);
        check_exit(&mut t, &b("below-wick", 9.17, 9.20, 9.1, 9.19), 0);
        assert_eq!(t.exit_anchor.date, "08-10");
        check_exit(&mut t, &b("breakout", 9.16, 9.25, 9.14, 9.22), 0);
        assert_eq!(t.exit_anchor.date, "breakout");
    }
    #[test]
    fn long_upper_shadow_keeps_the_exit_anchor_but_counts_toward_the_peak() {
        let mut t = position();
        t.price = 220.172;
        t.high = 224.214;
        let anchor = b("2025-12-25", 222.943, 228.950, 222.514, 227.872);
        assert_eq!(check_exit(&mut t, &anchor, 0), None);
        for bar in [
            b("2025-12-26", 227.586, 234.014, 226.643, 229.093),
            b("2025-12-31", 228.286, 231.579, 226.286, 226.286),
            b("2026-01-05", 226.872, 234.250, 226.336, 233.379),
        ] {
            assert_eq!(check_exit(&mut t, &bar, 0), None);
            assert_eq!(t.exit_anchor, anchor);
        }
        assert_eq!(t.high, 234.250);
    }

    #[test]
    fn bullish_shadow_total_includes_single_sided_wicks_and_exactly_twice_the_body() {
        for bar in [
            b("upper only", 10.1, 10.7, 10.1, 10.3),
            b("lower only", 10.1, 10.3, 9.7, 10.3),
            b("two wicks at cutoff", 10.1, 10.5, 9.9, 10.3),
            b("battery ETF 2025-08-25", 0.798, 0.811, 0.793, 0.803),
            b("doji with both wicks", 10., 10.001, 9., 10.),
        ] {
            assert!(!qualifies_as_rising_anchor(&bar), "{}", bar.date);
        }
        assert!(qualifies_as_rising_anchor(&b(
            "2025-06-09",
            0.359,
            0.365,
            0.359,
            0.362
        )));
        assert!(qualifies_as_rising_anchor(&b(
            "just below",
            10.1,
            10.499,
            9.9,
            10.3
        )));
        assert!(qualifies_as_rising_anchor(&b(
            "battery ETF 2025-08-22",
            0.770,
            0.791,
            0.768,
            0.790
        )));
    }

    #[test]
    fn lower_shadow_doji_sets_the_exit_level_for_real_estate_etf() {
        let mut t = position();
        t.price = 1.157;
        t.exit_anchor = b("2024-09-27", 1.465, 1.535, 1.416, 1.534);
        t.high = t.exit_anchor.high;
        t.highest_close = t.exit_anchor.close;

        let doji = b("2024-09-30", 1.687, 1.687, 1.525, 1.687);
        assert_eq!(check_exit(&mut t, &doji, 0), None);
        assert_eq!(t.exit_anchor, doji);
        let october_8 = b("2024-10-08", 1.855, 1.856, 1.557, 1.651);
        assert_eq!(check_exit(&mut t, &october_8, 0), None);
        let october_9 = b("2024-10-09", 1.558, 1.558, 1.486, 1.486);
        assert_eq!(check_exit(&mut t, &october_9, 0), Some("ANCHOR"));
        assert_eq!(t.exit_anchor, doji);
    }

    #[test]
    fn doji_needs_a_lower_shadow_and_a_strict_breakout() {
        let mut t = position();
        let original = t.exit_anchor.clone();
        for bar in [
            b("equal high", 33., 33., 32., 33.),
            b("one price", 34., 34., 34., 34.),
            b("upper shadow only", 35., 36., 35., 35.),
            b("below prior wick", 35.5, 35.5, 34., 35.5),
        ] {
            assert_eq!(check_exit(&mut t, &bar, 0), None);
            assert_eq!(t.exit_anchor, original);
        }
    }

    #[test]
    fn minimum_lot() {
        assert_eq!(lots(20_000., 100_000., 201.), 100);
        assert_eq!(lots(20_000., 15_000., 201.), 0)
    }
    #[test]
    fn volume_filter_uses_completed_sessions_and_split_units() {
        let mut bars: Vec<_> = (1..=21)
            .map(|day| b(&format!("2026-01-{day:02}"), 10., 11., 9., 10.))
            .collect();
        let events = BTreeMap::from([(
            bars[20].date.clone(),
            crate::market::Distribution {
                bonus: 1.,
                ..Default::default()
            },
        )]);
        bars[20].volume = 20.;
        assert!(filter_failures(&bars, 20, true, Some(&events))[0]);
        bars[20].volume = 24.;
        assert!(!filter_failures(&bars, 20, true, Some(&events))[0]);
        bars[1].volume = 0.;
        assert!(filter_failures(&bars, 20, true, Some(&events))[0]);
    }
    #[test]
    fn six_vs_five() {
        for up in [5, 6] {
            assert_eq!(filter_failures(&[], 0, up * 2 > 10, None)[1], up == 5)
        }
    }
    #[test]
    fn giveback() {
        let mut t = position();
        t.highest_close = 35.;
        let bar = b("11-25", 33., 34., 32., 33.);
        assert_eq!(check_exit(&mut t, &bar, 0), None);
        assert_eq!(check_exit(&mut t, &bar, 3), Some("GIVEBACK"))
    }
}
#[cfg(test)]
mod replay_tests {
    use super::*;
    fn reversal(p: &Portfolio) -> ExperimentDraft {
        let ResearchDraft::Reversal(draft) = ResearchDraft::from(p) else {
            panic!("expected a reversal fixture")
        };
        draft
    }
    fn sample() -> (Portfolio, Vec<Bar>) {
        let mut p: Portfolio = serde_json::from_str::<Vec<Portfolio>>(include_str!("seeds.json"))
            .unwrap()
            .remove(0);
        p.members.truncate(1);
        p.members[0].joined = "2020-01-01".into();
        let Strategy::Reversal { filters, .. } = &mut p.strategy else {
            panic!("expected a reversal fixture")
        };
        *filters = [false; 2];
        let bars = [
            (11., 10., 11., 9.8),
            (10., 9., 10.1, 8.9),
            (9., 10.5, 10.6, 9.),
            (10.6, 10.4, 10.8, 10.2),
            (10.5, 10.45, 10.6, 10.2),
        ]
        .into_iter()
        .enumerate()
        .map(|(i, (open, close, high, low))| Bar {
            date: format!("2026-11-{:02}", i + 2),
            open,
            close,
            high,
            low,
            volume: 100.,
        })
        .collect();
        (p, bars)
    }
    #[test]
    fn research_and_monitor_apply_portfolio_g6_switch() {
        let (p, bars) = sample();
        let mut draft = reversal(&p);
        let history = History::from([(p.members[0].code.clone(), bars.clone())]);
        for monitor in [false, true] {
            let run = |draft: &ExperimentDraft, days: &crate::tdx::Signals| {
                replay(
                    draft,
                    history.clone(),
                    &bars,
                    &bars[0].date,
                    monitor.then_some(p.members.as_slice()),
                    days,
                    Default::default(),
                )
            };
            let mut days = crate::tdx::Signals::new();
            draft.filters[1] = false;
            assert_eq!(run(&draft, &days).unwrap().trades.len(), 1);
            draft.filters[1] = true;
            assert!(run(&draft, &days).is_err());
            days.extend(bars.iter().map(|b| (b.date.clone(), false)));
            assert!(run(&draft, &days).unwrap().trades.is_empty());
            days.insert(bars[2].date.clone(), true);
            assert_eq!(run(&draft, &days).unwrap().trades.len(), 1);
        }
    }
    #[test]
    fn close_must_break_the_anchor_low_to_move_the_entry_anchor() {
        let (p, _) = sample();
        let code = p.members[0].code.clone();
        // A bullish, flat or bearish close below the anchor low qualifies.
        for open in [8.72, 8.80, 8.94] {
            let bars: Vec<Bar> = [
                (10.5, 10.0, 10.6, 9.8),
                (9.9, 9.0, 10.0, 8.82),  // first anchor
                (8.7, 8.85, 9.35, 8.6),  // lower close, but only the wick broke 8.82
                (open, 8.80, 9.1, 8.55), // closes below 8.82, regardless of body
                (8.95, 8.55, 9.6, 8.2),  // equals the new anchor low
                (8.98, 8.60, 9.7, 8.1),  // lower close, higher than the anchor low
                (8.9, 9.1, 9.2, 8.8),    // touches the breakout threshold
                (9.0, 9.2, 9.3, 8.9),    // closes above 9.1
                (9.25, 9.3, 9.4, 9.2),
            ]
            .into_iter()
            .enumerate()
            .map(|(i, (open, close, high, low))| Bar {
                date: format!("2026-11-{:02}", i + 2),
                open,
                close,
                high,
                low,
                volume: 100.,
            })
            .collect();
            for monitor in [false, true] {
                let report = replay(
                    &reversal(&p),
                    History::from([(code.clone(), bars.clone())]),
                    &bars,
                    &bars[0].date,
                    monitor.then_some(p.members.as_slice()),
                    &Default::default(),
                    Default::default(),
                )
                .unwrap();
                assert_eq!(report.trades.len(), 1);
                let trade = &report.trades[0];
                assert_eq!(trade.anchor, bars[3]);
                assert_eq!(trade.signal, bars[7]);
                assert_eq!(trade.bought, bars[8].date);
            }
        }
    }
    #[test]
    fn real_estate_etf_exit_close_can_seed_the_next_entry() {
        let (p, _) = sample();
        let code = p.members[0].code.clone();
        let bars: Vec<_> = [
            (12, 1.359, 1.360, 1.347, 1.353),
            (13, 1.350, 1.351, 1.330, 1.332),
            (16, 1.333, 1.366, 1.333, 1.359),
            (17, 1.358, 1.359, 1.349, 1.354),
            (18, 1.350, 1.352, 1.331, 1.337),
            (19, 1.333, 1.336, 1.309, 1.310),
            (20, 1.308, 1.317, 1.308, 1.310),
            (23, 1.305, 1.317, 1.296, 1.316),
            (24, 1.313, 1.332, 1.313, 1.332),
            (25, 1.333, 1.355, 1.328, 1.354),
            (26, 1.352, 1.359, 1.343, 1.349),
        ]
        .into_iter()
        .map(|(day, open, high, low, close)| Bar {
            date: format!("2025-06-{day}"),
            open,
            high,
            low,
            close,
            volume: 100.,
        })
        .collect();
        for monitor in [false, true] {
            let run = |bars: &[Bar]| {
                replay(
                    &reversal(&p),
                    History::from([(code.clone(), bars.to_vec())]),
                    bars,
                    &bars[0].date,
                    monitor.then_some(p.members.as_slice()),
                    &Default::default(),
                    Default::default(),
                )
                .unwrap()
            };
            let report = run(&bars);
            assert_eq!(report.trades.len(), 2);
            let sold = &report.trades[0];
            assert_eq!(sold.anchor, bars[1]);
            assert_eq!(sold.exit_signal.as_ref(), Some(&bars[5]));
            assert_eq!(sold.sold.as_deref(), Some("2025-06-20"));
            assert_eq!(sold.exit, bars[6].open);
            assert_eq!(sold.exit_day_entry_anchor_high, Some(1.336));
            assert_eq!(report.trades[1].anchor, bars[5]);
            assert_eq!(report.trades[1].signal, bars[9]);
            assert_eq!(report.trades[1].bought, bars[10].date);
            assert_eq!(
                report
                    .events
                    .iter()
                    .filter(|e| e.day == bars[5].date)
                    .map(|e| e.kind.as_str())
                    .collect::<Vec<_>>(),
                ["卖点成立"]
            );
            // A close equal to the previous bearish low still exits below the sell anchor.
            let mut equal = bars[..6].to_vec();
            equal[5].close = equal[4].low;
            let report = run(&equal);
            assert_eq!(report.trades[0].sold, None);
            assert_eq!(report.trades[0].exit_signal.as_ref(), Some(&equal[5]));
            assert_eq!(report.trades[0].exit_day_entry_anchor_high, None);
        }
    }
    #[test]
    fn friday_signal_is_filled_at_the_next_sessions_open() {
        let (p, mut bars) = sample();
        let code = p.members[0].code.clone();
        for (bar, day) in bars.iter_mut().zip([
            "2026-11-25",
            "2026-11-26",
            "2026-11-27",
            "2026-11-30",
            "2026-12-01",
        ]) {
            bar.date = day.into();
        }
        for monitor in [true, false] {
            let run = |window: &[Bar]| {
                replay(
                    &reversal(&p),
                    History::from([(code.clone(), window.to_vec())]),
                    window,
                    &bars[0].date,
                    monitor.then_some(p.members.as_slice()),
                    &Default::default(),
                    Default::default(),
                )
                .unwrap()
            };
            let friday = run(&bars[..3]);
            assert!(friday
                .events
                .iter()
                .any(|e| e.kind == "买点成立" && e.day == bars[2].date));
            assert!(friday.trades.is_empty());
            let monday = run(&bars[..4]);
            assert_eq!(monday.trades.len(), 1);
            assert_eq!(monday.trades[0].bought, bars[3].date);
            assert_eq!(monday.trades[0].price, bars[3].open);
        }
    }
    #[test]
    fn buy_waits_for_the_next_tradable_open() {
        let (p, b) = sample();
        let code = p.members[0].code.clone();
        let mut missing = b.clone();
        missing.remove(3);
        let r = replay(
            &reversal(&p),
            History::from([(code, missing)]),
            &b,
            &b[0].date,
            None,
            &Default::default(),
            Default::default(),
        )
        .unwrap();
        assert!(r.events.iter().any(|e| e.kind == "买点成立"));
        assert_eq!(r.trades.len(), 1);
        assert_eq!(r.trades[0].bought, b[4].date);
        assert_eq!(r.trades[0].price, b[4].open);
    }
    #[test]
    fn sell_signal_keeps_shares_until_a_tradable_open_and_funds_other_buys() {
        let (mut p, mut bars) = sample();
        p.capital = 1_100.;
        // The earlier code's order must be able to use the later code's opening sale.
        p.members[0].code = "600002".into();
        let mut second = p.members[0].clone();
        second.code = "600001".into();
        p.members.push(second);
        let mut draft = reversal(&p);
        draft.cap = 1_100.;
        bars[3].close = 9.5;
        bars[3].low = 9.4;
        let signal_day = bars[3].date.clone();
        let mut next_open = bars[4].clone();
        bars[4].volume = 0.;
        next_open.date = "2026-11-09".into();
        next_open.open = 9.;
        next_open.low = 8.8;
        bars.push(next_open);
        let mut other = bars[..3].to_vec();
        for (b, date) in other
            .iter_mut()
            .zip(["2026-11-04", "2026-11-05", "2026-11-06"])
        {
            b.date = date.into();
        }
        other.push(bars[5].clone());
        for monitor in [false, true] {
            let run = |length: usize| {
                let end = &bars[length - 1].date;
                let history = History::from([
                    (p.members[0].code.clone(), bars[..length].to_vec()),
                    (
                        p.members[1].code.clone(),
                        other.iter().filter(|b| &b.date <= end).cloned().collect(),
                    ),
                ]);
                replay(
                    &draft,
                    history,
                    &bars[..length],
                    &bars[0].date,
                    monitor.then_some(p.members.as_slice()),
                    &Default::default(),
                    Default::default(),
                )
                .unwrap()
            };
            let pending = run(5);
            let t = &pending.trades[0];
            assert_eq!(t.bought, signal_day);
            assert_eq!(t.exit_signal.as_ref(), Some(&bars[3]));
            assert!(t.sold.is_none());
            assert_eq!(
                pending.equity.last().unwrap().held,
                [p.members[0].code.clone()]
            );
            assert_eq!(pending.equity.last().unwrap().cash, 40.);
            assert!(!pending.events.iter().any(|e| e.kind == "模拟卖出"));
            let filled = run(6);
            assert_eq!(filled.trades.len(), 2);
            let t = &filled.trades[0];
            assert_eq!(t.sold.as_ref(), Some(&bars[5].date));
            assert_eq!(t.exit, bars[5].open);
            assert_eq!(filled.trades[1].available, 940.);
            assert_eq!(filled.trades[1].bought, bars[5].date);
            assert_eq!(
                filled
                    .events
                    .iter()
                    .filter(|e| e.kind == "卖点成立")
                    .count(),
                1
            );
            assert!(filled
                .events
                .iter()
                .any(|e| e.kind == "模拟卖出" && e.day == bars[5].date && e.price == 9.));
        }
    }
    #[test]
    fn reversal_respects_ex_date_and_cannot_sell_at_limit_down() {
        let (mut p, mut bars) = sample();
        p.members[0].code = "600036".into();
        let code = p.members[0].code.clone();
        let mut draft = reversal(&p);
        draft.cap = 1100.;
        let day = bars[4].date.clone();
        bars[4].open = 4.7;
        bars[4].close = 4.7;
        bars[4].low = 4.7;
        bars[4].high = 4.7;
        for (date, open, close) in [
            ("2026-11-09", 4.65, 4.4),
            ("2026-11-10", 3.96, 4.3),
            ("2026-11-11", 4.3, 4.3),
        ] {
            bars.push(Bar {
                date: date.into(),
                open,
                close,
                high: open.max(close),
                low: open.min(close),
                volume: 1000.,
            });
        }
        let events = Actions::from([(
            code.clone(),
            BTreeMap::from([(
                day,
                crate::market::Distribution {
                    cash: 1.,
                    bonus: 1.,
                    record_date: Some(bars[3].date.clone()),
                    pay_date: Some("2026-11-11".into()),
                },
            )]),
        )]);
        let r = replay(
            &draft,
            History::from([(code, bars.clone())]),
            &bars,
            &bars[0].date,
            None,
            &Default::default(),
            events,
        )
        .unwrap();
        let t = &r.trades[0];
        assert_eq!(t.qty, 100);
        assert_eq!(t.units(), 200);
        assert_eq!(t.adjustments[0].income, 100.);
        assert_eq!(r.equity[4].receivable, 100.);
        assert_eq!(r.equity.last().unwrap().dividends_paid, 100.);
        assert_eq!(r.equity.last().unwrap().dividend_tax, 20.);
        assert_eq!(t.exit_signal.as_ref().unwrap().date, "2026-11-09");
        assert_eq!(t.sold.as_deref(), Some("2026-11-11"));
        assert_eq!(r.skipped[0].kind, "跌停顺延");
        assert!((r.equity.last().unwrap().value - p.capital - t.pnl()).abs() < 1e-7);
    }

    #[test]
    fn limit_up_rejects_entry_and_open_size_ignores_current_volume() {
        let (p, mut bars) = sample();
        let code = p.members[0].code.clone();
        let run = |bars: &[Bar]| {
            replay(
                &reversal(&p),
                History::from([(code.clone(), bars.to_vec())]),
                bars,
                &bars[0].date,
                None,
                &Default::default(),
                Actions::from([(code.clone(), Default::default())]),
            )
            .unwrap()
        };
        bars[3].volume = 1_000_000.;
        assert_eq!(run(&bars).trades[0].qty, 100);
        bars[3].open = 11.55;
        assert!(run(&bars).trades.is_empty());
    }
    #[test]
    fn window_starts_flat_even_after_a_warmup_trade() {
        let (mut p, b) = sample();
        p.capital = 100_000.;
        let mut draft = reversal(&p);
        draft.cap = 20_000.;
        let code = p.members[0].code.clone();
        let run = |members: Option<&[Member]>| {
            replay(
                &draft,
                History::from([(code.clone(), b.clone())]),
                &b,
                &b[4].date,
                members,
                &Default::default(),
                Default::default(),
            )
            .unwrap()
        };
        let r = run(None);
        assert!(r.trades.is_empty());
        assert_eq!(r.equity[0].value, p.capital);
        let empty = run(Some(&p.members));
        assert!(empty.trades.is_empty());
        assert_eq!(empty.equity[0].value, p.capital);
    }
    #[test]
    fn first_monitored_close_uses_anchor_from_membership_history() {
        let (mut p, b) = sample();
        let code = p.members[0].code.clone();
        p.members[0].joined = b[0].date.clone();
        let history = History::from([(code, b.clone())]);
        let report = replay(
            &reversal(&p),
            history.clone(),
            &b,
            &b[2].date,
            Some(&p.members),
            &Default::default(),
            Default::default(),
        )
        .unwrap();
        assert_eq!(report.equity.first().unwrap().date, b[2].date);
        assert!(report
            .events
            .iter()
            .any(|e| e.kind == "买点成立" && e.day == b[2].date));
        assert!(report.events.iter().all(|e| e.day >= b[2].date));
        p.members[0].joined = b[2].date.clone();
        let late = replay(
            &reversal(&p),
            history.clone(),
            &b,
            &b[2].date,
            Some(&p.members),
            &Default::default(),
            Default::default(),
        )
        .unwrap();
        assert!(late
            .events
            .iter()
            .any(|e| e.kind == "买点成立" && e.day == b[2].date));
        assert!(late.equity[0].held.is_empty());
        assert_eq!(late.trades[0].bought, b[3].date);
        p.members[0].joined = b[3].date.clone();
        let before_join = replay(
            &reversal(&p),
            history,
            &b,
            &b[0].date,
            Some(&p.members),
            &Default::default(),
            Default::default(),
        )
        .unwrap();
        assert!(before_join.events.is_empty());
        assert!(before_join.trades.is_empty());
    }
    #[test]
    fn no_pending_orders_from_before_the_window() {
        let (p, b) = sample();
        let code = p.members[0].code.clone();
        let run = |members: Option<&[Member]>| {
            replay(
                &reversal(&p),
                History::from([(code.clone(), b.clone())]),
                &b,
                &b[3].date,
                members,
                &Default::default(),
                Default::default(),
            )
            .unwrap()
        };
        let research = run(None);
        assert!(research.trades.is_empty());
        let r = run(Some(&p.members));
        assert!(r.trades.is_empty());
        assert!(r.events.is_empty())
    }
}
