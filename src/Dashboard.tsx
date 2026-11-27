import { useEffect, useState } from "react";
import { invoke } from "./api";
import { type SpotFeed, SpotPrice } from "./spotQuotes";
import { PanelHead, Sheet, signed, stepping } from "./Sheets";
import {
  type Monitor,
  type Entry,
  money,
  color,
  pnl,
  cname,
  reason,
  px,
  eventSide,
} from "./types";

export function Dashboard({
  monitors,
  loaded,
  spot,
  library,
  signal,
  ledger,
}: {
  monitors: Monitor[];
  loaded: boolean;
  spot: SpotFeed;
  library: () => void;
  signal: (id: number, e: Entry) => void;
  ledger: (id: number) => void;
}) {
  const [selection, select] = useState(0),
    [tab, setTab] = useState("当前持仓");
  const selected =
    monitors.find((m) => m.portfolio.id === selection) ?? monitors[0];
  const [entries, setEntries] = useState<Entry[]>([]),
    [logState, setLogState] = useState("");
  useEffect(() => {
    let active = true;
    if (tab === "买卖日志" && selected) {
      setEntries([]);
      setLogState("正在读取买卖日志…");
      invoke<Entry[]>("ledger", { id: selected.portfolio.id })
        .then((list) => {
          if (active) {
            setEntries(list);
            setLogState(list.length ? "" : "暂无买卖日志");
          }
        })
        .catch((e) => {
          if (active) setLogState(String(e));
        });
    }
    return () => {
      active = false;
    };
  }, [tab, selected]);
  const signals = monitors
    .flatMap((m) => m.events.map((e) => ({ p: m.portfolio, e })))
    .sort((a, b) => b.e.day.localeCompare(a.e.day));
  const day = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
  }).format(new Date(spot.now));
  return (
    <>
      <div className="worktitle">
        <h1>运行看板</h1>
        <small>{day}　自动监控 · 收盘确认</small>
      </div>
      <div className="counterBand">
        <span>
          跟踪组合 <b>{monitors.length}</b>
        </span>
        {["买", "卖"].map((side) => {
          const count = signals.filter(
            (s) => s.e.day === day && s.e.kind === side + "点成立",
          ).length;
          return (
            <span key={side}>
              今日{side}点{" "}
              <b className={count ? eventSide(side + "点成立") : ""}>{count}</b>
            </span>
          );
        })}
      </div>
      <PanelHead title="运行中的组合">
        <small>金额单位　元</small>
      </PanelHead>
      <div className="monitorList">
        <Sheet
          columns={[
            "组合名称",
            "状态",
            "已运行",
            "持仓",
            "监控收益",
            "收益率",
            "期末权益",
          ]}
        >
          {monitors.map((m) => {
            const p = m.portfolio,
              profit = m.summary ? m.summary.value - p.capital : 0,
              active = selected === m;
            return (
              <tr
                key={p.id}
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                className={active ? "sel" : ""}
                title={
                  m.error ?? (m.asof ? "权益截至 " + m.asof : "等待自动检查")
                }
                onClick={() => select(p.id)}
                onKeyDown={(e) =>
                  stepping(e, (i) => select(monitors[i].portfolio.id))
                }
              >
                <td>{p.name}</td>
                <td>
                  {m.error
                    ? m.error.startsWith("等待本轮")
                      ? "待收盘"
                      : "检查失败"
                    : m.summary
                      ? "模拟 · 跟踪中"
                      : "等待自动检查"}
                </td>
                <td>{m.days} 天</td>
                <td>{m.summary ? m.trades.length + " 只" : "—"}</td>
                <td className={color(profit)}>
                  {m.summary ? signed(profit) : "—"}
                </td>
                <td className={color(profit)}>
                  {m.summary ? signed((profit / p.capital) * 100) + "%" : "—"}
                </td>
                <td>{m.summary ? money(m.summary.value) : "—"}</td>
              </tr>
            );
          })}
        </Sheet>
        {!selected && (
          <div className="empty">
            {loaded ? "暂无跟踪中的组合" : "正在读取服务台账…"}　
            {loaded && <button onClick={library}>前往组合研究</button>}
          </div>
        )}
      </div>
      <div className="monitorDetail">
        <section>
          <PanelHead title={selected?.portfolio.name ?? "组合明细"}>
            <div>
              {["当前持仓", "买卖日志"].map((s) => (
                <button
                  aria-pressed={tab === s}
                  className={tab === s ? "current" : ""}
                  key={s}
                  onClick={() => setTab(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </PanelHead>
          <div className="monitorActions">
            <small>
              {selected?.asof
                ? "估值截至 " + selected.asof
                : "等待首次收盘估值"}
            </small>
            <div>
              <button
                disabled={!selected}
                onClick={() => selected && ledger(selected.portfolio.id)}
              >
                查看台账
              </button>{" "}
            </div>
          </div>
          <div className="panelBody">
            {spot.status && selected?.trades.length ? (
              <small className="quoteNotice">{spot.status}</small>
            ) : null}
            {selected?.error && <p className="note">{selected.error}</p>}
            {tab === "当前持仓" ? (
              <>
                <Sheet
                  columns={["标的", "股 / 份", "成本", "最新价", "收盘浮盈亏"]}
                >
                  {selected?.trades.map((t) => (
                    <tr key={t.code}>
                      <td>
                        {cname(selected.portfolio, t.code)}{" "}
                        <small>{t.code}</small>
                      </td>
                      <td>{t.qty.toLocaleString()}</td>
                      <td>{px(t.price)}</td>
                      <td>
                        <SpotPrice feed={spot} code={t.code} />
                      </td>
                      <td className={color(pnl(t))}>{signed(pnl(t))}</td>
                    </tr>
                  ))}
                </Sheet>
                {!selected?.trades.length && (
                  <p className="empty">
                    {selected?.summary ? "当前空仓" : "暂无持仓快照"}
                  </p>
                )}
              </>
            ) : selected ? (
              <>
                {entries.map((e, i) => (
                  <details className="record" key={i}>
                    <summary>
                      <small>{e.day}</small>　
                      {cname(selected.portfolio, e.code)}　
                      <b className={eventSide(e.kind)}>{e.kind}</b>
                    </summary>
                    <p>
                      {reason(e.why)}　{px(e.price)}
                      {e.qty ? " × " + e.qty : ""}
                    </p>
                  </details>
                ))}
                {logState && <p className="empty">{logState}</p>}
              </>
            ) : (
              <p className="empty">暂无买卖日志</p>
            )}
          </div>
        </section>
        <section>
          <PanelHead title="收盘信号 · 次日关注">
            <small>{signals.length} 条</small>
          </PanelHead>
          <div className="panelBody">
            <div className="signalAsof">
              {monitors.length
                ? "各组合最近一次确认收盘 · " +
                  ([...new Set(monitors.map((m) => m.asof).filter(Boolean))]
                    .sort()
                    .join("、") || "等待日线")
                : "暂无跟踪组合"}
            </div>
            {signals.map(({ e, p }) => (
              <button
                className="alertLine"
                key={[p.id, e.code, e.kind].join("-")}
                onClick={() => signal(p.id, e)}
              >
                <span className={eventSide(e.kind)}>{e.kind}</span>
                <b>{cname(p, e.code)}</b>
                <small>
                  {p.name}
                  <br />
                  {e.day} ·{" "}
                  {e.kind === "买点成立"
                    ? "下一交易日可买入"
                    : "收盘模拟卖出 · 次日复核持仓"}
                </small>
                <i>›</i>
              </button>
            ))}
            {!signals.length && (
              <p className="empty">
                {monitors.some((m) => !m.summary || m.error)
                  ? "暂无已确认提醒，仍有组合待检查"
                  : "最近一次确认收盘无买卖点"}
              </p>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
