use crate::{
    experiments,
    market::QuoteSet,
    model::*,
    rounds,
    signals::{self, StrategySignal},
};
use anyhow::{ensure, Context, Result};
use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path, time::Duration};
pub fn db(path: &Path) -> Result<Connection> {
    let c = Connection::open(path)?;
    c.busy_timeout(Duration::from_secs(10))?;
    c.pragma_update(None, "foreign_keys", true)?;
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
    if tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 2 {
        tx.execute_batch(
            "UPDATE portfolios SET body=json_remove(body,'$.filters[0]')
             WHERE json_array_length(body,'$.filters')=3;
             UPDATE runs SET body=json_remove(body,'$.portfolio.filters[0]')
             WHERE kind='monitor' AND json_array_length(body,'$.portfolio.filters')=3;
             PRAGMA user_version=2;",
        )?;
    }
    if tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? < 3 {
        // Old research runs belonged to portfolios. New experiments have independent identities.
        tx.execute_batch(
            "CREATE TABLE experiments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                summary TEXT NOT NULL, body TEXT NOT NULL
             );
             DELETE FROM runs WHERE kind='research';
             PRAGMA user_version=3;",
        )?;
    }
    let version: i64 = tx.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 5 {
        if version == 4 {
            // Existing reports are all reversals. Neither their bytes nor their indexes
            // have to be recomputed to make strategy a filterable field.
            tx.execute_batch(
                "ALTER TABLE experiment_index ADD COLUMN strategy TEXT NOT NULL DEFAULT 'reversal'",
            )?;
        } else {
            experiments::migrate_from_v3(&tx)?;
        }
    }
    if (5..10).contains(&version) {
        experiments::migrate_balance_rules(&tx, version)?;
    }
    if version < 6 {
        rounds::migrate_v6(&tx)?;
    }
    if version < 7 {
        crate::studies::migrate_v7(&tx)?;
    }
    if version < 8 {
        experiments::migrate_v8(&tx)?;
    }
    if version < 9 {
        experiments::migrate_v9(&tx)?;
    }
    if (4..11).contains(&version) {
        experiments::rebuild_comparisons(&tx, false)?;
    }
    if version < 11 {
        tx.pragma_update(None, "user_version", 11)?;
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
pub fn save(c: &mut Connection, mut p: Portfolio, track: bool) -> Result<(Portfolio, bool)> {
    p.name = p.name.trim().to_owned();
    p.validate()?;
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
    if let Some(prev) = old.filter(|v| v.started.is_some()) {
        ensure!(
            prev.name == p.name
                && prev.capital == p.capital
                && prev.years == p.years
                && prev.strategy == p.strategy
                && prev.members == p.members,
            "请先停止监控，再修改组合"
        );
        if track {
            return Ok((prev.clone(), false));
        }
    }
    // Only the service assigns round IDs, timestamps and revisions.
    p.started = track.then(|| stamp.to_rfc3339());
    p.ended = if track {
        None
    } else if let Some(round) = old.and_then(|v| v.started.as_deref()) {
        let ended = stamp.to_rfc3339();
        rounds::stop(&tx, p.id, round, &ended)?;
        Some(ended)
    } else {
        old.and_then(|v| v.ended.clone())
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
    if let Some(round) = p.started.as_deref() {
        rounds::start(&tx, &p, round)?;
    }
    tx.commit()?;
    Ok((p, track))
}
pub fn delete_portfolio(c: &mut Connection, id: i64, revision: i64) -> Result<()> {
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    ensure!(get(&tx, id)?.started.is_none(), "请先停止监控，再删除组合");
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
// Isolate raw prices and their events from adjusted and reconstructed histories.
fn quote_key(s: &str) -> String {
    format!("daily-v9:{s}")
}

pub fn cache(c: &Connection, s: &str) -> Result<Option<QuoteSet>> {
    let body: Option<String> = c
        .query_row(
            "SELECT body FROM quotes WHERE symbol=?",
            [quote_key(s)],
            |r| r.get(0),
        )
        .optional()?;
    Ok(body.map(|v| serde_json::from_str(&v)).transpose()?)
}
pub fn cache_put(c: &Connection, q: &QuoteSet, previous: Option<&QuoteSet>) -> Result<()> {
    // Commit only if another refresh has not replaced our starting sequence.
    let tx = rusqlite::Transaction::new_unchecked(c, rusqlite::TransactionBehavior::Immediate)?;
    if cache(&tx, &q.symbol)?.as_ref() == previous {
        tx.execute(
            "INSERT OR REPLACE INTO quotes VALUES(?,?)",
            params![quote_key(&q.symbol), serde_json::to_string(q)?],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn latest_monitor(c: &Connection, id: i64, round: &str) -> Result<Option<Report<Portfolio>>> {
    let body:Option<String>=c.query_row("SELECT body FROM runs WHERE portfolio=? AND kind='monitor' AND round=? ORDER BY id DESC LIMIT 1",params![id,round],|r|r.get(0)).optional()?;
    Ok(body.map(|v| serde_json::from_str(&v)).transpose()?)
}
const ACTIVATION_ERROR: &str = "启用时同步信号失败：";
pub fn commit_monitor(
    c: &mut Connection,
    report: &Report<Portfolio>,
) -> Result<Vec<StrategySignal>> {
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let p = &report.portfolio;
    let r = &report.replay;
    let current = get(&tx, p.id)?;
    ensure!(current.revision == p.revision, "计算期间设置已更改，请重试");
    let round = p.started.as_deref().context("组合未启动监控")?;
    ensure!(
        current.started.as_deref() == Some(round) && !round.is_empty(),
        "本轮监控已经结束"
    );
    ensure!(r.kind == "monitor", "仅可提交正式监控结果");
    ensure!(
        tx.execute(
            "UPDATE monitor_rounds SET asof=?1 WHERE portfolio=?2 AND round=?3
         AND ended IS NULL AND (asof IS NULL OR asof<=?1)",
            params![r.asof, p.id, round]
        )? == 1,
        "监控轮次已结束或已有更新的结果"
    );
    let plans = r.balance.as_ref().map_or(&[][..], |b| b.plans.as_slice());
    let signals = signals::build(p, round, &r.events, &r.skipped, plans);
    for e in r.events.iter().chain(
        signals
            .iter()
            .filter(|s| s.plan.is_some())
            .flat_map(|s| &s.fills),
    ) {
        tx.execute(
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
    }
    let today = now().date_naive();
    let notify = (r.asof == today.to_string()).then_some(r.asof.as_str());
    let fresh = signals::persist(&tx, p, signals, notify)?;
    // Replace holdings only after every signal, fill and reminder was accepted.
    tx.execute(
        "DELETE FROM runs WHERE portfolio=? AND kind='monitor' AND round=?",
        params![p.id, round],
    )?;
    tx.execute(
        "INSERT INTO runs(portfolio,kind,round,body) VALUES(?,'monitor',?,?)",
        params![p.id, round, serde_json::to_string(report)?],
    )?;
    // The first snapshot resolves an activation failure even on a weekend.
    // An older snapshot must never resolve a later scheduled close failure.
    tx.execute(
        "DELETE FROM checks WHERE portfolio=?1 AND round=?2 AND body LIKE ?3",
        params![p.id, round, format!("{ACTIVATION_ERROR}%")],
    )?;
    check_status(&tx, p, today.min(r.asof.parse()?), "")?;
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
    pub signals: Vec<StrategySignal>,
    pub weights: Option<BTreeMap<String, f64>>,
    pub error: Option<String>,
    pub days: i64,
}
pub fn dashboard(c: &Connection) -> Result<Vec<MonitorView>> {
    let tx = c.unchecked_transaction()?;
    let c = &*tx;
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
    let mut result = vec![];
    for p in list(c)?.into_iter().filter(|p| p.started.is_some()) {
        let round = p.started.as_ref().unwrap();
        let r = latest_monitor(c, p.id, round)?.map(|v| v.replay);
        let error = c
            .query_row(
                "SELECT body FROM checks WHERE portfolio=? AND round=? ORDER BY day DESC LIMIT 1",
                params![p.id, round],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .filter(|s| !s.is_empty());
        let days = chrono::DateTime::parse_from_rfc3339(round)
            .map(|t| (now() - t).num_days().max(0))
            .unwrap_or(0);
        let signals = signals::list(c, Some(p.id), Some(round), None, Some(&session_dates))?;
        let weights = r
            .as_ref()
            .and_then(|r| r.balance.as_ref()?.weights.last().cloned());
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
            signals,
            weights,
            asof: r.as_ref().map(|r| r.asof.clone()),
            equity: r.map(|r| r.equity).unwrap_or_default(),
        })
    }
    Ok(result)
}
pub fn activation_failed(c: &Connection, p: &Portfolio, message: &str) -> Result<()> {
    // Either worker may finish first. Never replace an existing close check
    // (even a failure) or attach an activation error to a committed round.
    c.execute(
        "INSERT INTO checks(portfolio,round,day,body)
         SELECT portfolio,round,?3,?4 FROM monitor_rounds
         WHERE portfolio=?1 AND round=?2 AND ended IS NULL AND asof IS NULL
         ON CONFLICT(portfolio,round,day) DO NOTHING",
        params![
            p.id,
            p.started,
            now().date_naive().to_string(),
            format!("{ACTIVATION_ERROR}{message}")
        ],
    )?;
    Ok(())
}
pub fn check_status(c: &Connection, p: &Portfolio, day: NaiveDate, message: &str) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO checks SELECT ?1,?2,?3,?4
         FROM monitor_rounds r JOIN portfolios p ON p.id=r.portfolio
         WHERE p.id=?1 AND r.round=?2 AND r.ended IS NULL AND json_extract(p.body,'$.revision')=?5
           AND (?4='' OR r.asof IS NOT ?3)",
        params![p.id, p.started, day.to_string(), message, p.revision],
    )?;
    Ok(())
}
pub fn journal(c: &Connection, id: i64, round: &str) -> Result<Vec<Event>> {
    let mut stmt = c.prepare(
        "SELECT body FROM journal WHERE portfolio=? AND round=? ORDER BY day DESC,rowid DESC",
    )?;
    let rows = stmt
        .query_map(params![id, round], |r| r.get::<_, String>(0))?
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
    fn v3_migration_only_retires_old_research() -> Result<()> {
        let path = std::env::temp_dir().join(format!("experiment-v3-{}.db", std::process::id()));
        init(&path)?;
        let c = db(&path)?;
        rounds::undo_v6_fixture(&c)?;
        let original = serde_json::to_value(list(&c)?)?;
        c.execute_batch("
            DROP TABLE experiment_index;
            DROP TABLE experiments;
            PRAGMA user_version=2;
            INSERT INTO runs(portfolio,kind,round,body) VALUES(1,'research','','old-research'),(1,'monitor','','monitor-snapshot');
            INSERT INTO journal VALUES(1,'','d','s','k','journal-event');
            INSERT INTO checks VALUES(1,'','d','checks-note');
            INSERT INTO quotes VALUES('s','quotes-history');
            INSERT INTO mail_outbox(portfolio,round,day,code,kind,subject,body) VALUES(1,'','d','s','k','subject','mail_outbox-message');")?;
        drop(c);
        init(&path)?;
        init(&path)?;
        let c = db(&path)?;
        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
            11
        );
        assert_eq!(serde_json::to_value(list(&c)?)?, original);
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM runs", [], |r| r.get::<_, i64>(0))?,
            1
        );
        assert_eq!(
            c.query_row("SELECT body FROM runs WHERE kind='monitor'", [], |r| r
                .get::<_, String>(
                0
            ))?,
            "monitor-snapshot"
        );
        for table in ["journal", "checks", "quotes", "mail_outbox"] {
            let body: String =
                c.query_row(&format!("SELECT body FROM {table}"), [], |r| r.get(0))?;
            assert!(body.starts_with(table));
        }
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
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
                "INSERT INTO runs(portfolio,kind,round,body) VALUES(?,'monitor','r','{}')",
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
        assert!(save(&mut c, new, false).unwrap().0.id > p.id);
        drop(c);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn legacy_quotes_never_seed_raw_library() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE TABLE quotes(symbol TEXT PRIMARY KEY, body TEXT NOT NULL);
            INSERT INTO quotes VALUES ('sh000001','legacy'),('ratio:sh600036','legacy'),('fuyao:raw:sh510300','legacy'),('fuyao:sh600036','legacy');")?;
        for key in ["sh000001", "sh600036", "sh510300"] {
            assert!(cache(&db, key)?.is_none());
        }
        Ok(())
    }
    #[test]
    fn dashboard_uses_five_market_sessions_and_the_active_monitor_round() {
        let path = std::env::temp_dir().join(format!("recent-signals-{}.db", std::process::id()));
        init(&path).unwrap();
        let mut c = db(&path).unwrap();
        let p = get(&c, 1).unwrap();
        let p = save(&mut c, p, true).unwrap().0;
        let round = p.started.as_deref().unwrap();
        rounds::start(&c, &p, "old").unwrap();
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
            actions: Default::default(),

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
            let tx = c.transaction().unwrap();
            signals::persist(&tx, &p, signals::build(&p, run, &[event], &[], &[]), None).unwrap();
            tx.commit().unwrap();
        }
        let views = dashboard(&c).unwrap();
        let view = views.iter().find(|m| m.portfolio.id == p.id).unwrap();
        assert_eq!(
            view.signals
                .iter()
                .map(|e| (&e.day[..], &e.kind[..]))
                .collect::<Vec<_>>(),
            [(days[4], "buy"), (days[1], "sell")]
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
        let Strategy::Reversal { filters, .. } = &mut p.strategy else {
            unreachable!()
        };
        *filters = [false; 2];
        p = save(&mut c, p, true).unwrap().0;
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
        let ResearchDraft::Reversal(mut draft) = ResearchDraft::from(&p) else {
            unreachable!()
        };
        let r = engine::replay(
            &draft,
            data.clone(),
            &b,
            &dates[0],
            Some(&p.members),
            &Default::default(),
            Default::default(),
        )
        .unwrap();
        assert_eq!(r.trades.len(), 1);
        assert_eq!(r.trades[0].reason, "ANCHOR");
        assert!(r.trades[0].sold.is_none());
        assert_eq!(r.trades[0].exit_signal.as_ref(), Some(&b[4]));
        let r = Report {
            portfolio: p.clone(),
            replay: r,
        };
        let fresh = commit_monitor(&mut c, &r).unwrap();
        assert_eq!(fresh.len(), 1);
        assert!(commit_monitor(&mut c, &r).unwrap().is_empty());
        assert_eq!(
            journal(&c, p.id, p.started.as_deref().unwrap())
                .unwrap()
                .len(),
            3
        );
        let mut wrong = r.clone();
        wrong.portfolio.revision += 1;
        assert!(commit_monitor(&mut c, &wrong).is_err());
        assert_eq!(
            latest_monitor(&c, p.id, p.started.as_ref().unwrap())
                .unwrap()
                .unwrap()
                .replay
                .asof,
            r.replay.asof
        );
        assert_eq!(
            c.query_row("SELECT count(*) FROM experiments", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );

        // With a flat index the same entry fails the experimental G6 filter.
        draft.filters[1] = true;
        let mut index = b.clone();
        for bar in &mut index {
            bar.close = 10.;
        }
        let mut report = engine::replay(
            &draft,
            data,
            &index,
            &dates[0],
            None,
            &dates.iter().map(|d| (d.clone(), false)).collect(),
            Default::default(),
        )
        .unwrap();
        assert!(report.trades.is_empty());
        assert!(report.skipped.iter().any(|e| e.kind == "G6"));
        report.basis = Some(ResearchBasis {
            version: EXPERIMENT_VERSION,
            warmup_start: dates[0].clone(),
            start: dates[0].clone(),
            benchmark: index
                .iter()
                .map(|bar| (bar.date.clone(), bar.close))
                .collect(),
        });
        let id = experiments::save(
            &c,
            &Report {
                portfolio: ResearchDraft::Reversal(draft),
                replay: report,
            },
        )
        .unwrap();
        let stored = experiments::get(&c, id).unwrap().report;
        assert!(
            matches!(stored.portfolio, ResearchDraft::Reversal(p) if p.filters == [false,true])
        );
        assert_eq!(get(&c, p.id).unwrap().strategy, p.strategy);
        let monitor = latest_monitor(&c, p.id, p.started.as_ref().unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(monitor.portfolio.strategy, p.strategy);
        assert_eq!(monitor.replay.trades.len(), 1);
        assert_eq!(
            journal(&c, p.id, p.started.as_deref().unwrap())
                .unwrap()
                .len(),
            3
        );
        assert!(delete_portfolio(&mut c, p.id, p.revision).is_err());
        let (p, _) = save(&mut c, p, false).unwrap();
        delete_portfolio(&mut c, p.id, p.revision).unwrap();
        assert!(matches!(
            experiments::get(&c, id).unwrap().report.portfolio,
            ResearchDraft::Reversal(p) if p.filters == [false,true]
        ));
        drop(c);
        let _ = std::fs::remove_file(path);
    }
}
