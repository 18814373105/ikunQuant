use crate::model::{clean_code, Bar, DraftMember};
use anyhow::{bail, ensure, Context, Result};
use chrono::NaiveDate;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};
mod history;

pub const HISTORY_START: NaiveDate = NaiveDate::from_ymd_opt(1990, 1, 1).unwrap();

pub(crate) fn is_index(s: &str) -> bool {
    matches!(s, "sh000001" | "sh000300")
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct QuoteSet {
    pub symbol: String,
    pub name: String,
    pub source: String,
    #[serde(default)]
    pub invalid_days: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub actions: BTreeMap<String, Distribution>,
    pub from: String,
    pub through: String,
    pub bars: Vec<Bar>,
}
impl QuoteSet {
    // Restrict the in-memory replay input, never the series stored in the shared cache.
    pub fn restrict(&mut self, from: &str, through: &str) {
        let within = |date: &str| date >= from && date <= through;
        self.actions.retain(|day, _| within(day));
        self.bars.retain(|bar| within(&bar.date));
        self.invalid_days.retain(|date| within(date));
        self.invalid_days.sort_unstable();
        self.invalid_days.dedup();
    }
}
pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .user_agent("Mozilla/5.0 PortfolioDesk/0.1")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()?)
}
pub fn symbol(code: &str) -> Result<String> {
    ensure!(clean_code(code), "证券代码应为六位数字");
    let exchange = match code.as_bytes()[0] {
        b'5' | b'6' | b'9' => "sh",
        b'0' | b'1' | b'2' | b'3' => "sz",
        _ => bail!("目前支持沪深 A 股和 ETF"),
    };
    Ok(format!("{exchange}{code}"))
}
pub fn listed_stocks(codes: Vec<String>) -> Result<BTreeMap<String, String>> {
    let names = crate::fuyao::catalog()?;
    Ok(codes
        .into_iter()
        .filter_map(|code| {
            let name = names.get(&code)?;
            Some((code, name.clone()))
        })
        .collect())
}

pub fn search_stocks(keyword: &str) -> Result<Vec<DraftMember>> {
    let keyword = keyword.trim();
    ensure!(
        !keyword.is_empty() && keyword.chars().count() <= 40,
        "请输入 1–40 个字符的证券名称或代码"
    );
    let names = crate::fuyao::catalog()?;
    Ok(matches_in_catalog(&names, keyword))
}

fn matches_in_catalog(names: &BTreeMap<String, String>, keyword: &str) -> Vec<DraftMember> {
    let query = keyword.to_lowercase();
    let terms: Vec<_> = query.split_whitespace().collect();
    let mut rows = Vec::new();
    for (code, name) in names {
        let label = name.to_lowercase();
        if !terms.iter().all(|t| code.contains(t) || label.contains(t)) {
            continue;
        }
        let rank = if *code == query || label == query {
            0
        } else if code.starts_with(&query) || label.starts_with(&query) {
            1
        } else {
            2
        };
        rows.push((rank, code, name));
    }
    rows.sort_unstable();
    rows.into_iter()
        .take(30)
        .map(|(_, code, name)| DraftMember {
            code: code.clone(),
            name: name.clone(),
        })
        .collect()
}

pub(crate) fn is_fund(s: &str) -> bool {
    s[2..].starts_with(['1', '5'])
}

fn valid(b: &Bar) -> bool {
    [b.open, b.high, b.low, b.close]
        .iter()
        .all(|p| p.is_finite() && *p > 0.)
        && b.volume.is_finite()
        && b.volume >= 0.
        && b.low <= b.open.min(b.close)
        && b.high >= b.open.max(b.close)
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Distribution {
    #[serde(default)]
    pub record_date: Option<String>,
    #[serde(default)]
    pub pay_date: Option<String>,
    pub cash: f64,
    pub bonus: f64,
}

fn dividend_date(value: &str) -> Result<String> {
    let day = value.split_whitespace().next().context("分红日期为空")?;
    Ok(day.parse::<NaiveDate>()?.to_string())
}

fn distribution_dates(
    data: &Value,
    code: &str,
    from: &str,
    through: &str,
) -> Result<BTreeMap<String, Distribution>> {
    let result = &data["result"];
    let rows = result["data"].as_array().context("无法确认分红送转记录")?;
    ensure!(
        data["success"] == true && result["count"] == rows.len(),
        "分红送转记录不完整"
    );
    let mut events = BTreeMap::new();
    for row in rows {
        ensure!(row["SECURITY_CODE"] == code, "分红送转证券代码不符");
        if row["ASSIGN_PROGRESS"] != "实施方案" {
            continue;
        }
        let Some(ex) = row["EX_DIVIDEND_DATE"].as_str() else {
            continue;
        };
        let day = dividend_date(ex)?;
        if day.as_str() < from || day.as_str() > through {
            continue;
        }
        let record = dividend_date(
            row["EQUITY_RECORD_DATE"]
                .as_str()
                .context("缺少股权登记日")?,
        )?;
        let pay = row["PAY_CASH_DATE"]
            .as_str()
            .map(dividend_date)
            .transpose()?;
        ensure!(
            record < day && pay.as_ref().is_none_or(|p| p >= &day),
            "{code} {day} 登记或到账日期异常"
        );
        let event = Distribution {
            record_date: Some(record),
            pay_date: pay,
            ..Default::default()
        };
        ensure!(
            events.entry(day.clone()).or_insert_with(|| event.clone()) == &event,
            "{code} {day} 同日多笔分红的登记或到账日期不一致"
        );
    }
    Ok(events)
}

fn etf_splits(html: &str, code: &str) -> Result<BTreeMap<String, Distribution>> {
    ensure!(
        html.contains(&format!("var strbzdm = '{code}'")),
        "基金代码不符"
    );
    let mut events = BTreeMap::new();
    let table = html
        .split_once("拆分折算日")
        .and_then(|(_, s)| s.split_once("<tbody>"))
        .and_then(|(_, s)| s.split_once("</tbody>"))
        .context("基金折算表缺失")?
        .0;
    if table.contains("暂无拆分信息") {
        return Ok(events);
    }
    for row in table.split("<tr>").skip(1) {
        let fields = row
            .split("<td>")
            .skip(1)
            .map(|s| s.split("</td>").next().unwrap().trim())
            .collect::<Vec<_>>();
        let [_, date, _, ratio] = fields.as_slice() else {
            bail!("无法确认基金折算记录");
        };
        let ratio: f64 = ratio
            .strip_prefix("1:")
            .context("无法解析基金折算")?
            .parse()?;
        ensure!(ratio.is_finite() && ratio > 0., "基金折算比例无效");
        NaiveDate::parse_from_str(date, "%Y-%m-%d")?;
        let split = Distribution {
            bonus: ratio - 1.,
            ..Default::default()
        };
        ensure!(
            events.insert((*date).into(), split).is_none(),
            "基金折算日期重复：{date}"
        );
    }
    ensure!(!events.is_empty(), "基金折算表为空");
    Ok(events)
}

// Some dual-class ETFs publish OTC dates in the summary table. Only accept
// the explicitly labelled exchange dates from the same fund's notice.
fn exchange_dates(text: &str) -> Option<(String, String, String)> {
    let field = |label: &str, exchange: bool| {
        let line = text
            .lines()
            .find_map(|line| line.trim().strip_prefix(label))?;
        let line: String = line.split_whitespace().collect();
        let (date, suffix) = line.split_once('日')?;
        if exchange && !suffix.starts_with("（场内）") && !suffix.starts_with("(场内)") {
            return None;
        }
        NaiveDate::parse_from_str(date, "%Y年%m月%d")
            .ok()
            .map(|d| d.to_string())
    };
    Some((
        field("权益登记日", true)?,
        field("除息日", false)?,
        field("现金红利发放日", true)?,
    ))
}

fn resolve_exchange_dates(
    c: &Client,
    code: &str,
    events: &mut BTreeMap<String, Distribution>,
) -> Result<()> {
    let list: Value = c
        .get("https://api.fund.eastmoney.com/f10/JJGG")
        .header("Referer", "https://fundf10.eastmoney.com/")
        .query(&[
            ("fundCode", code),
            ("pageIndex", "1"),
            ("pageSize", "100"),
            ("type", "2"),
        ])
        .send()?
        .error_for_status()?
        .json()?;
    let notices = list["Data"]
        .as_array()
        .context("无法读取基金分红公告列表")?;
    for (ex, event) in events {
        if event.record_date.as_ref() != Some(ex) {
            continue;
        }
        for row in notices {
            if row["FUNDCODE"] != code
                || !row["TITLE"]
                    .as_str()
                    .is_some_and(|title| title.contains("分红"))
            {
                continue;
            }
            let Some(date) = row["PUBLISHDATEDesc"].as_str() else {
                continue;
            };
            let gap = (ex.parse::<NaiveDate>()? - date.parse::<NaiveDate>()?).num_days();
            if !(0..=31).contains(&gap) {
                continue;
            }
            let id = row["ID"].as_str().context("分红公告缺少编号")?;
            let notice: Value = c
                .get("https://np-cnotice-fund.eastmoney.com/api/content/ann")
                .query(&[
                    ("art_code", id),
                    ("client_source", "web"),
                    ("page_index", "1"),
                ])
                .send()?
                .error_for_status()?
                .json()?;
            ensure!(notice["data"]["art_code"] == id, "基金公告编号不符");
            let text = notice["data"]["notice_content"]
                .as_str()
                .context("分红公告正文为空")?;
            if let Some((record, day, pay)) = exchange_dates(text) {
                if day == *ex && record < day && day <= pay {
                    event.record_date = Some(record);
                    event.pay_date = Some(pay);
                    break;
                }
            }
        }
        ensure!(
            event.record_date.as_ref() != Some(ex),
            "{code} {ex} 无法确认场内登记日和发放日"
        );
    }
    Ok(())
}

// Batch workers and monitors share the fund provider's request limit (HTTP 514).
fn fund_splits(c: &Client, code: &str) -> Result<BTreeMap<String, Distribution>> {
    static NEXT: Mutex<Option<Instant>> = Mutex::new(None);
    let request = || {
        let mut next = NEXT.lock().unwrap();
        if let Some(ready) = *next {
            std::thread::sleep(ready.saturating_duration_since(Instant::now()));
        }
        *next = Some(Instant::now() + Duration::from_millis(750));
        drop(next);
        c.get(format!("https://fundf10.eastmoney.com/fhsp_{code}.html"))
            .send()
    };
    let mut response = request()?;
    if response.status().as_u16() == 514 {
        *NEXT.lock().unwrap() = Some(Instant::now() + Duration::from_secs(5));
        response = request()?;
    }
    etf_splits(&response.error_for_status()?.text()?, code)
}

fn stock_dates(
    c: &Client,
    s: &str,
    from: &str,
    through: &str,
) -> Result<BTreeMap<String, Distribution>> {
    let code = &s[2..];
    // F10 includes special dividends absent from the general dividend ranking.
    let secu = crate::fuyao::code(s);
    let data: Value = c
        .get("https://datacenter.eastmoney.com/securities/api/data/v1/get")
        .query(&[
            ("reportName", "RPT_F10_DIVIDEND_MAIN"),
            (
                "columns",
                "SECURITY_CODE,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE,PAY_CASH_DATE,ASSIGN_PROGRESS",
            ),
            ("filter", &format!(r#"(SECUCODE="{secu}")"#)),
            ("source", "HSF10"),
            ("client", "PC"),
            ("pageSize", "500"),
        ])
        .send()?
        .error_for_status()?
        .json()?;
    distribution_dates(&data, code, from, through)
}

pub type Fetch = fn(&Client, &str, NaiveDate, NaiveDate) -> Result<QuoteSet>;
pub use history::{fetch, prices};
pub fn refresh_with(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    cache: Option<&QuoteSet>,
    fetch: Fetch,
) -> Result<QuoteSet> {
    let Some(old) = cache else {
        return fetch(c, s, start, end);
    };
    let mut q = old.clone();
    if start < old.from.parse()? {
        // Include an existing session, even when extending before the IPO.
        let overlap = old.bars.first().context("本地日线为空")?.date.parse()?;
        let prefix = fetch(c, s, start, overlap)?;
        q.merge(prefix)?;
    }
    if q.bars.last().is_none_or(|b| b.date < end.to_string()) {
        let first = q
            .bars
            .iter()
            .rev()
            .nth(5)
            .or(q.bars.first())
            .context("本地日线为空")?;
        let tail = fetch(c, s, first.date.parse()?, end)?;
        q.merge(tail)?;
    }
    Ok(q)
}

impl QuoteSet {
    // Replace a checked interval as a unit. Never keep a new price without
    // its events, or silently discard a previously confirmed observation.
    pub fn merge(&mut self, next: Self) -> Result<()> {
        let first = self.bars.partition_point(|b| b.date < next.from);
        let stop = self.bars.partition_point(|b| b.date <= next.through);
        for bar in &self.bars[first..stop] {
            ensure!(
                next.bars
                    .binary_search_by(|b| b.date.cmp(&bar.date))
                    .is_ok(),
                "{} 缺少历史日线 {}，未覆盖已有缓存",
                self.symbol,
                bar.date
            );
        }
        for (day, _) in self.actions.range(next.from.clone()..=next.through.clone()) {
            ensure!(
                next.actions.contains_key(day),
                "{} {day} 分红送转记录缺失，未覆盖已有缓存",
                self.symbol
            );
        }
        self.bars.splice(first..stop, next.bars);
        self.actions.extend(next.actions);
        self.invalid_days
            .retain(|d| *d < next.from || *d > next.through);
        self.invalid_days.extend(next.invalid_days);
        self.invalid_days.sort_unstable();
        self.invalid_days.dedup();
        if !self.source.contains("五年前通达信") {
            self.source = next.source;
        }
        if next.from < self.from {
            self.from = next.from;
        }
        if next.through > self.through {
            self.through = next.through;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn etf_notice_uses_exchange_dates_not_otc_dates() {
        let notice = "权益登记日 2025 年 9 月 22 日（场内） 2025 年 9 月 23 日（场外）\n除息日 2025 年 9 月 23 日\n现金红利发放日 2025 年 9 月 26 日（场内） 2025 年 9 月 24 日（场外）";
        assert_eq!(
            exchange_dates(notice),
            Some((
                "2025-09-22".into(),
                "2025-09-23".into(),
                "2025-09-26".into()
            ))
        );
        assert!(exchange_dates(&notice.replace("场内", "场外")).is_none());
    }

    #[test]
    fn supplement_only_reads_splits() -> Result<()> {
        let page="var strbzdm = '512100';除息日<tbody><tr><td>2025年</td><td>2025-01-14</td><td>2025-01-15</td><td>每10份派现金0.3700元</td><td>2025-01-20</td></tr></tbody>拆分折算日<tbody><tr><td>2022年</td><td>2022-09-02</td><td>份额折算</td><td>1:0.3656</td></tr></tbody>";
        let events = etf_splits(page, "512100")?;
        assert_eq!(events.len(), 1);
        let split = &events["2022-09-02"];
        assert_eq!(split.units(10000), 3656);
        assert!((split.price(0.982) * 3656. - 9820.).abs() < 1e-6);

        assert!(etf_splits(page, "510300").is_err());
        assert!(etf_splits(&page.replace("1:0.3656", "-"), "512100").is_err());
        Ok(())
    }
    #[test]
    fn f10_includes_special_dividends_and_verifies_payment_dates() -> Result<()> {
        let mut response = serde_json::json!({"success":true,"result":{"count":2,"data":[
            {"SECURITY_CODE":"000538","ASSIGN_PROGRESS":"实施方案","EQUITY_RECORD_DATE":"2024-11-22","EX_DIVIDEND_DATE":"2024-11-25 00:00:00","PAY_CASH_DATE":"2024-11-25"},
            {"SECURITY_CODE":"000538","ASSIGN_PROGRESS":"预案"}
        ]}});
        let parse = |v: &Value| distribution_dates(v, "000538", "2024-01-01", "2024-12-31");
        let events = parse(&response)?;
        assert_eq!(events.len(), 1);
        assert_eq!(
            events["2024-11-25"].record_date.as_deref(),
            Some("2024-11-22")
        );
        assert_eq!(events["2024-11-25"].pay_date.as_deref(), Some("2024-11-25"));
        // Annual and special payouts may share a day. F10 only supplies dates.
        response["result"]["data"][1] = response["result"]["data"][0].clone();
        assert_eq!(parse(&response)?.len(), 1);
        response["result"]["data"][0]["PAY_CASH_DATE"] = "2024-11-26".into();
        assert!(parse(&response).is_err());
        response["result"]["data"][0]["PAY_CASH_DATE"] = "2024-11-21".into();
        assert!(parse(&response).is_err());
        Ok(())
    }
    #[test]
    fn catalog_search_prioritizes_exact_codes_and_names_and_matches_etfs() {
        let names = BTreeMap::from([
            ("000001".into(), "平安银行".into()),
            ("159934".into(), "黄金ETF易方达".into()),
            ("518850".into(), "黄金ETF华夏".into()),
            ("600036".into(), "招商银行".into()),
        ]);
        let search = |q| matches_in_catalog(&names, q);
        assert_eq!(search("000001")[0].name, "平安银行");
        assert_eq!(search("招商")[0].code, "600036");
        assert_eq!(search("518")[0].name, "黄金ETF华夏");
        assert_eq!(search("黄金 etf").len(), 2);
        assert_eq!(search("华夏 黄金")[0].code, "518850");
        assert!(search("000024").is_empty());
    }

    #[test]
    fn shanghai_index_and_shenzhen_stock_have_separate_keys() {
        assert_eq!(symbol("000001").unwrap(), "sz000001");
        assert_ne!(symbol("000001").unwrap(), "sh000001");
    }
}
