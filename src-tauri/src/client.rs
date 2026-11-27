use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::Write, path::PathBuf, time::Duration};
use tauri::State;

#[derive(Serialize, Deserialize)]
struct Connection {
    url: String,
    token: String,
}

pub struct Client {
    path: PathBuf,
    http: reqwest::Client,
}
impl Client {
    pub fn new(path: PathBuf) -> Result<Self> {
        Ok(Self {
            path,
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(300))
                .build()?,
        })
    }
    fn settings(&self) -> Result<Connection> {
        Ok(serde_json::from_slice(
            &fs::read(&self.path).context("请在「连接服务」中设置服务地址和令牌")?,
        )?)
    }
    async fn call(&self, c: &Connection, method: &str, args: Value) -> Result<Value> {
        let response = self
            .http
            .post(format!("{}/api", c.url.trim_end_matches('/')))
            .bearer_auth(&c.token)
            .json(&json!({"method":method,"args":args}))
            .send()
            .await
            .context("无法连接研究台服务")?;
        if !response.status().is_success() {
            anyhow::bail!("{}", response.text().await?);
        }
        Ok(response.json().await?)
    }
}

#[tauri::command]
pub fn server_address(client: State<Client>) -> Option<String> {
    client.settings().ok().map(|s| s.url)
}

#[tauri::command]
pub async fn connect_server(
    client: State<'_, Client>,
    url: String,
    token: String,
) -> Result<(), String> {
    async {
        let url = reqwest::Url::parse(url.trim())?;
        ensure!(
            matches!(url.scheme(), "https" | "http")
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == "/",
            "请填写服务根地址，例如 http://192.168.1.10:17860"
        );
        let cfg = Connection {
            url: url.as_str().trim_end_matches('/').to_owned(),
            token: token.trim().to_owned(),
        };
        client.call(&cfg, "portfolios", json!({})).await?;
        let mut file = tempfile::NamedTempFile::new_in(client.path.parent().unwrap())?;
        file.write_all(&serde_json::to_vec(&cfg)?)?;
        file.as_file().sync_all()?;
        file.persist(&client.path)?;
        Ok::<(), anyhow::Error>(())
    }
    .await
    .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn server_request(
    client: State<'_, Client>,
    method: String,
    args: Value,
) -> Result<Value, String> {
    async { client.call(&client.settings()?, &method, args).await }
        .await
        .map_err(|e| format!("{e:#}"))
}
