import { useEffect, useState } from "react";
import { invoke } from "./api";
import { Desk } from "./Desk";
import { Trace } from "./Trace";
import { Sheet, PanelHead, stepping, signed } from "./Sheets";
import { type SpotFeed } from "./spotQuotes";
import { PricePlot } from "./PricePlot";
import {
  filterNames,
  type Portfolio,
  type Bar,
  color,
  money,
  px,
} from "./types";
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
function Breadth({
  portfolio,
  spot,
  day,
}: {
  portfolio: Portfolio;
  spot: SpotFeed;
  day: string;
}) {
  const counts = [0, 0, 0];
  for (const { code } of portfolio.members) {
    const q = spot.quotes[code];
    if (!q?.previous || q.at.slice(0, 10) !== day) continue;
    counts[q.price > q.previous ? 0 : q.price === q.previous ? 1 : 2]++;
  }
  const covered = counts.reduce((a, b) => a + b, 0);
  return (
    <span
      className="breadth"
      title={day + "　已报价 " + covered + " / " + portfolio.members.length}
    >
      <span>
        {counts.map((v, i) => (
          <i key={i} style={{ flexGrow: v }} />
        ))}
      </span>
      <small>{covered ? counts.join(" / ") : "— / — / —"}</small>
    </span>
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
    [period, Y] = useState(60);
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
  const quote = member && spot.quotes[member.code];
  const selectedChange = member ? change(member.code) : null;
  const quoteDay =
    Object.values(spot.quotes)
      .map((q) => q.at.slice(0, 10))
      .sort()
      .at(-1) ?? "";
  const inspector = (
    <>
      <PanelHead title="标的速览">
        <small>{quote?.at ?? "等待报价"}</small>
      </PanelHead>
      <div className="quoteTop">
        <div>
          <strong>{member?.name ?? "未选择标的"}</strong>
          <small>
            {member?.code}　
            {member && (/^[569]/.test(member.code) ? "上海" : "深圳")}
          </small>
        </div>
        <div>
          <strong>{quote ? px(quote.price) : "—"}</strong>
          <small className={color(selectedChange ?? 0)}>
            {selectedChange !== null ? signed(selectedChange) + "%" : "—"}
          </small>
        </div>
      </div>
      <div className="candleTools">
        <b>日 K</b>
        <small>成交量</small>
        <span />
        {[20, 60].map((n) => (
          <button key={n} aria-pressed={period === n} onClick={() => Y(n)}>
            {n} 日
          </button>
        ))}
      </div>
      <div id="memberPlot">
        <PricePlot
          volume
          name={member?.name ?? ""}
          bars={(member ? (series[member.code] ?? []) : []).slice(-period)}
        />
      </div>
      <PanelHead title="组合属性">
        <button disabled={!p} onClick={() => edit(false)}>
          编辑组合
        </button>
      </PanelHead>
      <div className="propHeading">
        <b>{p?.name ?? "暂无组合"}</b>
        <select
          disabled={!p || busy}
          aria-label="组合状态"
          value={p?.started ? "on" : "off"}
          onChange={(e) => track(e.target.value === "on")}
        >
          <option value="on">模拟监控</option>
          <option value="off">研究中</option>
        </select>
      </div>
      <dl className="propertyList cash">
        <dt>策略</dt>
        <dd>日线锚点反转</dd>
        <dt>初始资金</dt>
        <dd>{p ? money(p.capital) + " 元" : "—"}</dd>
        <dt>信号确认</dt>
        <dd>交易日收盘</dd>
      </dl>
      <div className="propActions">
        <button disabled={!p} onClick={() => edit(true)}>
          策略配置
        </button>
        <button disabled={!p} onClick={ledger}>
          查看台账
        </button>
        <button
          disabled={!p}
          className="primary"
          onClick={() => backtest(member?.code ?? "")}
        >
          进入组合回测 →
        </button>
      </div>
      {p && (
        <details className="deskExtra">
          <summary>策略规则</summary>
          <p>
            单只上限 {money(p.cap)}{" "}
            元　·　收盘突破下跌锚点高点后检查入场过滤，下一交易日开盘模拟买入。
          </p>
          <p>
            首个下跌锚点由阴线收盘跌破前一根阴线最低价形成。此后任意 K
            线收盘严格跌破当前下跌锚点的最低价，即更新锚点。
          </p>
          <p>
            从买入信号 K 线起，阳线或仅有下影线的平盘线，收盘严格超过此前所有 K
            线的最高价，才用当天最低价更新卖出锚点。阳线上下影线合计达到实体的 2
            倍时沿用原锚点，当天最高价仍参与后续比较。
          </p>
          <p>
            跌破卖出锚点或触及 5% 硬止损时退出。回吐保护：
            {p.giveback ? p.giveback + "%" : "关闭"}。
          </p>
          <p>
            已启用过滤：
            {filterNames.filter((_, i) => p.filters[i]).join("、") || "无"}
          </p>
        </details>
      )}
    </>
  );
  return (
    <Desk
      page="library"
      context="组合目录"
      inspector={inspector}
      actions={<button onClick={newPortfolio}>＋ 新建组合</button>}
    >
      <PanelHead title="我的组合">
        <div>
          <small>{all.length} 个组合</small>
          <button disabled={!p || busy} onClick={() => p && remove(p)}>
            删除组合
          </button>
        </div>
      </PanelHead>
      <div className="catalogRail">
        <Sheet
          columns={["组合名称", "状态", "成分数", "当日成分分布　涨 / 平 / 跌"]}
        >
          {all.map((a, i) => (
            <tr
              key={a.id}
              className={a.id === p?.id ? "sel" : ""}
              aria-selected={a.id === p?.id}
              tabIndex={a.id === p?.id ? 0 : -1}
              onClick={() => {
                select(a.id);
                Q("");
                C("");
                O("original");
              }}
              onKeyDown={(e) =>
                stepping(e, (index) => {
                  select(all[index].id);
                  Q("");
                  C("");
                  O("original");
                })
              }
            >
              <td>
                <span className="portfolioLabel">
                  <span
                    className={"groupIcon group" + (i % 3)}
                    aria-hidden="true"
                  >
                    <svg viewBox="0 0 24 24">
                      <path
                        d={
                          [
                            "m3 9 9-5 9 5-9 5z M3 13l9 5 9-5 M5 17l7 4 7-4",
                            "M6 6h12v12H6z M9 9h6v6H9z M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m12 0h3M3 15h3m12 0h3",
                            "M3 4h8v7H3z M14 4h7v7h-7z M3 14h8v6H3z M14 14h7v6h-7z",
                          ][i % 3]
                        }
                      />
                    </svg>
                  </span>
                  {a.name}
                </span>
              </td>
              <td className={a.started ? "healthyText" : ""}>
                {a.started ? "模拟监控" : "研究中"}
              </td>
              <td>{a.members.length}</td>
              <td>
                <Breadth portfolio={a} spot={spot} day={quoteDay} />
              </td>
            </tr>
          ))}
        </Sheet>
        {!p && <p className="empty">{loaded ? "暂无组合" : "正在读取组合…"}</p>}
      </div>
      <div className="memberTitle">
        <h3>
          {p?.name ?? "组合"} <span>/</span> 成分标的
        </h3>
        <small>
          {query ? rows.length + " / " : ""}
          {p?.members.length ?? 0} 只
        </small>
        <input
          aria-label="查找成分标的"
          type="search"
          placeholder="名称或代码"
          value={query}
          onChange={(e) => Q(e.target.value)}
        />
      </div>
      {spot.status && <small className="quoteNotice">{spot.status}</small>}
      {Object.keys(errors).length > 0 && (
        <details className="quoteIssue">
          <summary>行情更新提示 · {Object.keys(errors).length} 项</summary>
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
      <div id="memberTable">
        <Sheet
          columns={[
            "证券名称",
            "代码",
            "最新价 / 元",
            {
              label: "当日涨跌",
              direction:
                order === "original"
                  ? undefined
                  : order === "high"
                    ? "descending"
                    : "ascending",
              sort: () => O(order === "high" ? "low" : "high"),
            },
            "近 20 日走势",
            "市场",
          ]}
        >
          {rows.map((m) => {
            const q = spot.quotes[m.code],
              pct = change(m.code);
            return (
              <tr
                key={m.code}
                tabIndex={member?.code === m.code ? 0 : -1}
                className={member?.code === m.code ? "sel" : ""}
                aria-selected={member?.code === m.code}
                onClick={() => C(m.code)}
                onKeyDown={(e) => stepping(e, (i) => C(rows[i].code))}
                title={q?.at}
              >
                <td>{m.name}</td>
                <td className="ticker">{m.code}</td>
                <td>{q ? px(q.price) : "—"}</td>
                <td className={color(pct ?? 0)}>
                  {pct === null ? "—" : signed(pct) + "%"}
                </td>
                <td>
                  <Trace
                    values={(series[m.code] ?? [])
                      .slice(-20)
                      .map((b) => b.close)}
                  />
                </td>
                <td>{/^[569]/.test(m.code) ? "沪市" : "深市"}</td>
              </tr>
            );
          })}
        </Sheet>
        {!rows.length && (
          <p className="empty">{query ? "没有匹配的标的" : "暂无成分标的"}</p>
        )}
      </div>
      <div className="deskStatus">
        前复权日线　
        {asofs.length ? asofs.join(" / ") : loading ? "读取中…" : "暂无日线"}
      </div>
    </Desk>
  );
}
