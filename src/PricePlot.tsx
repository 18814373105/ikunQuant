import { useEffect, useRef, useState, type PointerEvent } from "react";
import { bindChartGestures, type ChangeView } from "./chartGestures";
import { type Bar } from "./types";
import { marketColors, marketDirection } from "./marketColors";
import { CandleReadout } from "./CandleReadout";

export type Evidence = {
  id: string;
  title: string;
  date: string;
  price: number;
  color: string;
  caption: string;
  detail: string;
};
export type PriceLevel = {
  from: string;
  to: string;
  price: number;
  color: string;
};
const left = 56,
  right = 820,
  width = 850;
export function PricePlot({
  bars,
  labels = [],
  levels = [],
  marked,
  name,
  onView,
  volume = false,
}: {
  bars: Bar[];
  labels?: Evidence[];
  levels?: PriceLevel[];
  marked?: string;
  name: string;
  onView?: ChangeView;
  volume?: boolean;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const hasBars = bars.length > 0;
  useEffect(() => {
    if (svg.current && onView) return bindChartGestures(svg.current, onView);
  }, [onView, hasBars]);
  if (!bars.length) return <p className="empty">暂无可用日线</p>;
  const annotated = labels.length > 0,
    top = annotated ? 42 : 20,
    bottom = annotated ? 230 : volume ? 127 : 157,
    height = annotated ? 270 : 192;
  const min = Math.min(...bars.map((b) => b.low)),
    max = Math.max(...bars.map((b) => b.high));
  const margin = min === max ? Math.max(0.001, min * 0.005) : 0,
    low = min - margin,
    high = max + margin;
  const x = (i: number) => left + ((i + 0.5) * (right - left)) / bars.length;
  const y = (v: number) =>
    bottom - ((v - low) / (high - low || 1)) * (bottom - top);
  const first = bars[0].date,
    last = bars.at(-1)!.date,
    hovered = bars.findIndex((b) => b.date === hover);
  const selected = bars[hovered] ?? bars.at(-1)!;
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.min(
      bars.length - 1,
      Math.max(
        0,
        Math.floor(
          ((((e.clientX - rect.left) / rect.width) * width - left) /
            (right - left)) *
            bars.length,
        ),
      ),
    );
  };
  const maxVolume = volume ? Math.max(1, ...bars.map((b) => b.volume)) : 1;
  const bodyWidth = Math.max(1, ((right - left) / bars.length) * 0.74);
  return (
    <>
      {!volume && <CandleReadout bar={selected} />}
      <svg
        ref={svg}
        className={"pricePlot" + (annotated ? " annotated" : "")}
        viewBox={"0 0 850 " + height}
        preserveAspectRatio="none"
        tabIndex={0}
        aria-label={name + "日 K 线，左右键逐日查看"}
        role="img"
        onPointerMove={(e) => setHover(bars[pick(e)].date)}
        onPointerLeave={() => setHover(null)}
        style={onView ? { touchAction: "none", userSelect: "none" } : undefined}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            setHover(
              bars[
                Math.max(
                  0,
                  Math.min(
                    bars.length - 1,
                    (hovered < 0 ? bars.length - 1 : hovered) +
                      (e.key === "ArrowRight" ? 1 : -1),
                  ),
                )
              ].date,
            );
          }
        }}
      >
        {[low, (low + high) / 2, high].map((v, i) => (
          <g key={i}>
            <path
              className="gridLine"
              d={"M" + left + " " + y(v) + "H" + right}
            />
            <text x="1" y={y(v) + 3}>
              {Number(v.toFixed(3))}
            </text>
          </g>
        ))}
        {bars.map((b, i) => {
          const direction = marketDirection(b.close - b.open);
          const color = marketColors[direction];
          const fill = direction === "up" ? "none" : color;
          const cx = x(i);
          const bodyTop = y(Math.max(b.open, b.close));
          const bodyBottom = y(Math.min(b.open, b.close));
          return (
            <g key={b.date} stroke={color}>
              {volume && (
                <rect
                  x={cx - bodyWidth / 2}
                  y={163 - (26 * b.volume) / maxVolume}
                  width={bodyWidth}
                  height={(26 * b.volume) / maxVolume}
                  fill={fill}
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {marked === b.date && (
                <rect
                  x={x(i) - bodyWidth}
                  y={top}
                  width={2 * bodyWidth}
                  height={bottom - top}
                  fill="#d9b167"
                  stroke="none"
                  opacity=".22"
                />
              )}
              <path
                d={`M${cx} ${y(b.high)}V${bodyTop} M${cx} ${bodyBottom}V${y(b.low)}`}
                vectorEffect="non-scaling-stroke"
              />
              {direction === "flat" ? (
                <path
                  d={`M${cx - bodyWidth / 2} ${bodyTop}h${bodyWidth}`}
                  vectorEffect="non-scaling-stroke"
                />
              ) : (
                <rect
                  x={cx - bodyWidth / 2}
                  y={bodyTop}
                  width={bodyWidth}
                  height={bodyBottom - bodyTop}
                  fill={fill}
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          );
        })}
        {levels.map((v, i) => {
          const from = bars.findIndex((b) => b.date >= v.from),
            to = bars.findLastIndex((b) => b.date <= v.to);
          return from >= 0 &&
            to >= from &&
            v.price >= low &&
            v.price <= high ? (
            <line
              key={i}
              x1={x(from)}
              x2={x(to)}
              y1={y(v.price)}
              y2={y(v.price)}
              stroke={v.color}
              strokeDasharray="5 4"
            />
          ) : null;
        })}
        {labels.map((n, i) => {
          const index = bars.findIndex((b) => b.date === n.date);
          if (index < 0) return null;
          const bx = x(index),
            by = y(n.price);
          const upper = i === 0 || i === 3;
          const ly = upper ? (i === 0 ? 26 : 12) : i === 1 ? 249 : 235;
          const text = {
            anchor: "锚点",
            signal: "信号",
            buy: "买",
            sell: "卖",
          }[n.id];
          return (
            <g key={n.id} className="evidenceLabel">
              <title>
                {n.title}　{n.date}　{n.detail}
              </title>
              <path
                d={`M${bx} ${by}V${ly + (upper ? 2 : -11)}`}
                stroke={n.color}
                strokeDasharray="3 3"
              />
              <circle cx={bx} cy={by} r="3" fill={n.color} />
              <text
                x={bx}
                y={ly}
                textAnchor="middle"
                style={{ fill: n.color, fontSize: 14 }}
              >
                {text}
              </text>
            </g>
          );
        })}
        {hovered >= 0 && (
          <path
            stroke="#a9b0be"
            strokeDasharray="3 3"
            d={`M${x(hovered)} ${top}V${bottom}`}
          />
        )}
        <text x={left} y={height - 6}>
          {first}
        </text>
        <text x={right} y={height - 6} textAnchor="end">
          {last}
        </text>
      </svg>
      {volume && <CandleReadout bar={selected} />}
    </>
  );
}
