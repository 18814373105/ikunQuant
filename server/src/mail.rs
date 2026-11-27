use crate::{
    model::{Event, Portfolio},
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

pub fn enqueue(tx: &Transaction<'_>, p: &Portfolio, round: &str, e: &Event) -> Result<()> {
    let name = p
        .members
        .iter()
        .find(|m| m.code == e.code)
        .map(|m| m.name.as_str())
        .unwrap_or("");
    let subject = format!("{} · {} · {} {} · {}", p.name, e.kind, name, e.code, e.day);
    let action = if e.kind == "买点成立" {
        "收盘已确认买点，下一交易日可关注买入。"
    } else {
        "本次收盘已触发卖出信号。"
    };
    let reason = match e.why.as_str() {
        "HARD_STOP" => "触发 5% 硬止损",
        "ANCHOR" => "阴线收盘跌破卖出锚点",
        "GIVEBACK" => "盈利回吐",
        other => other,
    };
    let body=format!("{}\n组合：{}\n标的：{} {}\n交易日：{}\n信号收盘价：{:.3}\n依据：{}\n策略提醒，仅作模拟研究。",action,p.name,name,e.code,e.day,e.price,reason);
    tx.execute(
        "INSERT INTO mail_outbox(portfolio,round,day,code,kind,subject,body) VALUES(?,?,?,?,?,?,?)",
        params![p.id, round, e.day, e.code, e.kind, subject, body],
    )?;
    Ok(())
}

fn deliver(path: &Path, mailer: &Mailer) -> Result<bool> {
    let c = store::db(path)?;
    let item=c.query_row("SELECT id,subject,body FROM mail_outbox WHERE sent_at IS NULL AND next_try<=unixepoch() ORDER BY id LIMIT 1",[],
        |r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?))).optional()?;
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
    use crate::{engine, model::*};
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
        p.filters = [false; 3];
        let mut p = store::save(&mut c, p, true).unwrap();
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
        let r = engine::replay(p, data, &sell, &dates[0], true).unwrap();
        let signals = store::commit(&mut c, &r).unwrap();
        assert_eq!(signals.len(), 2);
        assert!(
            signals.iter().any(|e| e.kind == "买点成立")
                && signals.iter().any(|e| e.kind == "卖点成立")
        );
        assert!(store::commit(&mut c, &r).unwrap().is_empty());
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
