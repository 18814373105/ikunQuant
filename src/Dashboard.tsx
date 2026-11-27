import { useEffect, useState } from "react";
import { Desk } from "./Desk";
import { Trace } from "./Trace";
import { EquityReview } from "./EquityReview";
import { invoke } from "./api";
import { type SpotFeed, SpotPrice } from "./spotQuotes";
import { PanelHead, Sheet, signed } from "./Sheets";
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
  const today = signals.filter(
    ({ e }) => e.day === day && ["买点成立", "卖点成立"].includes(e.kind),
  );
  const valued = monitors.filter((m) => m.summary);
  const value = valued.reduce((sum, m) => sum + m.summary!.value, 0);
  const capital = valued.reduce((sum, m) => sum + m.portfolio.capital, 0);
  const complete = !!monitors.length && valued.length === monitors.length;
  const account = selected?.summary;
  const inspector = (
    <>
      <PanelHead title="今日信号">
        <small>全部监控组合</small>
      </PanelHead>
      <div className="todaySignals">
        {today.map(({ p, e }) => (
          <section
            className="signalItem"
            key={[p.id, e.code, e.kind].join("/")}
          >
            <div>
              <b className={"signalFlag " + eventSide(e.kind)}>
                {e.kind.slice(0, 2)}
              </b>
              <strong>{cname(p, e.code)}</strong>
            </div>
            <small>
              {e.code}　/　{p.name}
            </small>
            <dl className="propertyList">
              <dt>信号收盘价</dt>
              <dd>{px(e.price)}</dd>
              <dt>{e.kind === "买点成立" ? "可买入日" : "信号确认"}</dt>
              <dd>{e.kind === "买点成立" ? "下一交易日" : "当日收盘"}</dd>
            </dl>
            <details>
              <summary>查看触发依据</summary>
              <p>{reason(e.why)}</p>
              <button onClick={() => signal(p.id, e)}>查看信号日 K 线</button>
            </details>
          </section>
        ))}
        {!today.length && (
          <p className="empty">
            {!loaded
              ? "正在读取收盘信号…"
              : monitors.some((m) => m.error || m.asof !== day)
                ? "暂无今日已确认信号"
                : "今日未触发买卖点"}
          </p>
        )}
      </div>
      <PanelHead title={selected?.portfolio.name ?? "组合详情"}>
        <button
          disabled={!selected}
          onClick={() => selected && ledger(selected.portfolio.id)}
        >
          查看台账
        </button>
      </PanelHead>
      <div className="dockTabs">
        {["当前持仓", "买卖日志"].map((t) => (
          <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {selected?.error && <p className="note">{selected.error}</p>}
      {tab === "当前持仓" ? (
        <>
          <Sheet columns={["证券", "持仓数量", "浮动盈亏 / 元"]}>
            {selected?.trades.map((t) => (
              <tr key={t.code}>
                <td>
                  {cname(selected.portfolio, t.code)}
                  <small className="subCode">{t.code}</small>
                </td>
                <td title={"成本 " + px(t.price)}>{t.qty.toLocaleString()}</td>
                <td className={color(pnl(t))} title="按确认收盘价计算">
                  {signed(pnl(t))}
                </td>
              </tr>
            ))}
          </Sheet>
          {!selected?.trades.length && (
            <p className="empty">{account ? "当前空仓" : "暂无持仓快照"}</p>
          )}
          <dl className="propertyList cash">
            <dt>可用现金 / 元</dt>
            <dd>{account ? money(account.cash) : "—"}</dd>
            <dt>持仓市值 / 元</dt>
            <dd>{account ? money(account.value - account.cash) : "—"}</dd>
          </dl>
          {!!selected?.trades.length && (
            <details className="deskExtra">
              <summary>成本与最新报价</summary>
              {spot.status && <small>{spot.status}</small>}
              {selected.trades.map((t) => (
                <p key={t.code}>
                  {cname(selected.portfolio, t.code)}　{px(t.price)} →{" "}
                  <SpotPrice feed={spot} code={t.code} />
                </p>
              ))}
            </details>
          )}
        </>
      ) : (
        <div className="logRows">
          {entries.map((e, i) => (
            <details className="record" key={i}>
              <summary>
                {e.day}　{selected && cname(selected.portfolio, e.code)}　
                <b className={eventSide(e.kind)}>{e.kind}</b>
              </summary>
              <p>
                {reason(e.why)}　{px(e.price)} {e.qty ? "× " + e.qty : ""}
              </p>
            </details>
          ))}
          {(!selected || logState) && (
            <p className="empty">{logState || "暂无买卖日志"}</p>
          )}
        </div>
      )}
    </>
  );
  return (
    <Desk
      page="home"
      context={
        <>
          监控 {monitors.length} 个组合　/　
          <span className="buy">
            买点 {today.filter((s) => s.e.kind === "买点成立").length}
          </span>
          　卖点 {today.filter((s) => s.e.kind === "卖点成立").length}
        </>
      }
      inspector={inspector}
    >
      <PanelHead title="运行看板">
        <small>仅显示已开启监控的组合</small>
      </PanelHead>
      <div className="monitorTable">
        <Sheet
          columns={[
            "组合",
            "状态",
            "已运行",
            "期末权益 / 元",
            "累计收益 / 元",
            "收益率",
            "本轮走势",
          ]}
        >
          {monitors.map((m, i) => {
            const p = m.portfolio,
              profit = m.summary ? m.summary.value - p.capital : 0;
            return (
              <tr
                key={p.id}
                className={selected === m ? "sel" : ""}
                tabIndex={selected === m ? 0 : -1}
                aria-selected={selected === m}
                onClick={() => select(p.id)}
                onKeyDown={(e) => {
                  if (["ArrowUp", "ArrowDown", "Enter", " "].includes(e.key)) {
                    e.preventDefault();
                    const n = Math.max(
                      0,
                      Math.min(
                        monitors.length - 1,
                        i +
                          Number(e.key === "ArrowDown") -
                          Number(e.key === "ArrowUp"),
                      ),
                    );
                    select(monitors[n].portfolio.id);
                    (
                      e.currentTarget.parentElement as HTMLTableSectionElement
                    ).rows[n].focus();
                  }
                }}
              >
                <td>{p.name}</td>
                <td title={m.error ?? m.asof ?? "等待收盘"}>
                  {m.error ? "待核对" : m.summary ? "已启用" : "待收盘"}
                </td>
                <td>{m.days} 天</td>
                <td>{m.summary ? money(m.summary.value) : "—"}</td>
                <td className={color(profit)}>
                  {m.summary ? signed(profit) : "—"}
                </td>
                <td className={color(profit)}>
                  {m.summary && p.capital
                    ? signed((profit / p.capital) * 100) + "%"
                    : "—"}
                </td>
                <td>
                  <Trace values={m.equity.map((d) => d.value)} />
                </td>
              </tr>
            );
          })}
          {monitors.length > 0 && (
            <tr className="total">
              <td>合计</td>
              <td>{monitors.length} 个组合</td>
              <td>—</td>
              <td>{complete ? money(value) : "—"}</td>
              <td className={color(value - capital)}>
                {complete ? signed(value - capital) : "—"}
              </td>
              <td className={color(value - capital)}>
                {complete && capital
                  ? signed((value / capital - 1) * 100) + "%"
                  : "—"}
              </td>
              <td />
            </tr>
          )}
        </Sheet>
        {!monitors.length && (
          <p className="empty">
            {loaded ? "暂无开启监控的组合" : "正在读取组合…"}　
            {loaded && <button onClick={library}>前往组合</button>}
          </p>
        )}
      </div>
      {selected?.equity.length ? (
        <EquityReview
          key={
            selected.portfolio.id +
            "/" +
            selected.portfolio.started +
            "/" +
            selected.asof
          }
          r={selected}
          title={selected.portfolio.name + "　·　权益走势"}
        />
      ) : (
        <div className="chartEmpty">
          <PanelHead title="组合权益走势" />
          <p className="empty">等待本轮权益记录</p>
        </div>
      )}
    </Desk>
  );
}
