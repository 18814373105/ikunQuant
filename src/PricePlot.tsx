import { useEffect, useRef, useState, type PointerEvent } from "react";
import { bindChartGestures, type ChangeView } from "./chartGestures";
import { type Bar } from "./types";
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
}: {
  bars: Bar[];
  labels?: Evidence[];
  levels?: PriceLevel[];
  marked?: string;
  name: string;
  onView?: ChangeView;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const hasBars = bars.length > 0;
  useEffect(() => {
    if (svg.current && onView) return bindChartGestures(svg.current, onView);
  }, [onView, hasBars]);
  if (!bars.length) return <p className="empty">暂无可用日线</p>;
  const annotated = labels.length > 0,
    top = annotated ? 72 : 20,
    bottom = annotated ? 248 : 157,
    height = annotated ? 340 : 192;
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
  const bodyWidth = Math.max(1, ((right - left) / bars.length) * 0.6);
  return (
    <>
      <CandleReadout bar={selected} />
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
          const c =
            b.open === b.close
              ? "#a9b0be"
              : b.close > b.open
                ? "#ff727c"
                : "#40c697";
          return (
            <g key={b.date}>
              {marked === b.date && (
                <rect
                  x={x(i) - bodyWidth}
                  y={top}
                  width={2 * bodyWidth}
                  height={bottom - top}
                  fill="#d9b167"
                  opacity=".22"
                />
              )}
              <path
                stroke={c}
                d={"M" + x(i) + " " + y(b.high) + "V" + y(b.low)}
              />
              <rect
                fill={c}
                x={x(i) - bodyWidth / 2}
                width={bodyWidth}
                y={Math.min(y(b.close), y(b.open))}
                height={Math.max(1, Math.abs(y(b.open) - y(b.close)))}
              />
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
          const lx = i < 2 ? 59 : 475,
            upper = i % 2 === 0,
            ly = upper ? 3 : 263,
            bx = x(index),
            by = y(n.price),
            anchorX = Math.max(lx + 15, Math.min(lx + 318, bx));
          return (
            <g key={n.id} className="evidenceLabel">
              <title>{n.detail}</title>
              <path
                d={`M${anchorX} ${upper ? ly + 48 : ly} L${bx} ${by + (upper ? -9 : 9)} V${by}`}
                stroke={n.color}
                opacity=".8"
                fill="none"
              />
              <circle
                cx={bx}
                cy={by}
                r="4.2"
                strokeWidth="2"
                stroke={n.color}
                fill="#191c23"
              />
              <rect
                x={lx}
                y={ly}
                width="333"
                height="48"
                rx="5"
                fill="#191c23"
                stroke={n.color}
                strokeOpacity=".6"
              />
              <text
                x={lx + 10}
                y={ly + 18}
                style={{ fill: n.color, fontSize: 16, fontWeight: 600 }}
              >
                {n.title}　{n.date}
              </text>
              <text
                x={lx + 10}
                y={ly + 37}
                style={{ fill: "#e1e8eb", fontSize: 15 }}
              >
                {n.caption}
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
    </>
  );
}
