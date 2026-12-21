use crate::{market::Distribution, model::Point};
use anyhow::{ensure, Context, Result};
use chrono::{Months, NaiveDate};
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone)]
struct Lot {
    acquired: String,
    shares: u64,
    // Per original share. A later distribution does not multiply earlier tax claims.
    dividends: f64,
    withheld: f64,
}

#[derive(Default, Clone)]
struct Payment {
    gross: f64,
    withheld: f64,
}

#[derive(Default, Clone)]
pub struct Ledger {
    lots: BTreeMap<String, VecDeque<Lot>>,
    pending: BTreeMap<String, Payment>,
    paid: f64,
    tax: f64,
}

fn money(value: f64) -> f64 {
    (value * 100. + 1e-9).round() / 100.
}

fn fund(code: &str) -> bool {
    code.starts_with(['1', '5'])
}

impl Ledger {
    pub fn buy(&mut self, code: &str, date: &str, shares: u64) {
        if !fund(code) && shares > 0 {
            self.lots.entry(code.into()).or_default().push_back(Lot {
                acquired: date.into(),
                shares,
                dividends: 0.,
                withheld: 0.,
            });
        }
    }

    // Called once before ex-day orders. The receivable survives a sale of all shares.
    pub fn accrue(
        &mut self,
        code: &str,
        date: &str,
        shares: u64,
        event: &Distribution,
    ) -> Result<f64> {
        if shares == 0 {
            return Ok(0.);
        }
        let mut net = 0.;
        if event.cash > 0. {
            let pay = event
                .pay_date
                .as_deref()
                .with_context(|| format!("{code} {date} 缺少红利发放日，无法确认可用现金"))?;
            let record = event.record_date.as_deref().context("缺少权益登记日")?;
            ensure!(record <= date && date <= pay, "{code} {date} 红利日期异常");
            let rate = if fund(code) || record >= "2015-09-08" {
                0.
            } else if record >= "2013-01-01" {
                0.05
            } else if pay >= "2005-06-13" {
                0.1
            } else {
                0.2
            };
            let gross = money(event.cash * shares as f64);
            let withheld = money(gross * rate);
            let payment = self.pending.entry(pay.into()).or_default();
            payment.gross += gross;
            payment.withheld += withheld;
            net = gross - withheld;
            if !fund(code) && record >= "2013-01-01" {
                let lots = self.lots.get_mut(code).context("缺少分红持仓批次")?;
                for lot in lots {
                    ensure!(
                        lot.acquired.as_str() <= record,
                        "{code} {date} 登记日与持仓不符"
                    );
                    lot.dividends += event.cash;
                    lot.withheld += event.cash * rate;
                }
            }
        }
        self.buy(code, date, event.units(shares).saturating_sub(shares));
        Ok(net)
    }

    pub fn sell(&mut self, code: &str, day: &str, mut qty: u64) -> Result<f64> {
        if fund(code) || qty == 0 {
            return Ok(0.);
        }
        let lots = self.lots.get_mut(code).context("缺少卖出持仓批次")?;
        let mut tax = 0.;
        while qty > 0 {
            let lot = lots.front_mut().context("卖出数量超过持仓批次")?;
            let sold = qty.min(lot.shares);
            if lot.dividends > 0. {
                let acquired: NaiveDate = lot.acquired.parse()?;
                let sale: NaiveDate = day.parse()?;
                let rate = if sale <= acquired + Months::new(1) {
                    0.2
                } else if sale <= acquired + Months::new(12) {
                    0.1
                } else {
                    0.
                };
                tax += (lot.dividends * rate - lot.withheld).max(0.) * sold as f64;
            }
            qty -= sold;
            lot.shares -= sold;
            if lot.shares == 0 {
                lots.pop_front();
            }
        }
        let tax = money(tax);
        self.tax = money(self.tax + tax);
        Ok(tax)
    }

    // Daily data gives no intraday payment time. Today's distribution is spendable
    // after the close. A payment during a market holiday is ready at the next open.
    pub fn settle(&mut self, day: &str, at_close: bool) -> f64 {
        let mut cash = 0.;
        while self
            .pending
            .first_key_value()
            .is_some_and(|(date, _)| date.as_str() < day || (at_close && date == day))
        {
            let (_, payment) = self.pending.pop_first().unwrap();
            self.paid = money(self.paid + payment.gross);
            self.tax = money(self.tax + payment.withheld);
            cash += payment.gross - payment.withheld;
        }
        money(cash)
    }

    pub fn mark(&self, mut point: Point) -> Point {
        point.receivable = money(self.pending.values().map(|p| p.gross - p.withheld).sum());
        point.value += point.receivable;
        point.dividends_paid = self.paid;
        point.dividend_tax = self.tax;
        point
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(record: &str, pay: &str) -> Distribution {
        Distribution {
            record_date: Some(record.into()),
            pay_date: Some(pay.into()),
            cash: 1.,
            bonus: 0.,
        }
    }

    #[test]
    fn partial_fifo_sales_and_sale_before_payment() -> Result<()> {
        let mut l = Ledger::default();
        let code = "600036";
        l.buy(code, "2023-05-31", 100);
        l.buy(code, "2023-06-03", 100);
        l.buy(code, "2024-05-03", 200);
        l.accrue(code, "2024-06-03", 400, &event("2024-05-31", "2024-06-06"))?;
        l.buy(code, "2024-06-03", 100);
        // Over a year, exactly one year and exactly one month.
        assert_eq!(l.sell(code, "2024-06-03", 300)?, 30.);
        assert_eq!(l.sell(code, "2024-06-04", 200)?, 10.);
        assert_eq!(l.settle("2024-06-06", false), 0.);
        assert_eq!(l.settle("2024-06-06", true), 400.);
        assert_eq!(l.settle("2024-06-07", true), 0.);
        assert_eq!(l.tax, 40.);
        Ok(())
    }

    #[test]
    fn historical_withholding_and_etf_payments() -> Result<()> {
        for (record, ex, withheld, extra) in [
            ("2005-06-09", "2005-06-10", 20., 0.),
            ("2012-08-09", "2012-08-10", 10., 0.),
            ("2014-06-09", "2014-06-10", 5., 15.),
            ("2024-06-06", "2024-06-07", 0., 20.),
        ] {
            let mut l = Ledger::default();
            l.buy("000333", record, 100);
            let e = event(record, ex);
            assert_eq!(l.accrue("000333", ex, 100, &e)?, 100. - withheld);
            l.accrue("510300", ex, 100, &e)?;
            assert_eq!(l.sell("510300", ex, 100)?, 0.);
            assert_eq!(l.settle(ex, true), 200. - withheld);
            assert_eq!(l.sell("000333", ex, 100)?, extra);
            assert_eq!(l.tax, withheld + extra);
        }
        Ok(())
    }

    #[test]
    fn missing_pay_date_is_not_assumed_and_closed_market_payment_carries_over() -> Result<()> {
        let mut l = Ledger::default();
        let mut e = event("2024-06-06", "2024-06-08");
        l.accrue("510300", "2024-06-07", 100, &e)?;
        assert_eq!(l.settle("2024-06-07", true), 0.);
        assert_eq!(l.settle("2024-06-11", false), 100.);
        e.pay_date = None;
        assert!(l.accrue("510300", "2024-06-07", 100, &e).is_err());
        Ok(())
    }
}
