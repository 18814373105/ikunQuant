use crate::{model::*, service, store, Server};
use anyhow::{ensure, Result};
use chrono::{Datelike, NaiveDate, Timelike};
use std::{collections::HashMap, sync::Arc, time::Duration};

pub fn execute(
    s: &Server,
    id: i64,
    years: u32,
    filters: Option<[bool; 3]>,
    day: Option<NaiveDate>,
) -> Result<Report> {
    let monitor = filters.is_none();
    ensure!(
        s.busy.lock().unwrap().insert((id, monitor)),
        "本组合正在计算"
    );
    let result = (|| {
        let mut c = store::db(&s.database)?;
        let mut p = store::get(&c, id)?;
        if let Some(f) = filters {
            p.filters = f;
        }
        ensure!(!monitor || p.started.is_some(), "该组合未跟踪");
        let r = service::calculate(&s.database, p, years, monitor)?;
        if let Some(day) = day {
            ensure!(r.asof == day.to_string(), "行情尚未更新至 {day}");
        }
        store::commit(&mut c, &r)?;
        if monitor {
            store::check_status(&c, &r.portfolio, r.asof.parse()?, "")?;
        }
        Ok(r)
    })();
    s.busy.lock().unwrap().remove(&(id, monitor));
    result
}

fn due(stamp: chrono::DateTime<chrono::FixedOffset>) -> bool {
    stamp.weekday().number_from_monday() <= 5 && (stamp.hour(), stamp.minute()) >= (15, 10)
}

fn check(s: &Server, day: NaiveDate, verified: &mut HashMap<i64, (i64, NaiveDate)>) -> Result<()> {
    let c = store::db(&s.database)?;
    let items: Vec<_> = store::list(&c)?
        .into_iter()
        .filter(|p| p.started.is_some() && verified.get(&p.id) != Some(&(p.revision, day)))
        .collect();
    if items.is_empty() {
        return Ok(());
    }
    match service::confirmed_session() {
        Ok(confirmed) if confirmed == day => (),
        Ok(_) => return Ok(()),
        Err(e) => {
            for p in &items {
                store::check_status(&c, p, day, &format!("交易日历：{e:#}"))?;
            }
            return Err(e);
        }
    }
    for p in items {
        match execute(s, p.id, p.years, None, Some(day)) {
            Ok(_) => {
                verified.insert(p.id, (p.revision, day));
            }
            Err(e) => {
                store::check_status(&c, &p, day, &format!("{e:#}"))?;
                eprintln!("{} 收盘检查失败：{e:#}", p.name);
            }
        }
    }
    Ok(())
}
pub fn start(s: Arc<Server>) {
    std::thread::spawn(move || {
        let mut verified = HashMap::new();
        loop {
            let stamp = now();
            if due(stamp) {
                if let Err(e) = check(&s, stamp.date_naive(), &mut verified) {
                    eprintln!("收盘监控：{e:#}");
                }
            }
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shanghai_weekday_after_data_publication() {
        for (time, expected) in [
            ("2026-11-27T15:09:59+08:00", false),
            ("2026-11-27T15:10:00+08:00", true),
            ("2026-11-28T15:10:00+08:00", false),
        ] {
            assert_eq!(
                due(chrono::DateTime::parse_from_rfc3339(time).unwrap()),
                expected
            );
        }
    }
}
