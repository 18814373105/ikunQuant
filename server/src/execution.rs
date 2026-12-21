use crate::{engine::round_lot, market::Distribution, model::Bar};
use std::collections::BTreeMap;

pub type Actions = BTreeMap<String, BTreeMap<String, Distribution>>;

fn stamp_rate(code: &str, date: &str, sell: bool) -> f64 {
    if code.starts_with(['1', '5']) || (!sell && date >= "2008-09-19") {
        return 0.;
    }
    if date >= "2023-08-28" {
        0.0005
    } else if date >= "2008-04-24" {
        0.001
    } else if date >= "2007-05-30" {
        0.003
    } else if date >= "2005-01-24" {
        0.001
    } else if date >= "2001-11-16" {
        0.002
    } else if date >= "1998-06-12" {
        0.004
    } else if date >= "1997-05-10" {
        0.005
    } else {
        0.003
    }
}

// Slippage is a cash cost so the fill can still be reconciled to the actual opening print.
pub fn costs(code: &str, date: &str, sell: bool, amount: f64) -> f64 {
    let cents = |rate: f64| (amount * rate * 100. + 1e-9).round();
    (cents(0.0001) + cents(0.0005) + cents(stamp_rate(code, date, sell))) / 100.
}

pub fn affordable(code: &str, date: &str, price: f64, budget: f64) -> u64 {
    let gross = price * (1.0006 + stamp_rate(code, date, false));
    // Each of the three costs rounds independently to cents. Check the top candidate exactly.
    let mut qty = round_lot(budget + 3. * 0.005, gross);
    if qty > 0 && price * qty as f64 + costs(code, date, false, price * qty as f64) > budget + 1e-8
    {
        qty -= 100;
    }
    qty
}

impl Distribution {
    pub fn price(&self, price: f64) -> f64 {
        (price - self.cash) / (1. + self.bonus)
    }
    pub fn units(&self, units: u64) -> u64 {
        let scaled = units as f64 * (1. + self.bonus);
        if self.bonus < 0. {
            // Consolidations such as 511030 round a fractional unit up.
            (scaled - 1e-8).ceil() as u64
        } else {
            (scaled + 1e-8).floor() as u64
        }
    }
    pub fn adjust_bar(&self, bar: &mut Bar) {
        for p in [&mut bar.open, &mut bar.close, &mut bar.high, &mut bar.low] {
            *p = self.price(*p);
        }
    }
}

#[derive(Clone, Copy)]
pub struct Opening {
    pub price: f64,
    pub buy_limit: u64,
    pub sell_blocked: bool,
    pub charge: bool,
}

pub fn opening(code: &str, bars: &[Bar], i: usize, actions: &Actions) -> Opening {
    let bar = &bars[i];
    let mut open = Opening {
        price: bar.open,
        buy_limit: u64::MAX,
        sell_blocked: false,
        charge: actions.contains_key(code),
    };
    let Some(events) = actions.get(code) else {
        return open;
    };
    let Some(prev) = bars[..i].iter().rev().find(|b| b.volume > 0.) else {
        return open;
    };
    let mut reference = prev.close;
    let mut lots = prev.volume;
    // Use only information available at the open. Volume has already been converted to lots.
    for (_, event) in events.range::<String, _>((
        std::ops::Bound::Excluded(&prev.date),
        std::ops::Bound::Included(&bar.date),
    )) {
        reference = event.price(reference);
        lots *= 1. + event.bonus;
    }
    let ticks = if code.starts_with(['1', '5']) {
        1000.
    } else {
        100.
    };
    let band = if code.starts_with("688")
        || code.starts_with("58")
        || ((code.starts_with("30") || code == "159915") && bar.date.as_str() >= "2020-08-24")
    {
        0.20
    } else {
        0.10
    };
    let limit = |sign: f64| (reference * (1. + sign * band) * ticks + 1e-8).round() / ticks;
    open.sell_blocked = bar.open <= limit(-1.);
    open.buy_limit = if bar.open >= limit(1.) {
        0
    } else {
        (lots / 100.).floor() as u64 * 100
    };
    open
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_minimum_and_no_stamp_duty_on_funds() {
        assert_eq!(costs("510300", "2026-01-01", true, 1000.), 0.6);
        assert_eq!(costs("600000", "2026-01-01", false, 1000.), 0.6);
        assert_eq!(costs("600000", "2026-01-01", true, 1000.), 1.1);
        assert_eq!(costs("600000", "2022-01-01", true, 1000.), 1.6);
        assert_eq!(affordable("000333", "2026-01-01", 10., 1000.), 0);
        assert_eq!(affordable("000333", "2026-01-01", 10., 1000.60), 100);
    }
}
