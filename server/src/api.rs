use crate::{model::*, monitor, service, spot, store, Server};
use anyhow::{ensure, Result};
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
#[serde(tag = "method", content = "args", rename_all = "snake_case")]
pub enum Request {
    Portfolios {},
    Overview {},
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
    },
    LastRun {
        id: i64,
        monitor: bool,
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
    Resolve {
        code: String,
    },
    Run {
        id: i64,
        years: u32,
        filters: [bool; 3],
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
fn dispatch(s: &Server, request: Request) -> Result<Value> {
    use Request::*;
    let mut c = store::db(&s.database)?;
    Ok(match request {
        Portfolios {} => to_value(store::list(&c)?)?,
        Overview {} => to_value(store::dashboard(&c)?)?,
        SavePortfolio { portfolio, track } => to_value(store::save(&mut c, portfolio, track)?)?,
        DeletePortfolio { id, revision } => {
            let busy = s.busy.lock().unwrap();
            ensure!(!busy.iter().any(|(n, _)| *n == id), "该组合正在计算");
            store::delete_portfolio(&mut c, id, revision)?;
            Value::Null
        }
        Ledger { id } => to_value(store::journal(&c, id)?)?,
        LastRun { id, monitor } => {
            let p = store::get(&c, id)?;
            let (kind, round) = if monitor {
                ("monitor", p.started.as_deref().unwrap_or(""))
            } else {
                ("research", "")
            };
            to_value(store::latest(&c, id, kind, round)?)?
        }
        MemberCache { id } => to_value(service::member_cache(&s.database, id)?)?,
        StockHistory { code, end } => to_value(crate::market::stock_history(&code, end)?)?,
        MemberQuote { code } => to_value(service::member_quote(&s.database, &code)?)?,
        SpotQuotes { codes } => to_value(spot::quotes(codes)?)?,
        BenchmarkCloses { symbol, start, end } => {
            to_value(service::benchmark_closes(&s.database, &symbol, start, end)?)?
        }
        Resolve { code } => {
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
        Run { id, years, filters } => {
            to_value(monitor::execute(s, id, years, Some(filters), None)?)?
        }
    })
}
