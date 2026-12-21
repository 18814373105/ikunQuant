use crate::{
    model::{now, Portfolio},
    signals::StrategySignal,
    store,
};
use anyhow::{ensure, Context, Result};
use lettre::{
    message::Mailbox, transport::smtp::authentication::Credentials, Message, SmtpTransport,
    Transport,
};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    host: String,
    port: u16,
    from: String,
    to: String,
    username: Option<String>,
    password: Option<String>,
}
pub struct Mailer {
    smtp: SmtpTransport,
    from: Mailbox,
    to: Mailbox,
}
impl Mailer {
    pub fn new(s: Settings) -> Result<Self> {
        let local = matches!(s.host.as_str(), "localhost" | "127.0.0.1" | "::1");
        let mut smtp = if local {
            SmtpTransport::builder_dangerous(&s.host)
        } else if s.port == 587 {
            SmtpTransport::starttls_relay(&s.host)?
        } else {
            SmtpTransport::relay(&s.host)?
        };
        match (s.username, s.password) {
            (Some(user), Some(pass)) => {
                ensure!(!local, "本地测试收件箱无需凭据");
                smtp = smtp.credentials(Credentials::new(user, pass));
            }
            (None, None) => (),
            _ => anyhow::bail!("SMTP 用户名与密码需要成对填写"),
        }
        Ok(Self {
            smtp: smtp
                .port(s.port)
                .timeout(Some(Duration::from_secs(20)))
                .build(),
            from: s.from.parse().context("发信地址无效")?,
            to: s.to.parse().context("收信地址无效")?,
        })
    }
}

pub fn enqueue(tx: &Transaction<'_>, p: &Portfolio, signal: &StrategySignal) -> Result<()> {
    let name = |code: &str| {
        p.members
            .iter()
            .find(|m| m.code == code)
            .map_or("", |m| m.name.as_str())
    };
    let (code, kind, subject, body) = if let Some(e) = &signal.event {
        let subject = format!(
            "{} · {} · {} {} · {}",
            p.name,
            e.kind,
            name(&e.code),
            e.code,
            e.day
        );
        let action = if signal.kind == "buy" {
            "下一交易日关注买入"
        } else {
            "下一交易日关注卖出"
        };
        let body = format!(
            "{action}\n组合 {}\n标的 {} {}\n交易日 {}\n信号收盘价 {:.3}\n依据 {}",
            p.name,
            name(&e.code),
            e.code,
            e.day,
            e.price,
            signal.reason
        );
        (e.code.as_str(), e.kind.as_str(), subject, body)
    } else {
        let plan = signal.plan.as_ref().context("调仓信号缺少计划")?;
        let label = if signal.kind == "initial" {
            "首次建仓"
        } else {
            "动态调仓"
        };
        let subject = format!("{} · {label} · {}", p.name, signal.day);
        let mut lines = vec![
            format!("{} · {} · {label}", p.name, signal.day),
            format!("确认时权益 {:.2} 元", plan.value),
            signal.reason.clone(),
        ];
        for o in &plan.orders {
            if o.amount == 0. {
                continue;
            }
            let action = if o.amount < 0. { "卖出" } else { "买入" };
            lines.push(format!(
                "{} {} · {:.2}% → {:.2}% · 计划{action} {:.2} 元",
                name(&o.code),
                o.code,
                o.before,
                o.after,
                o.amount.abs()
            ));
        }
        lines.push("以上为模拟计划，成交以可交易日的开盘价和可用资金为准。".into());
        ("", signal.kind.as_str(), subject, lines.join("\n"))
    };
    tx.execute(
        "INSERT INTO mail_outbox(portfolio,round,day,code,kind,subject,body,signal_key)
         VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(signal_key) DO NOTHING",
        params![
            p.id,
            signal.round,
            signal.day,
            code,
            kind,
            subject,
            body,
            signal.key
        ],
    )?;
    Ok(())
}

fn pending(c: &rusqlite::Connection) -> Result<Option<(i64, String, String)>> {
    // Retry only while this is still today's active round. Keep historical rows
    // (including unsuccessful deliveries) as an audit trail across restarts.
    Ok(c.query_row(
        "SELECT m.id,subject,m.body FROM mail_outbox m JOIN monitor_rounds r
         ON m.portfolio=r.portfolio AND m.round=r.round
         JOIN strategy_signals s ON s.key=m.signal_key AND json_extract(s.body,'$.status')!='cancelled'
         WHERE m.sent_at IS NULL AND r.ended IS NULL AND m.day=? AND m.next_try<=unixepoch()
         ORDER BY m.id LIMIT 1",
        [now().date_naive().to_string()],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?)
}

fn deliver(path: &Path, mailer: &Mailer) -> Result<bool> {
    let c = store::db(path)?;
    let item = pending(&c)?;
    let Some((id, subject, body)) = item else {
        return Ok(false);
    };
    let msg = Message::builder()
        .from(mailer.from.clone())
        .to(mailer.to.clone())
        .subject(subject)
        .message_id(Some(format!(
            "<portfolio.signal.{id}@{}>",
            mailer.from.email.domain()
        )))
        .body(body)?;
    match mailer.smtp.send(&msg) {
        Ok(_) => {
            c.execute("UPDATE mail_outbox SET sent_at=unixepoch(),attempts=attempts+1,last_error=NULL WHERE id=?",[id])?;
        }
        Err(e) => {
            c.execute("UPDATE mail_outbox SET attempts=attempts+1,last_error=?,next_try=unixepoch()+300 WHERE id=?",params![e.to_string(),id])?;
            eprintln!("邮件 #{id} 未投递，5 分钟后重试：{e}");
        }
    }
    Ok(true)
}
pub fn start(path: PathBuf, mailer: Mailer) {
    std::thread::spawn(move || loop {
        match deliver(&path, &mailer) {
            Ok(true) => continue,
            Ok(false) => (),
            Err(e) => eprintln!("邮件队列：{e:#}"),
        }
        std::thread::sleep(Duration::from_secs(5));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engine, model::*, signals};
    #[test]
    fn only_current_active_uncancelled_signals_are_deliverable() -> Result<()> {
        let path = std::env::temp_dir().join(format!("mail-due-{}.db", std::process::id()));
        store::init(&path)?;
        let mut c = store::db(&path)?;
        let original = store::get(&c, 1)?;
        let (p, _) = store::save(&mut c, original, true)?;
        let round = p.started.as_deref().unwrap();
        let today = now().date_naive();
        let events = [today - chrono::Days::new(1), today].map(|day| Event {
            day: day.to_string(),
            code: p.members[0].code.clone(),
            kind: "买点成立".into(),
            price: 3.0,
            qty: 0,
            why: "确认买点".into(),
        });
        let rows = signals::build(&p, round, &events, &[], &[]);
        let tx = c.transaction()?;
        for row in &rows {
            enqueue(&tx, &p, row)?;
            enqueue(&tx, &p, row)?;
        }
        signals::persist(&tx, &p, rows, None)?;
        tx.commit()?;
        assert_eq!(
            c.query_row("SELECT count(*) FROM mail_outbox", [], |r| r
                .get::<_, u32>(0))?,
            2
        );
        let (_, subject, _) = pending(&c)?.unwrap();
        assert!(subject.contains(&today.to_string()));
        signals::cancel(&c, p.id, round)?;
        assert!(pending(&c)?.is_none());
        drop(c);
        std::fs::remove_file(path)?;
        Ok(())
    }
    #[test]
    #[ignore = "requires the local Mailpit test inbox on port 11025"]
    fn replay_to_local_inbox() {
        let path =
            std::env::temp_dir().join(format!("portfolio-mail-smoke-{}.db", std::process::id()));
        store::init(&path).unwrap();
        let mut c = store::db(&path).unwrap();
        let mut p = store::get(&c, 1).unwrap();
        p.name = "本地联调测试组合".into();
        p.members.truncate(2);
        let Strategy::Reversal { filters, .. } = &mut p.strategy else {
            unreachable!()
        };
        *filters = [false; 2];
        let mut p = store::save(&mut c, p, true).unwrap().0;
        for m in &mut p.members {
            m.joined = "2000-01-01".into();
        }
        let dates: Vec<_> = (0..5)
            .rev()
            .map(|i| (now().date_naive() - chrono::Days::new(i)).to_string())
            .collect();
        let bar = |i: usize, o, h, l, close| Bar {
            date: dates[i].clone(),
            open: o,
            high: h,
            low: l,
            close,
            volume: 100.,
        };
        let sell = vec![
            bar(0, 11., 11., 9.8, 10.),
            bar(1, 10., 10.1, 8.9, 9.),
            bar(2, 9., 10.6, 9., 10.5),
            bar(3, 10.6, 10.8, 10.55, 10.7),
            bar(4, 10.4, 10.5, 9.4, 9.5),
        ];
        let buy = vec![
            bar(2, 11., 11., 9.8, 10.),
            bar(3, 10., 10.1, 8.9, 9.),
            bar(4, 9., 10.6, 9., 10.5),
        ];
        let data = History::from([
            (p.members[0].code.clone(), sell.clone()),
            (p.members[1].code.clone(), buy),
        ]);
        let ResearchDraft::Reversal(draft) = ResearchDraft::from(&p) else {
            unreachable!()
        };
        let replay = engine::replay(
            &draft,
            data,
            &sell,
            &dates[0],
            Some(&p.members),
            &Default::default(),
            Default::default(),
        )
        .unwrap();
        let r = Report {
            portfolio: p,
            replay,
        };
        let signals = store::commit_monitor(&mut c, &r).unwrap();
        assert_eq!(signals.len(), 2);
        assert!(
            signals.iter().any(|e| e.kind == "buy") && signals.iter().any(|e| e.kind == "sell")
        );
        assert!(store::commit_monitor(&mut c, &r).unwrap().is_empty());
        let mailer = Mailer::new(Settings {
            host: "127.0.0.1".into(),
            port: 11025,
            from: "signals@research.test".into(),
            to: "inbox@research.test".into(),
            username: None,
            password: None,
        })
        .unwrap();
        assert!(deliver(&path, &mailer).unwrap());
        assert!(deliver(&path, &mailer).unwrap());
        assert!(!deliver(&path, &mailer).unwrap());
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM mail_outbox WHERE sent_at IS NOT NULL",
                [],
                |r| r.get::<_, usize>(0)
            )
            .unwrap(),
            2
        );
        drop(c);
        std::fs::remove_file(path).unwrap();
    }
}
