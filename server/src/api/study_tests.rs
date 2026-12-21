use super::*;
use crate::market::QuoteSet;
use chrono::Days;
use serde_json::json;
use std::time::{Duration, Instant};

fn request(s: &Server, method: &str, args: Value) -> Result<Value> {
    dispatch(
        s,
        serde_json::from_value(json!({"method":method,"args":args}))?,
    )
}

fn save(s: &Server, pool: &Value) -> Result<Value> {
    request(s, "save_stock_pool", json!({"pool":pool}))
}

#[test]
fn pools_are_versioned_independent_and_ordered_by_creation() -> Result<()> {
    let path = std::env::temp_dir().join(format!("stock-pools-{}.db", std::process::id()));
    let s = Server::new(path.clone(), String::new())?;
    let portfolios = request(&s, "portfolios", json!({}))?;
    let empty = json!({"id":0,"revision":0,"name":" 第一个池 ","members":[]});
    let mut first = save(&s, &empty)?;
    assert_eq!(first["name"], "第一个池");
    assert_eq!(first["revision"], 1);
    assert!(save(&s, &empty).is_err());
    let mut invalid = empty.clone();
    for name in ["  ", "全部标的", &"字".repeat(41)] {
        invalid["name"] = json!(name);
        assert!(save(&s, &invalid).is_err());
    }
    let stock = json!({"code":"510300","name":"原名"});
    invalid["name"] = json!("无效");
    for members in [
        json!([stock, stock]),
        json!([{"code":"123","name":"代码错误"}]),
        json!([{"code":"510300","name":" "}]),
    ] {
        invalid["members"] = members;
        assert!(save(&s, &invalid).is_err());
    }
    let mut other = empty.clone();
    other["name"] = json!("其他池");
    other["members"] = json!([{"code":"510300","name":"其他池的名称"}]);
    let second = save(&s, &other)?;
    first["members"] = json!([stock]);
    first["name"] = json!("已改名");
    let changed = save(&s, &first)?;
    assert_eq!(changed["revision"], 2);
    assert!(save(&s, &first).is_err());
    assert!(request(
        &s,
        "delete_stock_pool",
        json!({"id":first["id"],"revision":1})
    )
    .is_err());
    assert_eq!(
        request(&s, "stock_pools", json!({}))?,
        json!([changed, second])
    );
    assert_eq!(request(&s, "portfolios", json!({}))?, portfolios);
    drop(s);
    std::fs::remove_file(path)?;
    Ok(())
}

fn finished(s: &Server, id: &Value) -> Result<Value> {
    let start = Instant::now();
    loop {
        let detail = request(s, "stock_batch", json!({"id":id}))?;
        if detail["completed"] == detail["total"] {
            return Ok(detail);
        }
        ensure!(
            start.elapsed() < Duration::from_secs(8),
            "批次未完成：{detail}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn direct_research_needs_no_group_or_portfolio() -> Result<()> {
    let path = std::env::temp_dir().join(format!("direct-{}.db", std::process::id()));
    let s = Server::new(path, String::new())?;
    let before = request(&s, "portfolios", json!({}))?;
    let item = json!({"name":"独立研究","code":"000333"});
    let pool = json!({"id":0,"revision":0,"name":"全部标的","members":[item]});
    let added = request(&s, "save_stock_pool", json!({"pool":pool,"direct":true}))?;
    assert_eq!(added["id"], 0);
    assert_eq!(request(&s, "stock_pools", json!({}))?, json!([added]));
    assert!(request(&s, "save_stock_pool", json!({"pool":pool,"direct":true})).is_err());
    assert_eq!(request(&s, "portfolios", json!({}))?, before);
    Ok(())
}

fn cached_quotes(c: &rusqlite::Connection) -> Result<Vec<Bar>> {
    let end = service::close_cutoff(now());
    let bars = [
        (11., 10.),
        (10., 9.),
        (9., 10.5),
        (10.6, 10.7),
        (10.4, 9.5),
        (9.4, 10.),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, (open, close))| Bar {
        date: (end - Days::new(5 - i as u64)).to_string(),
        open,
        close,
        high: f64::max(open, close),
        low: f64::min(open, close),
        volume: 100.,
    })
    .collect::<Vec<_>>();
    for symbol in ["sh000001", "sh510300", "sh510500"] {
        let mut quote = QuoteSet {
            symbol: symbol.into(),
            name: symbol.into(),
            source: "fixture".into(),
            from: "2000-01-01".into(),
            through: end.to_string(),
            actions: Default::default(),
            latest_ex_date: None,
            invalid_days: vec![],
            bars: bars.clone(),
        };
        if symbol == "sh510500" {
            // A malformed timestamp fails before any vendor request.
            quote.from = "invalid".into();
        }
        store::cache_put(c, &quote, None)?;
    }
    Ok(bars)
}

#[test]
fn stock_batch_rechecks_the_selected_name_after_preparation() -> Result<()> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static BLOCKED: AtomicBool = AtomicBool::new(false);
    let path = std::env::temp_dir().join(format!("stock-race-{}.db", std::process::id()));
    let s = Server::new(path.clone(), String::new())?;
    let mut c = store::db(&path)?;
    cached_quotes(&c)?;
    let a = json!({"code":"510300","name":"甲"});
    let pool = save(&s, &json!({"id":0,"revision":0,"name":"池","members":[a]}))?;
    let draft = serde_json::from_value(json!({"name":"池","members":[a],"years":1,
        "capital":100000.0,"cap":10000.0,"filters":[false,false],"giveback":0}))?;
    let mut runner = store::db(&path)?;
    runner.busy_handler(Some(|_| {
        BLOCKED.store(true, Ordering::Release);
        std::thread::sleep(Duration::from_millis(2));
        true
    }))?;
    // The initial read sees the original name. Commit the new name just as
    // the batch is ready to write, after its common calendar has been prepared.
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute(
        "UPDATE stock_pools SET members=json_set(members,'$[0].name','新名称')",
        [],
    )?;
    let id = pool["id"].as_i64().unwrap();
    let run_path = path.clone();
    let run = std::thread::spawn(move || s.studies.run(&mut runner, &run_path, id, draft));
    let start = Instant::now();
    while !BLOCKED.load(Ordering::Acquire) && start.elapsed() < Duration::from_secs(3) {
        std::thread::sleep(Duration::from_millis(2));
    }
    tx.commit()?;
    let err = run.join().unwrap().unwrap_err();
    assert!(BLOCKED.load(Ordering::Acquire));
    assert!(err.to_string().contains("已变更"));
    assert!(studies::batches(&c)?.is_empty());
    drop(c);
    std::fs::remove_file(path)?;
    Ok(())
}

#[test]
fn stock_batch_freezes_rules_recovers_and_only_retries_failed_rows() -> Result<()> {
    let path = std::env::temp_dir().join(format!("stock-batch-{}.db", std::process::id()));
    let s = Server::new(path.clone(), String::new())?;
    let c = store::db(&path)?;
    let bars = cached_quotes(&c)?;
    let a = json!({"code":"510300","name":"甲"});
    let b = json!({"code":"510500","name":"乙"});
    let pool = save(
        &s,
        &json!({"id":0,"revision":0,"name":"原始池","members":[a,b]}),
    )?;
    let alias = json!({"code":"510300","name":"甲别名"});
    save(
        &s,
        &json!({"id":0,"revision":0,"name":"另一池","members":[alias]}),
    )?;
    let draft = json!({"name":"原始池","members":[a,b],"years":1,"capital":100000.0,
        "cap":10000.0,"filters":[false,false],"giveback":0});
    let run = |pool_id: &Value, d: &Value| {
        request(&s, "run_stock_batch", json!({"pool_id":pool_id,"draft":d}))
    };
    let mut invalid = draft.clone();
    invalid["mode"] = json!("half");
    assert!(run(&pool["id"], &invalid).is_err());
    let mut all = draft.clone();
    all["name"] = json!("全部标的");
    all["members"] = json!([alias]);
    assert!(run(&json!(0), &all).is_err());
    all["members"] = json!([a]);
    let single = run(&json!(0), &all)?;
    let one = finished(&s, &single["id"])?;
    let batch = run(&pool["id"], &draft)?;
    let id = &batch["id"];
    assert_eq!(batch["asof"], bars.last().unwrap().date);
    assert_eq!(batch["completed"], 0);
    assert_eq!(batch["total"], 2);
    let detail = finished(&s, id)?;
    assert_eq!(detail["failed"], 1);
    assert_eq!(detail["items"][0]["summary"], one["items"][0]["summary"]);
    assert!(detail["items"][1]["summary"].is_null());
    assert!(detail["items"][1]["error"]
        .as_str()
        .unwrap()
        .contains("510500"));
    let get = |s: &Server, code: &str| request(s, "stock_result", json!({"id":id,"code":code}));
    let original = get(&s, "510300")?;
    assert_eq!(original["report"]["portfolio"]["members"], json!([a]));
    assert_eq!(original["report"]["portfolio"]["capital"], draft["capital"]);
    assert_eq!(original["hold"].as_array().unwrap().len(), bars.len());
    assert!(get(&s, "510500").is_err());
    let mut edited = pool.clone();
    edited["name"] = json!("编辑后");
    edited["members"] = json!([]);
    let edited = save(&s, &edited)?;
    assert!(run(&pool["id"], &draft).is_err());
    request(
        &s,
        "delete_stock_pool",
        json!({"id":edited["id"],"revision":edited["revision"]}),
    )?;
    // Change the live benchmark after taking the snapshot. Only the failed
    // symbol may use a new quote; its original date range and basis must stay.
    for symbol in ["sh000001", "sh510500"] {
        let old = store::cache(&c, symbol)?.unwrap();
        let mut quote = old.clone();
        quote.from = "2000-01-01".into();
        if symbol == "sh000001" {
            quote.bars[0].close = 77.;
        }
        store::cache_put(&c, &quote, Some(&old))?;
    }
    let retry = |code: &str| request(&s, "retry_stock", json!({"id":id,"code":code}));
    assert!(retry("510300").is_err());
    assert_eq!(retry("510500")?, Value::Null);
    assert!(retry("510500").is_err());
    let complete = finished(&s, id)?;
    assert_eq!(complete["failed"], 0);
    assert_eq!(complete["name"], draft["name"]);
    assert_eq!(complete["checked"], batch["checked"]);
    assert_eq!(
        complete["items"][1]["summary"],
        complete["items"][0]["summary"]
    );
    assert_eq!(get(&s, "510300")?, original);
    let retried = get(&s, "510500")?;
    assert_eq!(retried["report"]["basis"], original["report"]["basis"]);
    let history = request(&s, "stock_batches", json!({}))?;
    assert_eq!(history[0]["id"], *id);
    assert_eq!(history[0]["completed"], 2);
    assert!(history[0].get("items").is_none());
    assert!(complete["items"][0].get("report").is_none());
    for table in [
        "runs",
        "journal",
        "strategy_signals",
        "experiments",
        "mail_outbox",
        "monitor_rounds",
    ] {
        assert_eq!(
            c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, u32>(0))?,
            0
        );
    }
    drop(s);
    // Recreate the committed state just before the second worker finished.
    c.execute(
        "DELETE FROM stock_results WHERE batch=? AND code='510500'",
        [id.as_i64().unwrap()],
    )?;
    c.execute(
        "UPDATE stock_items SET summary=NULL WHERE batch=? AND code='510500'",
        [id.as_i64().unwrap()],
    )?;
    // A second unfinished batch has lost its calendar snapshot. Its previous
    // success must remain readable while the healthy batch resumes.
    c.execute(
        "INSERT INTO stock_batches(summary,draft,context) SELECT summary,draft,'broken'
         FROM stock_batches WHERE id=?",
        [id.as_i64().unwrap()],
    )?;
    let broken = c.last_insert_rowid();
    c.execute(
        "INSERT INTO stock_items SELECT ?,ordinal,code,name,error,summary
         FROM stock_items WHERE batch=?",
        [broken, id.as_i64().unwrap()],
    )?;
    c.execute(
        "INSERT INTO stock_results SELECT ?,code,report FROM stock_results WHERE batch=?",
        [broken, id.as_i64().unwrap()],
    )?;
    let restarted = Server::new(path.clone(), String::new())?;
    assert_eq!(finished(&restarted, id)?, complete);
    assert_eq!(get(&restarted, "510300")?, original);
    let damaged = finished(&restarted, &json!(broken))?;
    assert_eq!(damaged["failed"], 1);
    assert_eq!(damaged["items"][0], complete["items"][0]);
    assert!(damaged["items"][1]["error"]
        .as_str()
        .unwrap()
        .contains("快照损坏"));
    assert_eq!(
        request(
            &restarted,
            "stock_result",
            json!({"id":broken,"code":"510300"})
        )?,
        original
    );
    assert!(request(
        &restarted,
        "retry_stock",
        json!({"id":broken,"code":"510500"})
    )
    .is_err());
    assert_eq!(finished(&restarted, &json!(broken))?, damaged);
    c.execute("UPDATE stock_results SET report='unreadable'", [])?;
    let recovered = request(&restarted, "stock_batches", json!({}))?;
    assert_eq!(recovered[0]["failed"], 1);
    assert_eq!(
        &recovered.as_array().unwrap()[1..],
        history.as_array().unwrap()
    );
    assert_eq!(
        request(&restarted, "stock_batch", json!({"id":id}))?,
        complete
    );
    drop(restarted);
    drop(c);
    std::fs::remove_file(path)?;
    Ok(())
}
