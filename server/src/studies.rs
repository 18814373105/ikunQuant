use crate::{market, model::*, service, store};
use anyhow::{ensure, Context, Result};
use rusqlite::{
    params, Connection, ErrorCode, OptionalExtension, Row, Transaction, TransactionBehavior,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{mpsc, Arc, Mutex},
};

const ALL: &str = "全部标的";

pub fn migrate_v7(tx: &Transaction<'_>) -> Result<()> {
    // pool_id is provenance, not a foreign key. A batch owns its immutable
    // snapshot and is still readable and retryable after a pool is deleted.
    tx.execute_batch(
        "CREATE TABLE stock_pools(
            id INTEGER PRIMARY KEY AUTOINCREMENT, revision INTEGER NOT NULL,
            name TEXT NOT NULL UNIQUE, members TEXT NOT NULL
         );
         CREATE TABLE stock_batches(
            id INTEGER PRIMARY KEY AUTOINCREMENT, summary TEXT NOT NULL,
            draft TEXT NOT NULL, context TEXT NOT NULL
         );
         CREATE TABLE stock_items(
            batch INTEGER NOT NULL REFERENCES stock_batches(id), ordinal INTEGER NOT NULL,
            code TEXT NOT NULL, name TEXT NOT NULL, error TEXT, summary TEXT,
            PRIMARY KEY(batch,code), CHECK(error IS NULL OR summary IS NULL)
         );
         CREATE INDEX stock_pending ON stock_items(batch,ordinal)
            WHERE error IS NULL AND summary IS NULL;
         CREATE TABLE stock_results(
            batch INTEGER NOT NULL, code TEXT NOT NULL, report TEXT NOT NULL,
            PRIMARY KEY(batch,code),
            FOREIGN KEY(batch,code) REFERENCES stock_items(batch,code)
         );",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StockPool {
    id: i64,
    revision: i64,
    name: String,
    members: Vec<DraftMember>,
}

pub fn pools(c: &Connection) -> Result<Vec<StockPool>> {
    let mut q = c.prepare("SELECT id,revision,name,members FROM stock_pools ORDER BY id")?;
    let mut rows = q.query([])?;
    let mut result = vec![];
    while let Some(row) = rows.next()? {
        result.push(StockPool {
            id: row.get(0)?,
            revision: row.get(1)?,
            name: row.get(2)?,
            members: serde_json::from_str(row.get_ref(3)?.as_str()?)?,
        });
    }
    Ok(result)
}

pub fn save_pool(c: &mut Connection, mut pool: StockPool, direct: bool) -> Result<StockPool> {
    pool.name = pool.name.trim().to_owned();
    ensure!(
        !pool.name.is_empty() && pool.name.chars().count() <= 40,
        "标的池名称需为 1–40 个字符"
    );
    ensure!(
        (pool.name == ALL) == direct && (!direct || pool.id == 0),
        "“全部标的”为系统保留名称"
    );
    let mut seen = BTreeSet::new();
    for m in &mut pool.members {
        m.code = m.code.trim().to_owned();
        m.name = m.name.trim().to_owned();
        market::symbol(&m.code)?;
        ensure!(!m.name.is_empty(), "{} 缺少名称", m.code);
        ensure!(seen.insert(&m.code), "标的池内代码重复：{}", m.code);
    }
    let members = serde_json::to_string(&pool.members)?;
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM stock_pools WHERE name=? AND id!=?)",
        params![pool.name, pool.id],
        |r| r.get(0),
    )?;
    ensure!(!exists, "标的池名称已存在");
    // Row zero holds only directly added symbols. Named groups remain independent.
    if direct && pool.revision == 0 {
        tx.execute(
            "INSERT INTO stock_pools(id,revision,name,members) VALUES(0,1,?,?)",
            params![ALL, members],
        )?;
        pool.revision = 1;
    } else if !direct && pool.id == 0 {
        ensure!(pool.revision == 0, "新标的池版本无效");
        tx.execute(
            "INSERT INTO stock_pools(revision,name,members) VALUES(1,?,?)",
            params![pool.name, members],
        )?;
        pool.id = tx.last_insert_rowid();
        pool.revision = 1;
    } else {
        let n = tx.execute(
            "UPDATE stock_pools SET name=?,members=?,revision=revision+1 WHERE id=? AND revision=?",
            params![pool.name, members, pool.id, pool.revision],
        )?;
        ensure!(n == 1, "标的池已更新或删除，请刷新");
        pool.revision += 1;
    }
    tx.commit()?;
    Ok(pool)
}

pub fn delete_pool(c: &Connection, id: i64, revision: i64) -> Result<()> {
    ensure!(
        c.execute(
            "DELETE FROM stock_pools WHERE id>0 AND id=? AND revision=?",
            params![id, revision]
        )? == 1,
        "标的池已更新或删除，请刷新"
    );
    Ok(())
}

fn validate_selection(c: &Connection, pool_id: i64, draft: &ExperimentDraft) -> Result<()> {
    let mut name = (pool_id == 0).then(|| ALL.to_owned());
    let mut available = BTreeMap::new();
    for pool in pools(c)? {
        if pool_id != 0 {
            if pool.id != pool_id {
                continue;
            }
            name = Some(pool.name);
        }
        for m in pool.members {
            available.entry(m.code).or_insert(m.name);
        }
    }
    ensure!(
        name.as_deref() == Some(&draft.name)
            && draft
                .members
                .iter()
                .all(|m| available.get(&m.code) == Some(&m.name)),
        "标的池或所选标的已变更，请刷新后重新选择"
    );
    Ok(())
}

struct Batch {
    id: i64,
    draft: ExperimentDraft,
    context: service::BatchContext,
}

impl Batch {
    fn load(c: &Connection, id: i64) -> Result<Self> {
        let (draft, context): (String, String) = c
            .query_row(
                "SELECT draft,context FROM stock_batches WHERE id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .context("研究批次不存在")?;
        let draft: ExperimentDraft = serde_json::from_str(&draft).context("批次配置损坏")?;
        draft.validate()?;
        let mut q =
            c.prepare("SELECT code,name FROM stock_items WHERE batch=? ORDER BY ordinal")?;
        let mut rows = q.query([id])?;
        for m in &draft.members {
            let row = rows.next()?.context("批次缺少标的")?;
            ensure!(
                row.get_ref(0)?.as_str()? == m.code && row.get_ref(1)?.as_str()? == m.name,
                "批次标的与配置不符"
            );
        }
        ensure!(rows.next()?.is_none(), "批次标的数量与配置不符");
        Ok(Self {
            id,
            draft,
            context: serde_json::from_str(&context).context("批次行情快照损坏")?,
        })
    }
}

struct Task {
    batch: Arc<Batch>,
    member: DraftMember,
}

// A single bounded set of workers is shared by all clients and batches.
// Both NULL means unfinished, including a job interrupted by process exit.
// The database is authoritative; the channel only schedules work in this process.
pub struct Workers(mpsc::Sender<Task>);

impl Workers {
    pub fn start(path: &Path) -> Result<Self> {
        let (send, receive) = mpsc::channel::<Task>();
        let queue = Self(send);
        let c = store::db(path)?;
        let mut q = c.prepare(
            "SELECT batch,code FROM stock_items
             WHERE summary IS NULL AND error IS NULL ORDER BY batch,ordinal",
        )?;
        let mut rows = q.query([])?;
        let mut pending = BTreeMap::<i64, BTreeSet<String>>::new();
        while let Some(row) = rows.next()? {
            pending.entry(row.get(0)?).or_default().insert(row.get(1)?);
        }
        for (id, codes) in pending {
            match Batch::load(&c, id) {
                Ok(batch) => queue.submit(batch, |m| codes.contains(&m.code))?,
                Err(e) => record_failure(
                    &c,
                    id,
                    None,
                    &format!("无法恢复批次，请重新运行整批：{e:#}"),
                )?,
            }
        }
        let receiver = Arc::new(Mutex::new(receive));
        for _ in 0..4 {
            let receiver = receiver.clone();
            let path = path.to_owned();
            std::thread::spawn(move || loop {
                let next = receiver.lock().unwrap().recv();
                let Ok(job) = next else {
                    break;
                };
                let status = std::panic::catch_unwind(|| process(&path, &job))
                    .unwrap_or_else(|_| Err(anyhow::anyhow!("单标的计算异常中断，请重试")));
                if let Err(e) = status {
                    if let Err(err) = store::db(&path).and_then(|c| {
                        record_failure(&c, job.batch.id, Some(&job.member.code), &format!("{e:#}"))
                    }) {
                        eprintln!(
                            "记录研究批次 #{} {} 失败：{err:#}",
                            job.batch.id, job.member.code
                        );
                    }
                }
            });
        }
        Ok(queue)
    }

    fn submit(&self, batch: Batch, selected: impl Fn(&DraftMember) -> bool) -> Result<()> {
        let batch = Arc::new(batch);
        for m in batch.draft.members.iter().filter(|m| selected(m)) {
            self.0
                .send(Task {
                    batch: batch.clone(),
                    member: m.clone(),
                })
                .map_err(|_| anyhow::anyhow!("研究批次工作线程已停止"))?;
        }
        Ok(())
    }

    pub fn run(
        &self,
        c: &mut Connection,
        path: &Path,
        pool_id: i64,
        draft: ExperimentDraft,
    ) -> Result<Value> {
        validate_selection(c, pool_id, &draft)?;
        let context = service::prepare(path, &draft)?;
        let mut summary = json!({
            "pool_id":pool_id,"name":draft.name,"checked":now().to_rfc3339(),
            "capital":draft.capital,"cap":draft.cap,"years":draft.years,"filters":draft.filters,
            "giveback":draft.giveback,"total":draft.members.len(),
            "start":context.begin.to_string(),"asof":context.asof.to_string(),
            "g6_delayed":context.g6_delayed
        });
        // Quote preparation can take long enough for another client to edit the pool.
        let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
        validate_selection(&tx, pool_id, &draft)?;
        tx.execute(
            "INSERT INTO stock_batches(summary,draft,context) VALUES(?,?,?)",
            params![
                summary.to_string(),
                serde_json::to_string(&draft)?,
                serde_json::to_string(&context)?
            ],
        )?;
        let id = tx.last_insert_rowid();
        {
            let mut insert =
                tx.prepare("INSERT INTO stock_items(batch,ordinal,code,name) VALUES(?,?,?,?)")?;
            for (i, m) in draft.members.iter().enumerate() {
                insert.execute(params![id, i, m.code, m.name])?;
            }
        }
        tx.commit()?;
        self.submit(Batch { id, draft, context }, |_| true)?;
        summary["id"] = json!(id);
        summary["completed"] = json!(0);
        summary["failed"] = json!(0);
        Ok(summary)
    }

    pub fn retry(&self, c: &mut Connection, id: i64, code: &str) -> Result<()> {
        let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let n = tx.execute(
            "UPDATE stock_items SET error=NULL WHERE batch=? AND code=? AND error IS NOT NULL",
            params![id, code],
        )?;
        ensure!(n == 1, "该标的不存在或不处于失败状态");
        let batch = Batch::load(&tx, id)?;
        tx.commit()?;
        self.submit(batch, |m| m.code == code)
    }
}

fn record_failure(c: &Connection, id: i64, code: Option<&str>, error: &str) -> Result<()> {
    // Retry this terminal update after SQLite's busy timeout, never rerun the study.
    loop {
        match c.execute(
            "UPDATE stock_items SET error=?1 WHERE batch=?2 AND (?3 IS NULL OR code=?3)
             AND summary IS NULL AND error IS NULL",
            params![error, id, code],
        ) {
            Ok(_) => return Ok(()),
            Err(e)
                if matches!(
                    e.sqlite_error_code(),
                    Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
                ) =>
            {
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

fn process(path: &Path, task: &Task) -> Result<()> {
    let b = &task.batch;
    let report = service::run_member(path, &b.context, &b.draft, &task.member)?;
    let summary = service::summarize(&report)?;
    let body = serde_json::to_string(&report)?;
    let mut c = store::db(path)?;
    let tx = c.transaction()?;
    tx.execute(
        "INSERT INTO stock_results(batch,code,report) VALUES(?,?,?)",
        params![b.id, task.member.code, body],
    )?;
    tx.execute(
        "UPDATE stock_items SET summary=? WHERE batch=? AND code=?",
        params![serde_json::to_string(&summary)?, b.id, task.member.code],
    )?;
    tx.commit()?;
    Ok(())
}

const BATCHES: &str = "SELECT b.id,b.summary,count(i.error)+count(i.summary),count(i.error)
                     FROM stock_batches b JOIN stock_items i ON b.id=i.batch";

fn batch_summary(row: &Row<'_>) -> Result<Value> {
    let mut summary: Value = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
    summary["id"] = row.get::<_, i64>(0)?.into();
    summary["completed"] = row.get::<_, i64>(2)?.into();
    summary["failed"] = row.get::<_, i64>(3)?.into();
    Ok(summary)
}

pub fn batches(c: &Connection) -> Result<Vec<Value>> {
    let mut q = c.prepare(&format!("{BATCHES} GROUP BY b.id ORDER BY b.id DESC"))?;
    let mut rows = q.query([])?;
    let mut result = vec![];
    while let Some(row) = rows.next()? {
        result.push(batch_summary(row)?);
    }
    Ok(result)
}

pub fn detail(c: &mut Connection, id: i64) -> Result<Value> {
    let tx = c.transaction()?;
    let mut q = tx.prepare(&format!("{BATCHES} WHERE b.id=? GROUP BY b.id"))?;
    let mut rows = q.query([id])?;
    let mut data = batch_summary(rows.next()?.context("研究批次不存在")?)?;
    let mut items = vec![];
    let mut q = tx.prepare(
        "SELECT code,name,error,summary FROM stock_items WHERE batch=? ORDER BY ordinal",
    )?;
    let mut rows = q.query([id])?;
    while let Some(row) = rows.next()? {
        let summary: Option<String> = row.get(3)?;
        let summary: Option<service::StockSummary> =
            summary.as_deref().map(serde_json::from_str).transpose()?;
        items.push(
            json!({"code":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,
            "error":row.get::<_,Option<String>>(2)?,"summary":summary}),
        );
    }
    data["items"] = Value::Array(items);
    Ok(data)
}

pub fn result(c: &Connection, id: i64, code: &str) -> Result<Value> {
    let body: String = c
        .query_row(
            "SELECT report FROM stock_results WHERE batch=? AND code=?",
            params![id, code],
            |row| row.get(0),
        )
        .optional()?
        .context("该标的尚无成功结果")?;
    let report: Report<ExperimentDraft> = serde_json::from_str(&body)?;
    let hold = service::buy_and_hold(&report)?;
    Ok(json!({"report":report,"hold":hold}))
}

#[test]
fn failure_is_recorded_after_write_lock_timeout() -> Result<()> {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};
    static BLOCKED: AtomicBool = AtomicBool::new(false);
    let path = std::env::temp_dir().join(format!("stock-write-lock-{}.db", std::process::id()));
    store::init(&path)?;
    let mut c = store::db(&path)?;
    c.execute_batch(
        "INSERT INTO stock_batches VALUES(1,'{}','{}','{}');
         INSERT INTO stock_items(batch,ordinal,code,name) VALUES(1,0,'510300','甲'),(1,1,'510500','乙');"
    )?;
    let writer = store::db(&path)?;
    // Return SQLITE_BUSY immediately rather than waiting the production 10 s.
    writer.busy_handler(Some(|_| {
        BLOCKED.store(true, Ordering::Release);
        false
    }))?;
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let update = std::thread::spawn(move || record_failure(&writer, 1, Some("510300"), "行情失败"));
    let start = Instant::now();
    while !BLOCKED.load(Ordering::Acquire) && start.elapsed() < Duration::from_secs(3) {
        std::thread::sleep(Duration::from_millis(2));
    }
    tx.commit()?;
    update.join().unwrap()?;
    assert!(BLOCKED.load(Ordering::Acquire));
    let result = detail(&mut c, 1)?;
    assert_eq!(result["failed"], 1);
    assert_eq!(result["items"][0]["error"], "行情失败");
    assert!(result["items"][1]["error"].is_null());
    drop(c);
    std::fs::remove_file(path)?;
    Ok(())
}
