import {
  createContext,
  memo,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
} from "react";
import {
  DefaultZIndexes,
  ZIndexLayer,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { dateTicks, drawdownPercent, type drawdown } from "./experimentMetrics";
import { Button } from "@/components/ui/button";
import { CardFooter } from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import { money, type Point } from "./types";
import { signed } from "./Sheets";

const config = {
  strategy: { label: "组合权益", color: "var(--primary)" },
  benchmark: { label: "基准指数", color: "var(--warning)" },
  loss: { label: "回撤", color: "var(--chart-4)" },
} satisfies ChartConfig;

type Episode = ReturnType<typeof drawdown>;
const tick = { fill: "var(--muted-foreground)", fontSize: 12 };

type ChartProps = {
  points: Point[];
  capital: number;
  percent?: boolean;
  benchmark?: (number | null)[];
  indexName?: string;
  episode?: Episode;
  focused?: boolean;
  onLock: (index: number) => void;
  onHover: (index: number | null) => void;
};

const CursorIndex = createContext(0);

export function EquityPlot({ index, ...props }: ChartProps & { index: number }) {
  const { points, episode, onLock, onHover } = props;
  const slider = useRef<HTMLSpanElement>(null);
  const lock = useCallback(
    (i: number) => {
      onLock(i);
      slider.current
        ?.querySelector<HTMLElement>('[data-slot="slider-thumb"]')
        ?.focus({ preventScroll: true });
    },
    [onLock],
  );

  return (
    <div className="equityPlot flex min-h-32 min-w-0 flex-auto flex-col">
      <CursorIndex.Provider value={index}>
        <EquityCharts {...props} onLock={lock} />
      </CursorIndex.Provider>
      {!episode && points.length > 1 && (
        <div className="px-4 py-2">
          <Slider
            ref={slider}
            min={1}
            max={points.length}
            value={[index + 1]}
            onValueChange={([day]) => {
              onHover(null);
              onLock(day - 1);
            }}
            aria-label="组合权益日期，左右键逐日移动"
            aria-valuetext={
              points[index].date + "，权益 " + money(points[index].value) + " 元"
            }
          />
        </div>
      )}
    </div>
  );
}

// Keep pointer updates out of the full series and axis layout.
function Cursor({
  data,
  loss = false,
}: {
  data: { date: string; strategy: number; loss?: number }[];
  loss?: boolean;
}) {
  const point = data[useContext(CursorIndex)];
  const plot = usePlotArea();
  const x = useXAxisScale()?.(point.date);
  const y = useYAxisScale()?.(loss ? point.loss : point.strategy);
  if (!plot || x == null || y == null) return null;

  return (
    <ZIndexLayer zIndex={DefaultZIndexes.cursorLine}>
      {!loss && (
        <line
          x1={x}
          x2={x}
          y1={plot.y}
          y2={plot.y + plot.height}
          stroke="var(--muted-foreground)"
          strokeOpacity={0.5}
          pointerEvents="none"
        />
      )}
      <circle
        cx={x}
        cy={y}
        r={loss ? 3 : 4}
        fill={loss ? "var(--color-loss)" : "var(--color-strategy)"}
        stroke={loss ? "none" : "var(--card)"}
        strokeWidth={2}
        pointerEvents="none"
      />
    </ZIndexLayer>
  );
}

function DrawdownLabel({ daily }: { daily: number[] }) {
  const index = useContext(CursorIndex);
  const loss = daily[index];
  const prior = daily[Math.max(0, index - 1)];
  const direction = !loss
    ? prior
      ? "已收复前高"
      : "处于前高"
    : loss > prior
      ? "回撤扩大"
      : loss < prior
        ? "回撤收窄"
        : "回撤持平";
  return <>{drawdownPercent(loss)} · {direction}</>;
}

const EquityCharts = memo(function EquityCharts({
  points,
  capital,
  percent = false,
  benchmark,
  indexName,
  episode,
  focused,
  onLock,
  onHover,
}: ChartProps) {
  const gradient = useId();
  const data = useMemo(
    () =>
      points.map((p, i) => ({
        date: p.date,
        cash: p.cash,
        strategy: percent ? (p.value / capital - 1) * 100 : p.value,
        benchmark: benchmark?.[i],
        loss: episode && -100 * episode.daily[i],
      })),
    [points, capital, percent, benchmark, episode],
  );
  const baseline = percent ? 0 : capital;
  const isLong =
    Date.parse(points.at(-1)!.date) - Date.parse(points[0].date) >
    365 * 86400000;
  const valueLabel = (v: number) =>
    percent ? signed(v) + "%" : "¥" + money(v);
  const stages =
    episode && focused
      ? [
          { day: episode.from, name: "前高" },
          { day: episode.trough, name: "谷底" },
          { day: episode.recovery, name: "收复" },
        ].filter((s) => s.day >= 0)
      : [];
  const chartProps = {
    data,
    accessibilityLayer: false,
    throttledEvents: ["mousemove", "click"] as const,
    margin: { top: 14, bottom: 0, left: 12, right: 8 },
    onMouseMove: ({ activeIndex }: { activeIndex: unknown }) =>
      onHover(
        activeIndex != null && data[Number(activeIndex)]
          ? Number(activeIndex)
          : null,
      ),
    onClick: ({ activeIndex }: { activeIndex: unknown }) => {
      if (activeIndex != null && data[Number(activeIndex)]) {
        onLock(Number(activeIndex));
      }
    },
    onMouseLeave: () => onHover(null),
  };
  return (
    <>
      <div
        className={
          episode ? "relative h-[clamp(13rem,calc(100dvh-32rem),27rem)] shrink-0" : "relative min-h-32 flex-1"
        }
      >
        <ChartContainer
          config={config}
          className="absolute inset-0 aspect-auto cursor-crosshair"
        >
          <AreaChart {...chartProps}>
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="var(--color-strategy)" stopOpacity={0.21} />
                <stop
                  offset="1"
                  stopColor="var(--color-strategy)"
                  stopOpacity={0.015}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              ticks={dateTicks(points)}
              tick={tick}
              axisLine={false}
              tickLine={false}
              minTickGap={32}
              hide={!!episode}
              height={26}
              tickMargin={8}
              tickFormatter={(date) =>
                isLong ? date.slice(0, 7) : date.slice(5)
              }
            />
            <YAxis
              orientation="right"
              tick={tick}
              axisLine={false}
              tickLine={false}
              tickCount={episode ? 6 : 4}
              width={64}
              domain={[
                (low: number) => Math.min(low, baseline),
                (high: number) => Math.max(high, baseline),
              ]}
              padding={{ top: 6, bottom: 8 }}
              tickFormatter={(v) =>
                percent
                  ? Number(v.toFixed(2)) + "%"
                  : Math.abs(v) >= 10000
                    ? Number((v / 10000).toFixed(2)) + "万"
                    : String(Number(v.toFixed(2)))
              }
            />
            <ReferenceLine
              y={baseline}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.6}
              strokeDasharray="4 4"
            />
            {episode && focused && (
              <ReferenceArea
                x1={data[episode.from].date}
                x2={data[episode.trough].date}
                fill="var(--muted-foreground)"
                fillOpacity={0.12}
              />
            )}
            <ChartTooltip
              isAnimationActive={false}
              cursor={false}
              content={
                <ChartTooltipContent
                  labelFormatter={(date) => date}
                  formatter={(v, name, item) => (
                    <div className="grid w-full gap-1.5">
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-muted-foreground">
                          {name === "benchmark" ? indexName : percent ? "组合收益率" : "组合权益"}
                        </span>
                        <strong>{valueLabel(Number(v))}</strong>
                      </div>
                      {name === "benchmark" && (
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-muted-foreground">{percent ? "较指数" : "权益差"}</span>
                          <strong>{signed(item.payload.strategy - Number(v))}{percent ? " 个百分点" : " 元"}</strong>
                        </div>
                      )}
                      {name === "strategy" && !percent && (
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-muted-foreground">可用现金</span>
                          <strong>¥{money(item.payload.cash)}</strong>
                        </div>
                      )}
                    </div>
                  )}
                />
              }
            />
            <Area
              type="linear"
              dataKey="strategy"
              dot={false}
              activeDot={false}
              isAnimationActive={false}
              strokeWidth={2}
              stroke="var(--color-strategy)"
              fill={`url(#${gradient})`}
              fillOpacity={1}
            />
            {benchmark && (
              <Line
                type="linear"
                dataKey="benchmark"
                stroke="var(--color-benchmark)"
                dot={false}
                isAnimationActive={false}
                strokeWidth={1.6}
              />
            )}
            {stages.map(({ day, name }) => (
              <ReferenceDot
                key={name}
                x={data[day].date}
                y={data[day].strategy}
                r={4}
                fill="var(--muted-foreground)"
                stroke="var(--card)"
              />
            ))}
            <Cursor data={data} />
          </AreaChart>
        </ChartContainer>
      </div>
      {episode && (
        <>
          <div className="flex items-center gap-3 px-4 pt-2 text-xs">
            <span className="text-muted-foreground">回撤</span>
            <span className="text-muted-foreground">
              <DrawdownLabel daily={episode.daily} />
            </span>
          </div>
          <ChartContainer
            config={config}
            className="aspect-auto h-28 w-full cursor-crosshair"
          >
            <AreaChart {...chartProps}>
              <XAxis
                dataKey="date"
                ticks={dateTicks(points, 9)}
                interval="preserveStartEnd"
                tick={tick}
                axisLine={false}
                tickLine={false}
                minTickGap={16}
                height={26}
                tickMargin={8}
                tickFormatter={(date) => isLong ? date.slice(0, 7) : date.slice(5)}
              />
              <YAxis
                orientation="right"
                tick={tick}
                tickLine={false}
                axisLine={false}
                width={64}
                tickCount={2}
                padding={{ bottom: 6 }}
                domain={[-Math.max(episode.depth * 100, 0.01), 0]}
                tickFormatter={(v) => Number(v.toFixed(2)) + "%"}
              />
              <ReferenceLine y={0} stroke="var(--border)" />
              <Area
                dataKey="loss"
                type="linear"
                stroke="var(--color-loss)"
                fill="var(--color-loss)"
                fillOpacity={0.18}
                isAnimationActive={false}
                dot={false}
              />
              <ChartTooltip
                isAnimationActive={false}
                cursor={false}
                content={<ChartTooltipContent formatter={(v) => "回撤 " + money(Number(v)) + "%"} />}
              />
              <Cursor data={data} loss />
              {!!episode.depth && (
                <ReferenceDot
                  x={data[episode.trough].date}
                  y={-episode.depth * 100}
                  r={3.5}
                  fill="var(--card)"
                  stroke="var(--color-loss)"
                />
              )}
            </AreaChart>
          </ChartContainer>
        </>
      )}
    </>
  );
});

export function EquityReadout({
  point,
  pinned,
  reset,
}: {
  point: Point;
  pinned: boolean;
  reset: () => void;
}) {
  return (
    <CardFooter className="flex-wrap justify-between gap-2 text-sm">
      <div className="flex min-h-7 items-center gap-1.5">
        <time dateTime={point.date}>{point.date}</time>
        {pinned && (
          <Button variant="link" size="xs" onClick={reset}>
            回到最新
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground tabular-nums">
        <span>权益 ¥{money(point.value)}</span>
        <span>可用现金 ¥{money(point.cash)}</span>
        {!!point.receivable && <span>应收红利 ¥{money(point.receivable)}</span>}
        {!!point.dividends_paid && <span>累计派息（税前） ¥{money(point.dividends_paid)}</span>}
        {!!point.dividend_tax && <span>累计红利税 ¥{money(point.dividend_tax)}</span>}
      </div>
    </CardFooter>
  );
}
