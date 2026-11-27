import { useState, useMemo, useEffect } from "react";
import { type Report, type Trade, money, cname, color } from "./types";
import { invoke } from "./api";
import { signed } from "./Sheets";
export function EquityReview({
  r,
  trade,
  onTrade,
}: {
  r: Report;
  trade?: Trade;
  onTrade: (t: Trade) => void;
}) {
  const points = r.equity,
    n = points.length;
  const { from, trough, depth } = useMemo(() => {
    let peak = 0,
      from = 0,
      trough = 0,
      depth = 0;
    points.forEach((d, i) => {
      if (d.value >= points[peak].value) peak = i;
      const loss = 1 - d.value / points[peak].value;
      if (loss > depth) {
        depth = loss;
        from = peak;
        trough = i;
      }
    });
    return { from, trough, depth };
  }, [points]);
  const [day, D] = useState(n - 1),
    [hover, H] = useState<number | null>(null);
  const i = Math.min(n - 1, day),
    point = points[i],
    last = points[n - 1];
  const [symbol, setSymbol] = useState("sh000300");
  const [unit, setUnit] = useState<"%" | "元">("%");
  const [quotes, setQuotes] = useState<Record<string, number>>({});
  const [status, setStatus] = useState("正在读取指数…");
  const [attempt, retry] = useState(0);
  const firstDate = points[0].date,
    lastDate = last.date;
  useEffect(() => {
    let active = true;
    setQuotes({});
    setStatus("正在读取指数…");
    invoke<Record<string, number>>("benchmark_closes", {
      symbol,
      start: firstDate,
      end: lastDate,
    })
      .then((data) => {
        if (!active) return;
        setQuotes(data);
        setStatus(data[firstDate] ? "" : "缺少起始日收盘，无法比较");
      })
      .catch(() => {
        if (active) setStatus("指数行情读取失败");
      });
    return () => {
      active = false;
    };
  }, [symbol, firstDate, lastDate, attempt]);
  const capital = r.portfolio.capital;
  const percent = unit === "%";
  const base = quotes[firstDate];
  const { strategy, benchmark, low, high, x, y, strategyPath, indexPath } =
    useMemo(() => {
      const strategy = points.map((p) =>
        percent ? (p.value / capital - 1) * 100 : p.value,
      );
      const benchmark = points.map((p) => {
        const close = quotes[p.date];
        if (!base || !close) return null;
        return percent ? (close / base - 1) * 100 : (capital * close) / base;
      });
      const values = [
        ...strategy,
        ...benchmark.filter((v): v is number => v !== null),
        percent ? 0 : capital,
      ];
      const min = Math.min(...values),
        max = Math.max(...values);
      const padding = (max - min) * 0.07 || (percent ? 1 : capital * 0.005);
      const low = min - padding,
        high = max + padding;
      const x = (index: number) => 68 + ((index + 0.5) * 752) / n,
        y = (v: number) => 157 - ((v - low) / (high - low)) * 137;
      function path(values: (number | null)[]) {
        return values
          .map((v, j) =>
            v === null
              ? ""
              : (j === 0 || values[j - 1] === null ? "M" : "L") +
                x(j) +
                " " +
                y(v),
          )
          .join(" ");
      }
      return {
        strategy,
        benchmark,
        low,
        high,
        x,
        y,
        strategyPath: path(strategy),
        indexPath: path(benchmark),
      };
    }, [points, n, capital, percent, quotes, base]);
  const baseline = percent ? 0 : capital;
  const gridValues = [high, (high + low) / 2, low]
    .filter((v) => Math.abs(y(v) - y(baseline)) >= 16)
    .concat(baseline);
  const readIndex = hover ?? i;
  const strategyValue = strategy[readIndex],
    benchmarkValue = benchmark[readIndex];
  const delta = benchmarkValue === null ? null : strategyValue - benchmarkValue;
  const valueLabel = (v: number | null) =>
    v === null ? "—" : percent ? signed(v) + "%" : "¥" + money(v);
  const indexName = symbol === "sh000300" ? "沪深300" : "上证指数";
  const first = trade ? points.findIndex((d) => d.date >= trade.bought) : -1,
    final = trade
      ? points.findLastIndex((d) => d.date <= (trade.sold ?? last.date))
      : -1;
  const selected = points[hover ?? i];
  const involved = useMemo(
    () =>
      r.trades
        .filter(
          (t) => t.bought <= point.date && (!t.sold || t.sold >= point.date),
        )
        .map((t) => {
          const mark = r.bars[t.code]?.findLast(
            (b) => b.date <= point.date,
          )?.close;
          return {
            t,
            v:
              ((t.sold === point.date ? t.exit : (mark ?? t.price)) - t.price) *
              t.qty,
          };
        })
        .sort((a, b) => Math.abs(b.v) - Math.abs(a.v)),
    [r, point.date],
  );
  const locate = (clientX: number, svg: SVGSVGElement) => {
    const box = svg.getBoundingClientRect();
    return Math.max(
      0,
      Math.min(
        n - 1,
        Math.floor(((((clientX - box.left) / box.width) * 850 - 68) * n) / 752),
      ),
    );
  };
  return (
    <section className="panel researchchart">
      <div className="spread">
        <h3>策略权益走势</h3>
        <div className="equityTools">
          <select
            aria-label="对比指数"
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              setQuotes({});
              setStatus("正在读取指数…");
            }}
          >
            <option value="sh000300">沪深300</option>
            <option value="sh000001">上证指数</option>
          </select>
          <div className="unitToggle" aria-label="权益图单位">
            {(["%", "元"] as const).map((u) => (
              <button
                key={u}
                aria-pressed={u === unit}
                onClick={() => setUnit(u)}
              >
                {u}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="comparisonMetrics">
        <div>
          <small className="strategyKey">策略{percent ? "收益" : "权益"}</small>
          <b className={percent ? color(strategyValue) : ""}>
            {valueLabel(strategyValue)}
          </b>
        </div>
        <div>
          <small className="indexKey">
            {indexName}
            {percent ? "收益" : "等值权益"}
          </small>
          <b
            className={
              percent && benchmarkValue !== null ? color(benchmarkValue) : ""
            }
          >
            {valueLabel(benchmarkValue)}
          </b>
        </div>
        <div>
          <small>{percent ? "收益差 / 百分点" : "权益差 / 元"}</small>
          <b className={delta === null ? "" : color(delta)}>
            {delta === null ? "—" : signed(delta)}
          </b>
        </div>
      </div>
      <svg
        className="equityPlot"
        viewBox="0 0 850 192"
        preserveAspectRatio="none"
        role="img"
        aria-label={`策略与${indexName}同期对比，点击锁定日期，左右键逐日移动`}
        tabIndex={0}
        onPointerMove={(e) => H(locate(e.clientX, e.currentTarget))}
        onPointerLeave={() => H(null)}
        onClick={(e) => D(locate(e.clientX, e.currentTarget))}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            D(
              Math.max(
                0,
                Math.min(n - 1, i + (e.key === "ArrowLeft" ? -1 : 1)),
              ),
            );
            H(null);
          }
        }}
      >
        {depth > 0 && (
          <rect
            x={x(from)}
            y="12"
            width={Math.max(1, x(trough) - x(from))}
            height="146"
            fill="#bb9859"
            opacity=".17"
          />
        )}
        {gridValues.map((v, j) => (
          <g key={j}>
            <path
              className="gridLine"
              strokeDasharray={v === baseline ? undefined : "3 4"}
              d={"M68 " + y(v) + "H820"}
            />
            <text x="1" y={y(v) + 3}>
              {percent ? v.toFixed(2) + "%" : (v / 10000).toFixed(2) + "万"}
            </text>
          </g>
        ))}
        <path d={strategyPath} fill="none" stroke="#85b4ff" strokeWidth="2.4" />
        <path
          data-series="benchmark"
          d={indexPath}
          fill="none"
          stroke="#eab365"
          strokeWidth="2"
          strokeDasharray="6 3"
        />
        {first >= 0 && final >= first && (
          <rect
            data-interval="held"
            x={68 + (first * 752) / n}
            width={Math.max(2, ((final - first + 1) * 752) / n)}
            y="158"
            height="5"
            fill="#93c7ce"
          />
        )}
        <path
          d={"M" + x(readIndex) + " 12V158"}
          stroke="#efc06c"
          strokeWidth="2"
          strokeDasharray="4 3"
        />
        <text x="68" y="186">
          {points[0].date}
        </text>
        <text x="820" y="186" textAnchor="end">
          {last.date}
        </text>
      </svg>
      {(status || benchmarkValue === null) && (
        <div className="indexStatus">
          {status || "该日缺少指数收盘价"}{" "}
          {status && status !== "正在读取指数…" && (
            <button onClick={() => retry((a) => a + 1)}>重试</button>
          )}
        </div>
      )}
      {trade && (
        <div id="holdingCaption">
          本笔持有区间　{trade.bought} → {trade.sold ?? last.date}
          {!trade.sold && "（期末）"}
        </div>
      )}
      <div className="hint">
        {selected.date}　策略权益 ¥{money(selected.value)}　现金 ¥
        {money(selected.cash)}
      </div>
      <div className="hint">基准按首日收盘起算，以相同期初资金折算。</div>
      <div className="lensbar">
        <button onClick={() => D(trough)}>
          定位最大回撤　−{money(depth * 100)}%
        </button>
        <small>
          峰值 {points[from].date} → 谷底 {points[trough].date}
        </small>
      </div>
      <details className="dateMore">
        <summary>查看锁定日的持仓与成交</summary>
        <div className="dateInfo">
          <b>
            {point.date}　¥{money(point.value)}
          </b>
          <p>当日收盘持仓 {point.held.length} 只</p>
          {involved.map(({ t, v }) => (
            <button
              className="exposure"
              key={t.code + t.bought}
              onClick={() => onTrade(t)}
            >
              <span>
                {cname(r.portfolio, t.code)}{" "}
                <small>{t.sold === point.date ? "当日平仓" : "持仓中"}</small>
              </span>
              <b className={color(v)}>{signed(v)} ›</b>
            </button>
          ))}
          {!involved.length && <small>本日无持仓或平仓交易。</small>}
        </div>
      </details>
    </section>
  );
}
