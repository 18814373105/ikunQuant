import { useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "./Modal";
import { EquityReview } from "./EquityReview";
import { TradeReview } from "./TradeReview";
import { Sheet, stepping } from "./Sheets";
import { color, filterNames, money, pnl, type Report, type Portfolio } from "./types";
import { compareTrades, type TradeSort } from "./tradeSort";

type PerformanceColumn = "count" | "profit";
type PerformanceSort = { column: PerformanceColumn; direction: "ascending" | "descending" };

export function Research({
  p,
  portfolios,
  switchPortfolio,
  running,
  r,
  go,
  run,
  busy,
  initialCode,
  loading,
}: {
  initialCode: string;
  loading: boolean;
  p: Portfolio;
  portfolios: Portfolio[];
  switchPortfolio: (id: number) => void;
  running: boolean;
  r: Report | null;
  go: () => void;
  run: (years: number, filters: boolean[]) => void;
  busy: boolean;
}) {
  const [selectedYears, Y] = useState<number | null>(null),
    [code, C] = useState(""),
    [selectedBuyDate, setBuyDate] = useState<string | null>(null),
    [tradeSort, setTradeSort] = useState<TradeSort>({
      column: "买入日期",
      ascending: false,
    }),
    [order, setOrder] = useState<PerformanceSort | null>(null),
    [filterDialog, setFilterDialog] = useState(false);
  const [experimentFilters, setExperimentFilters] = useState<boolean[] | null>(null);
  const filters = experimentFilters ?? p.filters;
  const experimental = filters.some((on, i) => on !== p.filters[i]);
  const years = selectedYears ?? r?.portfolio.years ?? p.years;
  function changeFilters(next: boolean[]) {
    if (next.every((on, i) => on === filters[i])) return;
    setExperimentFilters(next.some((on, i) => on !== p.filters[i]) ? next : null);
    run(years, next);
  }
  useEffect(() => {
    C((current) => {
      const members = r?.portfolio.members;
      if (members?.some((m) => m.code === current)) return current;
      if (members?.some((m) => m.code === initialCode)) return initialCode;
      return r?.trades[0]?.code ?? members?.[0]?.code ?? "";
    });
    setBuyDate(null);
  }, [r, initialCode]);
  const list = useMemo(() => {
    const items =
      r?.portfolio.members.map((m) => {
        const trades = r.trades.filter((t) => t.code === m.code);
        return {
          ...m,
          count: trades.length,
          profit: trades.reduce((sum, t) => sum + pnl(t), 0),
        };
      }) ?? [];
    if (!order) return items;
    const sign = order.direction === "ascending" ? 1 : -1;
    return items.sort((a, b) => sign * (a[order.column] - b[order.column]));
  }, [r, order]);
  const performanceHeader = (column: PerformanceColumn, label: string) => ({
    label,
    direction: order?.column === column ? order.direction : undefined,
    sort: () => setOrder((old) => ({
      column,
      direction: old?.column === column && old.direction === "descending"
        ? "ascending"
        : "descending",
    })),
  });
  const trades = useMemo(
    () =>
      (r?.trades.filter((t) => t.code === code) ?? []).sort((a, b) =>
        compareTrades(a, b, tradeSort),
      ),
    [r, code, tradeSort],
  );
  const current = trades.length
    ? Math.max(
        0,
        trades.findIndex((t) => t.bought === selectedBuyDate),
      )
    : -1;
  const chosen = trades[current],
    last = r?.equity.at(-1);
  const [split, setSplit] = useState(44);
  const desk = useRef<HTMLDivElement>(null);
  const resize = (width: number) => setSplit(Math.min(58, Math.max(34, width)));
  const select = (v: string) => {
    C(v);
    setBuyDate(null);
  };
  return (
    <>
      <button className="back" onClick={go}>
        ‹　{p.name} · 组合概览
      </button>
      <div className="heading btHeading">
        <h1>组合回测</h1>
        <div className="actions">
          <select
            aria-label="回测组合"
            value={p.id}
            onChange={(e) => switchPortfolio(Number(e.target.value))}
          >
            {portfolios.map((portfolio) => (
              <option key={portfolio.id} value={portfolio.id}>{portfolio.name}</option>
            ))}
          </select>
          <select
            aria-label="回测时长"
            disabled={loading}
            value={years}
            onChange={(e) => {
              const next = Number(e.target.value);
              Y(next);
              run(next, filters);
            }}
          >
            {[1, 3, 5, 10].map((y) => (
              <option key={y} value={y}>
                近 {y} 年
              </option>
            ))}
          </select>
          <button
            disabled={loading}
            onClick={() => setFilterDialog(true)}
          >
            {experimental ? "信号过滤 · 临时" : "信号过滤"}
          </button>
          <button
            className="primary"
            disabled={busy || loading}
            onClick={() => run(years, filters)}
          >
            {running ? "正在获取日线并回放…" : "运行回测"}
          </button>
        </div>
      </div>
      {filterDialog && (
        <Modal title="回测信号过滤" close={() => setFilterDialog(false)}>
          <h2>回测信号过滤</h2>
          <p>{p.name} · 修改后自动回测。切换组合或离开回测页后恢复组合默认。</p>
          {filterNames.map((name, i) => (
            <label key={name}>
              <input
                type="checkbox"
                checked={filters[i]}
                onChange={(e) => changeFilters(filters.map((on, j) => j === i ? e.target.checked : on))}
              /> {name}
            </label>
          ))}
          <div className="actions">
            <button disabled={!experimental} onClick={() => changeFilters(p.filters)}>恢复组合默认</button>
            <button onClick={() => setFilterDialog(false)}>完成</button>
          </div>
        </Modal>
      )}
      <div
        className="btDesk"
        ref={desk}
        style={{
          gridTemplateColumns: `minmax(0,${split}%) 7px minmax(0,1fr)`,
        }}
      >
        <section id="poolPane">
          {r && last ? (
            <EquityReview
              key={r.checked}
              r={r}
              trade={chosen}
              onTrade={(t) => {
                C(t.code);
                setBuyDate(t.bought);
              }}
            />
          ) : (
            <section className="panel researchchart">
              <h3>策略权益走势</h3>
              <p className="empty">
                {loading
                  ? "正在读取回测快照…"
                  : running
                    ? "正在运行回测…"
                    : "尚无回测结果，运行后可查看权益走势。"}
              </p>
            </section>
          )}
          <section className="panel performance">
            <h3>个股表现</h3>
            <Sheet
              label="个股表现"
              columns={[
                "标的",
                performanceHeader("count", "开仓次数"),
                performanceHeader("profit", "盈亏 / 元"),
              ]}
            >
              {list.map((m) => (
                <tr
                  key={m.code}
                  tabIndex={code === m.code ? 0 : -1}
                  aria-selected={code === m.code}
                  className={code === m.code ? "sel" : ""}
                  onClick={() => select(m.code)}
                  onKeyDown={(e) => stepping(e, (i) => select(list[i].code))}
                >
                  <td>
                    {m.name}　<small>{m.code}</small>
                  </td>
                  <td>{m.count}</td>
                  <td className={color(m.profit)}>{money(m.profit)}</td>
                </tr>
              ))}
            </Sheet>
            {!list.length && <p className="empty">暂无个股表现</p>}
          </section>
          <section className="panel">
            <h3>回测统计</h3>
            {r &&
              (r.portfolio.capital !== p.capital ||
                r.portfolio.cap !== p.cap ||
                r.portfolio.giveback !== p.giveback ||
                r.portfolio.filters.some((flag, i) => flag !== filters[i]) ||
                r.portfolio.members.length !== p.members.length ||
                r.portfolio.members.some(
                  (m, i) => m.code !== p.members[i]?.code,
                ) ||
                r.portfolio.years !== years) && (
                <p className="note">当前显示上一次完成的结果，与所选回测条件不同。</p>
              )}
            {r?.notes.length ? (
              <details className="note">
                <summary>行情说明 · {r.notes.length} 项</summary>
                {r.notes.map((x) => (
                  <p key={x}>{x}</p>
                ))}
              </details>
            ) : null}

            {r && last ? (
              <>
                <p>
                  已平仓 {r.trades.filter((x) => x.sold).length} 笔　·　胜率{" "}
                  {r.trades.some((x) => x.sold)
                    ? money(
                        (100 *
                          r.trades.filter((x) => x.sold && pnl(x) > 0).length) /
                          r.trades.filter((x) => x.sold).length,
                      ) + "%"
                    : "—"}
                  　·　期末持仓 {last.held.length} 只
                </p>
                <details>
                  <summary>过滤与资金跳过 · {r.skipped.length} 次</summary>
                  {r.skipped.map((e, i) => (
                    <p key={i}>
                      {e.day}　{e.code}　{e.kind}
                    </p>
                  ))}
                </details>
              </>
            ) : (
              <small>暂无统计数据</small>
            )}
          </section>
        </section>
        <div
          className="splitter"
          role="separator"
          aria-label="调整左右研究窗格宽度"
          aria-orientation="vertical"
          aria-valuemin={34}
          aria-valuemax={58}
          aria-valuenow={Math.round(split)}
          tabIndex={0}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (
              !e.currentTarget.hasPointerCapture(e.pointerId) ||
              !desk.current
            )
              return;
            const box = desk.current.getBoundingClientRect();
            resize(((e.clientX - box.left) * 100) / box.width);
          }}
          onDoubleClick={() => resize(44)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              resize(split + (e.key === "ArrowRight" ? 2 : -2));
            }
          }}
        />
        <section id="stockPane">
          <TradeReview
            key={[r?.checked, code, chosen?.bought].join("/")}
            r={r}
            portfolio={r?.portfolio ?? p}
            code={code}
            trades={trades}
            index={current}
            choose={(i) => setBuyDate(trades[i].bought)}
            sort={tradeSort}
            sortBy={(column) => {
              setBuyDate(chosen?.bought ?? null);
              setTradeSort((old) => ({
                column,
                ascending: old.column === column && !old.ascending,
              }));
            }}
          />
        </section>
      </div>
    </>
  );
}
