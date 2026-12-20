import { memo, createContext, useContext } from "react";
import {
  Dot,
  DefaultZIndexes,
  ZIndexLayer,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from "recharts";
import { candleColor, candleColors } from "./candleColors";
import { eventLabel, eventSide, px, type Bar, type Entry } from "./types";

// Recharts owns the axes, scales and pointer events. Batch the daily shapes by
// colour to avoid tens of thousands of SVG elements when zoomed all the way out.
export const CandleGlyphs = memo(function CandleGlyphs({
  bars,
  volume = false,
}: {
  bars: Bar[];
  volume?: boolean;
}) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const area = usePlotArea();
  if (!area || !x || !y) return null;
  const spacing = area.width / bars.length;
  const half = Math.min(14, spacing * 0.35);
  const base = y(0)!;
  const paths = new Map<string, string[]>();
  for (const bar of bars) {
    const cx = x(bar.date, { position: "middle" });
    if (cx == null) continue;
    const color = candleColor(bar);
    const path = paths.get(color) ?? [];
    if (volume && !bar.volume) continue;
    const high = y(volume ? bar.volume : bar.high)!;
    const low = volume ? base : y(bar.low)!;
    if (spacing < 2.6) {
      path.push(`M${cx} ${high}V${Math.max(low, high + 1)}`);
    } else {
      const top = volume ? high : y(Math.max(bar.open, bar.close))!;
      const bottom = volume ? low : y(Math.min(bar.open, bar.close))!;
      const right = cx + half,
        left = cx - half;
      if (!volume) path.push(`M${cx} ${high}V${top}M${cx} ${bottom}V${low}`);
      path.push(
        `M${left} ${top}H${right}V${Math.max(top + 0.6, bottom)}H${left}Z`,
      );
    }
    paths.set(color, path);
  }
  return (
    <g
      pointerEvents="none"
      opacity={volume ? 0.7 : 1}
      data-series={volume ? "volume" : "ohlc"}
    >
      {Array.from(paths, ([color, path]) => (
        <path
          key={color}
          d={path.join("")}
          fill={color === candleColors.up ? "none" : color}
          stroke={color}
          strokeWidth={Math.min(1, Math.max(0.45, spacing))}
        />
      ))}
    </g>
  );
});

export const CandleEvents = memo(function CandleEvents({
  bars,
  events,
  selected,
  anchor,
  signal,
}: {
  bars: Bar[];
  events: Entry[];
  selected?: Entry;
  anchor?: string;
  signal: boolean;
}) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const area = usePlotArea();
  if (!x || !y || !area) return null;
  const dense = area.width / bars.length < 8;
  const byDate = new Map(bars.map((b) => [b.date, b]));
  const anchorBar = anchor && byDate.get(anchor);
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.activeDot}>
      {events.map((e, i) => {
        const bar = byDate.get(e.day);
        const cx = x(e.day, { position: "middle" });
        if (!bar || cx == null) return null;
        const sell = eventSide(e.kind) === "sell";
        const skipped = e.kind === "资金不足";
        const color = skipped
          ? "var(--warning)"
          : sell
            ? candleColors.down
            : candleColors.up;
        const active = e === selected;
        const dir = sell ? -1 : 1;
        const ref = y(sell ? bar.high : bar.low)!;
        const tip = ref + dir * 4;
        const label = signal
          ? e.kind + " " + px(e.price)
          : skipped
            ? e.kind
            : e.kind.endsWith("成立")
              ? e.kind.slice(0, 2)
              : sell
                ? "卖"
                : "买";
        const location = Math.max(
          area.x + label.length * 5,
          Math.min(area.x + area.width - label.length * 5, cx),
        );
        const size = active ? 6 : dense ? 3 : 4;
        return (
          <g
            key={e.day + "/" + e.kind}
            data-event={i}
            aria-label={e.day + " " + eventLabel(e.kind) + " " + px(e.price)}
            className={signal ? undefined : "cursor-pointer"}
          >
            <Dot
              cx={cx}
              cy={tip + dir * size}
              r={size + 2}
              fill="transparent"
            />
            {active && e.price >= bar.low && e.price <= bar.high && (
              <Dot
                cx={cx}
                cy={y(e.price)}
                r={3}
                fill={color}
                stroke="var(--card)"
              />
            )}
            <path
              transform={`translate(${cx},${tip}) scale(${size},${size * dir})`}
              d="M0 0 L1 1.25 H0.4 V2.3 H-0.4 V1.25 H-1 Z"
              fill={color}
            />
            {(!dense || active || skipped) && (
              <text
                stroke="var(--card)"
                strokeWidth={3}
                paintOrder="stroke"
                x={location}
                y={tip + dir * (size * 2.3 + 9)}
                fill={color}
                textAnchor="middle"
                dominantBaseline="middle"
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
      {anchorBar && (
        <g pointerEvents="none">
          <Dot
            cx={x(anchorBar.date, { position: "middle" })}
            cy={y(anchorBar.low)! + 6}
            r={3}
            fill="var(--warning)"
          />
          <text
            x={x(anchorBar.date, { position: "middle" })}
            y={y(anchorBar.low)! + 22}
            stroke="var(--card)"
            strokeWidth={3}
            paintOrder="stroke"
            textAnchor="middle"
            fill="var(--warning)"
          >
            下跌锚点
          </text>
        </g>
      )}
    </ZIndexLayer>
  );
});
export const CursorBar = createContext<Bar | undefined>(undefined);
export function Crosshair({ volume = false }: { volume?: boolean }) {
  const bar = useContext(CursorBar);
  const area = usePlotArea(),
    x = useXAxisScale(),
    y = useYAxisScale();
  const cx = x?.(bar?.date, { position: "middle" }),
    cy = y?.(bar?.close);
  if (!bar || !area || cx == null || cy == null) return null;
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.cursorLine}>
      <path
        pointerEvents="none"
        d={`M${cx} ${area.y}v${area.height}${volume ? "" : `M${area.x} ${cy}h${area.width}`}`}
        stroke="var(--muted-foreground)"
        strokeDasharray="3 3"
      />
      {!volume && (
        <g pointerEvents="none">
          <rect
            y={cy - 9}
            width={area.x - 2}
            height={18}
            rx={3}
            fill="var(--foreground)"
          />
          <text
            x={area.x - 6}
            y={cy}
            textAnchor="end"
            dominantBaseline="middle"
            fill="var(--background)"
          >
            {px(bar.close)}
          </text>
        </g>
      )}
    </ZIndexLayer>
  );
}
