mod api;
mod balance;
mod dividends;
mod engine;
mod execution;
mod experiments;
mod fuyao;
mod mail;
mod market;
mod model;
mod monitor;
mod rounds;
mod service;
mod signals;
mod spot;
mod store;
mod studies;
mod tdx;

use anyhow::{Context, Result};
use axum::{routing::post, Router};
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    listen: SocketAddr,
    database: PathBuf,
    token: String,
    mail: mail::Settings,
    fuyao_api_key: String,
}
struct Server {
    database: PathBuf,
    token: String,
    busy: Mutex<HashSet<i64>>,
    studies: studies::Workers,
}
impl Server {
    fn new(database: PathBuf, token: String) -> Result<Self> {
        store::init(&database)?;
        Ok(Self {
            studies: studies::Workers::start(&database)?,
            database,
            token,
            busy: Mutex::default(),
        })
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let path = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .context("用法：portfolio-server <server.json>")?,
    );
    let settings: Settings = serde_json::from_slice(&fs::read(&path)?)?;
    anyhow::ensure!(
        settings.token.len() >= 32 && settings.token.bytes().all(|b| b.is_ascii_graphic()),
        "请使用至少 32 位的随机访问令牌"
    );
    fuyao::configure(&settings.fuyao_api_key)?;
    let database = path.parent().unwrap().join(settings.database);
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(database.with_added_extension("server-lock"))?;
    lock.try_lock().context("已有服务正在使用这个数据库")?;
    let mailer = mail::Mailer::new(settings.mail)?;
    let listener = tokio::net::TcpListener::bind(settings.listen).await?;
    let server = Arc::new(Server::new(database, settings.token)?);
    mail::start(server.database.clone(), mailer);
    monitor::start(server.clone());
    eprintln!("研究台服务已启动：{}", listener.local_addr()?);
    axum::serve(
        listener,
        Router::new()
            .route("/api", post(api::handle))
            .with_state(server),
    )
    .await?;
    Ok(())
}
