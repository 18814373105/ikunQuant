use crate::{market::QuoteSet, model::*};
use anyhow::{ensure, Result};
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{path::Path, time::Duration};
pub fn db(path: &Path) -> Result<Connection> {
    let c = Connection::open(path)?;
    c.busy_timeout(Duration::from_secs(10))?;
    Ok(c)
}
pub fn init(path: &Path) -> Result<()> {
    let mut c = db(path)?;
    c.execute_batch("PRAGMA journal_mode=WAL;

 CREATE TABLE IF NOT EXISTS quotes(symbol TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,portfolio INTEGER NOT NULL,kind TEXT NOT NULL,round TEXT NOT NULL,body TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS run_lookup ON runs(portfolio,kind,round,id);
 CREATE TABLE IF NOT EXISTS journal(portfolio INTEGER,round TEXT,day TEXT,code TEXT,kind TEXT,body TEXT NOT NULL,PRIMARY KEY(portfolio,round,day,code,kind));
 CREATE TABLE IF NOT EXISTS mail_outbox(
 id INTEGER PRIMARY KEY AUTOINCREMENT,portfolio INTEGER NOT NULL,round TEXT NOT NULL,day TEXT NOT NULL,
 code TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,sent_at INTEGER,
 attempts INTEGER NOT NULL DEFAULT 0,next_try INTEGER NOT NULL DEFAULT 0,last_error TEXT,
 UNIQUE(portfolio,round,day,code,kind));
 CREATE INDEX IF NOT EXISTS mail_pending ON mail_outbox(next_try,id) WHERE sent_at IS NULL;
 CREATE TABLE IF NOT EXISTS checks(portfolio INTEGER,round TEXT,day TEXT,body TEXT,PRIMARY KEY(portfolio,round,day));")?;
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let first_install: bool = tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='portfolios' AND type='table')",
        [],
        |r| r.get(0),
    )?;
    if first_install {
        tx.execute_batch("CREATE TABLE portfolios(id INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT NOT NULL); PRAGMA user_version=1;")?;
        for p in serde_json::from_str::<Vec<Portfolio>>(include_str!("seeds.json"))? {
            tx.execute(
                "INSERT INTO portfolios VALUES(?,?)",
                params![p.id, serde_json::to_string(&p)?],
            )?;
        }
    } else if tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? == 0 {
        // Preserve existing IDs and make retired IDs unavailable to pending work.
        tx.execute_batch(
            "ALTER TABLE portfolios RENAME TO previous_portfolios;
            CREATE TABLE portfolios(id INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT NOT NULL);
            INSERT INTO portfolios SELECT id,body FROM previous_portfolios;
            DROP TABLE previous_portfolios;
            PRAGMA user_version=1;",
        )?;
    }
    tx.commit()?;
    Ok(())
}
pub fn list(c: &Connection) -> Result<Vec<Portfolio>> {
    let mut q = c.prepare("SELECT body FROM portfolios ORDER BY id")?;
    let data = q
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    data.into_iter()
        .map(|v| Ok(serde_json::from_str(&v)?))
        .collect()
}
pub fn get(c: &Connection, id: i64) -> Result<Portfolio> {
    Ok(serde_json::from_str(&c.query_row(
        "SELECT body FROM portfolios WHERE id=?",
        [id],
        |r| r.get::<_, String>(0),
    )?)?)
}
pub fn save(c: &mut Connection, mut p: Portfolio, track: bool) -> Result<Portfolio> {
    p.name = p.name.trim().to_owned();
    ensure!(
        !p.name.is_empty() && p.name.chars().count() <= 40,
        "组合名称需为 1–40 个字符"
    );
    ensure!(
        p.capital.is_finite() && p.cap.is_finite() && p.capital > 0. && p.cap > 0.,
        "资金须为正数"
    );
    ensure!(
        [1, 3, 5, 10].contains(&p.years) && [0, 2, 3, 5].contains(&p.giveback),
        "参数无效"
    );
    ensure!(!p.members.is_empty(), "请添加成分");
    let mut codes = std::collections::BTreeSet::new();
    for m in &p.members {
        ensure!(
            clean_code(&m.code) && !m.name.trim().is_empty() && codes.insert(&m.code),
            "无效或重复的成分"
        )
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let current = list(&tx)?;
    ensure!(
        !current.iter().any(|v| v.name == p.name && v.id != p.id),
        "组合名称已存在"
    );
    let old = current.iter().find(|v| v.id == p.id);
    ensure!(
        p.id == 0 || old.is_some_and(|v| v.revision == p.revision),
        "组合已更新，请刷新"
    );
    let stamp = now();
    for member in &mut p.members {
        member.joined = old
            .and_then(|v| v.members.iter().find(|m| m.code == member.code))
            .map(|m| m.joined.clone())
            .unwrap_or_else(|| stamp.date_naive().to_string());
    }
    if let Some(prev) = old {
        if prev.started.is_some() && track {
            ensure!(
                prev.capital == p.capital
                    && prev.cap == p.cap
                    && prev.filters == p.filters
                    && prev.giveback == p.giveback
                    && serde_json::to_string(&prev.members)? == serde_json::to_string(&p.members)?,
                "请先切换为研究中，再修改本轮资金、成分或策略"
            );
        }
    }
    p.started = if track {
        Some(
            old.and_then(|v| v.started.clone())
                .unwrap_or_else(|| stamp.to_rfc3339()),
        )
    } else {
        None
    };
    if p.id == 0 {
        tx.execute("INSERT INTO portfolios(body) VALUES('')", [])?;
        p.id = tx.last_insert_rowid();
    }
    p.revision = old.map_or(1, |v| v.revision + 1);
    tx.execute(
        "UPDATE portfolios SET body=?2 WHERE id=?1",
        params![p.id, serde_json::to_string(&p)?],
    )?;
    tx.commit()?;
    Ok(p)
}
pub fn delete_portfolio(c: &mut Connection, id: i64, revision: i64) -> Result<()> {
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let removed = tx.execute(
        "DELETE FROM portfolios WHERE id=? AND json_extract(body,'$.revision')=?",
        params![id, revision],
    )?;
    ensure!(removed == 1, "组合已变更或已删除，请重新选择");
    tx.execute("DELETE FROM runs WHERE portfolio=?", [id])?;
    tx.execute("DELETE FROM mail_outbox WHERE portfolio=?", [id])?;
    tx.execute("DELETE FROM journal WHERE portfolio=?", [id])?;
    tx.execute("DELETE FROM checks WHERE portfolio=?", [id])?;
    tx.commit()?;
    Ok(())
}
pub fn cache(c: &Connection, s: &str) -> Result<Option<QuoteSet>> {
    let body: Option<String> = c
        .query_row("SELECT body FROM quotes WHERE symbol=?", [s], |r| r.get(0))
        .optional()?;
    Ok(body.map(|v| serde_json::from_str(&v)).transpose()?)
}
pub fn cache_put(c: &Connection, q: &QuoteSet, previous: Option<&QuoteSet>) -> Result<()> {
    // Commit only if another refresh has not replaced our starting sequence.
    let tx = rusqlite::Transaction::new_unchecked(c, rusqlite::TransactionBehavior::Immediate)?;
    if cache(&tx, &q.symbol)?.as_ref() == previous {
        tx.execute(
            "INSERT OR REPLACE INTO quotes VALUES(?,?)",
            params![q.symbol, serde_json::to_string(q)?],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn latest(c: &Connection, id: i64, kind: &str, round: &str) -> Result<Option<Report>> {
    let body:Option<String>=c.query_row("SELECT body FROM runs WHERE portfolio=? AND kind=? AND round=? ORDER BY id DESC LIMIT 1",params![id,kind,round],|r|r.get(0)).optional()?;
    Ok(body.map(|v| serde_json::from_str(&v)).transpose()?)
}
pub fn commit(c: &mut Connection, r: &Report) -> Result<Vec<Event>> {
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let p = &r.portfolio;
    let current = get(&tx, p.id)?;
    ensure!(current.revision == p.revision, "计算期间设置已更改，请重试");
    let round = if r.kind == "monitor" {
        p.started.as_deref().unwrap_or("")
    } else {
        ""
    };
    let body = serde_json::to_string(r)?;
    let mut fresh = vec![];
    if r.kind == "monitor" {
        ensure!(
            current.started.as_deref() == Some(round) && !round.is_empty(),
            "本轮监控已经结束"
        );
        for e in &r.events {
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO journal VALUES(?,?,?,?,?,?)",
                params![
                    p.id,
                    round,
                    e.day,
                    e.code,
                    e.kind,
                    serde_json::to_string(e)?
                ],
            )?;
            if inserted > 0
                && e.day == now().date_naive().to_string()
                && e.day == r.asof
                && e.kind.ends_with("点成立")
            {
                crate::mail::enqueue(&tx, p, round, e)?;
                fresh.push(e.clone())
            }
        }
        // Keep only the latest holdings snapshot per monitoring round. The event ledger is append-only.
        tx.execute(
            "DELETE FROM runs WHERE portfolio=? AND kind='monitor' AND round=?",
            params![p.id, round],
        )?;
    }
    tx.execute(
        "INSERT INTO runs(portfolio,kind,round,body) VALUES(?,?,?,?)",
        params![p.id, r.kind, round, body],
    )?;
    tx.commit()?;
    Ok(fresh)
}
#[derive(Serialize)]
pub struct MonitorView {
    pub portfolio: Portfolio,
    pub summary: Option<Point>,
    pub equity: Vec<Point>,
    pub asof: Option<String>,
    pub trades: Vec<Trade>,
    pub events: Vec<Event>,
    pub error: Option<String>,
    pub days: i64,
}
pub fn dashboard(c: &Connection) -> Result<Vec<MonitorView>> {
    let stamp = now();
    let cutoff = crate::service::close_cutoff(stamp).to_string();
    let calendar = cache(c, "sh000001")?;
    let sessions: Vec<_> = calendar
        .iter()
        .flat_map(|q| q.bars.iter().rev())
        .filter(|bar| bar.date <= cutoff)
        .take(5)
        .map(|bar| &bar.date)
        .collect();
    let session_dates = serde_json::to_string(&sessions)?;
    let mut recent = c.prepare(
        "SELECT body FROM journal
         WHERE portfolio=?1 AND round=?2 AND day IN (SELECT value FROM json_each(?3))
           AND kind IN ('买点成立','卖点成立')
         ORDER BY day DESC,code,kind",
    )?;
    let mut result = vec![];
    for p in list(c)?.into_iter().filter(|p| p.started.is_some()) {
        let round = p.started.as_ref().unwrap();
        let r = latest(c, p.id, "monitor", round)?;
        let today = stamp.date_naive();
        let error = c
            .query_row(
                "SELECT body FROM checks WHERE portfolio=? AND round=? AND day=?",
                params![p.id, round, today.to_string()],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .filter(|s| !s.is_empty());
        let days = chrono::DateTime::parse_from_rfc3339(round)
            .map(|t| (now() - t).num_days().max(0))
            .unwrap_or(0);
        let events = recent
            .query_map(params![p.id, round, session_dates], |row| {
                row.get::<_, String>(0)
            })?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect::<Result<Vec<Event>>>()?;
        result.push(MonitorView {
            portfolio: p,
            days,
            error,
            summary: r.as_ref().and_then(|r| r.equity.last().cloned()),
            trades: r
                .as_ref()
                .map(|v| {
                    v.trades
                        .iter()
                        .filter(|t| t.sold.is_none())
                        .cloned()
                        .collect()
                })
                .unwrap_or_default(),
            events,
            asof: r.as_ref().map(|r| r.asof.clone()),
            equity: r.map(|r| r.equity).unwrap_or_default(),
        })
    }
    Ok(result)
}
pub fn check_status(c: &Connection, p: &Portfolio, day: NaiveDate, message: &str) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO checks SELECT ?1,?2,?3,?4 FROM portfolios WHERE id=?1 AND json_extract(body,'$.revision')=?5",
        params![p.id, p.started, day.to_string(), message, p.revision],
    )?;
    Ok(())
}
pub fn journal(c: &Connection, id: i64) -> Result<Vec<Event>> {
    let mut stmt =
        c.prepare("SELECT body FROM journal WHERE portfolio=? ORDER BY day DESC,rowid DESC")?;
    let rows = stmt
        .query_map([id], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.iter().map(|s| Ok(serde_json::from_str(s)?)).collect()
}
#[cfg(test)]
mod persistence_tests {
    use super::*;
    use crate::engine;
    fn bar(date: &str, o: f64, c: f64, h: f64, l: f64) -> Bar {
        Bar {
            date: date.into(),
            open: o,
            close: c,
            high: h,
            low: l,
            volume: 100.,
        }
    }
    #[test]
    fn deletion_cleans_only_selected_data_and_survives_restart() {
        let path = std::env::temp_dir().join(format!("portfolio-delete-{}.db", std::process::id()));
        // Start with an existing installation and its original table definition.
        let mut c = db(&path).unwrap();
        c.execute_batch("CREATE TABLE portfolios(id INTEGER PRIMARY KEY,body TEXT NOT NULL)")
            .unwrap();
        let seeds: Vec<Portfolio> = serde_json::from_str(include_str!("seeds.json")).unwrap();
        for p in &seeds[..2] {
            c.execute(
                "INSERT INTO portfolios VALUES(?,?)",
                params![p.id, serde_json::to_string(p).unwrap()],
            )
            .unwrap();
        }
        init(&path).unwrap();
        assert_eq!(list(&c).unwrap().len(), 2);
        for p in &seeds[..2] {
            c.execute(
                "INSERT INTO runs(portfolio,kind,round,body) VALUES(?,'research','','{}')",
                [p.id],
            )
            .unwrap();
            c.execute("INSERT INTO journal VALUES(?,'r','d','s','k','{}')", [p.id])
                .unwrap();
            c.execute("INSERT INTO checks VALUES(?,'r','d','')", [p.id])
                .unwrap();
        }
        let p = &seeds[1];
        assert!(delete_portfolio(&mut c, p.id, p.revision + 1).is_err());
        delete_portfolio(&mut c, p.id, p.revision).unwrap();
        check_status(&c, p, now().date_naive(), "stale background result").unwrap();
        for table in ["portfolios", "runs", "journal", "checks"] {
            let key = if table == "portfolios" {
                "id"
            } else {
                "portfolio"
            };
            let owners: Vec<i64> = c
                .prepare(&format!("SELECT {key} FROM {table}"))
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert_eq!(owners, vec![seeds[0].id]);
        }
        delete_portfolio(&mut c, seeds[0].id, seeds[0].revision).unwrap();
        drop(c);
        init(&path).unwrap();
        c = db(&path).unwrap();
        assert!(list(&c).unwrap().is_empty());
        let mut new = p.clone();
        new.id = 0;
        assert!(save(&mut c, new, false).unwrap().id > p.id);
        drop(c);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn dashboard_uses_five_market_sessions_and_the_active_monitor_round() {
        let path = std::env::temp_dir().join(format!("recent-signals-{}.db", std::process::id()));
        init(&path).unwrap();
        let mut c = db(&path).unwrap();
        let p = get(&c, 1).unwrap();
        let p = save(&mut c, p, true).unwrap();
        let round = p.started.as_deref().unwrap();
        let days = [
            "2025-09-25",
            "2025-09-26",
            "2025-09-29",
            "2025-09-30",
            "2025-10-09",
            "2025-10-10",
        ];
        let q = QuoteSet {
            symbol: "sh000001".into(),
            name: String::new(),
            source: "fixture".into(),
            invalid_days: vec![],
            from: days[0].into(),
            through: days[5].into(),
            bars: days.iter().map(|d| bar(d, 10., 11., 11., 10.)).collect(),
        };
        cache_put(&c, &q, None).unwrap();
        for (day, run, kind) in [
            (days[0], round, "买点成立"),
            (days[1], round, "卖点成立"),
            (days[3], round, "模拟买入"),
            (days[4], "old", "卖点成立"),
            (days[4], round, "买点成立"),
        ] {
            let event = Event {
                day: day.into(),
                code: "600000".into(),
                kind: kind.into(),
                price: 10.,
                qty: 0,
                why: String::new(),
            };
            c.execute(
                "INSERT INTO journal VALUES(?,?,?,?,?,?)",
                params![
                    p.id,
                    run,
                    day,
                    event.code,
                    kind,
                    serde_json::to_string(&event).unwrap()
                ],
            )
            .unwrap();
        }
        let views = dashboard(&c).unwrap();
        let view = views.iter().find(|m| m.portfolio.id == p.id).unwrap();
        assert_eq!(
            view.events
                .iter()
                .map(|e| (&e.day[..], &e.kind[..]))
                .collect::<Vec<_>>(),
            [(days[4], "买点成立"), (days[1], "卖点成立")]
        );
        drop(c);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn replay_is_idempotent_and_failed_write_rolls_back() {
        let path =
            std::env::temp_dir().join(format!("portfolio-journal-{}.db", std::process::id()));
        init(&path).unwrap();
        let mut c = db(&path).unwrap();
        let mut p = get(&c, 1).unwrap();
        p.members.truncate(1);
        p.filters = [false; 3];
        p = save(&mut c, p, true).unwrap();
        let dates: Vec<_> = (0..5)
            .rev()
            .map(|i| (now().date_naive() - chrono::Days::new(i)).to_string())
            .collect();
        // Move fixture inclusion before the first bar without relying on a particular wall date.
        p.members[0].joined = "2000-01-01".into();
        let b = vec![
            bar(&dates[0], 11., 10., 11., 9.8),
            bar(&dates[1], 10., 9., 10.1, 8.9),
            bar(&dates[2], 9., 10.5, 10.6, 9.),
            bar(&dates[3], 10.6, 10.7, 10.8, 10.55),
            bar(&dates[4], 10.4, 9.5, 10.5, 9.4),
        ];
        let data = History::from([(p.members[0].code.clone(), b.clone())]);
        let r = engine::replay(p.clone(), data.clone(), &b, &dates[0], true).unwrap();
        assert_eq!(r.trades.len(), 1);
        assert_eq!(r.trades[0].reason, "ANCHOR");
        let fresh = commit(&mut c, &r).unwrap();
        assert_eq!(fresh.len(), 1);
        assert!(commit(&mut c, &r).unwrap().is_empty());
        assert_eq!(journal(&c, p.id).unwrap().len(), 4);
        let mut wrong = r.clone();
        wrong.portfolio.revision += 1;
        assert!(commit(&mut c, &wrong).is_err());
        assert_eq!(
            latest(&c, p.id, "monitor", p.started.as_ref().unwrap())
                .unwrap()
                .unwrap()
                .asof,
            r.asof
        );
        assert!(latest(&c, p.id, "research", "").unwrap().is_none());

        // With a flat index the same entry fails the experimental G6 filter.
        let mut experiment = p.clone();
        experiment.filters[2] = true;
        let mut index = b.clone();
        for bar in &mut index {
            bar.close = 10.;
        }
        let report = engine::replay(experiment, data, &index, &dates[0], false).unwrap();
        assert!(report.trades.is_empty());
        assert!(report.skipped.iter().any(|e| e.kind == "G6"));
        assert!(commit(&mut c, &report).unwrap().is_empty());
        let stored = latest(&c, p.id, "research", "").unwrap().unwrap();
        assert_eq!(stored.portfolio.filters, [false, false, true]);
        assert_eq!(get(&c, p.id).unwrap().filters, [false; 3]);
        let monitor = latest(&c, p.id, "monitor", p.started.as_ref().unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(monitor.portfolio.filters, [false; 3]);
        assert_eq!(monitor.trades.len(), 1);
        assert_eq!(journal(&c, p.id).unwrap().len(), 4);
        drop(c);
        let _ = std::fs::remove_file(path);
    }
}
