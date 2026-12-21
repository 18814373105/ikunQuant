use crate::model::{clean_code, Bar, DraftMember};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{Days, NaiveDate};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};
mod sina;

pub const HISTORY_START: NaiveDate = NaiveDate::from_ymd_opt(1990, 1, 1).unwrap();

pub(crate) fn is_index(s: &str) -> bool {
    matches!(s, "sh000001" | "sh000300")
}

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub struct QuoteSet {
    pub symbol: String,
    pub name: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latest_ex_date: Option<String>,
    #[serde(default)]
    pub invalid_days: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub actions: BTreeMap<String, Distribution>,
    pub from: String,
    pub through: String,
    pub bars: Vec<Bar>,
}
impl QuoteSet {
    pub fn into_ratio(mut self, client: &Client) -> Result<Self> {
        if !is_index(&self.symbol) {
            self.latest_ex_date =
                sina::adjust(client, &self.symbol, &mut self.bars).context("无法计算等比前复权")?;
            self.actions.clear();
        }
        Ok(self)
    }

    pub fn retains_history(&self, old: &Self) -> bool {
        self.from <= old.from
            && self.through >= old.through
            && old.bars.iter().all(|bar| {
                self.bars
                    .binary_search_by(|next| next.date.cmp(&bar.date))
                    .is_ok()
            })
    }

    // Restrict the in-memory replay input, never the series stored in the shared cache.
    pub fn restrict(&mut self, from: &str, through: &str) {
        let within = |date: &str| date >= from && date <= through;
        self.bars.retain(|bar| within(&bar.date));
        self.invalid_days.retain(|date| within(date));
        self.invalid_days.sort_unstable();
        self.invalid_days.dedup();
    }
}
pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .user_agent("Mozilla/5.0 PortfolioDesk/0.1")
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
pub fn search_stocks(keyword: &str) -> Result<Vec<DraftMember>> {
    let keyword = keyword.trim();
    ensure!(
        !keyword.is_empty() && keyword.chars().count() <= 40,
        "请输入 1–40 个字符的证券名称或代码"
    );
    let data: Value = client()?
        .get("https://searchapi.eastmoney.com/api/suggest/get")
        .query(&[("type", "14"), ("count", "30"), ("input", keyword)])
        .timeout(Duration::from_secs(5))
        .send()?
        .error_for_status()?
        .json()?;
    search_results(&data["QuotationCodeTable"])
}

fn search_results(table: &Value) -> Result<Vec<DraftMember>> {
    ensure!(table["Status"] == 0, "证券搜索服务暂不可用");
    if table["Data"].is_null() && table["TotalCount"] == 0 {
        return Ok(Vec::new());
    }
    let rows = table["Data"].as_array().context("证券搜索结果格式异常")?;
    let mut stocks = Vec::new();
    for row in rows {
        let (Some(code), Some(name)) = (row["Code"].as_str(), row["Name"].as_str()) else {
            continue;
        };
        let supported = match row["SecurityTypeName"].as_str() {
            Some("沪A" | "深A" | "科创板") => true,
            Some("基金") => name.contains("ETF"),
            _ => false,
        };
        if !supported || name.trim().is_empty() || symbol(code).is_err() {
            continue;
        }
        stocks.push(DraftMember {
            code: code.into(),
            name: name.trim().into(),
        });
    }
    Ok(stocks)
}

fn valid(b: &Bar) -> bool {
    [b.open, b.high, b.low, b.close]
        .iter()
        .all(|n| n.is_finite() && *n > 0.)
        && b.low <= b.open.min(b.close)
        && b.high >= b.open.max(b.close)
        && NaiveDate::parse_from_str(&b.date, "%Y-%m-%d").is_ok()
        && b.high >= b.low
        && NaiveDate::parse_from_str(&b.date, "%Y-%m-%d").is_ok()
}
fn parse(fields: &[&str]) -> Result<Bar> {
    ensure!(fields.len() >= 6, "日线字段不完整");
    Ok(Bar {
        date: fields[0].into(),
        open: fields[1].parse()?,
        close: fields[2].parse()?,
        high: fields[3].parse()?,
        low: fields[4].parse()?,
        volume: fields[5].parse()?,
    })
}
fn tencent_unadjusted(
    c: &Client,
    s: &str,
    mut start: NaiveDate,
    end: NaiveDate,
) -> Result<(String, Vec<Bar>)> {
    let mut bars = Vec::new();
    let mut name = String::new();
    while start <= end {
        // Even a full two-year page has fewer trading days than the 640-row limit.
        let to = (start + Days::new(710)).min(end);
        let data: Value = c
            .get("https://web.ifzq.gtimg.cn/appstock/app/fqkline/get")
            .query(&[("param", format!("{s},day,{start},{to},640,"))])
            .send()?
            .error_for_status()?
            .json()?;
        let item = &data["data"][s];
        ensure!(
            data["code"] == 0 && item["qt"][s][2] == s[2..],
            "腾讯未复权证券代码不符"
        );
        let rows = item["day"].as_array().context("腾讯缺少未复权日线")?;
        name = item["qt"][s][1].as_str().unwrap_or("").into();
        let page = tencent_bars(rows)?;
        ensure!(
            page.first().is_none_or(|b| b.date >= start.to_string())
                && page.last().is_none_or(|b| b.date <= to.to_string()),
            "腾讯未复权日线超出请求区间"
        );
        bars.extend(page);
        start = to + Days::new(1);
    }
    Ok((name, bars))
}

fn tencent_bars(raw: &[Value]) -> Result<Vec<Bar>> {
    let mut bars = vec![];
    for row in raw {
        let v = row.as_array().context("腾讯日线格式异常")?;
        let f: Vec<_> = v.iter().take(6).map(|x| x.as_str().unwrap_or("")).collect();
        bars.push(parse(&f)?)
    }
    Ok(bars)
}
fn east(c: &Client, s: &str, start: &str, end: &str) -> Result<(String, Vec<Bar>)> {
    let secid = format!("{}.{}", if s.starts_with("sh") { 1 } else { 0 }, &s[2..]);
    let data: Value = c
        .get("https://push2his.eastmoney.com/api/qt/stock/kline/get")
        .query(&[
            ("secid", secid.as_str()),
            ("klt", "101"),
            ("fqt", "0"),
            ("beg", &start.replace('-', "")),
            ("end", &end.replace('-', "")),
            ("fields1", "f1,f2,f3,f4,f5,f6"),
            ("fields2", "f51,f52,f53,f54,f55,f56"),
        ])
        .send()?
        .error_for_status()?
        .json()?;
    let item = &data["data"];
    ensure!(item["code"].as_str() == Some(&s[2..]), "东财证券代码不符");
    let bars = item["klines"]
        .as_array()
        .context("东财未返回日线")?
        .iter()
        .map(|v| {
            parse(
                &v.as_str()
                    .context("日线格式错误")?
                    .split(',')
                    .collect::<Vec<_>>(),
            )
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((item["name"].as_str().unwrap_or("").into(), bars))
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

fn add_payments(
    data: &Value,
    code: &str,
    events: &mut BTreeMap<String, Distribution>,
) -> Result<()> {
    let rows = data["result"]["data"]
        .as_array()
        .context("无法确认派息日期")?;
    ensure!(
        data["success"] == true && data["result"]["count"] == rows.len(),
        "派息日期记录不完整"
    );
    for row in rows {
        ensure!(row["SECURITY_CODE"] == code, "派息证券代码不符");
        let (Some(ex), Some(pay)) = (
            row["EX_DIVIDEND_DATE"].as_str(),
            row["PAY_CASH_DATE"].as_str(),
        ) else {
            continue;
        };
        let day = dividend_date(ex)?;
        if let Some(event) = events.get_mut(&day).filter(|e| e.cash > 0.) {
            let pay = dividend_date(pay)?;
            ensure!(
                pay >= day && event.pay_date.as_ref().is_none_or(|old| old == &pay),
                "{code} {day} 派息日期异常"
            );
            event.pay_date = Some(pay);
        }
    }
    Ok(())
}

fn distributions(data: &Value, code: &str) -> Result<BTreeMap<String, Distribution>> {
    if data["code"] == 9201 && data["result"].is_null() {
        return Ok(BTreeMap::new());
    }
    let result = &data["result"];
    let rows = result["data"].as_array().context("无法确认分红送转记录")?;
    ensure!(
        data["success"] == true && result["count"] == rows.len(),
        "分红送转记录不完整"
    );
    let mut events = BTreeMap::new();
    for row in rows {
        ensure!(row["SECURITY_CODE"] == code, "分红送转证券代码不符");
        if row["ASSIGN_PROGRESS"] != "实施分配" {
            continue;
        }
        let per_share = |field: &str| -> Result<f64> {
            let value = row.get(field).context("分配字段缺失")?;
            if value.is_null() {
                return Ok(0.);
            }
            let n = value.as_f64().context("分配值无效")?;
            ensure!(n >= 0., "分配值为负");
            Ok(n / 10.)
        };
        let cash = per_share("PRETAX_BONUS_RMB")?;
        let bonus = per_share("BONUS_IT_RATIO")?;
        if cash == 0. && bonus == 0. {
            continue;
        }
        let day = dividend_date(row["EX_DIVIDEND_DATE"].as_str().context("缺少除权除息日")?)?;
        let record = dividend_date(
            row["EQUITY_RECORD_DATE"]
                .as_str()
                .context("缺少股权登记日")?,
        )?;
        ensure!(record < day, "{code} {day} 股权登记日异常");
        ensure!(
            events
                .insert(
                    day.clone(),
                    Distribution {
                        cash,
                        bonus,
                        record_date: Some(record),
                        pay_date: None
                    }
                )
                .is_none(),
            "除权除息日重复：{day}"
        );
    }
    Ok(events)
}

fn etf_distributions(html: &str, code: &str) -> Result<BTreeMap<String, Distribution>> {
    ensure!(
        html.contains(&format!("var strbzdm = '{code}'")),
        "基金代码不符"
    );
    let mut events = BTreeMap::new();
    for (heading, empty) in [("除息日", "暂无分红信息"), ("拆分折算日", "暂无拆分信息")]
    {
        let table = html
            .split_once(heading)
            .and_then(|(_, s)| s.split_once("<tbody>"))
            .and_then(|(_, s)| s.split_once("</tbody>"))
            .context("基金分红折算表缺失")?
            .0;
        if table.contains(empty) {
            continue;
        }
        let mut count = 0;
        for row in table.split("<tr>").skip(1) {
            let fields = row
                .split("<td>")
                .skip(1)
                .map(|s| s.split("</td>").next().unwrap().trim())
                .collect::<Vec<_>>();
            let (date, event) = match fields.as_slice() {
                [_, record, date, amount, pay] if heading == "除息日" => {
                    let value: f64 = amount
                        .strip_prefix("每10份派现金")
                        .and_then(|s| s.strip_suffix('元'))
                        .context("无法解析基金分红")?
                        .parse()?;
                    ensure!(value.is_finite() && value >= 0., "基金分红无效");
                    let record = dividend_date(record)?;
                    let pay = dividend_date(pay)?;
                    ensure!(
                        record.as_str() <= *date && pay.as_str() >= *date,
                        "基金分红日期异常"
                    );
                    (
                        *date,
                        Distribution {
                            cash: value / 10.,
                            bonus: 0.,
                            record_date: Some(record),
                            pay_date: Some(pay),
                        },
                    )
                }
                [_, date, _, ratio] if heading == "拆分折算日" => {
                    let ratio: f64 = ratio
                        .strip_prefix("1:")
                        .context("无法解析基金折算")?
                        .parse()?;
                    ensure!(ratio.is_finite() && ratio > 0., "基金折算比例无效");
                    (
                        *date,
                        Distribution {
                            bonus: ratio - 1.,
                            ..Default::default()
                        },
                    )
                }
                _ => bail!("无法确认基金分红折算记录"),
            };
            NaiveDate::parse_from_str(date, "%Y-%m-%d")?;
            ensure!(
                events.insert(date.into(), event).is_none(),
                "基金分配日期重复：{date}"
            );
            count += 1;
        }
        ensure!(count > 0, "基金分红折算表为空");
    }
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
fn fund_history(c: &Client, code: &str) -> Result<BTreeMap<String, Distribution>> {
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
    etf_distributions(&response.error_for_status()?.text()?, code)
}

fn load_actions(
    c: &Client,
    s: &str,
    from: &str,
    through: &str,
) -> Result<BTreeMap<String, Distribution>> {
    let code = &s[2..];
    let etf = code.starts_with(['1', '5']);
    let actions = if etf {
        let mut events = fund_history(c, code)?;
        events.retain(|day, _| day.as_str() >= from && day.as_str() <= through);
        if events
            .iter()
            .any(|(day, e)| e.record_date.as_ref() == Some(day))
        {
            resolve_exchange_dates(c, code, &mut events).context("核对 ETF 场内分红公告失败")?;
        }
        events
    } else {
        let data: Value = c
        .get("https://datacenter-web.eastmoney.com/api/data/v1/get")
        .query(&[
            ("reportName", "RPT_SHAREBONUS_DET"),
            (
                "columns",
                "SECURITY_CODE,EQUITY_RECORD_DATE,EX_DIVIDEND_DATE,ASSIGN_PROGRESS,PRETAX_BONUS_RMB,BONUS_IT_RATIO",
            ),
            ("filter", &format!(r#"(SECURITY_CODE="{code}")"#)),
            ("pageSize", "500"),
            ("pageNumber", "1"),
        ])
        .send()?
        .error_for_status()?
        .json()?;
        let mut events = distributions(&data, code)?;
        events.retain(|day, _| day.as_str() >= from && day.as_str() <= through);
        if events.values().any(|event| event.cash > 0.) {
            let secu = format!("{code}.{}", s[..2].to_ascii_uppercase());
            let payments: Value = c
                .get("https://datacenter.eastmoney.com/securities/api/data/v1/get")
                .query(&[
                    ("reportName", "RPT_F10_DIVIDEND_MAIN"),
                    ("columns", "SECURITY_CODE,EX_DIVIDEND_DATE,PAY_CASH_DATE"),
                    ("filter", &format!(r#"(SECUCODE="{secu}")"#)),
                    ("source", "HSF10"),
                    ("client", "PC"),
                    ("pageSize", "500"),
                ])
                .send()?
                .error_for_status()?
                .json()?;
            add_payments(&payments, code, &mut events)?;
        }
        events
    };
    Ok(actions)
}

// Keep executable prices out of the shared forward-adjusted chart cache.
fn unadjusted(c: &Client, s: &str, from: NaiveDate, end: NaiveDate) -> Result<QuoteSet> {
    let through = end.to_string();
    let (provider, name, bars) = match east(c, s, &from.to_string(), &through) {
        Ok((name, bars)) => ("东财", name, bars),
        Err(e) if e.is::<reqwest::Error>() => match sina::unadjusted(c, s, from, end) {
            Ok(rows) => ("新浪", String::new(), rows),
            Err(_) => {
                let (name, rows) = tencent_unadjusted(c, s, from, end)
                    .context("东财和新浪未能提供完整日线，腾讯未复权日线请求也失败")?;
                ("腾讯", name, rows)
            }
        },
        Err(e) => return Err(e.context("读取未复权日线失败")),
    };
    let from = from.to_string();
    ensure!(
        !bars.is_empty()
            && bars.iter().all(valid)
            && bars.windows(2).all(|w| w[0].date < w[1].date),
        "未复权日线为空或异常"
    );
    let etf = s[2..].starts_with(['1', '5']);
    let actions = load_actions(c, s, &from, &through)?;
    Ok(QuoteSet {
        symbol: s.into(),
        name,
        source: if etf {
            format!("{provider}未复权日线及天天基金分红折算")
        } else {
            format!("{provider}未复权日线及东财分红送转")
        },
        actions,
        from,
        through,
        latest_ex_date: None,
        invalid_days: vec![],
        bars,
    })
}
pub fn stock_history(code: &str, end: NaiveDate) -> Result<Vec<Bar>> {
    let symbol = symbol(code)?;
    let end = end.min(crate::service::close_cutoff(crate::model::now()));
    Ok(fetch(&client()?, &symbol, HISTORY_START, end, "东方财富")
        .context("读取完整等比前复权日线失败")?
        .bars)
}

pub type Fetch = fn(&Client, &str, NaiveDate, NaiveDate, &str) -> Result<QuoteSet>;
pub fn fetch(
    c: &Client,
    s: &str,
    from: NaiveDate,
    end: NaiveDate,
    source: &str,
) -> Result<QuoteSet> {
    if source == "未复权" {
        return unadjusted(c, s, from, end);
    }
    let (name, rows) = match source {
        "腾讯" => tencent_unadjusted(c, s, from, end)?,
        "新浪" => sina::daily(c, s, from, end)?,
        _ => east(c, s, &from.to_string(), &end.to_string())?,
    };
    let mut all = BTreeMap::new();
    let mut invalid = Vec::new();
    let first = from.to_string();
    let last = end.to_string();
    for b in rows {
        if !valid(&b) {
            invalid.push(b.date);
        } else if b.date >= first && b.date <= last {
            all.insert(b.date.clone(), b);
        }
    }

    ensure!(!all.is_empty(), "所选区间没有日线");
    let bars: Vec<_> = all.into_values().collect();
    QuoteSet {
        symbol: s.into(),
        name,
        source: source.into(),
        actions: BTreeMap::new(),
        latest_ex_date: None,
        invalid_days: invalid,
        from: from.to_string(),
        through: end.to_string(),
        bars,
    }
    .into_ratio(c)
}
fn changed_basis(matching: &[(&Bar, &Bar)]) -> bool {
    matching.is_empty() || matching.iter().any(|(old, new)| old != new)
}
pub fn refresh(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    cache: Option<&QuoteSet>,
) -> Result<QuoteSet> {
    refresh_with(c, s, start, end, cache, fetch)
}
pub fn refresh_with(
    c: &Client,
    s: &str,
    start: NaiveDate,
    end: NaiveDate,
    cache: Option<&QuoteSet>,
    fetch: Fetch,
) -> Result<QuoteSet> {
    if let Some(q) = cache {
        if q.from <= start.to_string()
            && q.through == end.to_string()
            && q.bars.last().is_some_and(|b| b.date == q.through)
        {
            return Ok(q.clone());
        }
    }
    let mut errors = vec![];
    let index = is_index(s);
    for source in ["腾讯", "东方财富", "新浪"] {
        let compatible = cache.filter(|q| {
            (q.source == source || index || q.source == "本地日线转等比前复权")
                && q.from <= start.to_string()
        });
        let first = compatible
            .and_then(|q| q.bars.iter().rev().nth(5))
            .and_then(|b| b.date.parse::<NaiveDate>().ok())
            .unwrap_or(start);
        let obtain = || -> Result<QuoteSet> {
            let mut fresh = fetch(c, s, first, end, source)?;
            if let Some(old) = compatible {
                let prices: BTreeMap<_, _> = old.bars.iter().map(|b| (&b.date, b)).collect();
                let overlap: Vec<_> = fresh
                    .bars
                    .iter()
                    .filter_map(|b| prices.get(&b.date).map(|prev| (*prev, b)))
                    .collect();
                // Index levels are unadjusted. Providers may report volume
                // in different units, so validate the overlapping closes.
                let changed = if index {
                    overlap.is_empty()
                        || overlap.iter().any(|(a, b)| {
                            ((a.close * 100.).round() - (b.close * 100.).round()).abs() > 1.
                        })
                } else {
                    changed_basis(&overlap)
                };
                if changed {
                    return fetch(c, s, start, end, source);
                }
                // The overlap verifies continuity when an index source changes.
                // Keep the original closes and append only new sessions.
                if index && old.source != source {
                    let last = &old.bars.last().context("缺少指数收盘")?.date;
                    fresh.bars.retain(|b| b.date > *last);
                    fresh.invalid_days.retain(|d| d > last);
                    let mut extended = old.clone();
                    extended.bars.append(&mut fresh.bars);
                    extended.invalid_days.append(&mut fresh.invalid_days);
                    extended.through = fresh.through;
                    extended.source = fresh.source;
                    return Ok(extended);
                }
                let mut prior: Vec<_> = old
                    .bars
                    .iter()
                    .filter(|b| b.date < first.to_string())
                    .cloned()
                    .collect();
                prior.append(&mut fresh.bars);
                fresh.bars = prior;
                if fresh.latest_ex_date.is_none() {
                    fresh.latest_ex_date.clone_from(&old.latest_ex_date);
                }
                fresh.from = old.from.clone();
                fresh.invalid_days.extend(
                    old.invalid_days
                        .iter()
                        .filter(|d| *d < &first.to_string())
                        .cloned(),
                );
            }
            Ok(fresh)
        };
        match obtain().or_else(|e| {
            if e.chain().any(|e| {
                e.downcast_ref::<reqwest::Error>()
                    .is_some_and(|r| r.is_timeout() || r.is_connect())
            }) {
                obtain()
            } else {
                Err(e)
            }
        }) {
            Ok(q) => return Ok(q),
            Err(e) => {
                let detail = match e.downcast_ref::<reqwest::Error>() {
                    Some(r) if r.is_timeout() => "请求超时".into(),
                    Some(r) => match r.status() {
                        Some(status) => format!("HTTP {}", status.as_u16()),
                        None if r.is_decode() => "行情响应格式异常".into(),
                        None => "行情连接失败".into(),
                    },
                    None => format!("{e:#}"),
                };
                errors.push(format!("{source}：{detail}"));
            }
        }
    }
    Err(anyhow!("{}", errors.join("；")))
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
    fn suggestions_keep_mainland_stocks_and_etfs_in_provider_order() -> Result<()> {
        let table = serde_json::json!({"Status":0,"Data":[
            {"Code":"600036","Name":"招商银行","SecurityTypeName":"沪A"},
            {"Code":"03968","Name":"招商银行","SecurityTypeName":"港股"},
            {"Code":"688981","Name":"中芯国际","SecurityTypeName":"科创板"},
            {"Code":"300750","Name":"宁德时代","SecurityTypeName":"深A"},
            {"Code":"000300","Name":"沪深300","SecurityTypeName":"指数"},
            {"Code":"161706","Name":"招商成长LOF","SecurityTypeName":"基金"},
            {"Code":"510300","Name":"沪深300ETF华泰柏瑞","SecurityTypeName":"基金"},
            {"Code":"159003","Name":"招商快线ETF","SecurityTypeName":"基金"},
            {"Code":"bad","Name":"未知","SecurityTypeName":"沪A"}
        ]});
        let rows = search_results(&table)?;
        assert_eq!(rows[0].name, "招商银行");
        assert_eq!(
            rows.iter().map(|s| s.code.as_str()).collect::<Vec<_>>(),
            ["600036", "688981", "300750", "510300", "159003"]
        );
        assert!(
            search_results(&serde_json::json!({"Status":0,"TotalCount":0,"Data":null}))?.is_empty()
        );
        assert!(search_results(&serde_json::json!({"Status":1})).is_err());
        Ok(())
    }

    #[test]
    fn etf_cash_and_reverse_split_are_separate_from_prices() -> Result<()> {
        let page="var strbzdm = '512100';除息日<tbody><tr><td>2025年</td><td>2025-01-14</td><td>2025-01-15</td><td>每10份派现金0.3700元</td><td>2025-01-20</td></tr></tbody>拆分折算日<tbody><tr><td>2022年</td><td>2022-09-02</td><td>份额折算</td><td>1:0.3656</td></tr></tbody>";
        let events = etf_distributions(page, "512100")?;
        assert_eq!(events["2025-01-15"].pay_date.as_deref(), Some("2025-01-20"));
        let split = &events["2022-09-02"];
        assert_eq!(split.units(10000), 3656);
        assert!((split.price(0.982) * 3656. - 9820.).abs() < 1e-6);
        assert!((events["2025-01-15"].cash - 0.037).abs() < 1e-9);
        assert!(etf_distributions(page, "510300").is_err());
        assert!(etf_distributions(&page.replace("1:0.3656", "-"), "512100").is_err());
        Ok(())
    }
    #[test]
    fn distributions_require_complete_implemented_records() -> Result<()> {
        let mut response = serde_json::json!({"success":true,"result":{"count":2,"data":[
            {"SECURITY_CODE":"000672","ASSIGN_PROGRESS":"实施分配","EQUITY_RECORD_DATE":"2024-06-06","EX_DIVIDEND_DATE":"2024-06-07 00:00:00","PRETAX_BONUS_RMB":3,"BONUS_IT_RATIO":5},
            {"SECURITY_CODE":"000672","ASSIGN_PROGRESS":"预案"}
        ]}});
        let mut events = distributions(&response, "000672")?;
        let mut payments = serde_json::json!({"success":true,"result":{"count":1,"data":[
            {"SECURITY_CODE":"000672","EX_DIVIDEND_DATE":"2024-06-07","PAY_CASH_DATE":"2024-06-11"}
        ]}});
        add_payments(&payments, "000672", &mut events)?;
        assert_eq!(events["2024-06-07"].pay_date.as_deref(), Some("2024-06-11"));
        payments["result"]["data"][0]["PAY_CASH_DATE"] = "2024-06-06".into();
        assert!(add_payments(&payments, "000672", &mut events).is_err());
        assert_eq!(events.len(), 1);
        assert_eq!(events["2024-06-07"].cash, 0.3);
        assert_eq!(events["2024-06-07"].bonus, 0.5);
        assert!(distributions(&response, "000538").is_err());
        response["result"]["count"] = 3.into();
        assert!(distributions(&response, "000672").is_err());
        Ok(())
    }
    #[test]
    fn adjustment_change_requires_replacement() {
        let b = parse(&["2026-11-25", "4.18", "4.14", "4.19", "4.13", "200"]).unwrap();
        let mut corrected = b.clone();
        corrected.high = 4.17;
        assert!(changed_basis(&[(&b, &corrected)]));
        assert!(changed_basis(&[]));
        assert!(!changed_basis(&[(&b, &b)]));
    }
    #[test]
    fn index_can_extend_cached_closes_across_sources() -> Result<()> {
        let start: NaiveDate = "2026-11-16".parse()?;
        let end: NaiveDate = "2026-11-27".parse()?;
        fn sample(s: &str, from: NaiveDate, through: NaiveDate, source: &str) -> Result<QuoteSet> {
            let bars = from
                .iter_days()
                .take_while(|d| *d <= through)
                .map(|d| parse(&[&d.to_string(), "3990", "3990.70", "4000", "3980", "1000"]))
                .collect::<Result<Vec<_>>>()?;
            Ok(QuoteSet {
                symbol: s.into(),
                name: String::new(),
                source: source.into(),
                actions: BTreeMap::new(),
                latest_ex_date: None,
                invalid_days: vec![],
                from: from.to_string(),
                through: through.to_string(),
                bars,
            })
        }
        let c = client()?;
        let mut cached = sample("sh000300", start, end, "东方财富")?;
        cached.from = "2016-11-28".into();
        let out = refresh_with(
            &c,
            "sh000300",
            start,
            end + Days::new(3),
            Some(&cached),
            |_, s, from, through, source| {
                assert_eq!(from.to_string(), "2026-11-22");
                ensure!(source == "新浪", "行情中断");
                let mut q = sample(s, from, through, source)?;
                for b in &mut q.bars {
                    b.close = 3990.69;
                    b.volume = 999.;
                }
                Ok(q)
            },
        )?;
        assert!(out.retains_history(&cached));
        assert!(out.bars.starts_with(&cached.bars));
        assert_eq!(out.bars.len(), cached.bars.len() + 3);
        assert_eq!(out.bars.last().unwrap().date, "2026-11-30");
        Ok(())
    }
    #[test]
    fn shanghai_index_and_shenzhen_stock_have_separate_keys() {
        assert_eq!(symbol("000001").unwrap(), "sz000001");
        assert_ne!(symbol("000001").unwrap(), "sh000001");
    }
}
