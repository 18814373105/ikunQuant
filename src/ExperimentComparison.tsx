import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChartSpline, Check, Info, Minus } from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardDescription,
  CardAction,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
} from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
  PopoverHeader,
  PopoverDescription,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { invoke } from "./api";
import { RequestError } from "./RequestError";
import {
  type Comparison,
  type ExperimentRef,
  money,
  color,
  filterNames,
  strategyLabels,
  balanceModes,
  weightBasis,
} from "./types";
import { allocationLabel, allocationTotals } from "./allocation";
import { signed } from "./Sheets";
import { type ChooseExperiment } from "./ExperimentActions";
import {
  comparisonCurve,
  dateTicks,
  drawdownPercent,
  metrics,
  versionDescription,
  versionLabel,
} from "./experimentMetrics";

type Actions = { choose: ChooseExperiment; busy: boolean };
type Reports = { items: Comparison[] };

export default function ExperimentComparison({
  selected,
  back,
  choose,
  busy,
}: Actions & { selected: ExperimentRef[]; back: () => void }) {
  const [items, setItems] = useState<Comparison[]>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    invoke<Comparison[]>("compare_experiments", {
      ids: selected.map((x) => x.id),
    })
      .then((data) => {
        if (current) setItems(data);
      })
      .catch((e) => {
        if (current) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      current = false;
    };
  }, [selected, reload]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">已选实验</span>
        <Badge variant="secondary">{selected.length} 份</Badge>
        <Button variant="outline" size="sm" className="ml-auto" onClick={back}>
          <ArrowLeft data-icon="inline-start" />
          调整选择
        </Button>
      </div>
      {error ? (
        <RequestError
          title="无法读取对比实验"
          error={error}
          retry={() => setReload((r) => r + 1)}
        />
      ) : !items ? (
        <Skeleton className="h-80" role="status" aria-label="读取对比实验" />
      ) : (
        <>
          <Curves items={items} />
          <Tabs defaultValue="metrics" className="min-w-0 gap-3">
            <TabsList aria-label="对比内容">
              <TabsTrigger value="metrics">指标与参数</TabsTrigger>
              <TabsTrigger value="members">成分差异</TabsTrigger>
            </TabsList>
            <TabsContent value="metrics">
              <Results items={items} busy={busy} choose={choose} />
            </TabsContent>
            <TabsContent value="members">
              <Members items={items} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </>
  );
}

function Curves({ items }: Reports) {
  const { data, dates, rebase } = useMemo(
    () => comparisonCurve(items),
    [items],
  );
  const config: ChartConfig = {};
  const mixed = items.some(
    (x) => x.summary.strategy !== items[0].summary.strategy,
  );
  const legacy = items.filter((x) => x.summary.version === 1);
  const warnings = items.filter(
    ({ summary: s }) => s.warning_count || s.covered_count < s.member_count,
  );
  items.forEach(({ summary: s }, i) => {
    config["line" + i] = {
      label: (
        <span className="block max-w-40 truncate" title={s.name}>
          #{s.id} {s.name}
        </span>
      ),
      color: "var(--chart-" + (i + 1) + ")",
    };
  });
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <CardTitle>收益率走势</CardTitle>
        {!!data.length && (
          <CardDescription>
            {dates[0]} 至 {dates.at(-1)} · {dates.length} 个共同交易日
          </CardDescription>
        )}
        <CardAction className="flex flex-wrap items-center justify-end gap-2">
          {!!data.length && (
            <Badge variant={rebase ? "warning" : "secondary"}>
              {rebase ? "共同首日归零" : "按初始资金计算"}
            </Badge>
          )}
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm">
                <Info data-icon="inline-start" />
                计算口径
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex w-80 flex-col gap-3">
              <PopoverHeader>
                <PopoverTitle>收益率走势</PopoverTitle>
                <PopoverDescription>
                  {rebase
                    ? "仅比较各实验都有估值的日期。以各自首个共同交易日的收盘权益为基准。"
                    : "各实验的区间相同，收益率按各自的初始资金计算。"}
                </PopoverDescription>
              </PopoverHeader>
              <PopoverHeader>
                <PopoverTitle>原区间指标</PopoverTitle>
                <PopoverDescription>
                  指标使用每份报告的完整区间。年化收益率按首末估值日相隔的自然天数折算。
                </PopoverDescription>
                {items.some((x) => x.summary.strategy === "balance") && (
                  <PopoverDescription>
                    调仓计划含未完成计划，不含首次建仓。
                  </PopoverDescription>
                )}
                {items.some((x) => x.summary.strategy === "reversal") && (
                  <PopoverDescription>
                    反转胜率只统计已平仓交易。
                  </PopoverDescription>
                )}
              </PopoverHeader>
            </PopoverContent>
          </Popover>
        </CardAction>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        {!data.length ? (
          <Empty className="border py-6 md:p-6">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ChartSpline />
              </EmptyMedia>
              <EmptyTitle>
                {!dates.length
                  ? "没有共同交易日"
                  : dates.length === 1
                    ? "只有一个共同交易日"
                    : "共同首日权益非正，无法归零"}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <ChartContainer className="aspect-auto h-64 w-full" config={config}>
            <LineChart
              accessibilityLayer
              data={data}
              margin={{ top: 8, right: 14, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="date"
                ticks={dateTicks(data)}
                tickLine={false}
                tick={{ fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickMargin={8}
                minTickGap={34}
                interval="preserveStartEnd"
              />
              <YAxis
                width={62}
                tickLine={false}
                tick={{ fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickFormatter={(value) => value + "%"}
                domain={["auto", "auto"]}
              />
              <ReferenceLine
                y={0}
                stroke="var(--muted-foreground)"
                strokeDasharray="3 4"
              />
              <ChartTooltip
                isAnimationActive={false}
                content={
                  <ChartTooltipContent
                    formatter={(value, name, entry) => (
                      <>
                        <span style={{ color: entry.color }}>
                          {config[String(name)].label}
                        </span>
                        <b className="ml-auto tabular-nums">
                          {signed(Number(value))}%
                        </b>
                      </>
                    )}
                  />
                }
              />
              <ChartLegend
                itemSorter={null}
                content={
                  <ChartLegendContent className="flex-wrap gap-x-5 gap-y-1" />
                }
              />
              {items.map(({ summary }, i) => (
                <Line
                  key={summary.id}
                  type="linear"
                  dataKey={"line" + i}
                  stroke={"var(--color-line" + i + ")"}
                  dot={false}
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ChartContainer>
        )}
        {(mixed || legacy.length > 0 || warnings.length > 0) && (
          <div className="flex flex-col gap-2">
            {mixed && (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="warning">策略口径不同</Badge>
                <small>
                  动态平衡按目标权重建仓，日线反转等待信号。旧版日线反转可能带入期初持仓。
                </small>
              </div>
            )}
            {legacy.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="warning">{versionLabel(1)}</Badge>
                <small>
                  {legacy.map((x) => "#" + x.summary.id).join("、")} ·{" "}
                  {versionDescription(1)}
                </small>
              </div>
            )}
            {warnings.map(({ summary: s, notes }) => (
              <div key={s.id} className="flex flex-wrap items-center gap-2">
                <Badge variant="warning">#{s.id} 行情提示</Badge>
                {s.covered_count < s.member_count && (
                  <small>
                    参与 {s.covered_count} / {s.member_count} 只
                  </small>
                )}
                {!!notes.length && (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="link"
                        className="h-auto p-0"
                        size="sm"
                        aria-label={"查看行情说明 · 实验 #" + s.id}
                      >
                        查看详情
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-96" align="start">
                      <PopoverHeader>
                        <PopoverTitle>实验 #{s.id} 行情说明</PopoverTitle>
                      </PopoverHeader>
                      <ScrollArea className="[&_[data-slot=scroll-area-viewport]]:max-h-52">
                        <ul className="flex list-disc flex-col gap-2 pl-4 text-sm wrap-anywhere">
                          {notes.map((note, i) => (
                            <li key={i}>{note}</li>
                          ))}
                        </ul>
                      </ScrollArea>
                    </PopoverContent>
                  </Popover>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function percent(value: number | null) {
  return value === null ? (
    "—"
  ) : (
    <span className={color(value)}>{signed(value * 100)}%</span>
  );
}

function Results({ items, choose, busy }: Reports & Actions) {
  const [differences, setDifferences] = useState(false);
  const original = items.map(({ summary, equity }) =>
    metrics(equity, summary.capital),
  );
  const balance = items.some((x) => x.summary.strategy === "balance");
  const reversal = items.some((x) => x.summary.strategy === "reversal");
  const summaries = items.map((x) => x.summary);
  const na = "无此项";
  const rows: [string, React.ReactNode[]][] = [
    [
      "实际区间",
      summaries.map((s) => (
        <small>
          {s.start} 至 {s.asof}
        </small>
      )),
    ],
    ["累计收益率", original.map((x) => percent(x.total))],
    ["年化收益率", original.map((x) => percent(x.annual))],
    ["最大回撤", original.map((x) => drawdownPercent(x.drawdown))],
    ["期末权益 / 元", summaries.map((s) => money(s.value))],
  ];
  if (balance)
    rows.push(
      [
        "买入并持有收益率",
        summaries.map((s) =>
          s.strategy === "balance" ? percent(s.hold_value / s.capital - 1) : na,
        ),
      ],
      [
        "调仓计划（不含首建）",
        summaries.map((s) =>
          s.strategy === "balance" ? s.plan_count + " 份" : na,
        ),
      ],
      [
        "平衡成交（含首建）",
        summaries.map((s) =>
          s.strategy === "balance" ? s.trade_count + " 笔" : na,
        ),
      ],
    );
  if (reversal)
    rows.push(
      [
        "反转交易 / 已平仓",
        items.map(({ summary: s, closed }) =>
          s.strategy === "reversal"
            ? s.trade_count + " / " + closed + " 笔"
            : na,
        ),
      ],
      [
        "平仓胜率",
        items.map(({ wins, closed }) =>
          wins === null
            ? na
            : closed
              ? money((wins * 100) / closed) + "%"
              : "—",
        ),
      ],
    );
  const params: [string, string[]][] = [
    ["策略", summaries.map((s) => strategyLabels[s.strategy])],
    ["初始资金 / 元", summaries.map((s) => money(s.capital))],
    [
      "参与 / 配置标的",
      summaries.map((s) => s.covered_count + " / " + s.member_count + " 只"),
    ],
    ["行情口径", summaries.map((s) => versionLabel(s.version))],
  ];
  if (balance)
    params.push(
      [
        "仓位计算基准",
        summaries.map((s) =>
          s.strategy === "balance" ? weightBasis(s.fixed_capital) : na,
        ),
      ],
      [
        "再平衡方式",
        summaries.map((s) =>
          s.strategy === "balance" ? balanceModes[s.mode] : na,
        ),
      ],
      [
        "初始现金比例",
        summaries.map((s) =>
          s.strategy === "balance"
            ? allocationTotals(s.allocations).cash + "%"
            : na,
        ),
      ],
    );
  if (reversal)
    params.push(
      [
        "单只目标上限 / 元",
        summaries.map((s) => (s.strategy === "reversal" ? money(s.cap) : na)),
      ],
      [
        "买入条件",
        summaries.map((s) =>
          s.strategy === "reversal"
            ? filterNames.filter((_, i) => s.filters[i]).join("、") || "关闭"
            : na,
        ),
      ],
      [
        "回吐保护",
        summaries.map((s) =>
          s.strategy === "reversal"
            ? s.giveback
              ? s.giveback + "%"
              : "关闭"
            : na,
        ),
      ],
    );
  return (
    <Card className="gap-4">
      <CardHeader className="flex flex-row items-center">
        <CardTitle>原区间指标与策略参数</CardTitle>
        <Field className="ml-auto w-fit" orientation="horizontal">
          <Checkbox
            id="params-only"
            checked={differences}
            onCheckedChange={(v) => setDifferences(v === true)}
          />
          <FieldLabel htmlFor="params-only">只看参数差异</FieldLabel>
        </Field>
      </CardHeader>
      <CardContent className="[&_[data-slot=table-container]]:max-h-[62vh]">
        <Table
          aria-label="原区间指标与策略参数"
          className="text-right tabular-nums [&_td]:px-1 [&_th]:px-1"
        >
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow>
              <TableHead className="sticky left-0 z-1 bg-card text-left pr-4">
                原始报告
              </TableHead>
              {items.map(({ summary: s }, i) => (
                <TableHead key={s.id} className="min-w-40 py-2 text-right">
                  <Button
                    variant="link"
                    size="sm"
                    className="max-w-36 p-0"
                    title={"查看原始报告 · " + s.name}
                    disabled={busy}
                    onClick={() => choose(s.id, "open")}
                  >
                    <span style={{ color: "var(--chart-" + (i + 1) + ")" }}>
                      #{s.id}
                    </span>
                    <span className="truncate">{s.name}</span>
                  </Button>
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      onClick={() => choose(s.id, "continue")}
                    >
                      恢复草稿
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => choose(s.id, "create")}
                    >
                      创建组合
                    </Button>
                  </div>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {differences &&
              params.every(([, values]) =>
                values.every((v) => v === values[0]),
              ) && (
                <TableRow>
                  <TableCell
                    className="text-center h-20 text-muted-foreground"
                    colSpan={items.length + 1}
                  >
                    表内参数一致
                  </TableCell>
                </TableRow>
              )}
            {[...rows, ...params].map(([label, values]) => {
              const different =
                params.some(([key]) => key === label) &&
                values.some((value) => value !== values[0]);
              if (differences && !different) return null;
              return (
                <TableRow key={label}>
                  <TableHead
                    scope="row"
                    className="sticky left-0 z-1 bg-card text-left pr-4"
                  >
                    {label}
                  </TableHead>
                  {items.map((item, i) => (
                    <TableCell
                      className={
                        different && values[i] !== values[0]
                          ? "bg-accent font-semibold text-accent-foreground"
                          : ""
                      }
                      key={item.summary.id}
                    >
                      {values[i]}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function Members({ items }: Reports) {
  const [different, setDifferent] = useState(false);
  const balance = items.some((item) => item.summary.strategy === "balance");
  const sets = items.map(({ members }) => new Set(members.map((m) => m.code)));
  const members = new Map(
    items.flatMap((item) => item.members.map((m) => [m.code, m.name] as const)),
  );
  const all = Array.from(members, ([code, name]) => {
    const values = items.map(({ summary: s }, i) => {
      if (!sets[i].has(code)) return null;
      if (s.strategy === "reversal") return "已配置";
      return allocationLabel(s.allocations[code]);
    });
    return { code, name, values, shared: values.every((v) => v === values[0]) };
  });
  const distinct = all.filter((m) => !m.shared);
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          成分差异
          <Badge variant="secondary">
            {distinct.length} / {all.length} 只
          </Badge>
        </CardTitle>
        {balance && <CardDescription>目标仓位 ± 允许偏离</CardDescription>}
        <CardAction>
          <Field orientation="horizontal">
            <Checkbox
              id="different"
              checked={different}
              onCheckedChange={(v) => setDifferent(v === true)}
            />
            <FieldLabel htmlFor="different">只看差异</FieldLabel>
          </Field>
        </CardAction>
      </CardHeader>
      <CardContent className="[&_[data-slot=table-container]]:max-h-[62vh]">
        {different && !distinct.length ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>所有实验的成分配置相同</EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <Table aria-label="成分差异">
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow>
                <TableHead className="sticky left-0 bg-card">标的</TableHead>
                {items.map(({ summary: s }) => (
                  <TableHead className="text-center" key={s.id}>
                    <div className="mx-auto max-w-36 truncate" title={s.name}>
                      #{s.id} {s.name}
                    </div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {(different ? distinct : all).map(
                ({ code, name, shared, values }) => (
                  <TableRow key={code} className={shared ? "" : "bg-muted/50"}>
                    <TableHead scope="row" className="sticky left-0 bg-card">
                      {name} <small>{code}</small>
                    </TableHead>
                    {values.map((value, i) => (
                      <TableCell
                        className="text-center"
                        key={items[i].summary.id}
                      >
                        {value === "已配置" ? (
                          <Badge variant="secondary">
                            <Check />
                            已配置
                          </Badge>
                        ) : value ? (
                          <span className="tabular-nums">{value}</span>
                        ) : (
                          <Badge variant="ghost" aria-label="未配置">
                            <Minus />
                          </Badge>
                        )}
                      </TableCell>
                    ))}
                  </TableRow>
                ),
              )}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
