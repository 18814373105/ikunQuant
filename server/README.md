# 本地共享服务

Mac 和 Windows 桌面应用读取同一个 Rust 服务。日线反转和动态平衡都支持独立实验和正式组合模拟运行。服务进程持有 SQLite 主库，负责行情、回测、轮次、收盘检查和邮件投递。退出客户端后服务继续工作。本地调试时，请保持承载服务的电脑开机并联网。

## 当前本地环境

- 本机服务地址为 `http://127.0.0.1:17860`。另一台电脑在同一可信局域网内使用 `http://<服务机的局域网 IP>:17860`。
- 点击桌面窗口左下角的服务连接状态，填写地址和令牌。应用会先验证地址和访问令牌，验证通过才保存。两端使用同一个令牌。首次在 Windows 调试时，启动桌面项目的 `pnpm tauri dev`，再填写服务地址和令牌。客户端启动、窗口重新获得焦点和前台每 30 秒会更新组合与看板。并发修改同一个组合时，服务器会拒绝旧版本的保存请求。
- 当前 Mac 的私密服务配置为 `~/Library/Application Support/local.portfolio.researchdesk/server/server.json`，服务地址与客户端令牌保存在同级应用目录内的 `connection.json`。可在本机读取该文件的 `token` 字段，交给自己的另一台设备。请把包含令牌的文件留在个人账户目录。
- 在服务端私密配置中填写必需的 `fuyao_api_key`，保存后重启服务。密钥只用于访问 `https://fuyao.aicubes.cn/api/`，不发送给桌面端。不要把服务端配置提交到仓库或复制到其他设备。
- 当前服务主库是 `~/Library/Application Support/local.portfolio.researchdesk/server/portfolio.sqlite3`。原桌面库留在上一级目录，保存迁移时的数据。后续备份以服务主库为准。
- 本地 SMTP 投递到 Mailpit。服务机上的测试收件箱是 `http://127.0.0.1:18025`，SMTP 监听 `127.0.0.1:11025`。标有「本地联调测试组合」的邮件来自隔离测试库。

## 本地启动

在项目根目录执行。Mailpit、服务端和桌面端各自保持运行。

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

Mailpit 命令可使用已安装的可执行文件。在本次调试工作区，Mailpit 位于项目根目录相对路径 `../../work/local-mail/mailpit/1.34.0/bin/mailpit`。服务通过数据库旁的 `.server-lock` 文件限制同一个主库只启动一个服务进程。

## 数据库升级

升级前备份主库并同步更新 Mac、Windows 客户端与服务端。运行中的主库可用 `sqlite3 /path/to/portfolio.sqlite3 ".backup '/path/to/backup.sqlite3'"` 取得一致快照。切换服务时先停止旧端写入。启动新版服务会自动迁移到 SQLite `user_version=11`，迁移事务失败会回滚。降级时恢复旧库备份。

- v11 按原报告重建实验对比数据，记录每日调仓、成交、平仓和盈利笔数，保留原报告和实验编号。
- v7 新增标的池 `stock_pools`、批次 `stock_batches`、逐只进度和摘要 `stock_items`、完整报告 `stock_results`。从 v6 升级不改写实验、正式组合或监控记录。删除池仍可查看和重试历史批次。
- v6 新增 `monitor_rounds`、`strategy_signals` 和唯一邮件键 `mail_outbox.signal_key`。按原组合与启动时间整理运行记录，从监控快照及日志还原信号，保留已有成交和已发送记录。迁移不产生新提醒。
- 已停止的旧轮次若无结束时间，`ended` 为 `"unknown"`。缺少配置快照时 `snapshot_missing=true`。活动反转轮次中早于新生效时间的待成交信号标为取消。已有这类成交时，服务会记录警告，下一次重算持仓可能变化。
- v4 先补充 `experiment_index.strategy`，既有实验归为 `reversal`。v3 先为独立实验建立索引及对比数据，保留实验 ID 和原始报告。早于 v3 的库会先移除绑定正式组合的旧研究快照，保留组合、监控快照、买卖日志、检查记录、邮件队列和行情缓存。

## 本地行情库

SQLite 主库的 `quotes` 表按交易所和代码保存未复权日线及权益事件，键为 `daily-v9:sh513100` 等。股票用同花顺，ETF 用通达信。仅用于股票历史图的扩展序列使用 `daily-v9:chart:` 前缀。新请求不读取旧复权或还原价格。无需手动导入、清库或修改数据库版本。

回测报告 `actions[代码][生效日]` 保存每股现金额 `cash`、每份增加比例 `bonus`、登记日 `record_date` 和现金发放日 `pay_date`。实际折算倍数为 1 加 `bonus`。权益点中的 `receivable`、`dividends_paid` 和 `dividend_tax` 分别为应收、累计税前到账和累计红利税。

## API

向 `POST /api` 发送 JSON，请求头使用 `Authorization: Bearer <token>`。例如 `{"method":"rounds","args":{"id":1}}`。无参数时传空对象 `{}`。

### 标的池与单只研究

| 方法 | 参数与行为 |
| --- | --- |
| `search_stocks` | 传 `{keyword}`。按名称或代码检索同花顺扶摇 `meta/tickers/list` 的沪深 A 股和 ETF，支持空格分词，精确匹配优先，最多 30 条 |
| `listed_stocks` | 传 `{codes}`。返回目录中已上市的代码到证券名称的映射，供批量添加、复制及候选列表使用。共享服务缓存扶摇目录 1 小时 |
| `stock_pools` | 按创建顺序返回已保存的池。客户端将各池按代码去重生成「全部标的」，同一代码取首个池的名称 |
| `save_stock_pool` | 传 `{pool}`，含 `id`、`revision`、`name`、`members`。新建时前两项为 0。池名唯一，成员含 `code` 和 `name`，池内代码不可重复。返回保存后的池及新版本号 |
| `delete_stock_pool` | 传 `{id,revision}`。编辑和删除均拒绝过期版本 |
| `run_stock_batch` | 传 `{pool_id,draft}`。仅接受日线反转草稿，名称为池名，成员可选子集。全部标的用 `pool_id=0` 和名称「全部标的」。准备好日历及启用的 G6 数据后返回批次摘要，准备失败时不建批次 |
| `stock_batches`、`stock_batch` | 前者按编号倒序返回批次摘要。后者传 `{id}`，另含逐只 `items`，每项含 `code`、`name`、`summary` 与 `error`，不读取完整报告 |
| `retry_stock` | 传 `{id,code}`。仅失败项可重新排队，沿用原批次的参数、区间、指数和 G6 数据 |
| `stock_result` | 传 `{id,code}`，返回成功项的 `report` |

所有客户端的批次共用 4 个单只计算线程。服务重启后继续尚无摘要和错误的任务。批次的 `completed` 包含 `failed`，重试时两者均减一。逐只独立使用全部初始资金，批次不写入组合实验、监控信号或提醒。

单只摘要的 `total`、`annual`、`drawdown`、`win_rate` 均为比例，回撤取正值。单日年化和无平仓时的胜率为 `null`。`trade_count` 含预热期带入的交易，`closed` 为已平仓笔数，`fill_count` 只统计区间内实际买卖次数。`trend` 最多保留 36 个累计收益率采样点，`warning_count` 为行情提示条数。

### 研究实验

`run_experiment` 接收独立的 `draft`，共有实验名称、成分代码与名称、初始资金。日线反转额外传 `cap`、`filters`、`giveback`。动态平衡只需传按六位代码索引的 `allocations`。每项包含目标仓位 `target` 和相对偏离百分比 `threshold`。例如 `{"target":15,"threshold":15}` 的触发边界为 12.75% 与 17.25%。目标按含现金的当前总权益计算，触发后按目标仓位全额调整。旧规则报告只保留历史结果，不复用为现行策略结果。成交计划中的 `threshold` 记录换算后的百分点距离。首建按组合总预算分配整手，费用及滑点计入预算，目标现金留在账户内。目标仓位须为正。桌面端将空偏离提交为 `threshold: 0`，该成分仅参与首次建仓并持续计入总权益，后续不触发调仓，也不产生跟随委托。两组参数不能混用。区间由与 `draft` 并列的 `years` 指定，省略或 0 表示最长可用区间，另可选 1、3、5、10 年。兼容旧版草稿内的年数。同一回测口径内，相同标的代码集合及资金、策略参数共用编号，名称不参与匹配。默认复用已有区间结果，命中时返回 `reused: true`。传 `reuse: false` 可重算并更新所选区间。返回值，包括 `id`、`name`、`favorite`、`version` 和 `report`。展示名与报告中运行时的名称分开保存。版本 1 是旧实验，版本 2 的 `report.basis` 包含固定预热起点、计划起点和上证收盘快照。固定年数时按估值日倒推年数并额外预热 150 个自然日，保留原买卖及期初持仓规则。

- `experiments` 使用 `offset` 和 `limit` 读取分页摘要，每页 1–100 条。可传 `query`（名称、标的或 `#编号`）、`favorite`、`years`、`strategy`（`balance` 或 `reversal`）、`sort`（`id`、`return` 或 `drawdown`）和 `descending`，默认按编号倒序。
- `update_experiment` 接收 `id` 和要改的 `name` 或 `favorite`，只更改检索表并返回最新摘要。使用 `delete_experiment {id}` 永久删除指定实验。
- `compare_experiments {ids}` 按请求顺序返回 2–5 份不同实验的摘要、成分、日期与权益、每日计划和交易统计（activity）及行情提示。缺少任意一份会返回该实验编号。对比不读取全量 K 线或重跑策略。

动态平衡的报告在 `balance` 中保留按交易日对齐的收盘权重 `weights` 和含逐笔执行记录的 `plans`。首建计划与再平衡计划分开。摘要里的 `plan_count` 不含首建，`trade_count` 为含首建的实际成交笔数。动态平衡的对比条目中 `closed` 和 `wins` 返回 `null`。

实验不会启动监控或发出提醒。创建正式组合只复制配置。删除实验不影响已创建的组合，删除组合也保留实验。

### 正式组合、轮次和信号

正式组合沿用上述两种互斥的策略参数。公共字段为 `id`、`revision`、`name`、`capital`、`years`、`members`、`started`、`ended`，每个成分含 `code`、`name`、`joined`。新建时 ID 和版本设为 0，加入日期传空串，起止时间传 `null`。服务端分配身份、版本和时间。正式模拟从本轮实际生效日计算。

| 方法 | 参数与行为 |
| --- | --- |
| `portfolios`、`overview` | 分别返回全部组合、运行中组合的最新估值及近 5 个交易日信号 |
| `save_portfolio` | 传 `{portfolio,track}`。`track=true` 启动，`track=false` 保存未运行配置或停止当前轮次。运行中只接受原配置，停止后才可编辑。并发写入校验 `revision` |
| `delete_portfolio` | 传 `{id,revision}`。仅可删除未运行的组合，同时删除轮次、信号、日志、快照和邮件记录 |
| `rounds` | 传 `{id}`。按启动时间倒序返回轮次、配置快照、停止时间、估值日及检查错误。使用原始启动时间字符串作为 `round` |
| `last_run`、`ledger` | 均须传 `{id,round}`，分别返回指定轮次的最后成功快照和事件日志。无快照时 `last_run` 返回 `null` |
| `signals` | 可传 `{key}` 查单条、`{id,round}` 查指定轮次或 `{}` 查全部，均返回数组。传 `round` 时必须传 `id` |
| `set_signal_read`、`mark_signals_read` | 分别传 `{key,read}` 设置单条已读状态、传 `{keys}` 批量标为已读，结果跨客户端共享 |

信号种类为 `buy`、`sell`、`initial`、`rebalance`。反转信号携带 `event`，首建与调仓携带 `plan`，实际成交在 `fills` 中。停止时，未完成信号的 `status` 变为 `cancelled`，已成交明细保留。计划原文中仍为 `pending` 的子单按父信号显示为已取消。

## 收盘检查与提醒

每次启动从空仓和初始资金开始，立即同步最近的已确认收盘。按北京时间，动态平衡在 09:30 前启动可参与当天首建，等待所有成分共同可交易的开盘。日线反转在 15:00 前启动可确认当天收盘信号。恰好到达或超过对应时刻时顺延至下一个符合条件的交易日。启动前的收盘只用于显示现金等待状态和预热，不补成交。首次同步失败仍保留已启动的轮次，错误可从 `overview` 或 `rounds` 查看。

周一至周五 15:10 起每分钟检查，待上证指数确认当日收盘后处理活动轮次。若缺少成分最新日线，或刷新丢失本轮所需的已有交易日期，保留上次成功快照和估值日，记录错误后重试。同一服务进程会跳过当日已成功检查的同版本组合。

信号、成交日志、估值快照和邮件队列在同一事务中写入。仅当日新信号入队，单份调仓计划共用一个信号键，一卖四买只入队一次。重复同步、重启及历史补算不重复入队。投递失败后每 5 分钟重试，仅投递当日仍在运行且未取消的信号。若 SMTP 已接收邮件但服务在标记成功前停机，恢复时可能重投同一 Message-ID。

## 服务配置

服务配置接受以下字段。相对数据库路径按配置文件所在目录解析，`token` 使用独立随机值（可用 `openssl rand -hex 32` 生成）。局域网明文 HTTP 用于本地调试。部署到轻量服务器时，用 HTTPS 反向代理转发到回环地址，令牌保存在服务机与受信任客户端。

```json
{
  "listen": "127.0.0.1:17860",
  "database": "portfolio.sqlite3",
  "token": "<替换为本机生成的随机访问令牌>",
  "fuyao_api_key": "<同花顺扶摇 API 密钥>",
  "mail": {
    "host": "127.0.0.1",
    "port": 11025,
    "from": "signals@research.test",
    "to": "inbox@research.test"
  }
}
```

需要真实发送时，在服务的私密配置中填写供应商的 SMTP 主机、端口、发信地址、收信地址、`username` 和 `password`，保存后重启服务。远程 SMTP 通过 TLS 连接，587 使用 STARTTLS。服务端私密配置不分发给桌面客户端。

## 验证

```sh
cargo test --locked --manifest-path server/Cargo.toml
cargo test --locked --manifest-path server/Cargo.toml replay_to_local_inbox -- --ignored
```

第二条命令要求本机 Mailpit 已在 11025 端口监听。它在独立数据库中生成当日买卖信号，重复提交并确认只投递两封测试邮件。

使用隔离库验证行情时，通过环境变量 `HITHINK_FINANCE_API_KEY` 提供密钥，然后运行 `cargo test --locked --manifest-path server/Cargo.toml -- --ignored --test-threads=1 live_ real_etf_restart`。测试会占用扶摇调用额度。
