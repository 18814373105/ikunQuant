import { useState, useEffect, useId, useMemo } from "react";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectGroup,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
} from "@/components/ui/dialog";
import { Maximize2 } from "lucide-react";
import {
  Area,
  Bar,
  Line,
  CartesianGrid,
  ComposedChart,
  XAxis,
  YAxis,
  ReferenceDot,
  ReferenceLine,
} from "recharts";
import { inRange, performance } from "./performance";
import { fixed, type Closes } from "./performance";
import { money as num, color as tint } from "./types";
import { signed as sign } from "./Sheets";
import { invoke } from "./api";
import { Empty, EmptyTitle, EmptyHeader } from "@/components/ui/empty";
import { cn } from "cn";

const modes = { gain: "收益率", equity: "总权益", pnl: "每日盈亏", dd: "回撤" };
const days = [30, 90, 180, 365];
const periods = ["近1月", "近3月", "近6月", "近1年"];
export type Mode = keyof typeof modes;
type Data = ReturnType<typeof performance>;
function Range({
  index,
  change,
}: {
  index: number;
  change: (i: number) => void;
}) {
  const update = (v: string) => {
    if (v) change(periods.indexOf(v));
  };
  return (
    <>
      <ToggleGroup
        className="period-options"
        variant="outline"
        type="single"
        size="sm"
        value={periods[index]}
        onValueChange={update}
        aria-label="走势区间"
      >
        {periods.map((v) => (
          <ToggleGroupItem key={v} value={v}>
            {v}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Select value={periods[index]} onValueChange={update}>
        <SelectTrigger
          size="sm"
          aria-label="走势区间"
          className="period-selector"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {periods.map((v) => (
              <SelectItem key={v} value={v}>
                {v}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </>
  );
}

function Legend({ mode, data }: { mode: Mode; data: Data }) {
  const last = data.at(-1)!;
  const max = Math.min(...data.map((d) => d.dd));
  const rate = mode === "gain";
  const field = mode === "dd" ? "benchmarkDD" : "index";
  const delta = last.index === null ? null : last.gain - last.index;
  const sum = fixed(last.equity - data[0].equity);
  return (
    <div className="flex gap-x-5 gap-y-1 items-center flex-wrap text-xs text-muted-foreground dash-legend">
      {mode === "equity" ? (
        <>
          <span>
            期末权益 <strong>{num(last.equity)} 元</strong>
          </span>
          <span>
            区间盈亏 <strong className={tint(sum)}>{sign(sum)} 元</strong>
          </span>
        </>
      ) : mode === "pnl" ? (
        <>
          <span>
            盈利{" "}
            <strong className="text-positive">
              {data.slice(1).filter((p) => p.pnl > 0).length} 天
            </strong>
          </span>
          <span>
            亏损{" "}
            <strong className="text-negative">
              {data.slice(1).filter((p) => p.pnl < 0).length} 天
            </strong>
          </span>
          <span>
            区间盈亏 <strong className={tint(sum)}>{sign(sum)} 元</strong>
          </span>
        </>
      ) : (
        <>
          <span>
            <i className="size-2 rounded-full bg-primary" />
            组合 <strong>{sign(last[mode])}%</strong>
          </span>
          {last[field] !== null && (
            <span>
              <i className="w-4 border-t-2 border-dashed border-[var(--benchmark)]" />
              沪深300 <strong>{sign(last[field]!)}%</strong>
            </span>
          )}
          {(!rate || delta !== null) && (
            <span>
              {rate ? "超额收益" : "最大回撤"}
              <strong className={tint(rate ? delta! : max)}>
                {rate ? sign(delta!) + " 个百分点" : num(max) + "%"}
              </strong>
            </span>
          )}
        </>
      )}
    </div>
  );
}
function Plot({ data, mode }: { data: Data; mode: Mode }) {
  const id = useId();
  const points =
    mode === "pnl"
      ? data.slice(1).map((p) => ({
          ...p,
          fill: p.pnl > 0 ? "var(--positive)" : "var(--negative)",
        }))
      : data;
  const last = points.at(-1)!;
  const key = mode === "dd" ? "benchmarkDD" : "index";
  const pct = mode === "gain" || mode === "dd";
  const values = (n: number) =>
    pct ? sign(n) + "%" : (mode === "equity" ? num(n) : sign(n)) + " 元";
  const tick = (v: number) =>
    pct
      ? fixed(v) + "%"
      : Math.abs(v) >= 10000
        ? fixed(v / 10000) + "万"
        : String(Math.round(v));
  const ticks =
    points.length <= 7
      ? points.map((p) => p.date)
      : Array.from(
          { length: 7 },
          (_, i) => points[Math.round(((points.length - 1) * i) / 6)].date,
        );
  const config = {
    [mode]: { label: pct ? "组合" : modes[mode], color: "var(--primary)" },
    [key]: { label: "沪深300", color: "var(--benchmark)" },
  };
  return (
    <ChartContainer
      config={config}
      className="dash-plot aspect-auto w-full"
      aria-label={modes[mode] + "走势"}
    >
      <ComposedChart
        data={points}
        margin={{ left: 0, right: 16, top: 10, bottom: 1 }}
        barCategoryGap="18%"
      >
        <defs>
          <linearGradient
            id={id}
            x1="0"
            y1={mode === "dd" ? 1 : 0}
            x2="0"
            y2={mode === "dd" ? 0 : 1}
          >
            <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.23} />
            <stop offset="98%" stopColor="var(--primary)" stopOpacity={0.01} />
          </linearGradient>
        </defs>
        <CartesianGrid
          vertical={false}
          strokeDasharray="3 4"
          stroke="var(--border)"
        />
        <XAxis
          dataKey="date"
          tickMargin={10}
          ticks={ticks}
          tickLine={false}
          axisLine={false}
          minTickGap={22}
          fontSize={11}
          tickFormatter={(v) => v.slice(5).replace("-", "/")}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          tickFormatter={tick}
          width={mode === "equity" ? 57 : 45}
          domain={["auto", "auto"]}
          tickCount={6}
          fontSize={11}
        />
        {mode !== "equity" && <ReferenceLine y={0} stroke="var(--border)" />}
        <ChartTooltip
          isAnimationActive={false}
          cursor={
            mode === "pnl"
              ? { fill: "var(--muted)" }
              : { strokeDasharray: "4 3" }
          }
          content={
            <ChartTooltipContent
              labelFormatter={(_, p) => p[0]?.payload.date}
              formatter={(val, k) => (
                <div className="flex w-full gap-5 items-center justify-between">
                  <span>{config[String(k)].label}</span>
                  <b>{values(Number(val))}</b>
                </div>
              )}
            />
          }
        />
        {mode === "pnl" ? (
          <Bar
            dataKey="pnl"
            isAnimationActive={false}
            maxBarSize={24}
            radius={2}
            fillOpacity={0.84}
          />
        ) : (
          <Area
            dataKey={mode}
            strokeWidth={2.25}
            stroke="var(--primary)"
            isAnimationActive={false}
            type="linear"
            dot={false}
            activeDot={{ r: 4 }}
            fill={"url(#" + id + ")"}
            fillOpacity={1}
            baseValue={mode === "dd" ? 0 : "dataMin"}
          />
        )}
        {pct && (
          <Line
            type="linear"
            dataKey={key}
            stroke="var(--benchmark)"
            strokeWidth={1.7}
            strokeDasharray="5 4"
            dot={false}
            isAnimationActive={false}
            activeDot={{ r: 3 }}
          />
        )}
        {mode !== "pnl" && (
          <ReferenceDot
            r={4.5}
            x={last.date}
            y={last[mode]}
            stroke="var(--card)"
            strokeWidth={2}
            fill="var(--primary)"
          />
        )}
      </ComposedChart>
    </ChartContainer>
  );
}
type ChartProps = {
  series: Closes;
  title: string;
  mode: Mode;
  setMode: (m: Mode) => void;
};
function ChartBody({ series, title, mode, setMode }: ChartProps) {
  const [index, setIndex] = useState(3);
  const start = useMemo(() => inRange(series, 365)[0]?.date, [series]),
    end = series.at(-1)?.date;
  const [prices, setPrices] = useState<Record<string, number>>();
  useEffect(() => {
    setPrices(undefined);
    if (!start || !end || start === end) return;
    let active = true;
    invoke<Record<string, number>>("benchmark_closes", {
      symbol: "sh000300",
      start,
      end,
    })
      .then((result) => {
        if (active) setPrices(result);
      })
      .catch(() => {
        if (active) setPrices({});
      });
    return () => {
      active = false;
    };
  }, [start, end]);
  const data = useMemo(
    () => performance(series, days[index], prices),
    [series, index, prices],
  );
  function body(expanded: boolean) {
    return (
      <Tabs
        className={cn("market-chart", expanded && "expanded-chart")}
        value={mode}
        onValueChange={(v) => setMode(v as Mode)}
      >
        <div className="flex flex-wrap justify-between items-center gap-2">
          <TabsList aria-label="图表指标" variant="line">
            {Object.entries(modes).map(([k, v]) => (
              <TabsTrigger value={k} key={k}>
                {v}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="flex gap-2 items-center">
            <Range index={index} change={setIndex} />
            {!expanded && data.length > 1 && (
              <Dialog>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <DialogTrigger asChild>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label="放大图表"
                      >
                        <Maximize2 />
                      </Button>
                    </DialogTrigger>
                  </TooltipTrigger>
                  <TooltipContent>放大图表</TooltipContent>
                </Tooltip>
                <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-[88vw]">
                  <DialogHeader>
                    <DialogTitle>
                      {title} · {modes[mode]}
                    </DialogTitle>
                    <DialogDescription>
                      {data[0].date} 至 {data.at(-1)!.date}
                    </DialogDescription>
                  </DialogHeader>
                  {body(true)}
                </DialogContent>
              </Dialog>
            )}
          </div>
        </div>
        <TabsContent
          value={mode}
          key={mode}
          className="flex flex-col gap-4 pt-1"
        >
          {data.length < 2 ? (
            <Empty className="dash-plot">
              <EmptyHeader>
                <EmptyTitle>
                  {data.length ? "等待下一次收盘" : "暂无收盘记录"}
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <Legend mode={mode} data={data} />
              <Plot mode={mode} data={data} />
            </>
          )}
        </TabsContent>
      </Tabs>
    );
  }
  return <div className="chart-shell min-w-0">{body(false)}</div>;
}
export function PerformanceCard(props: ChartProps) {
  return (
    <Card className="min-w-0 p-0 gap-0">
      <CardHeader className="sr-only">
        <CardTitle>组合表现</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <ChartBody {...props} />
      </CardContent>
    </Card>
  );
}
