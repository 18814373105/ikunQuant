import { useId, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  PieChart,
  Pie,
  Label,
  YAxis,
} from "recharts";
import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronRight,
  Radio,
  Wallet,
  ArrowLeftRight,
  Clock3,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardTitle,
  CardAction,
  CardHeader,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover";
import {
  ItemGroup,
  Item,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemActions,
  ItemMedia,
} from "@/components/ui/item";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
} from "@/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { cn } from "cn";
import {
  money as num,
  color as tint,
  type Monitor,
  type StrategySignal,
} from "./types";
import { signed as sign } from "./Sheets";
import {
  signalKinds,
  signalStatuses,
  signalSubject,
  shanghaiDay,
} from "./monitorSignals";
import { performance, allocation, type Closes } from "./performance";
type StreamProps = {
  signals: StrategySignal[];
  onSignal: (s: StrategySignal) => void;
};
export function SignalItems({ signals, onSignal }: StreamProps) {
  const today = shanghaiDay.format(new Date());
  return signals.length ? (
    <ItemGroup>
      {signals.map((s, i) => {
        const Icon =
          s.kind === "buy"
            ? ArrowUpRight
            : s.kind === "sell"
              ? ArrowDownRight
              : ArrowLeftRight;
        return (
          <Item
            key={s.key}
            role="listitem"
            size="sm"
            className={cn("signal-item", i !== 0 && "signal-divider")}
          >
            <ItemMedia
              variant="icon"
              className={cn(
                "signal-kind",
                s.kind === "buy"
                  ? "buy"
                  : s.kind === "sell"
                    ? "sell"
                    : "rebalance",
              )}
            >
              <Icon />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="max-w-full">
                <Button
                  variant="ghost"
                  size="sm"
                  className="max-w-full justify-start -ml-2 px-2 h-6"
                  aria-label={
                    signalSubject(s) + (s.plan ? " · 查看计划" : " · 查看信号")
                  }
                  onClick={() => onSignal(s)}
                >
                  <span className="truncate">
                    {s.kind === "rebalance"
                      ? signalSubject(s)
                      : signalKinds[s.kind] + " " + signalSubject(s)}
                  </span>
                </Button>
              </ItemTitle>
              <ItemDescription>
                <span className="truncate block">
                  {s.portfolio_name} ·{" "}
                  {s.day === today ? "今日" : s.day.slice(-5)}
                </span>
              </ItemDescription>
            </ItemContent>
            <ItemActions className="gap-0">
              <Badge variant={s.status === "pending" ? "warning" : "secondary"}>
                {signalStatuses[s.status]}
              </Badge>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={s.plan ? "查看计划" : "查看信号"}
                onClick={() => onSignal(s)}
              >
                <ChevronRight />
              </Button>
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  ) : (
    <Empty className="py-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Radio />
        </EmptyMedia>
        <EmptyTitle>暂无策略信号</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

function MiniCurve({
  series,
  metric,
}: {
  series: Closes;
  metric: "pnl" | "equity" | "gain";
}) {
  const id = useId();
  const data = performance(series, metric === "pnl" ? 30 : 365);
  if (data.length < 2) return null;
  const bars = metric === "pnl",
    white = metric === "equity";
  const color = white ? "var(--on-brand)" : "var(--primary)";
  return (
    <ChartContainer
      className={cn("mini-plot", white && "hero-plot")}
      aria-hidden
      config={{ value: { label: metric, color } }}
    >
      {bars ? (
        <BarChart
          data={data
            .slice(1)
            .slice(-16)
            .map((p) => ({
              ...p,
              fill: p.pnl >= 0 ? "var(--positive)" : "var(--negative)",
            }))}
          barCategoryGap="19%"
          accessibilityLayer={false}
          margin={{ left: 0, right: 0, top: 0, bottom: 0 }}
        >
          <Bar
            dataKey="pnl"
            radius={1.5}
            isAnimationActive={false}
            fillOpacity={0.77}
          />
        </BarChart>
      ) : (
        <AreaChart
          data={data.filter((_, i) => i % 4 === 0 || i === data.length - 1)}
          accessibilityLayer={false}
          margin={{ left: 0, right: 0, top: 3, bottom: 0 }}
        >
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity={0.28} />
              <stop offset="1" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Area
            type="monotone"
            dataKey={metric}
            stroke={color}
            strokeWidth={white ? 1.6 : 1.8}
            fill={"url(#" + id + ")"}
            fillOpacity={1}
            dot={false}
            isAnimationActive={false}
          />
        </AreaChart>
      )}
    </ChartContainer>
  );
}

function Delta({ n }: { n: number }) {
  return (
    <Badge variant={n === 0 ? "secondary" : n > 0 ? "buy" : "sell"}>
      {n !== 0 && (n > 0 ? <ArrowUpRight /> : <ArrowDownRight />)}
      {n !== 0 && Math.abs(n) < 0.005 ? "<0.01" : num(Math.abs(n))}%
    </Badge>
  );
}
export function SectionCards({
  series,
  rows,
  signals,
  onSignal,
  setMode,
}: StreamProps & {
  series: Closes;
  rows: Monitor[];
  setMode: (mode: "equity" | "gain" | "pnl") => void;
}) {
  const [pop, toggle] = useState(false);
  const last = series.at(-1),
    previous = series.at(-2);
  const capital = rows.reduce((a, r) => a + r.portfolio.capital, 0);
  const profit = last ? last.equity - capital : 0;
  const daily = last && previous ? last.equity - previous.equity : 0;
  const pending = signals.filter((s) => s.status === "pending"),
    counts = (kind: string) =>
      pending.filter((s) => signalKinds[s.kind] === kind).length;
  return (
    <section aria-label="资产概览" className="summary-cards">
      <Card className="stat-card total-card">
        <CardHeader>
          <CardDescription>
            <Button
              className="stat-button"
              variant="ghost"
              size="sm"
              onClick={() => setMode("equity")}
              aria-label="查看总权益走势"
            >
              总权益 (元)
              <ChevronRight data-icon="inline-end" />
            </Button>
          </CardDescription>
          <CardAction>
            <Wallet />
          </CardAction>
          <CardTitle>{last ? num(last.equity) : "—"}</CardTitle>
        </CardHeader>
        <CardFooter>可用现金　{last ? num(last.cash) : "—"}</CardFooter>
        <MiniCurve metric="equity" series={series} />
      </Card>
      <Card className="stat-card">
        <CardHeader>
          <CardDescription>
            <Button
              className="stat-button"
              variant="ghost"
              size="sm"
              onClick={() => setMode("pnl")}
              aria-label="查看每日盈亏"
            >
              {last && last.date === shanghaiDay.format(new Date())
                ? "今日"
                : "最近收盘"}
              盈亏 (元)
              <ChevronRight data-icon="inline-end" />
            </Button>
          </CardDescription>
          <CardTitle>
            <span className={tint(daily)}>{previous ? sign(daily) : "—"}</span>
          </CardTitle>
        </CardHeader>
        <CardFooter>
          {previous && previous.equity > 0 && (
            <Delta n={(100 * daily) / previous.equity} />
          )}
          <MiniCurve series={series} metric="pnl" />
        </CardFooter>
      </Card>
      <Card className="stat-card">
        <CardHeader>
          <CardDescription>
            <Button
              className="stat-button"
              variant="ghost"
              size="sm"
              onClick={() => setMode("gain")}
              aria-label="查看收益率走势"
            >
              累计收益 (元)
              <ChevronRight data-icon="inline-end" />
            </Button>
          </CardDescription>
          <CardTitle>
            <span className={tint(profit)}>{last ? sign(profit) : "—"}</span>
          </CardTitle>
        </CardHeader>
        <CardFooter>
          {last && capital > 0 && <Delta n={(100 * profit) / capital} />}
          <MiniCurve series={series} metric="gain" />
        </CardFooter>
      </Card>
      <Card className="stat-card signal-tile">
        <CardHeader>
          <CardDescription>
            待成交计划 <small>近 5 日</small>
          </CardDescription>
          <CardAction>
            <Clock3 />
          </CardAction>
          <CardTitle>
            {pending.length} <small>份</small>
          </CardTitle>
        </CardHeader>
        <CardFooter>
          <span className="flex items-center flex-wrap gap-2">
            {["首建", "调仓", "买入", "卖出"]
              .filter((k) => counts(k) > 0)
              .map((k) => (
                <span key={k}>
                  {k} {counts(k)}
                </span>
              ))}
            {!pending.length && "暂无待成交计划"}
          </span>
          <Popover open={pop} onOpenChange={toggle}>
            <PopoverTrigger asChild>
              <Button
                className="stat-button plan-trigger -mr-2"
                size="xs"
                variant="ghost"
                aria-label="查看待成交计划"
                disabled={!pending.length}
              >
                查看
                <ChevronRight data-icon="inline-end" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-[min(360px,90vw)] p-0 max-h-[min(420px,var(--radix-popover-content-available-height))] overflow-y-auto"
            >
              <PopoverHeader className="px-4 pt-4">
                <PopoverTitle>
                  近 5 个交易日 · 待成交 {pending.length} 份
                </PopoverTitle>
              </PopoverHeader>
              <SignalItems
                signals={pending}
                onSignal={(s) => {
                  toggle(false);
                  onSignal(s);
                }}
              />
            </PopoverContent>
          </Popover>
        </CardFooter>
      </Card>
    </section>
  );
}

export function Distribution({
  rows,
  series,
}: {
  rows: Monitor[];
  series: Closes;
}) {
  const [mode, setMode] = useState("占比");
  const [split, setSplit] = useState("资产");
  const last = series.at(-1);
  const total = last?.equity ?? 0;
  const current =
    !!last && rows.every((row) => row.summary?.date === last.date);
  const groups =
    !last || !total
      ? []
      : split === "组合"
        ? rows.map((r) => ({
            name: r.portfolio.name,
            amount: r.equity.find((p) => p.date === last.date)!.value,
          }))
        : current
          ? allocation(rows)
          : [
              { name: "持仓市值", amount: total - last.cash - last.receivable },
              ...(last.receivable ? [{ name: "应收红利", amount: last.receivable }] : []),
              { name: "现金", amount: last.cash },
            ];
  const parts = groups.map(({ name, amount }, i) => ({
    name,
    amount,
    value: Math.max(0, (amount / total) * 100),
    fill: "var(--chart-" + (1 + (i % 5)) + ")",
  }));
  const label = split === "资产" ? "总仓位" : "组合数量";
  const value =
    split === "资产"
      ? num(total && last ? 100 * (1 - (last.cash + last.receivable) / total) : 0) + "%"
      : rows.length + " 个";
  return (
    <Card className="asset-card min-w-0">
      <CardHeader className="flex items-center justify-between gap-1">
        <CardTitle className="sr-only">资产分布</CardTitle>
        <ToggleGroup
          size="sm"
          type="single"
          value={split}
          onValueChange={(v) => v && setSplit(v)}
          aria-label="分布维度"
        >
          {["资产", "组合"].map((s) => (
            <ToggleGroupItem key={s} value={s}>
              {s}分布
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <CardAction>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setMode(mode === "占比" ? "金额" : "占比")}
            aria-label={"切换至" + (mode === "占比" ? "金额" : "占比")}
          >
            {mode === "占比" ? "%" : "元"}
            <ArrowLeftRight data-icon="inline-end" />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="distribution-grid">
        {parts.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>暂无同日持仓</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ChartContainer
              config={{ value: { label: mode } }}
              className="ring-chart w-full aspect-auto"
              aria-label={label + value}
            >
              <PieChart>
                <ChartTooltip
                  isAnimationActive={false}
                  content={
                    <ChartTooltipContent
                      hideLabel
                      formatter={(_, k, item) => (
                        <div className="grid gap-1">
                          <strong>{String(k)}</strong>
                          <span>
                            {num(item.payload.amount)} 元 ·{" "}
                            {num(item.payload.value)}%
                          </span>
                        </div>
                      )}
                    />
                  }
                />
                <Pie
                  data={parts}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="70%"
                  outerRadius="97%"
                  isAnimationActive={false}
                  startAngle={90}
                  endAngle={-270}
                  paddingAngle={1.5}
                  cornerRadius={3}
                  stroke="none"
                >
                  <Label
                    content={({ viewBox }) =>
                      viewBox && "cx" in viewBox && viewBox.cy != null ? (
                        <text
                          x={viewBox.cx}
                          y={viewBox.cy}
                          textAnchor="middle"
                          dominantBaseline="middle"
                        >
                          <tspan
                            className="fill-muted-foreground text-xs"
                            x={viewBox.cx}
                            y={viewBox.cy - 11}
                          >
                            {label}
                          </tspan>
                          <tspan
                            x={viewBox.cx}
                            y={viewBox.cy + 12}
                            className="fill-foreground text-xl font-semibold"
                          >
                            {value}
                          </tspan>
                        </text>
                      ) : null
                    }
                  />
                </Pie>
              </PieChart>
            </ChartContainer>
            <div className="breakdown">
              {parts.map((p, i) => (
                <div key={i} className="flex items-center gap-2 min-w-0">
                  <i
                    className="size-2.5 shrink-0 rounded-[3px]"
                    style={{ background: p.fill }}
                  />
                  <span
                    className="truncate text-muted-foreground"
                    title={p.name}
                  >
                    {p.name}
                  </span>
                  <strong className="ml-auto font-medium whitespace-nowrap">
                    {mode === "占比" ? num(p.value) + "%" : "¥" + num(p.amount)}
                  </strong>
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
