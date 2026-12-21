use crate::{experiments, model::*, rounds, service, signals, spot, store, studies, Server};
use anyhow::{ensure, Context, Result};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    Json,
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{to_value, Value};
use std::sync::Arc;
use subtle::ConstantTimeEq;

#[derive(Deserialize)]
#[serde(
    tag = "method",
    content = "args",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum Request {
    Portfolios {},
    Overview {},
    RefreshMonitor {
        id: i64,
        revision: i64,
    },
    SavePortfolio {
        portfolio: Portfolio,
        track: bool,
    },
    DeletePortfolio {
        id: i64,
        revision: i64,
    },
    Ledger {
        id: i64,
        round: String,
    },
    Rounds {
        id: i64,
    },
    LastRun {
        id: i64,
        round: String,
    },
    Signals {
        key: Option<String>,
        id: Option<i64>,
        round: Option<String>,
    },
    SetSignalRead {
        key: String,
        read: bool,
    },
    MarkSignalsRead {
        keys: Vec<String>,
    },
    MemberCache {
        id: i64,
    },
    MemberQuote {
        code: String,
    },
    StockHistory {
        code: String,
        end: NaiveDate,
    },
    SpotQuotes {
        codes: Vec<String>,
    },
    BenchmarkCloses {
        symbol: String,
        start: NaiveDate,
        end: NaiveDate,
    },
    ListedCodes {
        codes: Vec<String>,
    },
    SearchStocks {
        keyword: String,
    },
    Resolve {
        code: String,
    },
    RunExperiment {
        draft: ResearchDraft,
        years: Option<u32>,
        reuse: Option<bool>,
    },
    Experiments(experiments::Query),
    ExperimentYearValue {
        id: i64,
    },
    UpdateExperiment {
        id: i64,
        name: Option<String>,
        favorite: Option<bool>,
    },
    DeleteExperiment {
        id: i64,
    },
    CompareExperiments {
        ids: Vec<i64>,
    },
    Experiment {
        id: i64,
    },
    StockPools {},
    SaveStockPool {
        #[serde(default)]
        direct: bool,
        pool: studies::StockPool,
    },
    DeleteStockPool {
        id: i64,
        revision: i64,
    },
    RunStockBatch {
        pool_id: i64,
        draft: ExperimentDraft,
    },
    StockBatches {},
    StockBatch {
        id: i64,
    },
    RetryStock {
        id: i64,
        code: String,
    },
    StockResult {
        id: i64,
        code: String,
    },
}

pub async fn handle(
    State(s): State<Arc<Server>>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Json<Value>, (StatusCode, String)> {
    let token = headers
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    if !bool::from(token.as_bytes().ct_eq(s.token.as_bytes())) {
        return Err((StatusCode::UNAUTHORIZED, "服务访问令牌无效".into()));
    }
    tokio::task::spawn_blocking(move || dispatch(&s, request))
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "服务任务中断".into()))?
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("{e:#}")))
}

// Derive the comparison from the saved snapshot on both fresh runs and reads.
// No live prices or writes are required to display a previously saved experiment.
fn experiment_detail(experiment: experiments::Experiment) -> Result<Value> {
    let mut result = to_value(&experiment)?;
    let report = &experiment.report;
    if let ResearchDraft::Reversal(p) = &report.portfolio {
        match service::reversal_hold(p, &report.replay) {
            Ok(curve) => result["report"]["hold"] = to_value(curve)?,
            Err(e) => result["report"]["hold_error"] = Value::String(format!("{e:#}")),
        }
    }
    Ok(result)
}

fn dispatch(s: &Server, request: Request) -> Result<Value> {
    use Request::*;
    let mut c = store::db(&s.database)?;
    Ok(match request {
        Portfolios {} => to_value(store::list(&c)?)?,
        Overview {} => to_value(store::dashboard(&c)?)?,
        RefreshMonitor { id, revision } => {
            let p = store::get(&c, id)?;
            ensure!(p.started.is_some(), "组合已停止运行");
            ensure!(p.revision == revision, "组合已变更，请重新刷新");
            ensure!(crate::monitor::execute(s, &p, None)?, "本组合正在计算");
            Value::Null
        }
        SavePortfolio { portfolio, track } => {
            let (p, activated) = store::save(&mut c, portfolio, track)?;
            if activated {
                let sync = service::monitor(&s.database, p.clone())
                    .and_then(|r| store::commit_monitor(&mut c, &r));
                if let Err(e) = sync {
                    store::activation_failed(&c, &p, &format!("{e:#}"))?;
                }
            }
            to_value(p)?
        }
        DeletePortfolio { id, revision } => {
            let busy = s.busy.lock().unwrap();
            ensure!(!busy.contains(&id), "该组合正在计算");
            store::delete_portfolio(&mut c, id, revision)?;
            Value::Null
        }
        Rounds { id } => to_value(rounds::list(&c, id)?)?,
        Ledger { id, round } => to_value(store::journal(&c, id, &round)?)?,
        LastRun { id, round } => to_value(store::latest_monitor(&c, id, &round)?)?,
        Signals { id, round, key } => to_value(signals::list(
            &c,
            id,
            round.as_deref(),
            key.as_deref(),
            None,
        )?)?,
        SetSignalRead { key, read } => {
            signals::set_read(&c, &key, read)?;
            Value::Null
        }
        MarkSignalsRead { keys } => {
            signals::mark_read(&c, &keys)?;
            Value::Null
        }
        MemberCache { id } => to_value(service::member_cache(&s.database, id)?)?,
        StockHistory { code, end } => to_value(crate::market::stock_history(&code, end)?)?,
        MemberQuote { code } => to_value(service::member_quote(&s.database, &code)?)?,
        SpotQuotes { codes } => to_value(spot::quotes(codes)?)?,
        BenchmarkCloses { symbol, start, end } => {
            to_value(service::benchmark_closes(&s.database, &symbol, start, end)?)?
        }
        ListedCodes { codes } => to_value(spot::listed_codes(codes)?)?,
        SearchStocks { keyword } => {
            let mut stocks = crate::market::search_stocks(&keyword)?;
            let listed = spot::listed_codes(stocks.iter().map(|s| s.code.clone()).collect())?;
            stocks.retain(|s| listed.contains(&s.code));
            to_value(stocks)?
        }
        Resolve { code } => {
            ensure!(
                spot::listed_codes(vec![code.clone()])?.contains(&code),
                "{code} 已退市，无法添加"
            );
            let today = now().date_naive();
            let q = crate::market::refresh(
                &crate::market::client()?,
                &crate::market::symbol(&code)?,
                today - chrono::Days::new(20),
                today,
                None,
            )?;
            ensure!(!q.name.is_empty(), "名称解析失败");
            to_value(Member {
                code,
                name: q.name,
                joined: today.to_string(),
            })?
        }
        RunExperiment {
            mut draft,
            years,
            reuse,
        } => {
            // Older clients and stored snapshots carry the window inside the portfolio.
            ensure!(
                years.is_none() || draft.years() == 0,
                "请勿重复指定回测区间"
            );
            let years = match years.unwrap_or_else(|| draft.years()) {
                0 => 10, // Older clients used zero for an unrestricted replay.
                n => n,
            };
            match &mut draft {
                ResearchDraft::Reversal(p) => {
                    p.name = p.name.trim().to_owned();
                    p.years = years;
                    p.validate()?;
                }
                ResearchDraft::Balance(p) => {
                    p.name = p.name.trim().to_owned();
                    p.years = years;
                    p.validate()?;
                }
            }
            if reuse.unwrap_or(true) {
                if let Some(saved) = experiments::cached(&c, &draft)? {
                    let mut result = experiment_detail(saved)?;
                    result["reused"] = Value::Bool(true);
                    return Ok(result);
                }
            }
            let report = service::run_experiment(&s.database, draft)?;
            let id = experiments::save(&c, &report)?;
            let (name, favorite) = c.query_row(
                "SELECT name,favorite FROM experiment_index WHERE id=?",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            experiment_detail(experiments::Experiment {
                id,
                name,
                favorite,
                version: EXPERIMENT_VERSION,
                report,
            })?
        }
        Experiments(query) => experiments::list(&mut c, query)?,
        ExperimentYearValue { id } => {
            let portfolio: String = c.query_row(
                "SELECT json_extract(body,'$.portfolio') FROM experiments
                 WHERE id=? AND merged_into IS NULL",
                [id],
                |row| row.get(0),
            )?;
            let mut draft: ResearchDraft = serde_json::from_str(&portfolio)?;
            match &mut draft {
                ResearchDraft::Reversal(p) => p.years = 1,
                ResearchDraft::Balance(p) => p.years = 1,
            }
            if let Some(saved) = experiments::cached(&c, &draft)? {
                let equity = saved.report.replay.equity;
                to_value(equity.last().context("回测权益为空")?.value)?
            } else {
                let report = service::run_experiment(&s.database, draft)?;
                // A concurrent refresh wins. A deleted experiment must not be recreated.
                c.execute(
                    "INSERT INTO experiment_periods(experiment,years,version,body)
                     SELECT id,1,?,? FROM experiment_index WHERE id=? AND config IS NOT NULL
                     ON CONFLICT(experiment,years) DO UPDATE SET version=excluded.version,body=excluded.body
                     WHERE experiment_periods.version < excluded.version",
                    rusqlite::params![EXPERIMENT_VERSION, serde_json::to_string(&report)?, id],
                )?;
                to_value(c.query_row(
                    "SELECT json_extract(body,'$.equity[#-1].value') FROM experiment_periods
                     WHERE experiment=? AND years=1",
                    [id],
                    |r| r.get::<_, f64>(0),
                )?)?
            }
        }
        Experiment { id } => experiment_detail(experiments::get(&c, id)?)?,
        UpdateExperiment { id, name, favorite } => experiments::update(&c, id, name, favorite)?,
        DeleteExperiment { id } => {
            experiments::delete(&c, id)?;
            Value::Null
        }
        CompareExperiments { ids } => experiments::compare(&mut c, &ids)?,
        StockPools {} => to_value(studies::pools(&c)?)?,
        SaveStockPool { pool, direct } => to_value(studies::save_pool(&mut c, pool, direct)?)?,
        DeleteStockPool { id, revision } => {
            studies::delete_pool(&c, id, revision)?;
            Value::Null
        }
        RunStockBatch { pool_id, draft } => s.studies.run(&mut c, &s.database, pool_id, draft)?,
        StockBatches {} => to_value(studies::batches(&c)?)?,
        StockBatch { id } => studies::detail(&mut c, id)?,
        RetryStock { id, code } => {
            s.studies.retry(&mut c, id, &code)?;
            Value::Null
        }
        StockResult { id, code } => studies::result(&c, id, &code)?,
    })
}

#[cfg(test)]
mod study_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::market::QuoteSet;
    use chrono::Days;
    use serde_json::json;

    #[test]
    fn monitor_rounds_isolate_signals_fills_and_mail_across_restarts() -> Result<()> {
        let s = Server::new(
            std::env::temp_dir().join(format!("round-api-{}.db", std::process::id())),
            String::new(),
        )?;
        let mut c = store::db(&s.database)?;
        let request = |method: &str, args: Value| {
            dispatch(
                &s,
                serde_json::from_value(json!({"method":method,"args":args}))?,
            )
        };
        let today = now().date_naive();
        let codes = ["159919", "512100", "512800", "159928", "515000"];
        let mut allocations = json!({});
        for (i, code) in codes.iter().enumerate() {
            allocations[*code] = json!({"target":([30,25,20,15,10][i]),"threshold":5});
        }
        let members =
            codes.map(|code| json!({"code":code,"name":format!("ETF {code}"),"joined":""}));
        let input = json!({"name":"五只 ETF","members":members,"id":0,"revision":0,
            "capital":120000.0,"years":1,"mode":"full","allocations":allocations,
            "started":"2020-01-01T00:00:00+08:00","ended":"伪造"});
        let saved = request("save_portfolio", json!({"portfolio":input,"track":false}))?;
        let inactive = json!({"id":saved["id"],"revision":saved["revision"]});
        assert!(request("refresh_monitor", inactive.clone())
            .unwrap_err()
            .to_string()
            .contains("已停止"));
        assert!(saved["started"].is_null() && saved["ended"].is_null());
        let (p, activated) = store::save(&mut c, serde_json::from_value(saved)?, true)?;
        assert!(activated);
        let id = p.id;
        assert!(request("refresh_monitor", inactive)
            .unwrap_err()
            .to_string()
            .contains("已变更"));
        s.busy.lock().unwrap().insert(id);
        assert!(
            request("refresh_monitor", json!({"id":id,"revision":p.revision}))
                .unwrap_err()
                .to_string()
                .contains("正在计算")
        );
        s.busy.lock().unwrap().remove(&id);
        let t = p.started.as_deref().unwrap();
        let ResearchDraft::Balance(draft) = ResearchDraft::from(&p) else {
            unreachable!()
        };
        let replay = |count: usize| -> Result<Report<Portfolio>> {
            let mut bars = History::new();
            for (i, code) in codes.iter().enumerate() {
                let open = [3., 2., 2., 3., 2.][i];
                let peak = [2.8, 1.92, 1.9, 2.8, 3.][i];
                let next = [3., 2., 2., 3., 3.][i];
                let high = [3., 2., 2., 3., 6.][i];
                let prices = [(open, peak), (next, next), (next, high)];
                let series = prices
                    .into_iter()
                    .take(count)
                    .enumerate()
                    .map(|(j, (open, close))| Bar {
                        date: (today + Days::new(j as u64)).to_string(),
                        open,
                        close,
                        high: f64::max(open, close),
                        low: f64::min(open, close),
                        volume: 100_000.,
                    })
                    .collect::<Vec<_>>();
                bars.insert((*code).into(), series);
            }
            let index = bars[codes[0]].clone();
            Ok(Report {
                portfolio: p.clone(),
                replay: crate::balance::replay(
                    &draft,
                    bars,
                    &index,
                    &today.to_string(),
                    true,
                    Default::default(),
                )?,
            })
        };
        let first = replay(1)?;
        let scope = json!({"id":id,"round":t});
        assert!(request("last_run", json!({"id":id})).is_err());
        assert!(request("ledger", json!({"id":id})).is_err());
        assert!(request("signals", json!({"round":t})).is_err());
        let mut edit = p.clone();
        edit.capital += 5000.;
        assert!(store::save(&mut c, edit.clone(), true).is_err());
        assert!(store::save(&mut c, edit, false).is_err());
        assert!(!store::save(&mut c, p.clone(), true)?.1);
        c.execute_batch("CREATE TRIGGER reject_snapshot BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT,'test'); END;")?;
        assert!(store::commit_monitor(&mut c, &first).is_err());
        c.execute_batch("DROP TRIGGER reject_snapshot")?;
        for table in [
            "journal",
            "strategy_signals",
            "checks",
            "mail_outbox",
            "runs",
        ] {
            assert_eq!(
                c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, u32>(0))?,
                0
            );
        }
        assert!(request("rounds", json!({"id":id}))?[0]["asof"].is_null());
        let delayed = store::db(&s.database)?;
        store::activation_failed(&delayed, &p, "首次同步失败")?;
        assert_eq!(
            rounds::list(&c, id)?[0].error.as_deref(),
            Some("启用时同步信号失败：首次同步失败")
        );
        let mut prior = first.replay.bars[codes[0]][0].clone();
        prior.date = (today - Days::new(1)).to_string();
        let pre_close = Report {
            portfolio: p.clone(),
            replay: crate::balance::replay(
                &draft,
                History::new(),
                &[prior],
                &today.to_string(),
                true,
                Default::default(),
            )?,
        };
        assert!(store::commit_monitor(&mut c, &pre_close)?.is_empty());
        assert!(rounds::list(&c, id)?[0].error.is_none());
        assert!(store::dashboard(&c)?[0].error.is_none());
        store::check_status(&delayed, &p, today, "今日收盘失败")?;
        store::activation_failed(&delayed, &p, "迟到的启用错误")?;
        assert!(store::commit_monitor(&mut c, &pre_close)?.is_empty());
        assert_eq!(
            rounds::list(&c, id)?[0].error.as_deref(),
            Some("今日收盘失败")
        );
        assert_eq!(store::commit_monitor(&mut c, &first)?.len(), 2);
        // The second worker started before the successful close and completed later.
        store::activation_failed(&delayed, &p, "迟到的启用错误")?;
        store::check_status(&delayed, &p, today, "迟到的收盘错误")?;
        assert!(rounds::list(&c, id)?[0].error.is_none());
        assert!(store::dashboard(&c)?[0].error.is_none());
        drop(delayed);
        assert!(store::commit_monitor(&mut c, &first)?.is_empty());
        let rows = request("signals", scope.clone())?;
        assert_eq!(rows.as_array().unwrap().len(), 2);
        let signal = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["kind"] == "rebalance")
            .unwrap();
        let key = signal["key"].as_str().unwrap();
        assert_eq!(signal["status"], "pending");
        assert_eq!(signal["names"]["515000"], "ETF 515000");
        assert!(signal["event"].is_null());
        assert_eq!(signal["plan"]["orders"].as_array().unwrap().len(), 5);
        let mail: String = c.query_row(
            "SELECT body FROM mail_outbox WHERE signal_key=?",
            [key],
            |r| r.get(0),
        )?;
        assert!(mail.contains("卖出 6000.00") && mail.contains("5.00 个百分点"));
        assert_eq!(mail.matches("计划买入").count(), 4);
        let keys = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|s| &s["key"])
            .collect::<Vec<_>>();
        request("mark_signals_read", json!({"keys":keys}))?;
        assert!(request("signals", json!({}))?
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["read"] == true));
        request("set_signal_read", json!({"key":key,"read":false}))?;
        let lookup = || request("signals", json!({"key":key}));
        assert_eq!(lookup()?[0]["read"], false);
        request("set_signal_read", json!({"key":key,"read":true}))?;
        drop(c);
        store::init(&s.database)?;
        let mut c = store::db(&s.database)?;
        let next = replay(2)?;
        assert!(store::commit_monitor(&mut c, &next)?.is_empty());
        assert!(store::commit_monitor(&mut c, &first).is_err());
        store::activation_failed(&c, &p, "启用时收到旧快照")?;
        assert!(rounds::list(&c, id)?[0].error.is_none());
        assert_eq!(request("last_run", scope.clone())?, to_value(&next)?);
        let updated = lookup()?;
        assert_eq!(updated.as_array().unwrap().len(), 1);
        assert_eq!(updated[0]["status"], "filled");
        assert_eq!(updated[0]["read"], true);
        assert_eq!(updated[0]["fills"].as_array().unwrap().len(), 5);
        assert_eq!(updated[0]["fills"][0]["kind"], "模拟卖出");
        assert_eq!(
            request("ledger", scope.clone())?.as_array().unwrap().len(),
            10
        );
        assert!(store::commit_monitor(&mut c, &replay(3)?)?.is_empty());
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM mail_outbox", [], |r| r
                .get::<_, u32>(0))?,
            2
        );
        assert_eq!(request("signals", scope.clone())?[0]["status"], "pending");
        let (mut stopped, _) = store::save(&mut c, p.clone(), false)?;
        assert!(stopped.started.is_none() && stopped.ended.is_some());
        assert_eq!(request("signals", scope.clone())?[0]["status"], "cancelled");
        assert_eq!(lookup()?[0]["status"], "filled");
        stopped.name = "第二轮".into();
        let (second, _) = store::save(&mut c, stopped, true)?;
        assert_ne!(second.started, p.started);
        assert!(second.ended.is_none());
        let fresh = json!({"id":id,"round":second.started});
        assert_eq!(request("ledger", fresh.clone())?, json!([]));
        assert_eq!(request("signals", fresh.clone())?, json!([]));
        assert!(request("last_run", fresh)?.is_null());
        assert!(request("last_run", scope.clone())?["balance"].is_object());
        assert!(store::commit_monitor(&mut c, &next).is_err());
        let history = request("rounds", json!({"id":id}))?;
        assert_eq!(history.as_array().unwrap().len(), 2);
        assert_eq!(history[0]["portfolio"]["name"], "第二轮");
        assert_eq!(history[1]["portfolio"]["name"], p.name);
        assert_eq!(lookup()?[0]["portfolio_name"], p.name);
        let (closed, _) = store::save(&mut c, second, false)?;
        store::delete_portfolio(&mut c, id, closed.revision)?;
        assert_eq!(lookup()?, json!([]));
        assert!(rounds::list(&c, id)?.is_empty());
        drop(c);
        std::fs::remove_file(&s.database)?;
        Ok(())
    }

    #[test]
    fn balance_research_is_strict_and_compares_with_saved_reversals() -> Result<()> {
        let s = Server::new(
            std::env::temp_dir().join(format!("balance-api-{}.db", std::process::id())),
            String::new(),
        )?;
        let c = store::db(&s.database)?;
        let end = service::close_cutoff(now());
        let portfolios = to_value(store::list(&c)?)?;
        // Double A at the second close, rebalance at the third open, and leave
        // the final close's new signal pending. B and the index are flat.
        for symbol in ["sh000001", "sh510300", "sh510500"] {
            let mut bars = vec![];
            for (i, (open, close)) in [(10., 10.), (10., 20.), (20., 20.), (20., 10.)]
                .into_iter()
                .enumerate()
            {
                let (open, close) = if symbol == "sh510300" {
                    (open, close)
                } else {
                    (10., 10.)
                };
                bars.push(Bar {
                    date: (end - Days::new(3 - i as u64)).to_string(),
                    open,
                    close,
                    high: f64::max(open, close),
                    low: f64::min(open, close),
                    volume: 100_000.,
                });
            }
            store::cache_put(
                &c,
                &QuoteSet {
                    symbol: symbol.into(),
                    name: "fixture".into(),
                    source: "fixture".into(),
                    from: crate::market::HISTORY_START.to_string(),
                    through: end.to_string(),
                    actions: Default::default(),
                    latest_ex_date: None,
                    invalid_days: vec![],
                    bars,
                },
                None,
            )?;
        }
        let request = |method: &str, args: Value| {
            dispatch(
                &s,
                serde_json::from_value(json!({"method":method,"args":args}))?,
            )
        };
        let run = |draft: &Value| request("run_experiment", json!({"draft":draft}));
        let draft = json!({
            "name":"平衡","capital":120000.0,"years":1,"mode":"full",
            "members":[{"code":"510500","name":"乙"},{"code":"510300","name":"甲"}],
            "allocations":{"510300":{"target":50.0,"threshold":5.0},
                           "510500":{"target":50.0,"threshold":5.0}}
        });
        let reversal = json!({
            "name":"反转","capital":120000.0,"years":1,"cap":30000.0,
            "filters":[false,false],"giveback":0,"members":draft["members"]
        });
        let mut mixed = draft.clone();
        mixed["cap"] = json!(30000.);
        assert!(run(&mixed).is_err());
        let mut mixed = reversal.clone();
        mixed["mode"] = json!("full");
        assert!(run(&mixed).is_err());
        let first = run(&reversal)?;
        assert!(first["report"].get("balance").is_none());
        let result = run(&draft)?;
        let id = &result["id"];
        let report = &result["report"];
        assert_eq!(report["portfolio"], draft);
        assert_eq!(report["basis"], first["report"]["basis"]);
        assert_eq!(report["balance"]["plans"][0]["kind"], "initial");
        assert_eq!(report["balance"]["plans"][2]["status"], "pending");
        assert_eq!(report["equity"][3]["value"], 133895.);
        assert_eq!(report["balance"]["hold"][3]["value"], 119929.2);
        let list = |strategy: &str| {
            request(
                "experiments",
                json!({
                    "offset":0,"limit":10,"strategy":strategy,"query":"510300","years":1
                }),
            )
        };
        assert!(list("unknown").is_err());
        assert_eq!(list("reversal")?["total"], 1);
        let page = list("balance")?;
        assert_eq!(page["total"], 1);
        let summary = &page["items"][0];
        assert_eq!(summary["strategy"], "balance");
        assert_eq!(summary["trade_count"], 4);
        assert_eq!(summary["plan_count"], 2);
        assert_eq!(summary["hold_value"], 119929.2);
        assert_eq!(summary["value"], 133895.);
        assert_eq!(summary["mode"], "full");
        assert_eq!(summary["allocations"], draft["allocations"]);
        for key in ["cap", "giveback", "filters"] {
            assert!(summary.get(key).is_none());
        }
        let comparison = request("compare_experiments", json!({"ids":[id,first["id"]]}))?;
        assert_eq!(comparison[0]["summary"], *summary);
        assert_eq!(comparison[0]["members"], draft["members"]);
        for key in ["wins", "closed"] {
            assert_eq!(comparison[0].get(key), Some(&Value::Null));
            assert_eq!(comparison[1][key], 0);
        }
        let mut passive = draft.clone();
        for code in ["510300", "510500"] {
            passive["allocations"][code]["threshold"] = json!(0.0);
        }
        let held = run(&passive)?;
        assert_eq!(
            held["report"]["balance"]["plans"].as_array().unwrap().len(),
            1
        );
        assert_eq!(held["report"]["balance"]["hold"], held["report"]["equity"]);
        assert_eq!(
            request("experiment", json!({"id":held["id"]}))?["report"]["portfolio"],
            passive
        );
        // A short suspension is reported by the engine and retained in the catalog.
        let original = store::cache(&c, "sh510500")?.unwrap();
        let mut partial = original.clone();
        partial.bars[1].volume = 0.;
        store::cache_put(&c, &partial, Some(&original))?;
        let interrupted = request("run_experiment", json!({"draft":draft,"reuse":false}))?;
        assert_eq!(interrupted["id"], *id);
        assert_eq!(interrupted["report"]["notes"].as_array().unwrap().len(), 1);
        let updated = list("balance")?;
        let row = updated["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == *id)
            .unwrap();
        assert_eq!(row["warning_count"], 1);

        // The default window starts at the first joint open, including after a suspension.
        let mut late = partial.clone();
        late.bars.remove(0);
        store::cache_put(&c, &late, Some(&partial))?;
        let mut full = draft.clone();
        full.as_object_mut().unwrap().remove("years");
        let all = run(&full)?;
        assert_eq!(all["id"], *id);
        assert_eq!(all["report"]["portfolio"]["years"], 10);
        assert_eq!(all["report"]["equity"][0]["date"], original.bars[2].date);
        assert_eq!(all["report"]["basis"]["start"], original.bars[2].date);
        assert_eq!(request("experiment", json!({"id":all["id"]}))?, all);
        let recent = request("run_experiment", json!({"draft":full,"years":3}))?;
        assert_eq!(recent["id"], *id);
        assert_eq!(recent["report"]["portfolio"]["years"], 3);
        assert_eq!(recent["report"]["basis"]["start"], original.bars[2].date);
        assert!(request("run_experiment", json!({"draft":full,"years":2})).is_err());
        let switch =
            |d: &Value| request("run_experiment", json!({"draft":d,"years":3,"reuse":true}));
        let cached = switch(&full)?;
        assert_eq!(cached["id"], recent["id"]);
        assert_eq!(cached["reused"], true);
        c.execute(
            "UPDATE experiment_periods SET version=5 WHERE experiment=? AND years=3",
            [id.as_i64().unwrap()],
        )?;
        let recomputed = switch(&full)?;
        assert_eq!(recomputed["id"], *id);
        assert_eq!(recomputed["version"], EXPERIMENT_VERSION);
        assert!(recomputed.get("reused").is_none());
        let mut changed = full.clone();
        changed["mode"] = json!("half");
        let miss = switch(&changed)?;
        assert_ne!(miss["id"], recent["id"]);
        assert!(miss.get("reused").is_none());
        let refreshed = request(
            "run_experiment",
            json!({"draft":full,"years":3,"reuse":false}),
        )?;
        assert_eq!(refreshed["id"], recent["id"]);
        assert!(refreshed.get("reused").is_none());
        assert_eq!(switch(&full)?["id"], refreshed["id"]);
        let mut reordered = full.clone();
        reordered["name"] = json!("相同策略的另一个名称");
        reordered["members"].as_array_mut().unwrap().reverse();
        assert_eq!(switch(&reordered)?["id"], recent["id"]);
        let year = |id: &Value| request("experiment_year_value", json!({"id":id}));
        assert_eq!(year(id)?, interrupted["report"]["equity"][3]["value"]);
        let computed = year(&miss["id"])?;
        c.execute(
            "UPDATE experiment_periods SET version=5 WHERE experiment=? AND years=1",
            [miss["id"].as_i64().unwrap()],
        )?;
        assert_eq!(computed, year(&miss["id"])?);
        let one = request("run_experiment", json!({"draft":changed,"years":1}))?;
        assert_eq!(one["reused"], true);
        assert_eq!(one["report"]["equity"].as_array().unwrap().len(), 2);
        assert_eq!(one["report"]["equity"][1]["value"], computed);
        let catalog = request(
            "experiments",
            json!({"offset":0,"limit":10,"query":format!("#{}",miss["id"])}),
        )?;
        assert_eq!(catalog["items"][0]["year_value"], computed);
        assert_eq!(catalog["items"][0]["years"], 3);
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM experiments", [], |r| r
                .get::<_, usize>(0))?,
            4
        );
        let mut full = reversal.clone();
        full["years"] = json!(0);
        let reversal_all = run(&full)?;
        assert_eq!(
            reversal_all["report"]["hold"][0]["date"],
            original.bars[2].date
        );
        assert!(all["report"].get("hold").is_none());
        assert_eq!(reversal_all["report"]["portfolio"]["years"], 10);
        assert_eq!(
            reversal_all["report"]["equity"][0]["date"],
            original.bars[2].date
        );
        store::cache_put(&c, &partial, Some(&late))?;

        // A tradable warm-up bar cannot substitute for an entire window of suspension.
        let mut suspended = partial.clone();
        for bar in &mut suspended.bars {
            bar.volume = 0.;
        }
        let mut prior = original.bars[0].clone();
        prior.date = (end - Days::new(400)).to_string();
        suspended.bars.insert(0, prior);
        store::cache_put(&c, &suspended, Some(&partial))?;
        assert!(
            request("run_experiment", json!({"draft":draft,"reuse":false}))
                .unwrap_err()
                .to_string()
                .contains("510500")
        );
        assert!(
            request("run_experiment", json!({"draft":reversal,"reuse":false}))
                .unwrap_err()
                .to_string()
                .contains("510500")
        );
        assert_eq!(list("balance")?["total"], 1);
        assert_eq!(run(&draft)?["report"], interrupted["report"]);
        assert_eq!(to_value(store::list(&c)?)?, portfolios);
        // A catalog upgraded from the former unrestricted default must reopen
        // the ten-year snapshot without losing the original report.
        c.execute("INSERT INTO experiment_periods SELECT id,10,version,body FROM experiments JOIN experiment_index USING(id) WHERE id=?", [id.as_i64().unwrap()])?;
        c.execute(
            "UPDATE experiments SET body=json_set(body,'$.portfolio.years',0) WHERE id=?",
            [id.as_i64().unwrap()],
        )?;
        c.execute(
            "UPDATE experiment_index SET years=0 WHERE id=?",
            [id.as_i64().unwrap()],
        )?;
        c.pragma_update(None, "user_version", 8)?;
        drop(c);
        store::init(&s.database)?;
        assert_eq!(request("experiment", json!({"id":id}))?, all);
        assert_eq!(
            request("experiment", json!({"id":first["id"]}))?,
            reversal_all
        );
        std::fs::remove_file(&s.database)?;
        Ok(())
    }

    #[test]
    fn standalone_experiment_runs_without_portfolios_and_survives_restart() -> Result<()> {
        let s = Server::new(
            std::env::temp_dir().join(format!("experiment-api-{}.db", std::process::id())),
            String::new(),
        )?;
        let mut c = store::db(&s.database)?;
        for p in store::list(&c)? {
            store::delete_portfolio(&mut c, p.id, p.revision)?;
        }
        let end = service::close_cutoff(now());
        // The fractional fill leaves an equity value whose last bit must survive storage.
        let bars = [
            (11., 10.),
            (10., 9.),
            (9., 10.5),
            (10.601, 10.702),
            (10.4, 9.5),
        ]
        .into_iter()
        .enumerate()
        .map(|(i, (open, close))| Bar {
            date: (end - Days::new(4 - i as u64)).to_string(),
            open,
            close,
            high: f64::max(open, close),
            low: f64::min(open, close),
            volume: 100_000.,
        })
        .collect::<Vec<_>>();
        for symbol in ["sh000001", "sh600000"] {
            store::cache_put(
                &c,
                &QuoteSet {
                    symbol: symbol.into(),
                    name: "fixture".into(),
                    source: "fixture".into(),
                    actions: Default::default(),
                    latest_ex_date: None,
                    invalid_days: vec![],
                    from: "2000-01-01".into(),
                    through: end.to_string(),
                    bars: bars.clone(),
                },
                None,
            )?;
        }
        let request = |method: &str, args: Value| -> Result<Value> {
            dispatch(
                &s,
                serde_json::from_value(json!({"method":method,"args":args}))?,
            )
        };
        let mut draft = json!({
            "name":"独立实验","capital":100000.0,"cap":10000.0,"years":1,
            "filters":[false,false],"giveback":0,"members":[{"code":"600000","name":"测试标的"}]
        });
        let run = |draft: &Value| request("run_experiment", json!({"draft":draft}));
        let first = run(&draft)?;
        assert_eq!(first["name"], draft["name"]);
        assert_eq!(first["favorite"], false);
        assert_eq!(first["version"], EXPERIMENT_VERSION);
        assert_eq!(first["report"]["basis"]["version"], first["version"]);
        assert_eq!(first["report"]["kind"], "research");
        assert_eq!(first["report"]["portfolio"], draft);
        assert_eq!(first["report"]["trades"][0]["qty"], 900);
        assert_eq!(first["report"]["trades"][0]["bought"], bars[3].date);
        let hold = &first["report"]["hold"];
        assert_eq!(hold.as_array().unwrap().len(), bars.len());
        assert_eq!(hold[0]["date"], bars[0].date);
        assert_eq!(hold[0]["value"], 100000. - 900. - 5.94);
        let reused = run(&draft)?;
        assert_eq!(reused["reused"], true);
        assert_eq!(&reused["report"]["hold"], hold);
        let values = first["report"]["equity"]
            .as_array()
            .unwrap()
            .iter()
            .map(|day| day["value"].as_f64().unwrap())
            .collect::<Vec<_>>();
        let cash = 100000. - 900. * 10.601 - 5.72;
        assert_eq!(
            values,
            [
                100000.,
                100000.,
                100000.,
                cash + 900. * 10.702,
                cash + 900. * 9.5
            ]
        );
        draft["cap"] = json!(5000.0);
        let second = run(&draft)?;
        assert_eq!(second["report"]["trades"][0]["qty"], 400);
        assert_ne!(first["id"], second["id"]);
        draft["capital"] = json!(0);
        assert!(run(&draft).is_err());
        assert!(request("last_run", json!({"id":1,"monitor":false})).is_err());
        assert!(request("run", json!({"id":1,"years":1,"filters":[false,false]})).is_err());
        for table in ["portfolios", "runs", "journal", "checks", "mail_outbox"] {
            let n: i64 = c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(n, 0, "unexpected write to {table}");
        }
        drop(c);
        store::init(&s.database)?;
        let page = |offset, limit| request("experiments", json!({"offset":offset,"limit":limit}));
        let latest = page(0, 1)?;
        assert_eq!(latest["total"], 2);
        let mut summary = draft;
        summary.as_object_mut().unwrap().remove("members");
        summary["capital"] = json!(100000.0);
        summary["id"] = second["id"].clone();
        summary["checked"] = second["report"]["checked"].clone();
        summary["asof"] = json!(end);
        summary["value"] = second["report"]["equity"][4]["value"].clone();
        summary["member_count"] = json!(1);
        summary["covered_count"] = json!(1);
        summary["trade_count"] = json!(1);
        summary["favorite"] = json!(false);
        summary["version"] = json!(EXPERIMENT_VERSION);
        summary["start"] = json!(bars[0].date);
        summary["drawdown"] = json!(48080. / 10003786.);
        summary["warning_count"] = json!(0);
        summary["strategy"] = json!("reversal");
        assert_eq!(latest["items"], json!([summary]));
        assert_eq!(page(1, 1)?["items"][0]["id"], first["id"]);
        assert_eq!(page(2, 1)?["items"], json!([]));
        assert!(page(0, 0).is_err());
        assert!(page(0, 101).is_err());
        assert_eq!(request("experiment", json!({"id":first["id"]}))?, first);
        assert!(request("experiment", json!({"id":-1})).is_err());

        let (a, b) = (&first["id"], &second["id"]);
        let update = |args| request("update_experiment", args);
        assert!(update(json!({"id":b})).is_err());
        assert!(update(json!({"id":b,"name":" "})).is_err());
        assert!(update(json!({"id":b,"name":"字".repeat(41)})).is_err());
        assert!(update(json!({"id":b,"capital":1})).is_err());
        summary["favorite"] = json!(true);
        assert_eq!(update(json!({"id":b,"favorite":true}))?, summary);
        summary["name"] = json!("ETF 5%");
        assert_eq!(update(json!({"id":b,"name":" ETF 5% "}))?, summary);
        let detail = request("experiment", json!({"id":b}))?;
        assert_eq!(detail["report"], second["report"]);
        assert_eq!(detail["name"], summary["name"]);
        assert_eq!(detail["favorite"], true);

        let search = |mut filter: Value| {
            filter["offset"] = json!(0);
            filter["limit"] = json!(10);
            request("experiments", filter)
        };
        assert_eq!(
            search(json!({"years":1,"favorite":true}))?["items"],
            json!([summary])
        );
        assert_eq!(search(json!({"years":3}))?["total"], 0);
        assert!(search(json!({"years":2})).is_err());
        assert!(search(json!({"sort":"unknown"})).is_err());
        for (query, count) in [
            ("etf", 1),
            ("%", 1),
            ("独立", 1),
            ("测试", 2),
            ("600000", 2),
        ] {
            assert_eq!(search(json!({"query":query}))?["total"], count);
        }
        assert_eq!(
            search(json!({"query":format!("#{a}")}))?["items"][0]["id"],
            *a
        );
        for (sort, winner) in [("id", b), ("return", b), ("drawdown", a)] {
            assert_eq!(search(json!({"sort":sort}))?["items"][0]["id"], *winner);
            assert_eq!(
                search(json!({"sort":sort,"descending":false}))?["items"][1]["id"],
                *winner
            );
        }

        let compare = |ids| request("compare_experiments", json!({"ids":ids}));
        for ids in [json!([a]), json!([b, b]), json!([1, 2, 3, 4, 5, 6])] {
            assert!(compare(ids).is_err());
        }
        let results = compare(json!([a, b]))?;
        assert_eq!(results[0]["summary"]["id"], *a);
        let equity = second["report"]["equity"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| json!({"date":p["date"],"value":p["value"]}))
            .collect::<Vec<_>>();
        assert_eq!(
            results[1],
            json!({
                "summary": summary, "members":second["report"]["portfolio"]["members"],
                "equity":equity, "closed":0, "wins":0, "notes": second["report"]["notes"]
            })
        );
        assert_eq!(request("delete_experiment", json!({"id":b}))?, Value::Null);
        assert_eq!(page(0, 1)?["total"], 1);
        assert!(compare(json!([a, b]))
            .unwrap_err()
            .to_string()
            .contains(&format!("#{b}")));
        for method in ["experiment", "delete_experiment"] {
            assert!(request(method, json!({"id":b})).is_err());
        }
        assert!(update(json!({"id":b,"favorite":false})).is_err());
        assert_eq!(request("experiment", json!({"id":a}))?, first);
        std::fs::remove_file(&s.database)?;
        Ok(())
    }
}
