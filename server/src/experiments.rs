use crate::model::*;
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Serialize)]
pub struct Experiment {
    pub id: i64,
    pub name: String,
    pub favorite: bool,
    pub version: u32,
    pub report: Report<ResearchDraft>,
}

// The catalog is physically separate from both the equity series and the full bars.
// A page (including a sorted/searched page) never needs to access experiments.body.
pub fn migrate_from_v3(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch(
        "ALTER TABLE experiments RENAME COLUMN summary TO comparison;
         CREATE TABLE experiment_index (
            id INTEGER PRIMARY KEY REFERENCES experiments(id) ON DELETE CASCADE,
            name TEXT NOT NULL, favorite INTEGER NOT NULL DEFAULT 0,
            version INTEGER NOT NULL, members TEXT NOT NULL, summary TEXT NOT NULL,
            years INTEGER NOT NULL, growth REAL NOT NULL, drawdown REAL NOT NULL,
            strategy TEXT NOT NULL DEFAULT 'reversal'
         );",
    )?;
    // Read one report at a time. Preserve every ID and the exact bytes of each original body.
    let ids = tx
        .prepare("SELECT id FROM experiments")?
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        let body: String =
            tx.query_row("SELECT body FROM experiments WHERE id=?", [id], |row| {
                row.get(0)
            })?;
        let report: Report<ResearchDraft> = serde_json::from_str(&body)
            .with_context(|| format!("无法读取实验 #{id}，升级已取消"))?;
        tx.execute(
            "UPDATE experiments SET comparison=? WHERE id=?",
            params![comparison(&report), id],
        )?;
        index(tx, id, &report, 1)?;
    }
    Ok(())
}

fn comparison(report: &Report<ResearchDraft>) -> String {
    let r = &report.replay;
    let (closed, wins) = match &report.portfolio {
        ResearchDraft::Balance(_) => (None, None),
        ResearchDraft::Reversal(_) => {
            let closed = r.trades.iter().filter(|t| t.sold.is_some());
            let wins = closed.clone().filter(|t| t.pnl() > 0.).count();
            (Some(closed.count()), Some(wins))
        }
    };
    let equity = r
        .equity
        .iter()
        .map(|p| json!({"date":p.date,"value":p.value}))
        .collect::<Vec<_>>();
    json!({"members":report.portfolio.members(),"equity":equity,"closed":closed,"wins":wins,"notes":r.notes}).to_string()
}

// Match src/experimentMetrics.ts, without adding a fictitious opening day.
pub(crate) fn max_drawdown(equity: &[Point]) -> f64 {
    let mut peak = 0.0_f64;
    let mut drawdown = 0.0_f64;
    for point in equity {
        let cents = (point.value * 100.).round();
        peak = peak.max(cents);
        if peak > 0. {
            drawdown = drawdown.max((peak - cents) / peak);
        }
    }
    drawdown
}

pub(crate) fn warning_count(replay: &Replay) -> usize {
    replay
        .notes
        .iter()
        .filter(|n| !n.starts_with("最近可核验的上证收盘为"))
        .count()
}

fn member_list(p: &ResearchDraft) -> String {
    p.members()
        .iter()
        .map(|m| format!("{} {}", m.code, m.name))
        .collect::<Vec<_>>()
        .join("\n")
}

fn config_key(draft: &ResearchDraft) -> String {
    let mut codes: Vec<_> = draft.members().iter().map(|m| &m.code).collect();
    codes.sort_unstable();
    let mut config = json!(draft);
    let fields = config.as_object_mut().unwrap();
    fields.remove("name");
    fields.remove("years");
    fields.insert("members".into(), json!(codes));
    config.to_string()
}

pub fn migrate_v8(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch(
        "ALTER TABLE experiment_index ADD COLUMN config TEXT;
         CREATE UNIQUE INDEX experiment_config ON experiment_index(config);
         ALTER TABLE experiments ADD COLUMN merged_into INTEGER REFERENCES experiments(id) ON DELETE CASCADE;
         CREATE TABLE experiment_periods (
             experiment INTEGER NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
             years INTEGER NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
             PRIMARY KEY(experiment,years)
         );",
    )?;
    // Prefer full history, then the newest snapshot. Keep old IDs and bodies intact.
    let ids = tx
        .prepare("SELECT id FROM experiment_index ORDER BY years=0 DESC,id DESC")?
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        let json: String = tx.query_row(
            "SELECT json_extract(body,'$.portfolio') FROM experiments WHERE id=?",
            [id],
            |row| row.get(0),
        )?;
        let draft: ResearchDraft = serde_json::from_str(&json)?;
        let key = config_key(&draft);
        if let Some((main, years)) = find(tx, &key)? {
            tx.execute(
                "UPDATE experiments SET merged_into=? WHERE id=?",
                [main, id],
            )?;
            tx.execute(
                "UPDATE experiment_index SET favorite=1 WHERE id=? AND
                 (SELECT favorite FROM experiment_index WHERE id=?)=1",
                [main, id],
            )?;
            if draft.years() != years {
                tx.execute(
                    "INSERT OR IGNORE INTO experiment_periods
                     SELECT ?,years,version,body FROM experiments JOIN experiment_index USING(id) WHERE id=?",
                    [main,id])?;
            }
        } else {
            tx.execute(
                "UPDATE experiment_index SET config=? WHERE id=?",
                params![key, id],
            )?;
        }
    }
    Ok(())
}

fn find(c: &Connection, key: &str) -> Result<Option<(i64, u32)>> {
    Ok(c.query_row(
        "SELECT id,years FROM experiment_index WHERE config=?",
        [key],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()?)
}

pub fn cached(c: &Connection, draft: &ResearchDraft) -> Result<Option<Experiment>> {
    let mut q = c.prepare(
        "SELECT i.id,i.name,i.favorite,
            CASE WHEN i.years=?1 THEN i.version ELSE p.version END,
            CASE WHEN i.years=?1 THEN e.body ELSE p.body END
         FROM experiment_index i JOIN experiments e ON e.id=i.id
         LEFT JOIN experiment_periods p ON p.experiment=i.id AND p.years=?1
         WHERE i.config=?2 AND (CASE WHEN i.years=?1 THEN i.version ELSE p.version END)=?3",
    )?;
    let mut rows = q.query(params![
        draft.years(),
        config_key(draft),
        EXPERIMENT_VERSION
    ])?;
    rows.next()?.map(read_experiment).transpose()
}

fn index(c: &Connection, id: i64, report: &Report<ResearchDraft>, version: u32) -> Result<()> {
    let p = &report.portfolio;
    let r = &report.replay;
    let start = &r.equity.first().context("回测权益为空")?.date;
    let value = r.equity.last().unwrap().value;
    let drawdown = max_drawdown(&r.equity);
    let warning_count = warning_count(r);
    let mut summary = json!({
        "capital":p.capital(),"years":p.years(),
        "member_count":p.members().len(),"covered_count":r.bars.len(),"asof":r.asof,"checked":r.checked,
        "value":value,"start":start,"drawdown":drawdown,"warning_count":warning_count,
    });
    let strategy = match (p, &r.balance) {
        (ResearchDraft::Reversal(draft), None) => {
            summary["cap"] = json!(draft.cap);
            summary["filters"] = json!(draft.filters);
            summary["giveback"] = json!(draft.giveback);
            summary["trade_count"] = json!(r.trades.len());
            "reversal"
        }
        (ResearchDraft::Balance(draft), Some(balance)) => {
            let plan_count = balance
                .plans
                .iter()
                .filter(|plan| plan.kind == crate::balance::PlanKind::Rebalance)
                .count();
            let fills = balance
                .plans
                .iter()
                .flat_map(|plan| &plan.orders)
                .filter(|order| order.qty > 0)
                .count();
            summary["allocations"] = json!(draft.allocations);
            summary["mode"] = json!(draft.mode);
            summary["fixed_capital"] = json!(draft.fixed_capital);
            summary["plan_count"] = json!(plan_count);
            summary["trade_count"] = json!(fills);
            summary["hold_value"] = json!(balance.hold.last().context("缺少买入并持有对照")?.value);
            "balance"
        }
        _ => anyhow::bail!("实验配置和回测结果的策略不一致"),
    };
    c.execute(
        "INSERT INTO experiment_index(id,name,version,members,summary,years,growth,drawdown,strategy)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET version=excluded.version,members=excluded.members,
            summary=excluded.summary,years=excluded.years,growth=excluded.growth,drawdown=excluded.drawdown",
        params![
            id,
            p.name(),
            version,
            member_list(p),
            summary.to_string(),
            p.years(),
            value / p.capital(),
            drawdown,
            strategy
        ],
    )?;
    Ok(())
}

fn replace_primary(
    tx: &Transaction<'_>,
    id: i64,
    report: &Report<ResearchDraft>,
    body: &str,
    version: u32,
) -> Result<()> {
    let years = report.portfolio.years();
    tx.execute(
        "INSERT INTO experiment_periods
        SELECT id,years,version,body FROM experiments JOIN experiment_index USING(id)
        WHERE id=?1 AND years<>?2",
        params![id, years],
    )?;
    tx.execute(
        "DELETE FROM experiment_periods WHERE experiment=? AND years=?",
        params![id, years],
    )?;
    tx.execute(
        "UPDATE experiments SET comparison=?,body=? WHERE id=?",
        params![comparison(report), body, id],
    )?;
    index(tx, id, report, version)
}

// Preserve the old unrestricted report while moving a saved ten-year result
// into the catalog, comparison and detail views together.
pub fn migrate_v9(tx: &Transaction<'_>) -> Result<()> {
    let ids = tx
        .prepare(
            "SELECT i.id FROM experiment_index i JOIN experiment_periods p
        ON p.experiment=i.id WHERE i.years=0 AND p.years=10",
        )?
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        let (body, version): (String, u32) = tx.query_row(
            "SELECT body,version FROM experiment_periods WHERE experiment=? AND years=10",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let report: Report<ResearchDraft> = serde_json::from_str(&body)?;
        ensure!(
            report.portfolio.years() == 10,
            "实验 #{id} 的十年快照区间不符"
        );
        replace_primary(tx, id, &report, &body, version)?;
    }
    Ok(())
}

pub fn save(c: &Connection, report: &Report<ResearchDraft>) -> Result<i64> {
    ensure!(
        report
            .replay
            .basis
            .as_ref()
            .is_some_and(|b| b.version == EXPERIMENT_VERSION),
        "实验口径与当前版本不一致"
    );
    let key = config_key(&report.portfolio);
    let years = report.portfolio.years();
    let body = serde_json::to_string(report)?;
    // Two desktops can finish the same run together. Resolve the ID under the write lock.
    let tx = Transaction::new_unchecked(c, TransactionBehavior::Immediate)?;
    if let Some((id, primary)) = find(&tx, &key)? {
        if years != primary && years != 10 {
            tx.execute("INSERT INTO experiment_periods VALUES(?,?,?,?)
                ON CONFLICT(experiment,years) DO UPDATE SET version=excluded.version,body=excluded.body",
                params![id,years,EXPERIMENT_VERSION,body])?;
            tx.commit()?;
            return Ok(id);
        }
        replace_primary(&tx, id, report, &body, EXPERIMENT_VERSION)?;
        tx.commit()?;
        return Ok(id);
    }
    tx.execute(
        "INSERT INTO experiments(comparison, body) VALUES(?,?)",
        params![comparison(report), body],
    )?;
    let id = tx.last_insert_rowid();
    index(&tx, id, report, EXPERIMENT_VERSION)?;
    tx.execute(
        "UPDATE experiment_index SET config=? WHERE id=?",
        params![key, id],
    )?;
    tx.commit()?;
    Ok(id)
}

pub fn get(c: &Connection, id: i64) -> Result<Experiment> {
    let mut q = c.prepare(
        "SELECT id,name,favorite,version,body
         FROM experiment_index JOIN experiments USING(id) WHERE id=?",
    )?;
    let mut rows = q.query([id])?;
    read_experiment(
        rows.next()?
            .with_context(|| format!("实验 #{id} 不存在或已删除"))?,
    )
}

fn read_experiment(row: &Row<'_>) -> Result<Experiment> {
    Ok(Experiment {
        id: row.get(0)?,
        name: row.get(1)?,
        favorite: row.get(2)?,
        version: row.get(3)?,
        report: serde_json::from_str(row.get_ref(4)?.as_str()?)?,
    })
}

fn summary(row: &Row<'_>) -> Result<Value> {
    let mut item: Value = serde_json::from_str(row.get_ref("summary")?.as_str()?)?;
    item["id"] = row.get::<_, i64>("id")?.into();
    item["name"] = row.get::<_, String>("name")?.into();
    item["favorite"] = row.get::<_, bool>("favorite")?.into();
    item["version"] = row.get::<_, u32>("version")?.into();
    item["strategy"] = row.get::<_, String>("strategy")?.into();
    Ok(item)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Sort {
    #[default]
    Id,
    Return,
    Drawdown,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    offset: u32,
    limit: u32,
    #[serde(default)]
    query: String,
    #[serde(default)]
    favorite: bool,
    years: Option<u32>,
    strategy: Option<String>,
    #[serde(default)]
    sort: Sort,
    descending: Option<bool>,
}

pub fn list(c: &mut Connection, query: Query) -> Result<Value> {
    ensure!((1..=100).contains(&query.limit), "每页实验数须为 1–100");
    if let Some(years) = query.years {
        ensure!([1, 3, 5, 10].contains(&years), "无效回测区间");
    }
    if let Some(strategy) = query.strategy.as_deref() {
        ensure!(matches!(strategy, "reversal" | "balance"), "无效策略");
    }
    let needle = query.query.trim();
    let order = match query.sort {
        Sort::Id => "id",
        Sort::Return => "growth",
        Sort::Drawdown => "drawdown",
    };
    let direction = if query.descending == Some(false) {
        "ASC"
    } else {
        "DESC"
    };
    let filter = "FROM experiment_index
        WHERE config IS NOT NULL AND (NOT ?1 OR favorite=1) AND (?2 IS NULL OR years=?2)
          AND (?3='' OR ?3=('#'||id) OR instr(lower(name), lower(?3))
               OR instr(lower(members), lower(?3)))
          AND (?4 IS NULL OR strategy=?4)";
    let tx = c.transaction()?;
    let total: i64 = tx.query_row(
        &format!("SELECT count(*) {filter}"),
        params![query.favorite, query.years, needle, query.strategy],
        |r| r.get(0),
    )?;
    let mut q = tx.prepare(&format!(
        "SELECT id,name,favorite,version,strategy,summary,
          (SELECT json_extract(p.body,'$.equity[#-1].value') FROM experiment_periods p
           WHERE p.experiment=experiment_index.id AND p.years=1 AND p.version={EXPERIMENT_VERSION}) AS year_value
         {filter}
        ORDER BY {order} {direction}, id DESC LIMIT ?5 OFFSET ?6"
    ))?;
    let mut rows = q.query(params![
        query.favorite,
        query.years,
        needle,
        query.strategy,
        query.limit,
        query.offset
    ])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let mut item = summary(row)?;
        if let Some(value) = row.get::<_, Option<f64>>("year_value")? {
            item["year_value"] = json!(value);
        }
        items.push(item);
    }
    Ok(json!({"total":total,"items":items}))
}

pub fn update(
    c: &Connection,
    id: i64,
    name: Option<String>,
    favorite: Option<bool>,
) -> Result<Value> {
    ensure!(
        name.is_some() || favorite.is_some(),
        "请提供实验名称或收藏状态"
    );
    let name = name.as_deref().map(str::trim);
    if let Some(s) = name {
        ensure!(
            !s.is_empty() && s.chars().count() <= 40,
            "实验名称需为 1–40 个字符"
        );
    }
    let mut q = c.prepare(
        "UPDATE experiment_index SET name=coalesce(?1,name),favorite=coalesce(?2,favorite)
         WHERE id=?3 RETURNING id,name,favorite,version,strategy,summary",
    )?;
    let mut rows = q.query(params![name, favorite, id])?;
    summary(
        rows.next()?
            .with_context(|| format!("实验 #{id} 不存在或已删除"))?,
    )
}

pub fn delete(c: &Connection, id: i64) -> Result<()> {
    let n = c.execute("DELETE FROM experiments WHERE id=?", [id])?;
    ensure!(n == 1, "实验 #{id} 不存在或已删除");
    Ok(())
}

pub fn compare(c: &mut Connection, ids: &[i64]) -> Result<Value> {
    ensure!((2..=5).contains(&ids.len()), "请选择 2–5 个实验");
    ensure!(
        ids.iter().collect::<BTreeSet<_>>().len() == ids.len(),
        "请勿重复选择同一实验"
    );
    let tx = c.transaction()?;
    let mut q = tx.prepare(
        "SELECT id,name,favorite,version,strategy,summary,comparison
         FROM experiment_index JOIN experiments USING(id) WHERE id=?",
    )?;
    let mut results = Vec::with_capacity(ids.len());
    for id in ids {
        let mut rows = q.query([id])?;
        let row = rows
            .next()?
            .with_context(|| format!("实验 #{id} 不存在或已删除"))?;
        let mut item: Value = serde_json::from_str(row.get_ref("comparison")?.as_str()?)?;
        item["summary"] = summary(row)?;
        results.push(item);
    }
    Ok(Value::Array(results))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store;

    #[test]
    fn fixed_capital_separates_experiment_keys_without_invalidating_old_reports() {
        let mut raw =
            json!({"name":"旧实验","capital":200000.0,"members":[],"allocations":{},"mode":"full"});
        let key = |raw: &Value| config_key(&serde_json::from_value(raw.clone()).unwrap());
        let original = key(&raw);
        assert!(!original.contains("fixed_capital"));
        raw["fixed_capital"] = json!(false);
        assert_eq!(key(&raw), original);
        raw["fixed_capital"] = json!(true);
        assert_ne!(key(&raw), original);
    }

    #[test]
    fn v3_and_v4_migrations_preserve_reports_and_catalog_edits() -> Result<()> {
        let path = std::env::temp_dir().join(format!("experiment-v4-{}.db", std::process::id()));
        store::init(&path)?;
        let c = store::db(&path)?;
        crate::rounds::undo_v6_fixture(&c)?;
        let portfolios = serde_json::to_value(store::list(&c)?)?;
        c.execute_batch(
            "DROP TABLE experiment_index;
             DROP TABLE experiments;
             CREATE TABLE experiments (
               id INTEGER PRIMARY KEY AUTOINCREMENT,
               summary TEXT NOT NULL, body TEXT NOT NULL
             );
             PRAGMA user_version=3;",
        )?;
        let body = serde_json::to_string_pretty(&json!({
            "portfolio":{"name":"原始实验","capital":100.0,"cap":50.0,"years":1,
                         "members":[{"code":"600000","name":"标的"}],
                         "filters":[false,false],"giveback":0},
            "kind":"research","asof":"2026-01-05","checked":"2026-01-05T18:00:00+08:00",
            "bars":{"600000":[]}, "equity":[
                {"date":"2026-01-02","value":80.004,"cash":80.004,"held":[]},
                {"date":"2026-01-05","value":79.986,"cash":79.986,"held":[]}
            ],
            "trades":[],"events":[],"skipped":[],"sources":{},
            "notes":["最近可核验的上证收盘为 2026-01-05", "行情不完整"]
        }))?;
        for id in [8, 10, 15, 16, 30] {
            c.execute(
                "INSERT INTO experiments VALUES(?, '{}', ?)",
                params![id, body],
            )?;
        }

        // A bad snapshot aborts the entire migration, including DDL and user_version.
        c.execute("INSERT INTO experiments VALUES(31, '{}', 'invalid')", [])?;
        assert!(store::init(&path).unwrap_err().to_string().contains("#31"));
        assert_eq!(
            c.query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))?,
            3
        );
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM experiments WHERE summary='{}'",
                [],
                |row| row.get::<_, u32>(0)
            )?,
            6
        );
        c.execute("DELETE FROM experiments WHERE id=31", [])?;
        store::init(&path)?;
        update(&c, 10, Some("展示名".into()), Some(true))?;
        crate::rounds::undo_v6_fixture(&c)?;
        // Recreate a v4 catalog with metadata that differs from the original input.
        c.execute_batch(
            "ALTER TABLE experiment_index DROP COLUMN strategy; PRAGMA user_version=4;",
        )?;
        drop(c);
        store::init(&path)?;
        store::init(&path)?;
        let mut c = store::db(&path)?;
        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))?,
            9
        );
        let original = get(&c, 10)?;
        assert_eq!(original.name, "展示名");
        assert!(original.favorite);
        assert_eq!(original.version, 1);
        assert_eq!(original.report.portfolio.name(), "原始实验");
        assert!(original.report.replay.basis.is_none());
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM experiments WHERE body=?",
                [&body],
                |r| r.get::<_, u32>(0)
            )?,
            5
        );

        // The comparison projection must stand on its own, as must a catalog page.
        c.execute("UPDATE experiments SET body='unreadable'", [])?;
        let ids = [10, 8, 30, 16, 15];
        let projection = compare(&mut c, &ids)?;
        for (i, id) in ids.iter().enumerate() {
            let summary = &projection[i]["summary"];
            assert_eq!(summary["id"], *id);
            assert_eq!(summary["version"], 1);
            assert_eq!(summary["strategy"], "reversal");
            assert_eq!(summary["drawdown"], json!(1.0 / 8000.0));
            assert_eq!(summary["warning_count"], 1);
        }
        c.execute("UPDATE experiments SET comparison='unreadable'", [])?;
        delete(&c, 10)?;
        let page = list(
            &mut c,
            serde_json::from_value(json!({"offset":0,"limit":2}))?,
        )?;
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"][0]["favorite"], true);
        assert_eq!(page["items"][0]["id"], 30);
        assert_eq!(serde_json::to_value(store::list(&c)?)?, portfolios);
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
    }
}
