use crate::{
    balance::{Plan, PlanKind, Status},
    mail,
    model::{Event, Portfolio},
};
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Debug)]
pub struct StrategySignal {
    pub key: String,
    pub portfolio_id: i64,
    pub portfolio_name: String,
    pub names: BTreeMap<String, String>,
    pub round: String,
    pub day: String,
    pub kind: String,
    pub read: bool,
    pub status: String,
    pub event: Option<Event>,
    pub plan: Option<Plan>,
    pub fills: Vec<Event>,
    pub reason: String,
}

impl StrategySignal {
    fn new(p: &Portfolio, round: &str, day: &str, kind: &str, code: &str) -> Self {
        Self {
            key: format!("{}|{round}|{day}|{kind}|{code}", p.id),
            portfolio_id: p.id,
            portfolio_name: p.name.clone(),
            names: p
                .members
                .iter()
                .filter(|m| code.is_empty() || m.code == code)
                .map(|m| (m.code.clone(), m.name.clone()))
                .collect(),
            round: round.into(),
            day: day.into(),
            kind: kind.into(),
            read: false,
            status: "pending".into(),
            event: None,
            plan: None,
            fills: vec![],
            reason: String::new(),
        }
    }

    fn from_plan(p: &Portfolio, round: &str, plan: &Plan) -> Self {
        let kind = match plan.kind {
            PlanKind::Initial => "initial",
            PlanKind::Rebalance => "rebalance",
        };
        let mut signal = Self::new(p, round, &plan.date, kind, "");
        signal.status = match plan.status {
            Status::Pending => "pending",
            Status::Filled => "filled",
            Status::Partial => "partial",
            Status::Skipped | Status::Unchanged => "skipped",
        }
        .into();
        let mut reasons = vec![];
        for o in &plan.orders {
            if let (Some(day), Some(price)) = (&o.day, o.price) {
                if o.qty > 0 {
                    signal.fills.push(Event {
                        code: o.code.clone(),
                        day: day.clone(),
                        kind: if o.amount < 0. {
                            "模拟卖出"
                        } else {
                            "模拟买入"
                        }
                        .into(),
                        price,
                        qty: o.qty,
                        why: o.reason.clone(),
                    });
                }
            }
            if matches!(
                o.status,
                Status::Skipped | Status::Partial | Status::Pending
            ) {
                reasons.push(format!("{} {}", o.code, o.reason));
            }
        }
        signal
            .fills
            .sort_by(|a, b| (&a.day, a.kind == "模拟买入").cmp(&(&b.day, b.kind == "模拟买入")));
        signal.reason = if plan.kind == PlanKind::Initial {
            "按目标权重首次建仓".to_owned()
        } else {
            plan.orders
                .iter()
                .filter(|o| o.triggered)
                .map(|o| {
                    format!(
                        "{} 当前 {:.2}%，目标 {:.2}%，达到 {:.2} 个百分点的偏离阈值",
                        o.code, o.before, o.target, o.threshold
                    )
                })
                .collect::<Vec<_>>()
                .join("；")
        };
        if matches!(
            p.strategy,
            crate::model::Strategy::Balance {
                fixed_capital: true,
                ..
            }
        ) {
            signal.reason = format!(
                "按固定初始本金 {:.2} 元计算仓位，{}",
                p.capital, signal.reason
            );
        }
        if plan.status == Status::Pending && signal.fills.is_empty() {
            signal.reason.push_str("，等待下一次可成交的开盘");
        } else if !reasons.is_empty() {
            signal.reason.push_str(&format!("；{}", reasons.join("；")));
        }
        signal.plan = Some(plan.clone());
        signal
    }
}

pub fn build(
    p: &Portfolio,
    round: &str,
    events: &[Event],
    skipped: &[Event],
    plans: &[Plan],
) -> Vec<StrategySignal> {
    if !plans.is_empty() {
        return plans
            .iter()
            .map(|plan| StrategySignal::from_plan(p, round, plan))
            .collect();
    }
    // A symbol has at most one outstanding order per side. An opening fill
    // settles an earlier close before any new signals on the same session.
    let mut ordered = events.iter().collect::<Vec<_>>();
    ordered.sort_by_key(|e| (&e.day, e.kind.ends_with("点成立")));
    let skipped_buys: BTreeMap<_, _> = skipped
        .iter()
        .filter(|e| e.kind == "资金不足")
        .map(|e| ((&e.code, &e.why), &e.day))
        .collect();
    let mut pending = BTreeMap::new();
    let mut result = Vec::<StrategySignal>::new();
    for e in ordered {
        let kind = match e.kind.as_str() {
            "买点成立" | "模拟买入" => "buy",
            "卖点成立" | "模拟卖出" => "sell",
            _ => continue,
        };
        let key = (&e.code, kind);
        if e.kind.ends_with("点成立") {
            let mut signal = StrategySignal::new(p, round, &e.day, kind, &e.code);
            signal.event = Some(e.clone());
            signal.reason = match e.why.as_str() {
                "HARD_STOP" => "触发 5% 硬止损",
                "ANCHOR" => "阴线收盘跌破卖出锚点",
                "GIVEBACK" => "盈利回吐",
                other => other,
            }
            .into();
            if let Some(day) = skipped_buys
                .get(&(&e.code, &e.day))
                .filter(|_| kind == "buy")
            {
                signal.status = "skipped".into();
                signal.reason = format!("{day} 开盘可用资金不足一手");
            } else {
                pending.insert(key, result.len());
            }
            result.push(signal);
        } else if let Some(i) = pending.remove(&key) {
            result[i].status = "filled".into();
            result[i].fills.push(e.clone());
        }
    }
    result
}

// Only an outstanding signal may acquire new execution information. Reading
// never changes its lifecycle, and replaying a final signal never reopens it.
pub fn persist(
    tx: &Transaction<'_>,
    p: &Portfolio,
    signals: Vec<StrategySignal>,
    notify_day: Option<&str>,
) -> Result<Vec<StrategySignal>> {
    let mut insert = tx.prepare(
        "INSERT INTO strategy_signals(key,portfolio,round,day,body) VALUES(?,?,?,?,?)
         ON CONFLICT(key) DO NOTHING",
    )?;
    let mut settle = tx.prepare(
        "UPDATE strategy_signals SET body=? WHERE key=? AND json_extract(body,'$.status')='pending'",
    )?;
    let mut fresh = vec![];
    for s in signals {
        let body = serde_json::to_string(&s)?;
        if insert.execute(params![s.key, s.portfolio_id, s.round, s.day, body])? == 0 {
            settle.execute(params![body, s.key])?;
        } else if notify_day == Some(s.day.as_str()) {
            mail::enqueue(tx, p, &s)?;
            fresh.push(s);
        }
    }
    Ok(fresh)
}

pub fn cancel(c: &Connection, id: i64, round: &str) -> Result<()> {
    c.execute(
        "UPDATE strategy_signals SET body=json_set(body,'$.status','cancelled','$.reason','本轮已停止，未成交部分已取消')
         WHERE portfolio=? AND round=? AND json_extract(body,'$.status')='pending'",
        params![id,round],
    )?;
    Ok(())
}

pub fn list(
    c: &Connection,
    id: Option<i64>,
    round: Option<&str>,
    key: Option<&str>,
    sessions: Option<&str>,
) -> Result<Vec<StrategySignal>> {
    ensure!(round.is_none() || id.is_some(), "查询轮次信号请指定组合");
    // Keep direct predicates so the tray can look up a single key and overview
    // can seek just the selected sessions in the round index.
    let mut sql = String::from("SELECT body,read FROM strategy_signals WHERE 1");
    let mut args: Vec<&dyn rusqlite::ToSql> = vec![];
    if id.is_some() {
        sql.push_str(" AND portfolio=?");
        args.push(&id);
    }
    if round.is_some() {
        sql.push_str(" AND round=?");
        args.push(&round);
    }
    if key.is_some() {
        sql.push_str(" AND key=?");
        args.push(&key);
    }
    if sessions.is_some() {
        sql.push_str(" AND day IN (SELECT value FROM json_each(?))");
        args.push(&sessions);
    }
    sql.push_str(" ORDER BY day DESC,round DESC,key");
    let mut q = c.prepare(&sql)?;
    let mut rows = q.query(args.as_slice())?;
    let mut signals = vec![];
    while let Some(row) = rows.next()? {
        let mut signal: StrategySignal = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
        signal.read = row.get(1)?;
        signals.push(signal);
    }
    Ok(signals)
}

pub fn set_read(c: &Connection, key: &str, read: bool) -> Result<()> {
    ensure!(
        c.execute(
            "UPDATE strategy_signals SET read=? WHERE key=?",
            params![read, key]
        )? == 1,
        "信号不存在或已删除"
    );
    Ok(())
}

pub fn mark_read(c: &Connection, keys: &[String]) -> Result<()> {
    c.execute(
        "UPDATE strategy_signals SET read=1 WHERE key IN (SELECT value FROM json_each(?))",
        [serde_json::to_string(keys)?],
    )?;
    Ok(())
}
