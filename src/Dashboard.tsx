import { useState } from "react";
import {
  ArrowUpRight,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChartSpline,
  ChevronRight,
  Layers,
} from "lucide-react";
import { RequestError } from "./RequestError";
import { Trace } from "./Trace";
import { EquityTrend } from "./EquityTrend";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { recentSignals } from "./monitorSignals";
import {
  Card,
  CardContent,
  CardTitle,
  CardHeader,
  CardAction,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem,
} from "@/components/ui/select";
import {
  Table,
  TableRow,
  TableHead,
  TableBody,
  TableHeader,
  TableCell,
} from "@/components/ui/table";
import { cn } from "cn";
import {
  money as num,
  color as tint,
  type Monitor,
  type Portfolio,
  type StrategySignal,
  strategyLabels,
  strategyOf,
} from "./types";
import { signed as sign } from "./Sheets";
import { commonCloses, inRange, monitorMetrics } from "./performance";
import { SectionCards, SignalItems, Distribution } from "./Topline";
import { PerformanceCard, type Mode } from "./DashboardChart";
export function FilterScope({
  monitors,
  scope,
  select,
}: {
  monitors: Monitor[];
  scope: number;
  select: (id: number) => void;
}) {
  return (
    <Select value={String(scope)} onValueChange={(s) => select(+s)}>
      <SelectTrigger
        className="min-w-0 max-w-[min(25vw,240px)] *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate"
        aria-label="看板组合范围"
        size="sm"
      >
        <Layers />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value="0">全部组合</SelectItem>
          {monitors.map(({ portfolio: f }) => (
            <SelectItem key={f.id} value={String(f.id)}>
              {f.name}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
const cols = [
  { label: "总权益", field: "value" },
  { label: "单日盈亏", field: "daily" },
  { label: "累计收益率", field: "gain" },
] as const;
function FundTable({
  retry,
  rows,
  open,
  select,
  disconnected,
}: {
  rows: Monitor[];
  retry: (targets: Portfolio[]) => React.ReactNode;
  open: (id: number) => void;
  select: (id: number) => void;
  disconnected: boolean;
}) {
  const [sort, setSort] = useState(0);
  const list = rows.map(monitorMetrics);
  const mixedDates = rows.some(
    (m) => m.summary?.date !== rows[0].summary?.date,
  );
  if (sort)
    list.sort((a, b) => {
      const { field } = cols[Math.abs(sort) - 1];
      const x = a[field],
        y = b[field];
      return x === null
        ? Number(y !== null)
        : y === null
          ? -1
          : Math.sign(sort) * (y - x);
    });
  return (
    <Table aria-label="组合表现" className="fundtable desk-funds">
      <TableHeader>
        <TableRow>
          <TableHead className="pl-5">组合</TableHead>
          {cols.map(({ label }, i) => {
            const active = Math.abs(sort) === i + 1;
            const Icon = !active ? ArrowUpDown : sort > 0 ? ArrowDown : ArrowUp;
            return (
              <TableHead
                key={label}
                className="text-right"
                aria-sort={
                  !active ? "none" : sort > 0 ? "descending" : "ascending"
                }
              >
                <Button
                  className="-mr-1.5"
                  size="xs"
                  variant="ghost"
                  aria-label={"按" + label + "排序"}
                  onClick={() =>
                    setSort(active ? (sort > 0 ? -sort : 0) : i + 1)
                  }
                >
                  {label}
                  <Icon data-icon="inline-end" />
                </Button>
              </TableHead>
            );
          })}
          <TableHead className="spark text-center">近30日</TableHead>
          <TableHead className="w-8" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.map(({ m, value, daily, gain, profit }) => {
          const p = m.portfolio;
          return (
            <TableRow key={p.id}>
              <TableCell className="pl-5">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="max-w-40 h-6 -ml-2.5"
                      onClick={() => select(p.id)}
                    >
                      <span className="truncate">{p.name}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-72 wrap-anywhere">
                    {p.name} · 已运行 {m.days} 天<br />
                    {m.asof} · 累计收益{" "}
                    {profit !== null ? sign(profit) + " 元" : "—"}
                    {m.error && <div>收盘检查失败</div>}
                  </TooltipContent>
                </Tooltip>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {strategyLabels[strategyOf(p)]} ·{" "}
                  {m.error
                    ? "待核对"
                    : !m.summary
                      ? "待收盘"
                      : mixedDates
                        ? m.summary.date
                        : "持仓 " + m.summary.held.length + " 只"}
                </div>
              </TableCell>
              <TableCell className="text-right font-medium">
                {value === null ? "—" : num(value)}
              </TableCell>
              <TableCell
                className={cn("text-right font-medium", tint(daily ?? 0))}
              >
                {daily === null ? "—" : sign(daily)}
              </TableCell>
              <TableCell
                className={cn("text-right font-medium", tint(gain ?? 0))}
              >
                {gain === null ? "—" : sign(gain) + "%"}
              </TableCell>
              <TableCell className="spark">
                <div className="flex justify-center">
                  <Trace
                    values={inRange(commonCloses([m]), 30).map((p) => p.equity)}
                  />
                </div>
              </TableCell>
              <TableCell className="pr-3">
                <div className="flex items-center">
                  <Dialog>
                    <DialogTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={p.name + "权益走势与指数对比"}
                      >
                        <ChartSpline />
                      </Button>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-[min(90vw,960px)]">
                      <DialogHeader className="sr-only">
                        <DialogTitle>{p.name}</DialogTitle>
                        <DialogDescription>
                          本轮权益走势与指数对比
                        </DialogDescription>
                      </DialogHeader>
                      <Card className="h-[min(72vh,540px)] min-w-0 mt-4">
                        <EquityTrend
                          source={m}
                          disconnected={disconnected}
                          retry={retry([p])}
                        />
                      </Card>
                    </DialogContent>
                  </Dialog>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={"查看" + p.name + "组合详情"}
                    onClick={() => open(p.id)}
                  >
                    <ChevronRight />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
export function Dashboard({
  retry,
  monitors,
  selected,
  select,
  allSignals,
  disconnected,
  library,
  signal,
  ledger,
}: {
  monitors: Monitor[];
  selected?: Monitor;
  select: (id: number) => void;
  allSignals: () => void;
  disconnected: boolean;
  library: () => void;
  signal: (s: StrategySignal) => void;
  ledger: (id: number) => void;
  retry: (targets: Portfolio[]) => React.ReactNode;
}) {
  const rows = selected ? [selected] : monitors;
  const failed = rows.filter((m) => m.error).map((m) => m.portfolio);
  const [mode, setMode] = useState<Mode>("gain");
  const recent = recentSignals(rows);
  const series = commonCloses(rows);
  const date = series.at(-1)?.date;
  const issue = rows.some(
    (m) => m.error || !m.summary || m.summary.date !== date,
  );
  return (
    <div className="overview-v2">
      {rows.length === 1 && rows[0].error ? (
        <RequestError
          title={
            rows[0].portfolio.name +
            " · 收盘检查失败" +
            (date ? "，数据截至 " + date : "")
          }
          error={rows[0].error}
        >
          {retry(failed)}
        </RequestError>
      ) : (
        issue && (
          <Alert
            variant="warning"
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <AlertTitle className="line-clamp-none wrap-anywhere">
              {failed.length
                ? failed.length +
                  " 个组合收盘检查失败" +
                  (date ? "，汇总截至 " + date : "")
                : rows.length === 1
                  ? "本轮尚未收盘"
                  : date
                    ? "部分组合待核对，汇总截至 " + date
                    : "暂无共同收盘日，可单独查看组合"}
            </AlertTitle>
            {!!failed.length && retry(failed)}
          </Alert>
        )
      )}
      <SectionCards
        series={series}
        setMode={setMode}
        rows={rows}
        signals={recent}
        onSignal={signal}
      />
      <div className="desk-grid">
        <PerformanceCard
          title={selected?.portfolio.name ?? "全部组合"}
          series={series}
          mode={mode}
          setMode={setMode}
        />
        <Distribution rows={rows} series={series} />
        <Card className="desk-portfolio min-w-0 p-0 gap-0">
          <CardHeader className="flex justify-between items-center px-5 py-3">
            <CardTitle className="flex items-center gap-2">
              组合表现<Badge variant="secondary">{rows.length}</Badge>
            </CardTitle>
            <CardAction>
              <Button variant="ghost" size="sm" onClick={library}>
                管理组合
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="p-0">
            <FundTable
              retry={retry}
              rows={rows}
              open={ledger}
              select={select}
              disconnected={disconnected}
            />
          </CardContent>
        </Card>
        <Card className="desk-stream min-w-0 p-0 gap-0">
          <CardHeader className="flex justify-between items-center px-5 py-3">
            <CardTitle>最新信号</CardTitle>
            <CardAction>
              <Button size="sm" variant="ghost" onClick={allSignals}>
                全部信号
                <ArrowUpRight data-icon="inline-end" />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="px-0">
            <SignalItems signals={recent.slice(0, 4)} onSignal={signal} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
