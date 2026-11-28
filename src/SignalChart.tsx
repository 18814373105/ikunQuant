import { useEffect, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  createSeriesMarkers,
  ColorType,
  type IChartApi,
} from "lightweight-charts";
import { marketColors, marketDirection } from "./marketColors";
import { CandleReadout } from "./CandleReadout";
import { type Bar, type Entry, eventSide, px } from "./types";

export function SignalChart({
  bars,
  event,
  loading,
}: {
  bars: Bar[];
  event: Entry;
  loading: boolean;
}) {
  const host = useRef<HTMLDivElement>(null),
    api = useRef<IChartApi | null>(null);
  const [hoverDate, setHoverDate] = useState<string | null>(null);
  const selected =
    bars.find((b) => b.date === hoverDate) ??
    bars.find((b) => b.date === event.day) ??
    bars.at(-1);
  function shift(days: number) {
    const scale = api.current?.timeScale(),
      range = scale?.getVisibleLogicalRange();
    if (scale && range)
      scale.setVisibleLogicalRange({
        from: range.from + days,
        to: range.to + days,
      });
  }
  function zoom(factor: number) {
    const scale = api.current?.timeScale(),
      range = scale?.getVisibleLogicalRange();
    if (!scale || !range) return;
    const width = Math.max(8, (range.to - range.from) * factor),
      center = (range.from + range.to) / 2;
    scale.setVisibleLogicalRange({
      from: center - width / 2,
      to: center + width / 2,
    });
  }
  useEffect(() => {
    if (!host.current || !bars.length) return;
    const chart = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#1b1f24" },
        textColor: "#a5acb2",
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "#2a2e37" },
        horzLines: { color: "#2a2e37" },
      },
      localization: { locale: "zh-CN" },
    });
    api.current = chart;
    const lastBar = bars[bars.length - 1];
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "transparent",
      borderUpColor: marketColors.up,
      wickUpColor: marketColors.up,
      downColor: marketColors.down,
      borderDownColor: marketColors.down,
      wickDownColor: marketColors.down,
      borderVisible: true,
      priceLineColor: marketColors[marketDirection(lastBar.close - lastBar.open)],
      priceFormat: { type: "price", precision: 3, minMove: 0.001 },
    });
    series.setData(
      bars.map((b) => ({
        ...b,
        time: b.date,
        ...(b.open === b.close && {
          color: marketColors.flat,
          borderColor: marketColors.flat,
          wickColor: marketColors.flat,
        }),
      })),
    );
    const sell = eventSide(event.kind) === "sell";
    createSeriesMarkers(series, [
      {
        time: event.day,
        price: event.price,
        position: sell ? "atPriceTop" : "atPriceBottom",
        shape: sell ? "arrowDown" : "arrowUp",
        color: sell ? marketColors.down : marketColors.up,
        text: event.kind + " " + px(event.price),
      },
    ]);
    const i = bars.findIndex((b) => b.date === event.day);
    if (i >= 0)
      chart
        .timeScale()
        .setVisibleLogicalRange({ from: Math.max(0, i - 42), to: i + 3 });
    else chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((e) => {
      const b = e.seriesData.get(series);
      setHoverDate(
        b && "open" in b && typeof b.time === "string" ? b.time : null,
      );
    });
    return () => {
      api.current = null;
      chart.remove();
    };
  }, [bars, event]);
  return (
    <section className="panel">
      <div className="chartHead">
        <h3>日 K 线</h3>
        <div>
          <button
            disabled={!bars.length}
            aria-label="向前平移十根日线"
            onClick={() => shift(-10)}
          >
            ‹
          </button>
          <button
            disabled={!bars.length}
            aria-label="向后平移十根日线"
            onClick={() => shift(10)}
          >
            ›
          </button>
          <button disabled={!bars.length} onClick={() => zoom(0.75)}>
            放大
          </button>
          <button disabled={!bars.length} onClick={() => zoom(1.3)}>
            缩小
          </button>
        </div>
      </div>
      <CandleReadout bar={selected} />
      <div className="signalPlot">
        <div ref={host} className="candle chart" />
        {!bars.length && (
          <p className="empty">
            {loading ? "正在读取信号日线…" : "暂无该信号的日线快照"}
          </p>
        )}
      </div>
      <small className="chartCredit">
        TradingView Lightweight Charts™ · © 2025{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          TradingView, Inc.
        </a>
      </small>
    </section>
  );
}
