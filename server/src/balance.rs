use crate::{
    engine,
    execution::{self, Actions as Distributions},
    model::*,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Full,
    Half,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Allocation {
    pub target: f64,
    pub threshold: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BalanceDraft {
    pub name: String,
    pub capital: f64,
    #[serde(default)]
    pub years: u32,
    pub members: Vec<DraftMember>,
    pub allocations: BTreeMap<String, Allocation>,
    pub mode: Mode,
    // Omit the default so historical experiment keys remain valid.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fixed_capital: bool,
}

impl BalanceDraft {
    fn weight_base(&self, value: f64) -> f64 {
        if self.fixed_capital {
            self.capital
        } else {
            value
        }
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.name.trim().is_empty() && self.name.chars().count() <= 40,
            "名称需为 1–40 个字符"
        );
        ensure!(
            self.capital.is_finite() && self.capital > 0.,
            "资金须为正数"
        );
        ensure!([0, 1, 3, 5, 10].contains(&self.years), "回测年限无效");
        ensure!(self.members.len() >= 2, "动态平衡至少需要两只标的");
        ensure!(
            self.allocations.len() == self.members.len(),
            "权重设置与成分不符"
        );
        let mut seen = BTreeSet::new();
        let mut total = 0_u64;
        for m in &self.members {
            ensure!(
                clean_code(&m.code) && !m.name.trim().is_empty() && seen.insert(&m.code),
                "无效或重复的成分"
            );
            let Some(a) = self.allocations.get(&m.code) else {
                anyhow::bail!("{} 缺少权重设置", m.code);
            };
            ensure!(a.target > 0., "{} 的目标仓位须大于 0", m.code);
            for n in [a.target, a.threshold] {
                ensure!(
                    (0.0..=100.).contains(&n) && (n * 100.).round() / 100. == n,
                    "{} 的权重及偏离阈值须在 0 至 100 之间，最多两位小数",
                    m.code
                );
            }
            total += (a.target * 100.).round() as u64;
        }
        ensure!(total <= 10_000, "目标权重合计不能超过 100%");
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PlanKind {
    Initial,
    Rebalance,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Filled,
    Partial,
    Skipped,
    Pending,
    Unchanged,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Order {
    pub code: String,
    pub before: f64,
    pub target: f64,
    pub after: f64,
    pub threshold: f64,
    pub triggered: bool,
    pub amount: f64,
    pub status: Status,
    pub reason: String,
    pub day: Option<String>,
    pub price: Option<f64>,
    pub qty: u64,
    #[serde(default)]
    pub costs: f64,
    pub shares_before: u64,
    pub shares_after: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Plan {
    pub kind: PlanKind,
    pub date: String,
    pub value: f64,
    pub cash_before: f64,
    pub cash_after: f64,
    pub status: Status,
    pub orders: Vec<Order>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BalanceResult {
    #[serde(default)]
    pub shares: BTreeMap<String, u64>,
    pub plans: Vec<Plan>,
    pub weights: Vec<BTreeMap<String, f64>>,
    pub hold: Vec<Point>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub dividends: BTreeMap<String, f64>,
}

#[derive(Clone)]
struct Account {
    ledger: crate::dividends::Ledger,
    cash: f64,
    shares: BTreeMap<String, u64>,
}

// Percentages are compared before display rounding. Allow only arithmetic noise
// at an exact threshold (e.g. a computed 14.999999999999998%).
const WEIGHT_EPS: f64 = 100. * 16. * f64::EPSILON;

impl Account {
    fn distribute(
        &mut self,
        code: &str,
        date: &str,
        event: &crate::market::Distribution,
    ) -> Result<f64> {
        let shares = self.shares.get_mut(code).unwrap();
        let cash = self.ledger.accrue(code, date, *shares, event)?;
        *shares = event.units(*shares);
        Ok(cash)
    }

    fn point(&self, date: &str, marks: &BTreeMap<&str, f64>) -> Point {
        self.ledger.mark(engine::mark_to_market(
            date,
            self.cash,
            self.shares
                .iter()
                .map(|(code, &qty)| (code.as_str(), qty, marks[code.as_str()])),
        ))
    }

    fn plan(
        &self,
        p: &BalanceDraft,
        kind: PlanKind,
        date: &str,
        value: f64,
        weights: &BTreeMap<String, f64>,
    ) -> Plan {
        let orders = p
            .members
            .iter()
            .map(|m| {
                let a = &p.allocations[&m.code];
                let before = weights[&m.code];
                let after = match kind {
                    PlanKind::Initial => a.target,
                    PlanKind::Rebalance if a.threshold == 0. => before,
                    PlanKind::Rebalance if p.mode == Mode::Half => (before + a.target) / 2.,
                    PlanKind::Rebalance => a.target,
                };
                let triggered = kind == PlanKind::Rebalance && crossed(before, a);
                let amount = if (after - before).abs() <= WEIGHT_EPS {
                    0.
                } else {
                    (after - before) * (p.weight_base(value) / 100.)
                };
                let (status, reason) = if kind == PlanKind::Rebalance && a.threshold == 0. {
                    (Status::Unchanged, "仅建仓")
                } else if amount == 0. {
                    (Status::Unchanged, "权重无需调整")
                } else {
                    (Status::Pending, "等待下一次可成交的开盘")
                };
                Order {
                    code: m.code.clone(),
                    before,
                    target: a.target,
                    after,
                    threshold: a.threshold,
                    triggered,
                    amount,
                    status,
                    reason: reason.into(),
                    day: None,
                    price: None,
                    qty: 0,
                    costs: 0.,
                    shares_before: self.shares[&m.code],
                    shares_after: self.shares[&m.code],
                }
            })
            .collect();
        Plan {
            kind,
            date: date.into(),
            value,
            cash_before: self.cash,
            cash_after: self.cash,
            status: Status::Pending,
            orders,
        }
    }

    fn execute(
        &mut self,
        plan: &mut Plan,
        date: &str,
        opens: &BTreeMap<&str, execution::Opening>,
    ) -> Result<()> {
        // Only completed sales release cash. Pending buys share today's budget
        // proportionally, including an allocation for any temporarily suspended buy.
        for sell in [true, false] {
            let mut scale = 1.;
            if !sell {
                let demand: f64 = plan
                    .orders
                    .iter()
                    .filter(|o| o.status == Status::Pending && o.amount > 0.)
                    .map(|o| o.amount)
                    .sum();
                if demand > self.cash {
                    scale = self.cash / demand;
                }
            }
            for order in &mut plan.orders {
                if order.status != Status::Pending || (order.amount < 0.) != sell {
                    continue;
                }
                let Some(open) = opens.get(order.code.as_str()) else {
                    order.reason = "停牌或缺少可成交开盘，顺延".into();
                    continue;
                };
                if sell && open.sell_blocked {
                    order.reason = "开盘跌停，卖出顺延".into();
                    continue;
                }
                if !sell && open.buy_limit == 0 {
                    order.status = Status::Skipped;
                    order.reason = "开盘涨停或上日成交量不足，未买入".into();
                    continue;
                }
                let price = open.price;
                let amount = order.amount.abs();
                let tol = 16. * f64::EPSILON * plan.value;
                let requested = engine::round_lot(amount + tol, price);
                let shares = self.shares.get_mut(&order.code).unwrap();
                order.shares_before = *shares;
                let qty = if sell {
                    requested.min(*shares)
                } else if open.charge {
                    execution::affordable(&order.code, date, price, (amount * scale).min(self.cash))
                        .min(requested)
                        .min(open.buy_limit)
                } else {
                    engine::round_lot((amount * scale).min(self.cash) + tol, price).min(requested)
                };
                let (status, reason) = if requested == 0 {
                    (Status::Skipped, "理论金额不足一手")
                } else if qty == 0 {
                    (
                        Status::Skipped,
                        if sell {
                            "没有可卖持仓"
                        } else {
                            "分配的现金不足一手"
                        },
                    )
                } else if qty < requested {
                    (
                        Status::Partial,
                        if !sell && qty == open.buy_limit {
                            "按前一交易日成交量限制买入"
                        } else if sell {
                            "持仓不足，仅卖出已有份额"
                        } else {
                            "现金不足，按待买金额比例分配"
                        },
                    )
                } else {
                    (Status::Filled, "按开盘价整手成交")
                };
                let gross = price * qty as f64;
                if open.charge {
                    order.costs = execution::costs(&order.code, date, sell, gross);
                }
                if sell {
                    order.costs += self.ledger.sell(&order.code, date, qty)?;
                } else {
                    self.ledger.buy(&order.code, date, qty);
                }
                let cost = if sell {
                    gross - order.costs
                } else {
                    gross + order.costs
                };
                if sell {
                    *shares -= qty;
                    self.cash += cost;
                } else {
                    ensure!(cost <= self.cash + tol, "买入金额超过可用现金");
                    *shares = shares
                        .checked_add(qty)
                        .ok_or_else(|| anyhow::anyhow!("持仓数量超出范围"))?;
                    self.cash = (self.cash - cost).max(0.);
                }
                order.day = Some(date.into());
                order.price = Some(price);
                order.qty = qty;
                order.shares_after = *shares;
                order.status = status;
                order.reason = reason.into();
            }
        }
        plan.cash_after = self.cash;
        let has = |status| plan.orders.iter().any(|o| o.status == status);
        plan.status = if has(Status::Pending) {
            Status::Pending
        } else if plan.orders.iter().all(|o| o.qty == 0) {
            Status::Skipped
        } else if has(Status::Partial) || has(Status::Skipped) {
            Status::Partial
        } else {
            Status::Filled
        };
        Ok(())
    }
}

fn crossed(weight: f64, a: &Allocation) -> bool {
    a.threshold > 0. && (weight - a.target).abs() + WEIGHT_EPS >= a.threshold
}

pub fn replay(
    p: &BalanceDraft,
    bars: History,
    index: &[Bar],
    begin: &str,
    monitor: bool,
    distributions: Distributions,
) -> Result<Replay> {
    p.validate()?;
    let mut account = Account {
        ledger: Default::default(),
        cash: p.capital,
        shares: p.members.iter().map(|m| (m.code.clone(), 0)).collect(),
    };
    let mut passive = account.clone();
    let mut dividends: BTreeMap<_, _> = distributions
        .keys()
        .map(|code| (code.clone(), 0.))
        .collect();
    let mut marks: BTreeMap<_, _> = p.members.iter().map(|m| (m.code.as_str(), 0.)).collect();
    let mut plans = Vec::new();
    let mut hold = Vec::new();
    let mut weights = Vec::new();
    let mut equity = Vec::new();
    let mut missing = Vec::new();
    let zero_weights = || p.members.iter().map(|m| (m.code.clone(), 0.)).collect();
    for session in index.iter().filter(|bar| bar.date.as_str() >= begin) {
        let date = session.date.as_str();
        account.cash += account.ledger.settle(date, false);
        passive.cash += passive.ledger.settle(date, false);
        let mut opens = BTreeMap::new();
        let mut closes = BTreeMap::new();
        for m in &p.members {
            // Entitlements belong to yesterday's holders, including on a suspended ex-date.
            if !plans.is_empty() {
                if let Some(event) = distributions
                    .get(&m.code)
                    .and_then(|events| events.get(date))
                {
                    *dividends.get_mut(&m.code).unwrap() +=
                        account.distribute(&m.code, date, event)?;
                    passive.distribute(&m.code, date, event)?;
                    let mark = marks.get_mut(m.code.as_str()).unwrap();
                    *mark = (*mark - event.cash) / (1. + event.bonus);
                }
            }
            let Some(series) = bars.get(&m.code) else {
                continue;
            };
            let Ok(i) = series.binary_search_by(|b| b.date.as_str().cmp(date)) else {
                continue;
            };
            let bar = &series[i];
            if bar.volume > 0. && bar.open > 0. && bar.open.is_finite() {
                opens.insert(
                    m.code.as_str(),
                    execution::opening(&m.code, series, i, &distributions),
                );
                if bar.close > 0. && bar.close.is_finite() {
                    closes.insert(m.code.as_str(), bar.close);
                }
            }
        }

        let initial = plans.is_empty() && opens.len() == p.members.len();

        if initial {
            plans.push(account.plan(p, PlanKind::Initial, date, p.capital, &zero_weights()));
            marks.extend(opens.iter().map(|(&code, o)| (code, o.price)));
        }
        if let Some(plan) = plans
            .last_mut()
            .filter(|plan| plan.status == Status::Pending)
        {
            account.execute(plan, date, &opens)?;
            if initial {
                passive.clone_from(&account);
            }
        }

        // Open fills never see the close. On a missing session carry the last mark
        // for valuation only, and wait for a complete close to make a new plan.
        let complete = closes.len() == p.members.len();
        marks.extend(closes);
        account.cash += account.ledger.settle(date, true);
        passive.cash += passive.ledger.settle(date, true);
        let point = account.point(date, &marks);
        ensure!(point.value.is_finite() && point.value > 0., "组合估值无效");
        let weights_at = |base: f64| -> BTreeMap<_, _> {
            account
                .shares
                .iter()
                .map(|(code, &qty)| {
                    (
                        code.clone(),
                        marks[code.as_str()] * qty as f64 * 100. / base,
                    )
                })
                .collect()
        };
        let today = weights_at(p.weight_base(point.value));
        if !complete {
            missing.push(date);
        } else if plans
            .last()
            .is_some_and(|plan| plan.status != Status::Pending)
            && today
                .iter()
                .any(|(code, &w)| crossed(w, &p.allocations[code]))
        {
            plans.push(account.plan(p, PlanKind::Rebalance, date, point.value, &today));
        }
        hold.push(passive.point(date, &marks));
        // Reports and contribution accounting always use actual portfolio weights.
        weights.push(if p.fixed_capital {
            weights_at(point.value)
        } else {
            today
        });
        equity.push(point);
    }
    let mut notes = Vec::new();
    if monitor && plans.is_empty() {
        // The latest confirmed session may predate the new round. It can date
        // a cash snapshot, but cannot supply an opening price or an order.
        if let Some(last) = index.last().filter(|_| equity.is_empty()) {
            let cash = account.point(&last.date, &marks);
            hold.push(cash.clone());
            equity.push(cash);
            weights.push(zero_weights());
        }
        notes.push("本轮尚未建仓，等待启动后所有成分共同可交易的开盘".into());
    }
    ensure!(!equity.is_empty(), "所选区间没有可用交易日");
    ensure!(
        monitor || !plans.is_empty(),
        "所选区间没有所有成分共同可交易的开盘，无法首建"
    );
    if let Some(first) = missing.first() {
        notes.push(format!("{} 个交易日成分停牌或行情不完整（首日 {first}），持仓沿用最近有效价格估值，当日不生成调仓计划", missing.len()));
    }
    Ok(Replay {
        actions: distributions,
        kind: if monitor { "monitor" } else { "research" }.into(),
        asof: equity.last().unwrap().date.clone(),
        checked: now().to_rfc3339(),
        basis: None,
        balance: Some(BalanceResult {
            shares: account.shares,
            plans,
            weights,
            hold,
            dividends,
        }),
        bars,
        equity,
        trades: vec![],
        events: vec![],
        skipped: vec![],
        notes,
        sources: BTreeMap::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CODES: [&str; 5] = ["600001", "600002", "600003", "600004", "600005"];

    fn draft(capital: f64, targets: &[f64]) -> BalanceDraft {
        let mut p = BalanceDraft {
            name: "动态平衡".into(),
            capital,
            years: 1,
            mode: Mode::Full,
            fixed_capital: false,
            members: vec![],
            allocations: BTreeMap::new(),
        };
        for (code, &target) in CODES.into_iter().zip(targets) {
            p.members.push(DraftMember {
                code: code.into(),
                name: code.into(),
            });
            p.allocations.insert(
                code.into(),
                Allocation {
                    target,
                    threshold: 5.,
                },
            );
        }
        p
    }

    fn date(day: usize) -> String {
        format!("2026-01-{:02}", day + 5)
    }

    // A negative open means the provider returned no row; zero means a suspension.
    fn run<const N: usize>(
        p: &BalanceDraft,
        days: &[[(f64, f64); N]],
        first: usize,
    ) -> Result<Replay> {
        let mut bars = History::new();
        let mut index = vec![];
        for (i, row) in days.iter().enumerate() {
            let candle = |open: f64, close: f64, volume| Bar {
                date: date(i),
                open,
                close,
                high: open.max(close),
                low: open.min(close),
                volume,
            };
            index.push(candle(10., 10., 1000.));
            for (code, &(open, close)) in CODES.into_iter().zip(row) {
                if open >= 0. {
                    let bar = if open == 0. {
                        candle(close, close, 0.)
                    } else {
                        candle(open, close, 1000.)
                    };
                    bars.entry(code.into()).or_default().push(bar);
                }
            }
        }
        let r = replay(p, bars, &index, &date(first), false, Distributions::new())?;
        check_ledger(&r, p.capital);
        Ok(r)
    }

    fn near(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-7, "{a} != {b}");
    }

    #[test]
    fn ex_date_credits_prior_holders_before_the_open_even_when_suspended() -> Result<()> {
        let p = draft(20_020., &[50., 50.]);
        let bars = run(
            &p,
            &[
                [(10., 10.), (10., 10.)],
                [(0., 10.), (10., 10.)],
                [(6., 6.), (10., 10.)],
            ],
            0,
        )?
        .bars;
        let index = bars[CODES[1]].clone();
        let actions = Distributions::from([
            (CODES[1].into(), BTreeMap::new()),
            (
                CODES[0].into(),
                [0, 1]
                    .into_iter()
                    .map(|i| {
                        (
                            date(i),
                            crate::market::Distribution {
                                cash: 1.,
                                bonus: 0.5,
                                record_date: Some(date(0)),
                                pay_date: Some(date(2)),
                            },
                        )
                    })
                    .collect(),
            ),
        ]);
        let r = replay(&p, bars, &index, &date(0), false, actions)?;
        let b = r.balance.unwrap();
        near(b.dividends[CODES[0]], 1000.);
        near(r.equity[0].cash, 8.);
        near(r.equity[1].cash, 8.);
        near(r.equity[1].receivable, 1000.);
        near(b.hold[1].receivable, 1000.);
        near(r.equity[2].cash, 1008.);
        near(r.equity[2].receivable, 0.);
        near(b.hold[2].dividends_paid, 1000.);
        near(b.weights[2][CODES[0]], 9000. * 100. / 20008.);
        for day in r.equity.iter().chain(&b.hold) {
            near(day.value, p.capital - 12.);
        }
        Ok(())
    }

    // Independently reconstruct cash and holdings from the final fill ledger,
    // including the passive account which must never use a rebalance fill.
    fn check_ledger(r: &Replay, capital: f64) {
        let b = r.balance.as_ref().unwrap();
        assert_eq!(b.weights.len(), r.equity.len());
        assert_eq!(b.hold.len(), r.equity.len());
        for (hold, points) in [(false, &r.equity), (true, &b.hold)] {
            let mut cash = capital;
            let mut shares = BTreeMap::<&str, u64>::new();
            for (i, point) in points.iter().enumerate() {
                assert_eq!(point.date, r.equity[i].date);
                for plan in &b.plans {
                    if hold && plan.kind != PlanKind::Initial {
                        continue;
                    }
                    for o in &plan.orders {
                        if o.day.as_ref() != Some(&point.date) {
                            continue;
                        }
                        assert_eq!(o.qty % 100, 0);
                        let qty = shares.entry(&o.code).or_default();
                        assert_eq!(*qty, o.shares_before);
                        let cost = o.price.unwrap() * o.qty as f64;
                        if o.amount < 0. {
                            *qty -= o.qty;
                            cash += cost;
                        } else {
                            *qty += o.qty;
                            cash -= cost;
                        }
                        assert_eq!(*qty, o.shares_after);
                    }
                }
                assert!(point.cash >= 0.);
                near(point.cash, cash);
                let mut value = cash;
                let mut held = vec![];
                for (code, bars) in &r.bars {
                    let qty = shares.get(code.as_str()).copied().unwrap_or(0);
                    let price = bars
                        .iter()
                        .rev()
                        .find(|bar| bar.date <= point.date && bar.volume > 0.)
                        .map_or(0., |bar| bar.close);
                    let worth = price * qty as f64;
                    if qty > 0 {
                        held.push(code.clone());
                    }
                    value += worth;
                    if !hold {
                        near(b.weights[i][code], worth * 100. / point.value);
                    }
                }
                assert_eq!(held, point.held);
                near(point.value, value);
            }
        }
    }

    #[test]
    fn strict_percentages_and_code_based_allocations() {
        let mut p = draft(100_000., &[33.33, 66.67]);
        p.members.reverse();
        p.validate().unwrap();
        let mut raw = serde_json::to_value(&p).unwrap();
        assert_eq!(raw["mode"], "full");
        raw["cap"] = json!(1000);
        assert!(serde_json::from_value::<BalanceDraft>(raw).is_err());
        let mut raw = serde_json::to_value(&p).unwrap();
        raw["allocations"][CODES[0]]["cap"] = json!(1000);
        assert!(serde_json::from_value::<BalanceDraft>(raw).is_err());
        for bad in [0., -0.1, 100.01, 6.001, f64::NAN, f64::INFINITY] {
            let mut bad_draft = p.clone();
            bad_draft.allocations.get_mut(CODES[0]).unwrap().threshold = bad;
            assert_eq!(bad_draft.validate().is_ok(), bad == 0.);
            let mut bad_draft = p.clone();
            bad_draft.allocations.get_mut(CODES[0]).unwrap().target = bad;
            assert!(bad_draft.validate().is_err());
        }
        assert!(draft(500., &[33.34, 66.67]).validate().is_err());
        assert!(draft(500., &[50.]).validate().is_err());
        assert!(draft(0., &[50., 50.]).validate().is_err());
        let r = run(&p, &[[(1., 1.); 2]], 0).unwrap();
        let first = &r.balance.unwrap().plans[0].orders[0];
        assert_eq!(first.code, CODES[1]);
        assert_eq!(first.target, 66.67);
        p.members[0].code = "600099".into();
        assert!(p.validate().is_err());
        p.members[0].code = CODES[0].into();
        assert!(p.validate().is_err());
    }

    #[test]
    fn fixed_capital_freezes_targets_but_not_actual_equity_or_weights() {
        let mut p = draft(200_000., &[25., 25.]);
        let days = [[(10., 18.), (10., 10.)], [(20., 20.), (10., 10.)]];
        let variable = run(&p, &days, 0).unwrap().balance.unwrap();
        let order = &variable.plans[1].orders[0];
        near(order.before, 37.5);
        near(order.amount, -30_000.);
        near(variable.plans[1].orders[1].amount, 10_000.);
        p.fixed_capital = true;
        let r = run(&p, &days, 0).unwrap();
        let b = r.balance.unwrap();
        near(b.plans[1].value, 240_000.);
        near(b.weights[0][CODES[0]], 37.5);
        near(b.plans[1].orders[0].before, 45.);
        near(b.plans[1].orders[0].amount, -40_000.);
        near(b.plans[1].orders[1].amount, 0.);
        near(r.equity[1].cash, 140_000.);
        p.mode = Mode::Half;
        let half = run(&p, &days, 0).unwrap().balance.unwrap();
        near(half.plans[1].orders[0].amount, -20_000.);
    }

    #[test]
    fn fixed_capital_changes_triggers_without_borrowing() {
        let mut p = draft(100_000., &[50., 50.]);
        let days = [[(10., 8.); 2], [(8., 8.); 2]];
        assert_eq!(run(&p, &days, 0).unwrap().balance.unwrap().plans.len(), 1);
        p.fixed_capital = true;
        let r = run(&p, &days, 0).unwrap();
        let b = r.balance.unwrap();
        assert!(b.plans[1]
            .orders
            .iter()
            .all(|o| o.triggered && o.qty == 0 && o.status == Status::Skipped));
        near(r.equity[1].cash, 0.);
        near(r.equity[1].value, 80_000.);
    }

    #[test]
    fn five_assets_full_and_half_freeze_amounts_before_a_gap() {
        let mut p = draft(120_000., &[30., 25., 20., 15., 10.]);
        let days = [
            [(30., 28.), (25., 24.), (20., 19.), (15., 14.), (10., 15.)],
            [(6., 12.), (6., 6.), (6., 6.), (6., 6.), (12., 12.)],
        ];
        let pending = run(&p, &days[..1], 0).unwrap().balance.unwrap();
        assert_eq!(pending.plans.len(), 2);
        let initial = &pending.plans[0];
        assert_eq!(initial.kind, PlanKind::Initial);
        assert!(initial.orders.iter().all(|o| o.qty == 1200 && !o.triggered));
        let plan = &pending.plans[1];
        assert_eq!(plan.kind, PlanKind::Rebalance);
        assert_eq!(plan.date, date(0));
        assert_eq!(plan.value, 120_000.);
        assert_eq!(plan.status, Status::Pending);
        assert!(plan
            .orders
            .iter()
            .all(|o| o.day.is_none() && o.price.is_none() && o.qty == 0));
        assert_eq!(
            plan.orders.iter().map(|o| o.before).collect::<Vec<_>>(),
            [28., 24., 19., 14., 15.]
        );
        assert_eq!(
            plan.orders.iter().map(|o| o.amount).collect::<Vec<_>>(),
            [2400., 1200., 1200., 1200., -6000.]
        );
        assert_eq!(plan.orders.iter().filter(|o| o.triggered).count(), 1);
        assert!(plan.orders[4].triggered);
        let r = run(&p, &days, 0).unwrap();
        let b = r.balance.unwrap();
        let done = &b.plans[1];
        assert_eq!(done.status, Status::Filled);
        assert_eq!(done.cash_before, 0.);
        assert_eq!(done.cash_after, 0.);
        assert_eq!(
            done.orders.iter().map(|o| o.qty).collect::<Vec<_>>(),
            [400, 200, 200, 200, 500]
        );
        for (executed, frozen) in done.orders.iter().zip(&plan.orders) {
            assert_eq!(executed.amount, frozen.amount);
            assert_eq!(executed.before, frozen.before);
            assert_eq!(executed.after, frozen.after);
            assert_eq!(executed.day.as_ref(), Some(&date(1)));
        }
        assert_eq!(r.equity[1].value, 52_800.);
        assert_eq!(b.hold[1].value, 50_400.);
        p.mode = Mode::Half;
        let b = run(&p, &days, 0).unwrap().balance.unwrap();
        assert_eq!(b.plans[0].orders[4].after, 10.);
        assert_eq!(b.plans[1].orders[4].after, 12.5);
        assert_eq!(b.plans[1].orders[4].amount, -3000.);
        assert_eq!(b.plans[1].orders[0].amount, 1200.);
    }

    #[test]
    fn zero_threshold_buys_once_and_never_follows_a_rebalance() {
        let mut p = draft(100_000., &[40., 40.]);
        p.allocations.get_mut(CODES[0]).unwrap().threshold = 0.;
        let days = [
            [(10., 12.5), (10., 10.)],
            [(12.5, 20.), (10., 10.)],
            [(20., 20.), (10., 10.)],
        ];
        for mode in [Mode::Full, Mode::Half] {
            p.mode = mode;
            let r = run(&p, &days, 0).unwrap();
            let plans = &r.balance.as_ref().unwrap().plans;
            assert_eq!(plans[0].orders[0].qty, 4000);
            // First close: only the frozen member drifted by over 5 points.
            assert_eq!(plans[1].date, date(1));
            let held = &plans[1].orders[0];
            assert!(!held.triggered);
            assert_eq!(held.status, Status::Unchanged);
            near(held.after, held.before);
            assert_eq!((held.amount, held.qty, held.shares_after), (0., 0, 4000));
            let active = &plans[1].orders[1];
            assert!(active.triggered && active.qty > 0);
            assert_eq!(plans[1].status, Status::Filled);
        }
        p.allocations.get_mut(CODES[1]).unwrap().threshold = 0.;
        let r = run(&p, &days, 0).unwrap();
        let b = r.balance.unwrap();
        assert_eq!(b.plans.len(), 1);
        assert_eq!(
            serde_json::to_value(b.hold).unwrap(),
            serde_json::to_value(r.equity).unwrap()
        );
    }
    #[test]
    fn inclusive_boundaries_and_simultaneous_triggers() {
        let mut p = draft(100_000., &[10., 90.]);
        for (w, count) in [(14.99, 1), (15., 2), (5., 2), (5.01, 1)] {
            let b = run(&p, &[[(10., w), (90., 100. - w)]], 0)
                .unwrap()
                .balance
                .unwrap();
            assert_eq!(b.plans.len(), count);
            if count == 2 {
                assert!(b.plans[1].orders.iter().all(|o| o.triggered));
            }
        }
        p.allocations.get_mut(CODES[1]).unwrap().threshold = 6.;
        let b = run(&p, &[[(10., 15.), (90., 85.)]], 0)
            .unwrap()
            .balance
            .unwrap();
        assert!(b.plans[1].orders[0].triggered);
        assert!(!b.plans[1].orders[1].triggered);
    }

    #[test]
    fn first_joint_open_reserves_cash_and_rounds_down_without_warmup_trades() {
        let p = draft(10_000., &[40., 25.]);
        let days = [
            [(5., 100.), (10., 1.)],
            [(0., 100.), (10., 10.)],
            [(10., 10.), (-1., 0.)],
            [(10., 10.), (10., 10.)],
        ];
        assert!(run(&p, &days[..3], 1).is_err());
        let r = run(&p, &days, 1).unwrap();
        let b = r.balance.unwrap();
        assert_eq!(r.equity[0].date, date(1));
        assert_eq!(r.equity[0].cash, 10_000.);
        assert_eq!(b.hold[1].cash, 10_000.);
        assert_eq!(b.plans[0].date, date(3));
        assert_eq!(b.plans[0].cash_after, 4_000.);
        assert_eq!(b.weights[2][CODES[0]], 40.);
        assert_eq!(b.weights[2][CODES[1]], 20.);
        assert_eq!(b.hold[2].cash, 4_000.);
        let small = draft(1_000., &[50., 50.]);
        let skipped = run(&small, &[[(6., 6.); 2]], 0).unwrap().balance.unwrap();
        assert_eq!(skipped.plans[0].status, Status::Skipped);
        assert_eq!(skipped.plans[0].cash_after, 1_000.);
    }

    #[test]
    fn insufficient_proceeds_are_prorated_and_sales_cannot_exceed_shares() {
        let p = draft(100_000., &[40., 30., 20., 10.]);
        let days = [
            [(10., 7.), (10., 8.), (10., 10.), (10., 28.)],
            [(11., 11.), (11., 11.), (10., 10.), (9., 9.)],
        ];
        let b = run(&p, &days, 0).unwrap().balance.unwrap();
        let plan = &b.plans[1];
        assert_eq!(plan.status, Status::Partial);
        assert_eq!(plan.orders[3].amount, -18_000.);
        assert_eq!(plan.orders[3].qty, 1000);
        assert_eq!(plan.orders[3].shares_after, 0);
        // 9,000 actual proceeds split 6,000/3,000 before rounding at 11.
        assert_eq!(plan.orders[0].qty, 500);
        assert_eq!(plan.orders[1].qty, 200);
        assert_eq!(plan.orders[2].status, Status::Unchanged);
        for i in [0, 1, 3] {
            assert_eq!(plan.orders[i].status, Status::Partial);
        }
        assert_eq!(plan.cash_after, 1300.);
    }

    #[test]
    fn incomplete_closes_do_not_trigger_and_suspended_sales_do_not_fund_buys() {
        let p = draft(100_000., &[50., 50.]);
        let days = [
            [(10., 10.), (10., 10.)],
            [(10., 15.), (-1., 0.)],
            [(15., 15.), (10., 10.)],
            [(0., 99.), (10., 10.)],
            [(5., 5.), (10., 10.)],
        ];
        let r = run(&p, &days[..4], 0).unwrap();
        let b = r.balance.unwrap();
        assert_eq!(r.equity[1].value, 125_000.);
        assert_eq!(r.equity[3].value, 125_000.);
        assert_eq!(b.plans.len(), 2);
        assert_eq!(b.plans[1].date, date(2));
        assert_eq!(b.plans[1].status, Status::Pending);
        assert_eq!(b.plans[1].orders[0].status, Status::Pending);
        assert_eq!(b.plans[1].orders[1].status, Status::Skipped);
        assert_eq!(b.plans[1].cash_after, 0.);
        assert!(r.notes[0].contains("2 个交易日"));
        let b = run(&p, &days, 0).unwrap().balance.unwrap();
        assert_eq!(b.plans[1].status, Status::Partial);
        assert_eq!(b.plans[1].orders[0].day, Some(date(4)));
        assert_eq!(b.plans[1].orders[0].qty, 2500);
        assert_eq!(b.plans[1].orders[1].qty, 0);
        assert_eq!(b.plans[1].cash_after, 12_500.);
    }

    #[test]
    fn suspended_buy_uses_its_own_next_open_and_never_repeats_a_sale() {
        let p = draft(100_000., &[50., 50.]);
        let days = [
            [(10., 15.), (10., 5.)],
            [(10., 10.), (-1., 0.)],
            [(10., 10.), (0., 5.)],
            [(10., 10.), (12., 12.)],
        ];
        let r = run(&p, &days, 0).unwrap();
        let b = r.balance.unwrap();
        assert_eq!(r.equity[1].cash, 25_000.);
        assert_eq!(r.equity[2].cash, 25_000.);
        assert_eq!(b.plans[1].orders[0].day, Some(date(1)));
        assert_eq!(b.plans[1].orders[1].day, Some(date(3)));
        assert_eq!(b.plans[1].orders[1].qty, 2000);
        assert_eq!(b.plans[1].cash_after, 1000.);
        assert!(b
            .plans
            .iter()
            .all(|plan| plan.date == date(0) || plan.date == date(3)));
    }

    #[test]
    fn member_only_dates_cannot_fill_orders_or_extend_the_valuation_window() {
        let p = draft(100_000., &[50., 50.]);
        let days = [
            [(10., 15.), (10., 5.)],
            [(1., 1.), (1., 1.)],
            [(10., 10.), (10., 10.)],
            [(20., 50.), (20., 1.)],
        ];
        let bars = run(&p, &days, 0).unwrap().bars;
        let series = &bars[CODES[0]];
        let calendar = [series[0].clone(), series[2].clone()];
        let r = replay(&p, bars, &calendar, &date(0), false, Distributions::new()).unwrap();
        check_ledger(&r, p.capital);
        assert_eq!(r.asof, date(2));
        assert_eq!(r.equity.len(), 2);
        let b = r.balance.unwrap();
        for order in &b.plans[1].orders {
            assert_eq!(order.day, Some(date(2)));
            assert_eq!(order.qty, 2500);
        }
    }

    #[test]
    fn monitor_keeps_cash_until_a_joint_open_and_matches_research_thereafter() {
        let p = draft(120_000., &[30., 25., 20., 15., 10.]);
        let days = [
            [(0., 30.), (25., 24.), (20., 19.), (15., 14.), (10., 15.)],
            [(30., 28.), (25., 24.), (20., 19.), (15., 14.), (10., 15.)],
            [(6., 12.), (6., 6.), (6., 6.), (6., 6.), (12., 12.)],
        ];
        let research = run(&p, &days, 0).unwrap();
        let index = &research.bars[CODES[1]];
        for start in [date(0), date(1)] {
            let waiting = replay(
                &p,
                research.bars.clone(),
                &index[..1],
                &start,
                true,
                Distributions::new(),
            )
            .unwrap();
            check_ledger(&waiting, p.capital);
            assert_eq!(waiting.kind, "monitor");
            assert_eq!(waiting.asof, date(0));
            assert_eq!(waiting.equity[0].cash, p.capital);
            assert!(waiting.balance.unwrap().plans.is_empty());
        }
        let live = replay(
            &p,
            research.bars.clone(),
            index,
            &date(0),
            true,
            Distributions::new(),
        )
        .unwrap();
        check_ledger(&live, p.capital);
        assert_eq!(
            serde_json::to_value(live.balance).unwrap(),
            serde_json::to_value(research.balance).unwrap()
        );
        assert_eq!(
            serde_json::to_value(live.equity).unwrap(),
            serde_json::to_value(research.equity).unwrap()
        );
    }
}
