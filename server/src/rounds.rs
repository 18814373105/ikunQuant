use crate::{model::*, signals, store};
use anyhow::{ensure, Result};
use rusqlite::{params, Connection, Transaction};
use serde::Serialize;

#[derive(Serialize)]
pub struct Round {
    pub portfolio: Portfolio,
    pub round: String,
    pub ended: Option<String>,
    pub asof: Option<String>,
    pub error: Option<String>,
    pub snapshot_missing: bool,
}

pub fn migrate_v6(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch(
        "CREATE TABLE monitor_rounds (
            portfolio INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
            round TEXT NOT NULL, ended TEXT, asof TEXT,
            snapshot TEXT NOT NULL, snapshot_missing INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(portfolio,round)
         );
         CREATE TABLE strategy_signals (
            key TEXT PRIMARY KEY, portfolio INTEGER NOT NULL, round TEXT NOT NULL,
            day TEXT NOT NULL, body TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(portfolio,round) REFERENCES monitor_rounds(portfolio,round) ON DELETE CASCADE
         );
         CREATE INDEX signal_round ON strategy_signals(portfolio,round,day);
         CREATE INDEX signal_day ON strategy_signals(day DESC,round DESC,key);
         ALTER TABLE mail_outbox ADD COLUMN signal_key TEXT;
         UPDATE mail_outbox SET signal_key=portfolio||'|'||round||'|'||day||'|'||
            CASE kind WHEN '买点成立' THEN 'buy' WHEN '卖点成立' THEN 'sell' END||'|'||code;
         CREATE UNIQUE INDEX mail_signal_key ON mail_outbox(signal_key);"
    )?;

    // Before v6 only the most recent successful replay for a round contained
    // its config. A failed activation may have left just a check and no report.
    let mut known = tx.prepare(
        "SELECT round FROM runs WHERE portfolio=?1 AND kind='monitor'
         UNION SELECT round FROM checks WHERE portfolio=?1
         UNION SELECT round FROM journal WHERE portfolio=?1
         UNION SELECT round FROM mail_outbox WHERE portfolio=?1
         UNION SELECT json_extract(body,'$.started') FROM portfolios WHERE id=?1",
    )?;
    for mut p in store::list(tx)? {
        let ids = known
            .query_map([p.id], |row| row.get::<_, Option<String>>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut stopped = false;
        for round in ids.into_iter().flatten().filter(|s| !s.is_empty()) {
            let report = store::latest_monitor(tx, p.id, &round)?;
            let active = p.started.as_deref() == Some(&round);
            let mut snapshot = report.as_ref().map_or(&p, |r| &r.portfolio).clone();
            snapshot.started = Some(round.clone());
            snapshot.ended = None;
            let asof = report.as_ref().map(|r| &r.replay.asof);
            tx.execute(
                "INSERT INTO monitor_rounds(portfolio,round,ended,asof,snapshot,snapshot_missing)
                 VALUES(?,?,?,?,?,?)",
                params![
                    p.id,
                    round,
                    (!active).then_some("unknown"),
                    asof,
                    serde_json::to_string(&snapshot)?,
                    !active && report.is_none()
                ],
            )?;
            let mut events = store::journal(tx, p.id, &round)?;
            let mut skipped = vec![];
            if let Some(r) = report {
                events.extend(r.replay.events);
                skipped = r.replay.skipped;
            }
            events.sort_by(|a, b| (&a.day, &a.code, &a.kind).cmp(&(&b.day, &b.code, &b.kind)));
            events.dedup_by(|a, b| (&a.day, &a.code, &a.kind) == (&b.day, &b.code, &b.kind));
            let mut rows = signals::build(&snapshot, &round, &events, &skipped, &[]);
            if active {
                let start = crate::service::round_start(&snapshot)?.to_string();
                for signal in rows.iter_mut().filter(|s| s.day < start) {
                    if signal.status == "pending" {
                        signal.status = "cancelled".into();
                        signal.reason = "信号早于本轮生效时间，不补成交".into();
                    } else if signal.status == "filled" {
                        eprintln!(
                            "组合 #{} 的轮次 {} 有旧版启动日成交，按新生效时间重算时持仓可能变化",
                            p.id, round
                        );
                    }
                }
            }
            signals::persist(tx, &snapshot, rows, None)?;
            if !active {
                signals::cancel(tx, p.id, &round)?;
                stopped = true;
            }
        }
        if stopped && p.started.is_none() {
            p.ended = Some("unknown".into());
            tx.execute(
                "UPDATE portfolios SET body=? WHERE id=?",
                params![serde_json::to_string(&p)?, p.id],
            )?;
        }
    }
    Ok(())
}

pub fn start(c: &Connection, p: &Portfolio, round: &str) -> Result<()> {
    c.execute(
        "INSERT INTO monitor_rounds(portfolio,round,snapshot) VALUES(?,?,?)",
        params![p.id, round, serde_json::to_string(p)?],
    )?;
    Ok(())
}

pub fn stop(c: &Connection, id: i64, round: &str, ended: &str) -> Result<()> {
    ensure!(
        c.execute(
            "UPDATE monitor_rounds SET ended=? WHERE portfolio=? AND round=? AND ended IS NULL",
            params![ended, id, round]
        )? == 1,
        "本轮已经结束或不存在"
    );
    signals::cancel(c, id, round)
}

pub fn list(c: &Connection, id: i64) -> Result<Vec<Round>> {
    let mut q = c.prepare(
        "SELECT snapshot,round,ended,asof,snapshot_missing,
             (SELECT nullif(body,'') FROM checks WHERE portfolio=r.portfolio AND round=r.round
              ORDER BY day DESC LIMIT 1)
         FROM monitor_rounds r WHERE portfolio=? ORDER BY round DESC",
    )?;
    let mut rows = q.query([id])?;
    let mut result = vec![];
    while let Some(row) = rows.next()? {
        result.push(Round {
            portfolio: serde_json::from_str(row.get_ref(0)?.as_str()?)?,
            round: row.get(1)?,
            ended: row.get(2)?,
            asof: row.get(3)?,
            snapshot_missing: row.get(4)?,
            error: row.get(5)?,
        });
    }
    Ok(result)
}

#[cfg(test)]
pub fn undo_v6_fixture(c: &Connection) -> Result<()> {
    c.execute_batch(
        "DROP TABLE experiment_periods; DROP INDEX experiment_config;
         ALTER TABLE experiment_index DROP COLUMN config;
         ALTER TABLE experiments DROP COLUMN merged_into;
         DROP TABLE stock_results; DROP TABLE stock_items; DROP TABLE stock_batches; DROP TABLE stock_pools;
        DROP TABLE strategy_signals; DROP TABLE monitor_rounds;
        DROP INDEX mail_signal_key; ALTER TABLE mail_outbox DROP COLUMN signal_key;",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn v5_rounds_recover_metadata_and_history_without_sending_reminders() -> Result<()> {
        let path = std::env::temp_dir().join(format!("rounds-v5-{}.db", std::process::id()));
        store::init(&path)?;
        let c = store::db(&path)?;
        undo_v6_fixture(&c)?;
        let mut active = store::get(&c, 1)?;
        let today = now().date_naive().to_string();
        let current = format!("{today}T16:30:00+08:00");
        active.started = Some(current.clone());
        c.execute(
            "UPDATE portfolios SET body=json_remove(?,'$.ended') WHERE id=1",
            [serde_json::to_string(&active)?],
        )?;
        let code = active.members[0].code.clone();
        let event =
            json!({"day":today,"kind":"买点成立","code":code,"price":12.0,"qty":0,"why":"测试"});
        c.execute(
            "INSERT INTO journal VALUES(1,?,?,?,'买点成立',?)",
            params![current, today, code, event.to_string()],
        )?;
        c.execute("INSERT INTO mail_outbox(portfolio,round,day,code,kind,subject,body,sent_at) VALUES(1,?,?,?,'买点成立','旧提醒','原文',123)",params![current,today,code])?;
        let old = "2025-06-12T10:00:00+08:00";
        let mut p = store::get(&c, 2)?;
        p.name = "历史组合".into();
        p.started = Some(old.into());
        let mut report = json!({
            "portfolio":p,"kind":"monitor","asof":"2025-06-16","checked":"2025-06-16T18:00:00+08:00",
            "bars":{},"equity":[],"trades":[],"sources":{},"notes":[],"skipped":[],
            "events":[
                {"day":"2025-06-12","code":"510300","kind":"买点成立","price":9.0,"qty":0,"why":"突破"},
                {"day":"2025-06-13","code":"510300","kind":"模拟买入","price":10.0,"qty":100,"why":"开盘买入"},
                {"day":"2025-06-16","code":"510300","kind":"卖点成立","price":8.0,"qty":100,"why":"HARD_STOP"}
            ]
        });
        report["portfolio"].as_object_mut().unwrap().remove("ended");
        let body = serde_json::to_string_pretty(&report)?;
        c.execute(
            "INSERT INTO runs(portfolio,kind,round,body) VALUES(2,'monitor',?,?)",
            params![old, body],
        )?;
        c.execute(
            "INSERT INTO checks VALUES(2,?,'2025-06-17','停止前的行情错误')",
            [old],
        )?;
        c.execute_batch(
            "INSERT INTO checks VALUES(2,'2025-04-01T11:00:00+08:00','2025-04-01','首次检查失败');
            PRAGMA user_version=5;",
        )?;
        drop(c);
        store::init(&path)?;
        store::init(&path)?;
        let c = store::db(&path)?;
        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))?,
            11
        );
        let old_rounds = list(&c, 2)?;
        assert_eq!(old_rounds.len(), 2);
        assert_eq!(old_rounds[0].round, old);
        assert_eq!(old_rounds[0].portfolio.name, "历史组合");
        assert_eq!(old_rounds[0].asof.as_deref(), Some("2025-06-16"));
        assert_eq!(old_rounds[0].ended.as_deref(), Some("unknown"));
        assert_eq!(old_rounds[0].error.as_deref(), Some("停止前的行情错误"));
        assert!(!old_rounds[0].snapshot_missing);
        assert!(old_rounds[1].snapshot_missing);
        assert_eq!(old_rounds[1].error.as_deref(), Some("首次检查失败"));
        assert_eq!(store::get(&c, 2)?.ended.as_deref(), Some("unknown"));
        assert_eq!(
            c.query_row("SELECT body FROM runs WHERE portfolio=2", [], |r| r
                .get::<_, String>(0))?,
            body
        );
        let history = signals::list(&c, Some(2), Some(old), None, None)?;
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].status, "cancelled");
        assert_eq!(history[1].status, "filled");
        assert_eq!(history[1].fills[0].qty, 100);
        let rows = signals::list(&c, Some(1), Some(&current), None, None)?;
        assert_eq!(rows[0].status, "cancelled");
        assert_eq!(rows[0].names[&code], active.members[0].name);
        let old_mail: (u32, String, u32) = c.query_row(
            "SELECT count(*),signal_key,sent_at FROM mail_outbox",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        assert_eq!(old_mail, (1, rows[0].key.clone(), 123));
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
    }
}
