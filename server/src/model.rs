use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Member {
    pub code: String,
    pub name: String,
    pub joined: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Portfolio {
    pub id: i64,
    pub revision: i64,
    pub name: String,
    pub members: Vec<Member>,
    pub capital: f64,
    pub cap: f64,
    pub years: u32,
    pub filters: [bool; 3],
    pub giveback: u32,
    pub started: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Bar {
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}
pub type History = BTreeMap<String, Vec<Bar>>;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Trade {
    pub code: String,
    pub anchor: Bar,
    pub signal: Bar,
    pub bought: String,
    pub price: f64,
    pub qty: u64,
    pub available: f64,
    pub exit_anchor: Bar,
    pub exit_day_entry_anchor_high: Option<f64>,
    pub sold: Option<String>,
    pub exit: f64,
    pub reason: String,
    pub high: f64,
    pub highest_close: f64,
    pub mark: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    pub code: String,
    pub day: String,
    pub kind: String,
    pub price: f64,
    pub qty: u64,
    pub why: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Point {
    pub date: String,
    pub value: f64,
    pub cash: f64,
    pub held: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Report {
    pub portfolio: Portfolio,
    pub kind: String,
    pub asof: String,
    pub checked: String,
    pub bars: History,
    pub equity: Vec<Point>,
    pub trades: Vec<Trade>,
    pub events: Vec<Event>,
    pub skipped: Vec<Event>,
    pub notes: Vec<String>,
    pub sources: BTreeMap<String, String>,
}
pub fn now() -> chrono::DateTime<chrono::FixedOffset> {
    chrono::Utc::now().with_timezone(&chrono::FixedOffset::east_opt(28800).unwrap())
}
pub fn clean_code(code: &str) -> bool {
    code.len() == 6 && code.bytes().all(|v| v.is_ascii_digit())
}
