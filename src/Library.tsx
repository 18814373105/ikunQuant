import { useEffect, useState } from "react";
import { invoke } from "./api";
import { Sheet, PanelHead, stepping, signed } from "./Sheets";
import { type SpotFeed, SpotPrice } from "./spotQuotes";
import { PricePlot } from "./PricePlot";
import { filterNames, type Portfolio, type Bar, color, money } from "./types";
type Quotes = Record<string, Bar[]>;
function useQuotes(p: Portfolio | undefined, target: string) {
  const [series, setSeries] = useState<Quotes>({}),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [loading, setLoading] = useState(false),
    [refresh, request] = useState(0);
  useEffect(() => {
    let active = true;
    setSeries({});
    setErrors({});
    if (!p) {
      setLoading(false);
      return;
    }
    setLoading(true);
    async function load(p: Portfolio) {
      const cached = await invoke<Quotes>("member_cache", { id: p.id });
      if (!active) return;
      setSeries(cached);
      const codes = p.members
        .map((m) => m.code)
        .filter((code) => cached[code]?.at(-1)?.date !== target || refresh > 0);
      async function worker() {
        while (active && codes.length) {
          const code = codes.shift()!;
          try {
            const bars = await invoke<Bar[]>("member_quote", { code });
            if (active) setSeries((old) => ({ ...old, [code]: bars }));
          } catch (e) {
            if (active) setErrors((old) => ({ ...old, [code]: String(e) }));
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, codes.length) }, worker),
      );
    }
    load(p)
      .catch((e) => {
        if (active) setErrors({ 行情: String(e) });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [p?.id, p?.revision, refresh, target]);
  return { series, errors, loading, reload: () => request((n) => n + 1) };
}
function Trace({ bars }: { bars: Bar[] }) {
  const values = bars.slice(-20).map((b) => b.close),
    low = Math.min(...values),
    range = Math.max(...values) - low;
  if (!values.length) return <>—</>;
  return (
    <svg className="trace" viewBox="0 0 84 24" aria-hidden="true">
      <polyline
        stroke="currentColor"
        strokeWidth="1.4"
        fill="none"
        points={values
          .map((v, i) =>
            [
              2 + (i * 80) / Math.max(1, values.length - 1),
              range ? 21 - ((v - low) * 18) / range : 12,
            ].join(","),
          )
          .join(" ")}
      />
    </svg>
  );
}
export function Library({
  all,
  spot,
  p,
  select,
  loaded,
  newPortfolio,
  remove,
  edit,
  ledger,
  backtest,
  track,
  busy,
}: {
  all: Portfolio[];
  spot: SpotFeed;
  p?: Portfolio;
  loaded: boolean;
  select: (id: number) => void;
  newPortfolio: () => void;
  remove: (portfolio: Portfolio) => void;
  edit: (strategy: boolean) => void;
  ledger: () => void;
  backtest: (code: string) => void;
  track: (v: boolean) => void;
  busy: boolean;
}) {
  const marketTime = new Date(spot.now + 8 * 3600000);
  if (marketTime.getUTCHours() < 15)
    marketTime.setUTCDate(marketTime.getUTCDate() - 1);
  const { series, errors, loading, reload } = useQuotes(
    p,
    marketTime.toISOString().slice(0, 10),
  );
  const [query, Q] = useState(""),
    [order, O] = useState("original"),
    [code, C] = useState(""),
    [period, Y] = useState(60),
    [expanded, X] = useState(true);
  const change = (k: string) => {
    const q = spot.quotes[k];
    return q?.previous ? (q.price / q.previous - 1) * 100 : null;
  };
  const rows = (p?.members ?? []).filter((m) =>
    (m.code + m.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (order !== "original")
    rows.sort((a, b) => {
      const x = change(a.code),
        y = change(b.code);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return (order === "low" ? 1 : -1) * (x - y);
    });
  const member = rows.find((m) => m.code === code) ?? rows[0];
  const asofs = [
    ...new Set(
      Object.values(series)
        .map((b) => b.at(-1)?.date)
        .filter(Boolean),
    ),
  ].sort();
  return (
    <>
      <div className="worktitle">
        <h1>组合研究</h1>
        <button onClick={newPortfolio}>＋ 新建组合</button>
      </div>
      <div className="catalogDesk researchCatalog">
        <section className="catalogRail">
          <PanelHead title="我的组合">
            <div className="portfolioListActions">
              <small>{all.length} 个</small>
              <button disabled={!p || busy} onClick={() => p && remove(p)}>
                删除组合
              </button>
            </div>
          </PanelHead>
          <div className="portfolioList">
            <Sheet columns={["组合名称", "成分", "状态"]}>
              {all.map((a) => (
                <tr
                  key={a.id}
                  tabIndex={a.id === p?.id ? 0 : -1}
                  className={a.id === p?.id ? "sel" : ""}
                  aria-selected={a.id === p?.id}
                  onClick={() => select(a.id)}
                  onKeyDown={(e) =>
                    stepping(e, (i) => {
                      select(all[i].id);
                      requestAnimationFrame(() =>
                        document
                          .querySelector<HTMLElement>(".catalogRail tr.sel")
                          ?.focus(),
                      );
                    })
                  }
                >
                  <td>{a.name}</td>
                  <td>{a.members.length}</td>
                  <td>{a.started ? "跟踪中" : "研究中"}</td>
                </tr>
              ))}
            </Sheet>
            {!p && (
              <p className="empty">{loaded ? "暂无组合" : "正在读取组合…"}</p>
            )}
          </div>
          <PanelHead title="策略配置">
            <button disabled={!p} onClick={() => edit(true)}>
              设置
            </button>
          </PanelHead>
          <div className="ruleSheet">
            {p ? (
              <>
                <h2>日线反转</h2>
                <div className="fundPair">
                  {[
                    ["组合资金 / 元", p.capital],
                    ["单只上限 / 元", p.cap],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <small>{label}</small>
                      <b>{money(Number(value))}</b>
                    </div>
                  ))}
                </div>
                <dl className="rules">
                  <dt>下跌锚点</dt>
                  <dd>首个下跌锚点由阴线收盘跌破前一根阴线最低价形成。此后任意 K 线的收盘价严格低于当前锚点的最低价，就更新下跌锚点。</dd>
                  <dt>入场条件</dt>
                  <dd>阳线收盘突破下跌锚点高点</dd>
                  <dt>买入时点</dt>
                  <dd>买点收盘确认，下一交易日开盘模拟买入</dd>
                  <dt>卖出锚点</dt>
                  <dd>从买入信号 K 起，阳线或仅带下影线的平盘 K 线，收盘严格超过此前所有 K 线的最高价时，取当日最低价作为卖出锚点。阳线上下影线合计达到实体的 2 倍时，沿用原锚点。单侧影线同样计入，当天最高价仍参与后续突破比较。</dd>
                  <dt>退出条件</dt>
                  <dd>跌破卖出锚点或触及 5% 硬止损</dd>
                  <dt>回吐保护</dt>
                  <dd>{p.giveback ? p.giveback + "%" : "关闭"}</dd>
                </dl>
                <h3>信号过滤</h3>
                {filterNames.map((s, i) => (
                  <div key={s} className="filterRow">
                    <span>{s}</span>
                    <b className={p.filters[i] ? "on" : ""}>
                      {p.filters[i] ? "启用" : "关闭"}
                    </b>
                  </div>
                ))}
              </>
            ) : (
              <p className="empty">暂无策略配置</p>
            )}
          </div>
        </section>
        <section className="instrumentDesk">
          <div className="folioBar">
            <h2>{p?.name ?? "组合概览"}</h2>
            <select
              aria-label="组合状态"
              disabled={busy || !p}
              value={!p ? "" : p.started ? "on" : "off"}
              onChange={(e) => track(e.target.value === "on")}
            >
              {!p && <option value="">—</option>}
              <option value="on">跟踪中</option>
              <option value="off">研究中</option>
            </select>
            <div className="folioActions">
              <button disabled={!p} onClick={ledger}>
                查看台账
              </button>
              <button disabled={!p} onClick={() => edit(false)}>
                编辑组合
              </button>
              <button
                disabled={!p}
                className="primary"
                onClick={() => backtest(member?.code ?? "")}
              >
                进入回测
              </button>
            </div>
          </div>
          <div className="membersBar">
            <div>
              <h3>
                成分标的{" "}
                <small>
                  {query ? rows.length + " / " : ""}
                  {p?.members.length ?? 0} 只
                </small>
              </h3>
              <small>
                {asofs.length
                  ? "前复权日线　" +
                    (asofs.length > 1 ? asofs[0] + " — " : "") +
                    asofs.at(-1)
                  : loading
                    ? "正在读取日线…"
                    : "暂无收盘日线"}
              </small>
            </div>
            <div className="memberControls">
              <input
                aria-label="查找成分标的"
                type="search"
                placeholder="证券名称或代码"
                value={query}
                onChange={(e) => Q(e.target.value)}
              />
              <select
                aria-label="成分标的排序"
                value={order}
                onChange={(e) => O(e.target.value)}
              >
                <option value="original">组合顺序</option>
                <option value="high">涨幅优先</option>
                <option value="low">跌幅优先</option>
              </select>
            </div>
          </div>
          <div id="memberTable">
            {spot.status && (
              <small className="quoteNotice">{spot.status}</small>
            )}
            {Object.keys(errors).length > 0 && (
              <details className="quoteIssue">
                <summary>
                  行情更新提示 · {Object.keys(errors).length} 项
                </summary>
                <button disabled={loading} onClick={reload}>
                  重新获取
                </button>
                {Object.entries(errors).map(([k, v]) => (
                  <p key={k}>
                    {k}　{v}
                  </p>
                ))}
              </details>
            )}
            <Sheet
              columns={[
                "证券名称",
                "代码",
                "最新价",
                "日涨跌幅",
                "近 20 日走势",
              ]}
            >
              {rows.map((m) => {
                const selected = m.code === member?.code,
                  bars = series[m.code] ?? [],
                  pct = change(m.code);
                return (
                  <tr
                    key={m.code}
                    tabIndex={selected ? 0 : -1}
                    className={selected ? "sel" : ""}
                    aria-selected={selected}
                    onClick={() => C(m.code)}
                    onKeyDown={(e) => stepping(e, (i) => C(rows[i].code))}
                    title={spot.quotes[m.code]?.at}
                  >
                    <td>{m.name}</td>
                    <td className="ticker">{m.code}</td>
                    <td>
                      <SpotPrice feed={spot} code={m.code} />
                    </td>
                    <td className={color(pct ?? 0)}>
                      {pct !== null ? signed(pct) + "%" : "—"}
                    </td>
                    <td>
                      <Trace bars={bars} />
                    </td>
                  </tr>
                );
              })}
            </Sheet>
            {!rows.length && (
              <p className="empty">
                {query ? "没有匹配的成分标的" : "暂无成分标的"}
              </p>
            )}
          </div>

          <section id="memberInspector">
            <div className="inspectHead">
              <div className="inspectName">
                <b>{member?.name ?? "个股行情"}</b>
                <small>{member?.code}</small>
                <span>已收盘日 K</span>
                {member && (
                  <small>
                    最新价 <SpotPrice feed={spot} code={member.code} />
                  </small>
                )}
              </div>
              <div className="inspectTools">
                {expanded &&
                  [20, 60].map((n) => (
                    <button
                      disabled={!member}
                      key={n}
                      aria-pressed={period === n}
                      onClick={() => Y(n)}
                    >
                      {n} 日
                    </button>
                  ))}
                <button aria-expanded={expanded} onClick={() => X(!expanded)}>
                  {expanded ? "收起 ▾" : "展开 ▴"}
                </button>
              </div>
            </div>
            {expanded && (
              <div id="memberPlot">
                <PricePlot
                  key={member?.code}
                  name={member?.name ?? ""}
                  bars={(member ? (series[member.code] ?? []) : []).slice(
                    -period,
                  )}
                />
              </div>
            )}
          </section>
        </section>
      </div>
    </>
  );
}
