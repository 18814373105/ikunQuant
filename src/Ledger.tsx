import { marketClass } from "./marketColors";
import { useState } from "react";
import {
  type Portfolio,
  type Monitor,
  type Entry,
  money,
  cname,
  eventSide,
  pnl,
  px,
  reason,
} from "./types";
import { type SpotFeed, SpotPrice } from "./spotQuotes";
import { signed } from "./Sheets";

export function Ledger({
  p,
  monitor,
  spot,
  events,
  loading,
  source,
  back,
}: {
  p: Portfolio;
  monitor?: Monitor;
  spot: SpotFeed;
  events: Entry[];
  loading: boolean;
  source: string;
  back: () => void;
}) {
  const [code, select] = useState(""),
    [kind, filter] = useState("全部");
  const snapshot = monitor?.summary,
    equity = snapshot?.value,
    cash = snapshot?.cash;
  const held = snapshot ? snapshot.value - snapshot.cash : null,
    weight =
      snapshot && snapshot.value > 0
        ? 100 * (1 - snapshot.cash / snapshot.value)
        : 0;
  const profit = equity === undefined ? null : equity - p.capital;
  const records = events.filter(
    (e) => (!code || e.code === code) && (kind === "全部" || kind === e.kind),
  );
  return (
    <>
      <button className="back" onClick={back}>
        ‹　{source}
      </button>
      <div className="heading">
        <h1>{p.name}</h1>
        <small>{p.started ? "跟踪中" : "研究中"}　·　模拟记账</small>
      </div>
      <p className="muted">
        {monitor?.asof ? "权益截至 " + monitor.asof : "暂无本轮估值快照"}
      </p>
      <section className="capital">
        <div className="capitalrow">
          {[
            ["期末权益", equity],
            ["本轮收益", profit],
            ["持仓市值", held],
            ["账面现金", cash],
          ].map(([name, v]) => (
            <div key={name}>
              <small>{name}</small>
              <strong
                className={
                  name === "本轮收益" && typeof v === "number" ? marketClass(v) : ""
                }
              >
                {typeof v === "number" ? "¥" + money(v) : "—"}
              </strong>
            </div>
          ))}
        </div>

        <div className="allocation">
          <i style={{ width: weight + "%" }} />
        </div>
        <small>
          持仓 {snapshot ? money(weight) + "%" : "—"}　/　现金{" "}
          {snapshot ? money(100 - weight) + "%" : "—"}
        </small>
      </section>
      <div className="ledger">
        <section className="panel">
          <div className="spread">
            <h3>当前持仓</h3>
            <small>
              {snapshot ? (monitor?.trades.length ?? 0) + " 只" : "待检查"}
            </small>
          </div>
          <div className="panelBody">
            {spot.status && <small>{spot.status}</small>}
            {monitor?.trades.map((t) => (
              <button
                key={t.code}
                className={"asset" + (code === t.code ? " sel" : "")}
                aria-pressed={code === t.code}
                onClick={() => {
                  select(t.code);
                  filter("全部");
                }}
              >
                <span className="spread">
                  <b>{cname(p, t.code)}</b>
                  <b className={marketClass(pnl(t))}>{signed(pnl(t))}</b>
                </span>
                <span className="spread">
                  <small>
                    {t.code} · {t.qty.toLocaleString()} 股 / 份
                  </small>
                  <small>收盘浮动盈亏 / 元</small>
                </span>
                <small className="assetFoot">
                  成本 {px(t.price)}　/　最新价{" "}
                  <SpotPrice feed={spot} code={t.code} />
                </small>
              </button>
            ))}
            {!monitor?.trades.length && (
              <p className="empty">
                {snapshot ? "本次检查已确认空仓" : "暂无本轮持仓快照"}
              </p>
            )}
          </div>
        </section>
        <section className="panel">
          <div className="spread">
            <h3>买卖日志</h3>
            <small>{records.length} 条</small>
          </div>
          <div className="journalControls">
            {code ? (
              <button className="link" onClick={() => select("")}>
                {cname(p, code)} ×
              </button>
            ) : (
              <span>全部标的</span>
            )}
            <label>
              事件　
              <select
                aria-label="日志事件"
                value={kind}
                onChange={(e) => filter(e.target.value)}
              >
                {["全部", "买点成立", "模拟买入", "卖点成立", "模拟卖出"].map(
                  (v) => (
                    <option key={v}>{v}</option>
                  ),
                )}
              </select>
            </label>
          </div>
          <div className="panelBody">
            {records.map((e, i) => (
              <details
                key={[e.day, e.kind, e.code, e.price, e.qty, i].join("-")}
                className="journalEntry"
              >
                <summary>
                  <time>{e.day}</time>
                  <b className={eventSide(e.kind)}>{e.kind}</b>
                  <span>
                    {cname(p, e.code)} <small>{e.code}</small>
                  </span>
                  <span>
                    {e.qty ? e.qty.toLocaleString() + " × " : "收盘 "}
                    {px(e.price)}
                  </span>
                </summary>
                <p>
                  {reason(e.why)}　
                  {e.qty > 0 && "成交金额 ¥" + money(e.qty * e.price)}
                </p>
              </details>
            ))}
            {!records.length && (
              <p className="empty">
                {loading
                  ? "正在读取买卖日志…"
                  : events.length
                    ? "当前筛选下没有记录"
                    : "该组合暂无监控买卖记录"}
              </p>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
