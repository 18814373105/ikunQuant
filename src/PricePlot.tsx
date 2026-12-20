import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ComposedChart,
  Line,
  CartesianGrid,
  Dot,
  ReferenceDot,
  ReferenceLine,
  XAxis,
  YAxis,
  usePlotArea,
  type MouseHandlerDataParam,
} from "recharts";
import { cn } from "cn";
import {
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Slider } from "@/components/ui/slider";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { candleExtremes } from "./candleExtremes";
import { px, eventLabel, reason, type Bar, type Entry } from "./types";
import {
  CandleEvents,
  CandleGlyphs,
  Crosshair,
  CursorBar,
} from "./CandleGlyphs";
import { Badge } from "@/components/ui/badge";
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

const inset = { left: 58, right: 36 };
const config = {
  range: { label: "日 K 线" },
  volume: { label: "成交量" },
  ma20: { label: "MA20", color: "var(--primary)" },
  ma60: { label: "MA60", color: "var(--primary)" },
  ma90: { label: "MA90", color: "var(--chart-2)" },
  ma120: { label: "MA120", color: "var(--warning)" },
  selected: { label: "成交节点", color: "var(--warning)" },
} satisfies ChartConfig;
type Averages = Partial<Record<"ma60" | "ma90" | "ma120", (number | null)[]>>;
const emptyLabels: Evidence[] = [];
const emptyLevels: PriceLevel[] = [];
const emptyEvents: Entry[] = [];
const captions: Record<string, string> = {
  anchor: "锚点",
  signal: "信号",
  buy: "买",
  "sell-signal": "卖出信号",
  sell: "卖",
};

function EvidenceDots({ labels }: { labels: Evidence[] }) {
  const area = usePlotArea();
  if (!area) return null;
  return labels.map((n) => {
    const above = n.id === "anchor" || n.id === "sell-signal";
    const dy = n.id === "signal" || n.id === "sell-signal" ? 36 : 20;
    const y = above ? area.y - dy : area.y + area.height + dy;
    return (
      <ReferenceDot
        key={n.id}
        x={n.date}
        y={n.price}
        shape={({ cx, cy }) => (
          <Tooltip>
            <TooltipTrigger asChild>
              <g aria-label={n.title + " " + n.date}>
                <line
                  x1={cx}
                  x2={cx}
                  y1={cy}
                  y2={y}
                  stroke={n.color}
                  strokeDasharray="3 3"
                />
                <Dot cx={cx} cy={cy} r={3} fill={n.color} />
                <text
                  x={cx}
                  y={y}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill={n.color}
                >
                  {captions[n.id]}
                </text>
              </g>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">
              {n.title}　{n.date}　{n.detail}
            </TooltipContent>
          </Tooltip>
        )}
      />
    );
  });
}

export function PricePlot({
  bars,
  labels = emptyLabels,
  levels = emptyLevels,
  marked,
  name,
  volume = false,
  ma20,
  previousClose,
  averages,
  legend,
  events = emptyEvents,
  selected,
  anchor,
  onEvent,
  signal = false,
}: {
  bars: Bar[];
  labels?: Evidence[];
  levels?: PriceLevel[];
  marked?: string;
  name: string;
  volume?: boolean;
  ma20?: (number | null)[];
  previousClose?: number;
  averages?: Averages;
  legend?: ReactNode;
  events?: Entry[];
  selected?: Entry;
  anchor?: string;
  onEvent?: (e: Entry) => void;
  signal?: boolean;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [picked, setPicked] = useState<{
    date: string;
    marked?: string;
    name: string;
  }>();
  const slider = useRef<HTMLSpanElement>(null);
  const lines = useMemo(() => {
    if (ma20) return [{ key: "ma20", values: ma20 }];
    return Object.entries(averages ?? {}).map(([key, values]) => ({
      key,
      values,
    }));
  }, [ma20, averages]);
  const data = useMemo(
    () =>
      bars.map((bar, i) => ({
        ...bar,
        ...Object.fromEntries(lines.map((l) => [l.key, l.values[i]])),
      })),
    [bars, lines],
  );
  const bounds = useMemo(() => {
    const extrema = candleExtremes(bars, 0, bars.length - 1);
    let high = extrema[0]?.price,
      low = extrema[1]?.price;
    let maxVolume = 1;
    for (const b of bars) maxVolume = Math.max(maxVolume, b.volume);
    for (const { values } of lines)
      for (const v of values)
        if (v != null) {
          low = Math.min(low, v);
          high = Math.max(high, v);
        }
    const margin = low === high ? Math.max(0.001, Math.abs(low) * 0.005) : 0;
    return { extrema, low: low - margin, high: high + margin, maxVolume };
  }, [bars, lines]);
  const { low, high, maxVolume, extrema } = bounds;
  const first = bars[0]?.date,
    last = bars.at(-1)?.date ?? "";
  const locked =
    picked?.name === name && picked.marked === marked ? picked.date : marked;
  const index = bars.findIndex((b) => b.date === (hover ?? locked));
  const day = index < 0 ? bars.length - 1 : index;
  const current = bars[day];
  const readout = (
    <CandleReadout
      bar={current}
      previousClose={bars[day - 1]?.close ?? previousClose}
    />
  );
  const onDay = events.filter((e) => e.day === current?.date);
  function choose(i: number) {
    setHover(null);
    setPicked({ date: bars[i].date, marked, name });
  }
  function pick(
    { activeIndex }: MouseHandlerDataParam,
    event: React.MouseEvent,
    includeMarkers: boolean,
  ) {
    const marker = (event.target as Element)
      .closest("[data-event]")
      ?.getAttribute("data-event");
    const hit = marker != null ? events[Number(marker)] : undefined;
    const i = hit
      ? bars.findIndex((b) => b.date === hit.day)
      : activeIndex == null
        ? -1
        : Number(activeIndex);
    if (!bars[i]) return;
    choose(i);
    slider.current
      ?.querySelector<HTMLElement>('[data-slot="slider-thumb"]')
      ?.focus({ preventScroll: true });
    if (onEvent && includeMarkers) {
      const sameDay = events.filter((e) => e.day === bars[i].date);
      if (hit) onEvent(hit);
      else if (sameDay.length === 1) onEvent(sameDay[0]);
    }
  }
  const history = !!averages;
  // Moving the cursor must not re-run Recharts layout for every trading day.
  // Only the readout and the two crosshairs subscribe to the active date.
  const canvas = useMemo(() => {
    if (!bars.length) return null;
    const chart = {
      data,
      accessibilityLayer: false,
      throttledEvents: ["mousemove", "click"] as const,
      onMouseMove: ({ activeIndex }: MouseHandlerDataParam) =>
        setHover(
          activeIndex == null
            ? null
            : (bars[Number(activeIndex)]?.date ?? null),
        ),
      onMouseLeave: () => setHover(null),
    };

    const ticks = Math.max(1, Math.min(8, bars.length - 1));
    const pad = labels.length || events.length || signal ? 46 : 17;
    const tooltip = (
      <ChartTooltip
        cursor={false}
        isAnimationActive={false}
        content={({ label }) =>
          label ? <Badge variant="secondary">{label}</Badge> : null
        }
      />
    );
    return (
      <>
        <ChartContainer
          aria-label={name + "日 K 线"}
          config={config}
          className={cn(
            "aspect-auto w-full cursor-crosshair",
            volume
              ? "min-h-20 h-56 flex-auto"
              : history
                ? "h-[clamp(240px,33vh,460px)] shrink-0"
                : "h-[clamp(200px,32vh,420px)]",
          )}
        >
          <ComposedChart
            {...chart}
            onClick={(s, e) => pick(s, e, true)}
            margin={{ top: pad, bottom: pad, left: 0, right: inset.right }}
          >
            <CartesianGrid vertical={false} />
            <XAxis dataKey="date" scale="band" hide />
            <YAxis
              width={inset.left}
              axisLine={false}
              tickLine={false}
              allowDataOverflow
              domain={[low, high]}
              ticks={
                history || signal
                  ? [
                      low,
                      low + (high - low) / 4,
                      (low + high) / 2,
                      high - (high - low) / 4,
                      high,
                    ]
                  : [low, (low + high) / 2, high]
              }
              tickFormatter={(v) => String(Number(v.toFixed(3)))}
            />
            {tooltip}
            {marked && marked >= first && marked <= last && (
              <ReferenceLine
                x={marked}
                stroke="var(--color-selected)"
                strokeWidth={12}
                strokeOpacity={0.22}
              />
            )}
            <CandleGlyphs bars={bars} />
            {lines.map(({ key }) => (
              <Line
                key={key}
                dataKey={key}
                stroke={"var(--color-" + key + ")"}
                strokeWidth={1.3}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ))}

            {extrema.map((e) => (
              <ReferenceDot
                key={e.label}
                x={e.day}
                y={e.price}
                r={0}
                label={{
                  value: px(e.price),
                  fill: "var(--muted-foreground)",
                  position: e.label === "高" ? "top" : "bottom",
                  pointerEvents: "none",
                  offset: events.length ? 32 : 4,
                }}
              />
            ))}
            {levels.map((v, i) => {
              const from = bars.find((b) => b.date >= v.from),
                to = bars.findLast((b) => b.date <= v.to);
              return from &&
                to &&
                from.date <= to.date &&
                v.price >= low &&
                v.price <= high ? (
                <ReferenceLine
                  key={i}
                  segment={[
                    { x: from.date, y: v.price },
                    { x: to.date, y: v.price },
                  ]}
                  stroke={v.color}
                  strokeDasharray="5 4"
                />
              ) : null;
            })}
            {!!labels.length && (
              <EvidenceDots
                labels={labels.filter((n) => n.date >= first && n.date <= last)}
              />
            )}
            {!!events.length && (
              <CandleEvents
                bars={bars}
                events={events}
                selected={selected}
                anchor={anchor}
                signal={signal}
              />
            )}
            <Crosshair />
          </ComposedChart>
        </ChartContainer>
        {(volume || history || ma20) && (
          <ChartContainer
            config={config}
            aria-label={name + "成交量"}
            className={cn(
              "aspect-auto w-full shrink-0 cursor-crosshair",
              history ? "h-20" : "h-7",
            )}
          >
            <ComposedChart
              {...chart}
              onClick={(s, e) => pick(s, e, false)}
              margin={{ ...inset, top: 1, bottom: 0 }}
            >
              <XAxis
                dataKey="date"
                scale="band"
                hide={!history}
                interval="preserveStartEnd"
                ticks={Array.from(
                  { length: Math.min(ticks + 1, bars.length) },
                  (_, i) =>
                    bars[Math.round((i * (bars.length - 1)) / ticks)].date,
                )}
                tickLine={false}
                axisLine={false}
                minTickGap={32}
                height={21}
                tickFormatter={(date) =>
                  first.slice(0, 4) === last.slice(0, 4) ? date.slice(5) : date
                }
              />
              <YAxis hide domain={[0, maxVolume]} allowDataOverflow />
              {tooltip}
              <CandleGlyphs bars={bars} volume />
              <Crosshair volume />
            </ComposedChart>
          </ChartContainer>
        )}
      </>
    );
  }, [
    bars,
    lines,
    data,
    labels,
    levels,
    marked,
    name,
    volume,
    history,
    ma20,
    events,
    selected,
    anchor,
    signal,
    onEvent,
  ]);
  if (!bars.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyDescription>暂无可用日线</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <>
      {!volume && readout}
      {!!lines.length && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm tabular-nums">
          {lines.map(({ key, values }) => (
            <span
              key={key}
              style={{ color: (config as ChartConfig)[key].color }}
            >
              {key.toUpperCase()}　{values[day] != null ? px(values[day]) : "—"}
            </span>
          ))}
          <span className="text-muted-foreground">
            成交量　{current.volume.toLocaleString("zh-CN")} 手
          </span>
          {legend}
        </div>
      )}
      <CursorBar value={index >= 0 ? current : undefined}>{canvas}</CursorBar>
      {bars.length > 1 && (
        <div className="flex items-center gap-4 py-1 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
          <time dateTime={first}>{first}</time>
          <Slider
            ref={slider}
            min={1}
            max={bars.length}
            value={[day + 1]}
            onValueChange={([value]) => choose(value - 1)}
            aria-label={name + "日 K 线，左右键逐日查看"}
            aria-valuetext={
              current.date +
              "，开盘 " +
              px(current.open) +
              "，收盘 " +
              px(current.close) +
              "，最高 " +
              px(current.high) +
              "，最低 " +
              px(current.low)
            }
          />
          <time dateTime={last}>{last}</time>
        </div>
      )}
      {volume && readout}
      {history && !!events.length && (
        <small className="min-h-5 text-muted-foreground">
          {onDay.length
            ? onDay
                .map(
                  (e) =>
                    eventLabel(e.kind) +
                    "　" +
                    px(e.price) +
                    "　" +
                    reason(e.why),
                )
                .join("　/　")
            : null}
        </small>
      )}
    </>
  );
}
