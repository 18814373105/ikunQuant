import {
  useState,
  useMemo,
  useEffect,
  useRef,
  useId,
  type ReactNode,
} from "react";
import { type Report, type Trade, money, cname, color } from "./types";
import { drawdown, drawdownPercent } from "./drawdown";
import { DrawdownPlot } from "./DrawdownPlot";
import { invoke } from "./api";
import { PanelHead, signed } from "./Sheets";
export function EquityReview({
  r,
  trade,
  extraAction,
  onTrade,
  title = "组合权益",
}: {
  r: Report | Pick<Report, "equity" | "portfolio">;
  title?: string;
  extraAction?: ReactNode;
  trade?: Trade;
  onTrade?: (t: Trade) => void;
}) {
  const points = r.equity,
    n = points.length;
  const chart = useRef<SVGSVGElement>(null);
  const gradient = useId();
  const [size, setSize] = useState({ w: 600, h: 220 });
  useEffect(() => {
    const svg = chart.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width && entry.contentRect.height)
        setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const left = 10,
    right = Math.max(50, size.w - 57),
    axisBottom = Math.max(38, size.h - 25),
    bottom = onTrade ? Math.max(38, axisBottom * 0.58) : axisBottom;
  const episode = useMemo(() => drawdown(points), [points]);
  const { from, trough, depth, recovery } = episode;
  const [focused, setFocused] = useState(false);
  const [day, D] = useState(n - 1),
    [hover, H] = useState<number | null>(null);
  const i = Math.min(n - 1, day),
    point = points[i],
    last = points[n - 1];
  const [symbol, setSymbol] = useState("");
  const [unit, setUnit] = useState<"%" | "元">(onTrade ? "元" : "%");
  const [quotes, setQuotes] = useState<Record<string, number>>({});
  const [status, setStatus] = useState("");
  const [attempt, retry] = useState(0);
  const firstDate = points[0].date,
    lastDate = last.date;
  useEffect(() => {
    let active = true;
    setQuotes({});
    if (!symbol) {
      setStatus("");
      return;
    }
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
      const x = (index: number) =>
          n === 1
            ? (left + right) / 2
            : left + (index * (right - left)) / (n - 1),
        y = (v: number) => bottom - ((v - low) / (high - low)) * (bottom - 14);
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
    }, [points, n, capital, percent, quotes, base, right, bottom]);
  const gridValues = Array.from(
    { length: 5 },
    (_, i) => low + ((high - low) * i) / 4,
  );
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
  const firstMonitoringPoint = n === 1 && !onTrade;
  const involved = useMemo(
    () =>
      "bars" in r
        ? r.trades
            .filter(
              (t) =>
                t.bought <= point.date && (!t.sold || t.sold >= point.date),
            )
            .map((t) => {
              const mark = r.bars[t.code]?.findLast(
                (b) => b.date <= point.date,
              )?.close;
              return {
                t,
                v:
                  ((t.sold === point.date ? t.exit : (mark ?? t.price)) -
                    t.price) *
                  t.qty,
              };
            })
            .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
        : [],
    [r, point.date],
  );
  const locate = (clientX: number, svg: SVGSVGElement) => {
    const box = svg.getBoundingClientRect();
    return Math.max(
      0,
      Math.min(
        n - 1,
        Math.round(((clientX - box.left - left) * (n - 1)) / (right - left)),
      ),
    );
  };
  return (
    <section className="panel researchchart">
      <PanelHead title={title}>
        <div className="equityTools">
          {extraAction}
          {onTrade && <small>对比指数</small>}
          <select
            aria-label="对比指数"
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              setQuotes({});
              setStatus(e.target.value ? "正在读取指数…" : "");
            }}
          >
            <option value="">无</option>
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
      </PanelHead>
      {onTrade && (
        <div className="ddStats">
          <div className="endingEquity">
            <small>期末权益 / 元</small>
            <b>{money(last.value)}</b>
          </div>
          <div>
            <small>组合收益率</small>
            <b className={color(last.value - capital)}>
              {signed((last.value / capital - 1) * 100)}%
            </b>
          </div>
          <div>
            <small>最大回撤</small>
            <b className={"ddDepth " + color(-depth)}>{drawdownPercent(depth)}</b>
          </div>
          <div>
            <small>峰谷损失 / 元</small>
            <b>{money(episode.amount)}</b>
          </div>
        </div>
      )}
      <div className="comparisonMetrics">
        <div>
          <small className="strategyKey">{r.portfolio.name}</small>
          <b className={percent ? color(strategyValue) : ""}>
            {valueLabel(strategyValue)}
          </b>
        </div>
        {symbol && (
          <>
            <div>
              <small className="indexKey">
                {indexName}
                {percent ? "收益" : "等值权益"}
              </small>
              <b
                className={
                  percent && benchmarkValue !== null
                    ? color(benchmarkValue)
                    : ""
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
          </>
        )}
      </div>
      <svg
        ref={chart}
        className="equityPlot"
        viewBox={`0 0 ${size.w} ${size.h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`组合权益${symbol ? "与" + indexName + "同期对比" : ""}${onTrade ? "与每日回撤" : ""}，点击锁定日期，左右键逐日移动`}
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
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#d7c5a5" stopOpacity=".18" />
            <stop offset="1" stopColor="#d7c5a5" stopOpacity="0" />
          </linearGradient>
        </defs>
        {focused && (
          <rect
            className="ddInterval"
            x={x(from)}
            y={10}
            width={x(trough) - x(from)}
            height={axisBottom - 10}
            fill="var(--drawdown)"
            opacity=".09"
          />
        )}
        {gridValues.map((v) => (
          <g key={v}>
            <path
              className="gridLine"
              strokeDasharray="3 4"
              d={`M${left} ${y(v)}H${right}`}
            />
            <text x={right + 7} y={y(v) + 3}>
              {percent ? v.toFixed(1) + "%" : (v / 10000).toFixed(2) + "万"}
            </text>
          </g>
        ))}
        <path
          d={strategyPath + ` L${x(n - 1)} ${bottom}H${x(0)}Z`}
          fill={`url(#${gradient})`}
        />
        {symbol && (
          <path
            data-series="benchmark"
            d={indexPath}
            fill="none"
            stroke="#829bb4"
            strokeWidth="1.6"
          />
        )}
        <path d={strategyPath} fill="none" stroke="#d7c5a5" strokeWidth="2" />
        <circle cx={x(n - 1)} cy={y(strategy[n - 1])} r="3" fill="#dccfb7" />
        {firstMonitoringPoint && (
          <g className="firstEquityPoint">
            <circle cx={x(0)} cy={y(strategy[0])} r="8" />
            <text
              x={x(0)}
              y={
                y(strategy[0]) < 48 ? y(strategy[0]) + 25 : y(strategy[0]) - 17
              }
              textAnchor="middle"
            >
              首日权益　¥{money(points[0].value)}
            </text>
          </g>
        )}
        {first >= 0 && final >= first && (
          <rect
            data-interval="held"
            x={x(first)}
            y={bottom + 1}
            width={Math.max(2, x(final) - x(first))}
            height="3"
            fill="#93c7ce"
          />
        )}
        {onTrade && (
          <DrawdownPlot
            episode={episode}
            x={x}
            left={left}
            right={right}
            top={bottom + 32}
            bottom={axisBottom}
            index={readIndex}
            focused={focused}
          />
        )}
        {focused &&
          ([
            [from, "前高"],
            [trough, "谷底"],
            [recovery, "收复"],
          ] as const).map(([j, name], k) => {
            if (j < 0) return null;
            const xx = x(j),
              yy = y(strategy[j]);
            const nearPrior = k > 0 && xx - x(k === 1 ? from : trough) < 38;
            return (
              <g key={name} data-stage={name}>
                <title>
                  {name}　{points[j].date}　¥{money(points[j].value)}
                </title>
                <path
                  d={`M${xx} ${yy}V${axisBottom}`}
                  stroke="#78857f"
                  strokeDasharray="2 4"
                />
                <circle cx={xx} cy={yy} r="3" fill="#f0c595" />
                <text
                  className="ddStageLabel"
                  x={Math.max(left + 13, Math.min(right - 13, xx))}
                  y={
                    nearPrior
                      ? Math.min(bottom + 3, yy + 15)
                      : Math.max(11, yy - 9)
                  }
                  textAnchor="middle"
                >
                  {name}
                </text>
              </g>
            );
          })}
        {(hover !== null || i !== n - 1) && (
          <path
            d={`M${x(readIndex)} 10V${axisBottom}`}
            stroke="#b1b5b7"
            strokeDasharray="3 3"
          />
        )}
        {[...new Set([0, Math.floor(n / 2), n - 1])].map((j) => (
          <text
            key={j}
            x={x(j)}
            y={size.h - 3}
            textAnchor={
              n === 1
                ? "middle"
                : j === 0
                  ? "start"
                  : j === n - 1
                    ? "end"
                    : "middle"
            }
          >
            {points[j].date}
          </text>
        ))}
      </svg>
      {symbol && (status || benchmarkValue === null) && (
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
        {onTrade && "　回撤 " + drawdownPercent(episode.daily[readIndex])}
      </div>
      {onTrade && (
        <div className="ddSectionTitle">
          <h3>最大回撤区间</h3>
          <button
            className="ddLocate"
            disabled={!depth}
            aria-pressed={focused}
            onClick={() => {
              setFocused(!focused);
              H(null);
              D(focused ? n - 1 : trough);
            }}
          >
            {focused ? "收起区间" : "定位区间"}
          </button>
        </div>
      )}
      {focused && (
        <div className="ddStages">
          <div>
            <small>前高</small>
            <b>{points[from].date}</b>
            <span>¥{money(points[from].value)}</span>
          </div>
          <div>
            <small>谷底</small>
            <b>{points[trough].date}</b>
            <span>
              ¥{money(points[trough].value)} · 下行 {trough - from} 个交易日
            </span>
          </div>
          <div>
            <small>收复前高</small>
            <b>{recovery < 0 ? "尚未收复" : points[recovery].date}</b>
            <span>
              {recovery < 0
                ? "截至回测期末"
                : "谷底后 " + (recovery - trough) + " 个交易日"}
            </span>
          </div>
        </div>
      )}
      {onTrade && (
        <details className="equityMore dateMore">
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
      )}
    </section>
  );
}
