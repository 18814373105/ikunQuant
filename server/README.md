# 本地共享服务

Mac 和 Windows 桌面应用读取同一个 Rust 服务。服务进程持有 SQLite 主库，负责行情、回测、收盘检查和邮件投递。退出客户端后服务继续工作。本地调试时，请保持承载服务的电脑开机并联网。

## 当前本地环境

- 本机服务地址为 `http://127.0.0.1:17860`。另一台电脑在同一可信局域网内使用 `http://<服务机的局域网 IP>:17860`。
- 点击桌面窗口左下角的服务连接状态，填写地址和令牌。应用会先验证地址和访问令牌，验证通过才保存。两端使用同一个令牌。首次在 Windows 调试时，启动桌面项目的 `pnpm tauri dev`，再填写服务地址和令牌。客户端启动、窗口重新获得焦点和前台每 30 秒会更新组合与看板。并发修改同一个组合时，服务器会拒绝旧版本的保存请求。
- 当前 Mac 的私密服务配置为 `~/Library/Application Support/local.portfolio.researchdesk/server/server.json`，服务地址与客户端令牌保存在同级应用目录内的 `connection.json`。可在本机读取该文件的 `token` 字段，交给自己的另一台设备。请把包含令牌的文件留在个人账户目录。
- 当前服务主库是 `~/Library/Application Support/local.portfolio.researchdesk/server/portfolio.sqlite3`。原桌面库留在上一级目录，保存迁移时的数据。后续备份以服务主库为准。
- 本地 SMTP 投递到 Mailpit。服务机上的测试收件箱是 `http://127.0.0.1:18025`，SMTP 监听 `127.0.0.1:11025`。标有「本地联调测试组合」的邮件来自隔离测试库。

## 本地启动

在项目根目录执行。Mailpit、服务端和桌面端各自保持运行。当前工作区已经启动这三个进程。

```sh
appdata="$HOME/Library/Application Support/local.portfolio.researchdesk"
mailpit --listen 127.0.0.1:18025 --smtp 127.0.0.1:11025 --database "$appdata/server/test-inbox.sqlite3"
```

```sh
cargo run --locked --manifest-path server/Cargo.toml -- "$HOME/Library/Application Support/local.portfolio.researchdesk/server/server.json"
```

```sh
pnpm tauri dev
```

Mailpit 命令可使用已安装的可执行文件。在本次调试工作区，Mailpit 位于项目根目录相对路径 `../../work/local-mail/mailpit/1.34.0/bin/mailpit`。服务器使用 SQLite 文件锁，同一个主库只允许启动一个服务进程。

## 数据和通知

北京时间工作日 15:10 起，服务每分钟检查启用状态。指数确认当天已经收盘、组合成分日线到齐后，才提交监控结果。同一天已成功检查的组合在本次运行中跳过；启用新组合或修改其版本会触发重新检查。回测使用请求里的实验参数，监控读取数据库里的正式参数。

仅当日新确认的买点、卖点进入邮件队列。信号、邮件队列、买卖日志在同一个 SQLite 事务中落盘。旧信号和回测信号不会因迁移或重启而补发。买点邮件注明下一交易日可关注买入。SMTP 投递失败后保留记录，五分钟后再试。SMTP 已接收与本地标记成功之间若意外停机，恢复时可能重投同一 Message-ID。

服务配置接受以下字段。相对数据库路径按配置文件所在目录解析，`token` 使用独立随机值（可用 `openssl rand -hex 32` 生成）。局域网明文 HTTP 用于本地调试。部署到轻量服务器时，用 HTTPS 反向代理转发到回环地址，令牌保存在服务机与受信任客户端。

```json
{
  "listen": "127.0.0.1:17860",
  "database": "portfolio.sqlite3",
  "token": "<替换为本机生成的随机访问令牌>",
  "mail": {
    "host": "127.0.0.1",
    "port": 11025,
    "from": "signals@research.test",
    "to": "inbox@research.test"
  }
}
```

需要真实发送时，在服务的私密配置中填写供应商的 SMTP 主机、端口、发信地址、收信地址、`username` 和 `password`，保存后重启服务。远程 SMTP 通过 TLS 连接，587 使用 STARTTLS。服务端私密配置不分发给桌面客户端。

迁移或备份运行中的主库使用 SQLite 的在线备份，例如 `sqlite3 /path/to/portfolio.sqlite3 ".backup '/path/to/backup.sqlite3'"`。迁移时先结束旧端写入，再取一致快照并校验。部署到云端后，把定期生成的备份另存到服务器以外。

## 验证

```sh
cargo test --locked --manifest-path server/Cargo.toml
cargo test --locked --manifest-path server/Cargo.toml replay_to_local_inbox -- --ignored
```

第二条命令要求本机 Mailpit 已在 11025 端口监听。它在独立数据库中生成当日买卖信号，重复提交并确认只投递两封测试邮件。
