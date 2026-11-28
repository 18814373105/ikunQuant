import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries, ColorType, createChart, createSeriesMarkers, HistogramSeries,
  LineSeries, type IChartApi, type SeriesMarker, type Time,
} from "lightweight-charts";
import { invoke } from "./api";
import { CandleReadout } from "./CandleReadout";
import { candleColor, candleColors } from "./candleColors";
import { eventLabel, eventSide, px, reason, type Bar, type Entry, type Report } from "./types";
import "./stockHistory.css";

const averages = [
  { days: 60, color: "#c4cbd5" },
  { days: 90, color: "#cb91b7" },
  { days: 120, color: "#d8b16c" },
] as const;
const emptyBars: Bar[] = [];

function average(bars: Bar[], days: number) {
  let sum = 0;
  return bars.map((b, i) => {
    sum += b.close;
    if (i >= days) sum -= bars[i - days].close;
    return i + 1 < days ? null : sum / days;
  });
}

export function StockHistory({ report, code, select, back }: {
  report: Report; code: string; select: (code: string) => void; back: () => void;
}) {
  const [full, setFull] = useState(true);
  const [signals, setSignals] = useState(false);
  return (
    <section className="stockHistory" aria-label="个股 K 线全景">
      <div className="deskTools">
        <button autoFocus onClick={back}>‹ 返回回测</button>
        <h1>个股 K 线</h1>
        <small>{report.portfolio.name}</small>
        <div className="deskActions">
          <select aria-label="查看股票" value={code} onChange={e => select(e.target.value)}>
            {report.portfolio.members.map(m =>
              <option key={m.code} value={m.code}>{m.name}　{m.code}</option>)}
          </select>
        </div>
      </div>
      <div className="historyControls">
        <div className="historySwitch" role="group" aria-label="日线范围">
          <button aria-pressed={full} onClick={() => setFull(true)}>全部历史</button>
          <button aria-pressed={!full} onClick={() => setFull(false)}>回测区间</button>
        </div>
        <div className="historySwitch" role="group" aria-label="买卖标记">
          <button aria-pressed={!signals} onClick={() => setSignals(false)}>成交点</button>
          <button aria-pressed={signals} onClick={() => setSignals(true)}>策略信号</button>
        </div>
        <div className="historyLegend" aria-label="本次回测标记">
          <span style={{ color: candleColors.up }}>▲ {signals ? "买点" : "买入"}</span>
          <span style={{ color: candleColors.down }}>▼ {signals ? "卖点" : "卖出"}</span>
        </div>
      </div>
      <HistoryPrices key={code + report.checked} report={report} code={code} full={full} signals={signals} />
    </section>
  );
}

function HistoryPrices({ report, code, full, signals }: {
  report: Report; code: string; full: boolean; signals: boolean;
}) {
  const [history, setHistory] = useState<Bar[]>(emptyBars);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    invoke<Bar[]>("stock_history", { code, end: report.asof })
      .then(rows => { if (active) setHistory(rows); })
      .catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [code, report.asof, attempt]);
  const bars = full ? history : report.bars[code] ?? emptyBars;
  const firstDay = full ? bars[0]?.date : report.equity[0]?.date;
  const start = bars.findIndex(b => firstDay !== undefined && b.date >= firstDay);
  const series = useMemo(() => averages.map(ma => average(bars, ma.days)), [bars]);
  const marked = useMemo(() => {
    const dates = new Set(bars.slice(Math.max(start, 0)).map(b => b.date));
    return report.events.filter(e => e.code === code && dates.has(e.day) &&
      (signals ? e.kind === "买点成立" || e.kind === "卖点成立"
               : e.kind === "模拟买入" || e.kind === "模拟卖出"))
      .sort((a, b) => a.day.localeCompare(b.day));
  }, [bars, start, report.events, code, signals]);
  const [hover, setHover] = useState<string | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<IChartApi | null>(null);
  const markerApi = useRef<ReturnType<typeof createSeriesMarkers<Time>> | null>(null);

  useEffect(() => {
    setHover(null);
    if (!host.current || start < 0) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#1b1e21" },
        textColor: "#a9afb3", attributionLogo: false, panes: { separatorColor: "#41474b" } },
      grid: { vertLines: { color: "#262b2e" }, horzLines: { color: "#2c3135" } },
      timeScale: { minBarSpacing: 0.01, borderColor: "#41474b" },
      rightPriceScale: { borderColor: "#41474b" },
      localization: { locale: "zh-CN", dateFormat: "yyyy-MM-dd" },
    });
    api.current = chart;
    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "transparent", borderUpColor: candleColors.up, wickUpColor: candleColors.up,
      downColor: candleColors.down, borderDownColor: candleColors.down, wickDownColor: candleColors.down,
      priceLineVisible: false, priceFormat: { type: "price", precision: 3, minMove: 0.001 },
    });
    const visible = bars.slice(start);
    candles.setData(visible.map(b => ({ ...b, time: b.date, ...(b.open === b.close && {
      color: candleColors.flat, wickColor: candleColors.flat, borderColor: candleColors.flat,
    }) })));
    averages.forEach((ma, j) => {
      const line = chart.addSeries(LineSeries, { color: ma.color, lineWidth: 1,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      line.setData(visible.flatMap((b, i) => {
        const value = series[j][start + i];
        return value === null ? [] : [{ time: b.date, value }];
      }));
    });
    const volume = chart.addSeries(HistogramSeries, {
      title: "成交量", priceFormat: { type: "volume" }, priceLineVisible: false,
    }, 1);
    volume.setData(visible.map(b => ({ time: b.date, value: b.volume, color: candleColor(b) })));
    chart.panes()[0].setStretchFactor(4);
    chart.panes()[1].setStretchFactor(1);
    markerApi.current = createSeriesMarkers(candles, []);
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove(e => {
      const candle = e.seriesData.get(candles);
      setHover(candle && typeof candle.time === "string" ? candle.time : null);
    });
    return () => { markerApi.current = null; api.current = null; chart.remove(); };
  }, [bars, series, start]);

  useEffect(() => {
    const markers: SeriesMarker<Time>[] = marked.map(e => {
      const buy = eventSide(e.kind) === "buy";
      return { time: e.day, position: buy ? "belowBar" : "aboveBar",
        shape: buy ? "arrowUp" : "arrowDown", color: buy ? candleColors.up : candleColors.down,
        text: signals ? e.kind.slice(0, 2) : buy ? "买" : "卖" };
    });
    const scale = api.current?.timeScale();
    const overlay = markerApi.current;
    if (!scale || !overlay) return;
    let lastDense: boolean | undefined;
    const updateLabels = () => {
      const range = scale.getVisibleLogicalRange();
      const dense = !!range && scale.width() / Math.max(1, range.to - range.from) < 8;
      if (dense === lastDense) return;
      lastDense = dense;
      overlay.setMarkers(dense ? markers.map(m => ({ ...m, text: "" })) : markers);
    };
    updateLabels();
    scale.subscribeVisibleLogicalRangeChange(updateLabels);
    return () => scale.unsubscribeVisibleLogicalRangeChange(updateLabels);
  }, [marked, signals]);

  const index = hover ? bars.findIndex(b => b.date === hover) : bars.length - 1;
  const bar = start >= 0 ? bars[index] : undefined;
  const onDay: Entry[] = bar ? marked.filter(e => e.day === bar.date) : [];
  function zoom(factor: number) {
    const scale = api.current?.timeScale(), range = scale?.getVisibleLogicalRange();
    if (!scale || !range) return;
    const center = (range.from + range.to) / 2;
    const width = Math.min(bars.length - start, Math.max(8, (range.to - range.from) * factor));
    scale.setVisibleLogicalRange({ from: center - width / 2, to: center + width / 2 });
  }
  return (
    <>
      <div className="historyReadout">
        <CandleReadout bar={bar} />
        <div className="historyIndicators">
          {averages.map((ma, j) => <span key={ma.days} style={{ color: ma.color }}>
            MA{ma.days} <b>{bar && series[j][index] != null ? px(series[j][index]) : "—"}</b>
          </span>)}
          <span>成交量 <b>{bar?.volume.toLocaleString("zh-CN") ?? "—"} 手</b></span>
        </div>
      </div>
      <div className="historyFrame">
        <div className="historyCanvas" ref={host} aria-label="日 K、均线与成交量图" />
        {start < 0 && <div className="historyEmpty" role="status">
          {full && error ? <><p>{error}</p><button onClick={() => retry(n => n + 1)}>重试</button></>
            : full ? "正在读取完整日线…" : "本次回测没有该标的的日线"}
        </div>}
      </div>
      <div className="historyFoot">
        <span>{bar && <>{bars[start].date} — {bars.at(-1)!.date}　·　</>}
          {bar ? `${bars.length - start} 根日线　·　${marked.length} 个标记` : "日 K"}</span>
        <div><button disabled={!bar} onClick={() => zoom(0.7)}>放大</button>
          <button disabled={!bar} onClick={() => zoom(1.4)}>缩小</button>
          <button disabled={!bar} onClick={() => api.current?.timeScale().fitContent()}>全览</button></div>
      </div>
      <div className="historyNote">
        <span>{onDay.length ? onDay.map(e => `${eventLabel(e.kind)}　${px(e.price)}　${reason(e.why)}`).join("　/　")
          : "前复权日线 · 收盘价简单移动平均"}</span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a>
      </div>
    </>
  );
}
