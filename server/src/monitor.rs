use crate::{model::*, service, store, Server};
use anyhow::{ensure, Result};
use chrono::{Datelike, NaiveDate, Timelike};
use std::{collections::HashMap, sync::Arc, time::Duration};

pub fn execute(s: &Server, p: &Portfolio, scheduled: Option<NaiveDate>) -> Result<bool> {
    if !s.busy.lock().unwrap().insert(p.id) {
        return Ok(false);
    }
    let result = (|| {
        let mut c = store::db(&s.database)?;
        let r = service::monitor(&s.database, p.clone())?;
        if let Some(day) = scheduled {
            ensure!(r.replay.asof == day.to_string(), "行情尚未更新至 {day}");
        }
        store::commit_monitor(&mut c, &r)?;
        Ok(true)
    })();
    s.busy.lock().unwrap().remove(&p.id);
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
        match execute(s, &p, Some(day)) {
            Ok(false) => continue,
            Ok(true) => {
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
