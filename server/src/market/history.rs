use super::{is_fund, is_index, valid, Distribution, QuoteSet};
use crate::{
    fuyao::{self, Items},
    model::{now, Bar},
};
use anyhow::{ensure, Context, Result};
use chrono::{Days, Months, NaiveDate};
use reqwest::blocking::Client;
use serde::Deserialize;
use std::collections::BTreeMap;
type Events = BTreeMap<String, Distribution>;

#[derive(Deserialize)]
struct Candle {
    date_ms: i64,
    open_price: f64,
    high_price: f64,
    low_price: f64,
    close_price: f64,
    volume: f64,
}
#[derive(Deserialize)]
struct Event {
    ex_date_ms: i64,
    dividend_per_share: Option<f64>,
    per_share_bonus: Option<f64>,
    allotment_ratio: Option<f64>,
}
#[derive(Deserialize)]
struct Equities {
    thscode: String,
    item: Vec<Event>,
}
#[derive(Deserialize)]
struct FundDividend {
    ex_dividend_date_ms: Option<i64>,
    registration_date_ms: Option<i64>,
    payment_date_ms: Option<i64>,
    per_ten_cash_before_tax: Option<f64>,
}
#[derive(Deserialize)]
struct Dividends {
    dividend_count: usize,
    item: Vec<FundDividend>,
}

fn trading_date(ms: i64) -> Result<String> {
    Ok(fuyao::time(ms)?.date_naive().to_string())
}

fn stock_actions(c: &Client, s: &str, start: &str, end: &str) -> Result<Events> {
    let code = fuyao::code(s);
    let Some(response) = fuyao::query::<Equities>(
        c,
        "a-share/corporate-actions/adjustment-factors",
        &[("thscode", &code), ("from", start), ("to", end)],
    )?
    else {
        return Ok(Events::new());
    };
    ensure!(response.thscode == code, "扶摇除权事件代码不符");
    let mut actions = Events::new();
    for item in response.item {
        let d = trading_date(item.ex_date_ms)?;
        if d.as_str() < start || d.as_str() > end {
            continue;
        }
        let cash = item.dividend_per_share.unwrap_or_default();
        let bonus = item.per_share_bonus.unwrap_or_default();
        let rights = item.allotment_ratio.unwrap_or_default();
        ensure!(
            cash >= 0. && bonus >= 0. && rights >= 0.,
            "{code} {d} 除权事件无效"
        );
        if cash == 0. && bonus == 0. && rights == 0. {
            continue;
        }
        let e = actions.entry(d.clone()).or_default();
        e.cash += cash;
        e.bonus += bonus;
        ensure!(rights == 0., "{code} {d} 涉及配股，无法按未复权日线模拟");
    }
    if !actions.is_empty() {
        // Fuyao's stock events omit registration and payment dates.
        let dates = super::stock_dates(c, s, start, end)?;
        for (d, e) in &mut actions {
            let detail = dates
                .get(d)
                .with_context(|| format!("{s} {d} 缺少登记信息"))?;
            e.record_date.clone_from(&detail.record_date);
            e.pay_date.clone_from(&detail.pay_date);
            ensure!(e.cash == 0. || e.pay_date.is_some(), "{s} {d} 缺少到账日");
        }
    }
    Ok(actions)
}

fn fund_actions(c: &Client, s: &str, from: &str, through: &str, bars: &[Bar]) -> Result<Events> {
    let response: Dividends = fuyao::get(
        c,
        "fund/corporate-actions/dividends",
        &[("thscode", &fuyao::code(s))],
    )?;
    // The fund API has dividends but no split/merge ratio field.
    let mut events = Events::new();
    // Only the last trading day before the request can carry a registration
    // into it. An unrelated older conversion cannot affect this window.
    let first = bars.partition_point(|b| b.date.as_str() < from);
    let earliest = bars[..first].last().map_or(from, |b| b.date.as_str());
    for (day, split) in super::fund_splits(c, &s[2..])? {
        if day.as_str() < earliest || day.as_str() > through || split.bonus == 0. {
            continue;
        }
        if let Some(effective) = effective_day(&day, &split, bars)? {
            if effective >= from && effective <= through {
                ensure!(
                    events.insert(effective.into(), split).is_none(),
                    "{s} {effective} 重复折算"
                );
            }
        }
    }
    if response.dividend_count > 0 {
        ensure!(
            response.item.len() == response.dividend_count,
            "{s} 扶摇基金分红记录不完整"
        );
        for item in response.item {
            let d = trading_date(item.ex_dividend_date_ms.context("基金分红缺少除息日")?)?;
            if d.as_str() < from || d.as_str() > through {
                continue;
            }
            let e = events.entry(d.clone()).or_default();
            let amount = item.per_ten_cash_before_tax.context("基金分红金额缺失")?;
            ensure!(amount >= 0. && e.cash == 0., "{s} {d} 基金派息异常");
            e.cash = amount / 10.;
            e.record_date = item.registration_date_ms.map(trading_date).transpose()?;
            e.pay_date = item.payment_date_ms.map(trading_date).transpose()?;
            ensure!(
                e.record_date.as_ref().is_some_and(|x| x <= &d)
                    && e.pay_date.as_ref().is_some_and(|x| x >= &d),
                "{s} {d} 基金派息日期异常"
            );
        }
    }
    if events
        .iter()
        .any(|(d, e)| e.record_date.as_ref() == Some(d))
    {
        super::resolve_exchange_dates(c, &s[2..], &mut events)?;
    }
    Ok(events)
}

fn candles(c: &Client, s: &str, mut start: NaiveDate, end: NaiveDate) -> Result<Vec<Bar>> {
    let code = fuyao::code(s);
    let mut out = Vec::new();
    let path = if is_index(s) {
        "a-share-index/prices/historical"
    } else {
        "a-share/prices/historical"
    };
    while start <= end {
        let stop = (start + Days::new(3649)).min(end);
        let begin = fuyao::millis(start);
        let last = fuyao::millis(stop);
        let mut query = vec![
            ("thscode", code.as_str()),
            ("interval", "1d"),
            ("start", &begin),
            ("end", &last),
        ];
        if !is_index(s) {
            query.push(("adjust", "none"))
        }
        let data: Items<Candle> = fuyao::get(c, path, &query)?;
        for r in data.item {
            let d = fuyao::time(r.date_ms)?.date_naive();
            ensure!(d >= start && d <= stop, "{s} 扶摇日期越界 {d}");
            out.push(Bar {
                date: d.to_string(),
                open: r.open_price,
                high: r.high_price,
                low: r.low_price,
                close: r.close_price,
                volume: r.volume / 100.,
            });
        }
        start = stop + Days::new(1);
    }
    Ok(out)
}

// The split table may list the registration day. A fund still trading in
// old units on that date changes units only at the next opening. Do not use
// a later price to decide what happened at this open.
fn effective_day<'a>(
    day: &'a str,
    split: &Distribution,
    bars: &'a [Bar],
) -> Result<Option<&'a str>> {
    let Ok(i) = bars.binary_search_by(|b| b.date.as_str().cmp(day)) else {
        // Suspended on the conversion day. Adjust the carried mark and units together.
        return Ok(Some(day));
    };
    let Some(prev) = bars[..i].last() else {
        return Ok(None); // No listed holdings before the first price.
    };
    let open = bars[i].open;
    let old = (open / prev.close - 1.).abs() <= 0.205;
    let new = (open / split.price(prev.close) - 1.).abs() <= 0.205;
    ensure!(old != new, "{day} 无法核实基金折算生效日");
    Ok(if old {
        bars.get(i + 1).map(|b| b.date.as_str())
    } else {
        Some(day)
    })
}

pub fn fetch(c: &Client, s: &str, from: NaiveDate, end: NaiveDate) -> Result<QuoteSet> {
    let mut q = prices(c, s, from, end)?;
    if is_fund(s) {
        // Don't infer suspension on an unconfirmed tail of the daily archive.
        let last = &q.bars.last().context("通达信日线为空")?.date;
        ensure!(*last >= q.from, "{s} 所选区间没有日线");
        q.actions = fund_actions(c, s, &q.from, last, &q.bars)?;
        q.bars.retain(|b| b.date >= q.from);
        ensure!(!q.bars.is_empty(), "{s} 所选区间没有日线");
    } else if !is_index(s) {
        q.actions = stock_actions(c, s, &q.from, &q.through)?;
    }
    Ok(q)
}

pub fn prices(c: &Client, s: &str, from: NaiveDate, end: NaiveDate) -> Result<QuoteSet> {
    ensure!(from <= end, "无效日线区间");
    let start = from.to_string();
    let through = end.to_string();
    let (bars, source) = if is_fund(s) {
        // The archive yields one entire .day file per request. Keep the preceding
        // session available to resolve splits at the boundary of a tail refresh.
        (
            crate::tdx::history(c, s, super::HISTORY_START, end)?,
            "通达信未复权",
        )
    } else if is_index(s) {
        let first = from.max(now().date_naive() - Months::new(60) + Days::new(1));
        let mut bars = candles(c, s, first, end)?;
        let mut source = "同花顺扶摇";
        if first > from {
            let mut older = crate::tdx::history(c, s, from, end.min(first - Days::new(1)))?;
            if !older.is_empty() {
                older.append(&mut bars);
                bars = older;
                source = "同花顺扶摇（五年前通达信）";
            }
        }
        (bars, source)
    } else {
        (candles(c, s, from, end)?, "同花顺扶摇未复权")
    };
    ensure!(!bars.is_empty(), "{s} 所选区间没有日线");
    ensure!(
        bars.iter().all(valid) && bars.windows(2).all(|w| w[0].date < w[1].date),
        "{s} 日线价格或时间异常"
    );
    Ok(QuoteSet {
        symbol: s.into(),
        name: String::new(),
        source: source.into(),
        actions: Events::new(),
        from: start,
        through,
        bars,
        invalid_days: vec![],
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bar(day: &str, price: f64) -> Bar {
        Bar {
            date: day.into(),
            open: price,
            high: price,
            low: price,
            close: price,
            volume: 125.,
        }
    }

    #[test]
    fn fund_conversion_uses_old_units_through_registration_close() -> Result<()> {
        for (prev, last, ratio, next) in [(95., 95.318, 10., 9.530), (10.5, 10.495, 0.1, 104.946)] {
            let bars = [bar("a", prev), bar("b", last), bar("c", next)];
            let split = Distribution {
                bonus: ratio - 1.,
                ..Default::default()
            };
            assert_eq!(effective_day("b", &split, &bars[..2])?, None);
            assert_eq!(effective_day("b", &split, &bars)?, Some("c"));
            assert_eq!(effective_day("c", &split, &bars)?, Some("c"));
        }
        let merged = Distribution {
            bonus: -0.9,
            ..Default::default()
        };
        assert_eq!(merged.units(100), 10);
        assert_eq!(merged.units(101), 11);
        let bars = [bar("2022-01-12", 5.192), bar("2022-01-14", 1.010)];
        let split = Distribution {
            bonus: 4.,
            ..Default::default()
        };
        assert_eq!(
            effective_day("2022-01-13", &split, &bars)?,
            Some("2022-01-13")
        );
        Ok(())
    }
}
