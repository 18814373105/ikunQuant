import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardContent,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { TableCell, TableRow } from "@/components/ui/table";
import { allocationTotals } from "./allocation";
import { Sheet, signed } from "./Sheets";
import { money, type BalanceReportData } from "./types";

export function BalanceWeights({ report }: { report: BalanceReportData }) {
  const { portfolio, equity, balance } = report;
  const [selection, setSelection] = useState("all");
  const [index, setIndex] = useState(equity.length - 1);
  const { series, config, data } = useMemo(() => {
    const members = portfolio.members.map(({ code, name }, i) => ({
      code,
      name,
      color: "var(--chart-" + (1 + (i % 5)) + ")",
      ...portfolio.allocations[code],
    }));
    const series = [
      ...members,
      {
        code: "cash",
        name: "现金",
        color: "var(--muted-foreground)",
        target: allocationTotals(portfolio.allocations).cash,
        threshold: null,
      },
    ];
    const config: ChartConfig = {};
    for (const s of series) config[s.code] = { label: s.name, color: s.color };
    const data = equity.map((p, i) => ({
      date: p.date,
      ...balance.weights[i],
      cash: (100 * p.cash) / p.value,
    }));
    return { series, config, data };
  }, [portfolio, equity, balance.weights]);
  const selected = series.find((s) => s.code === selection);
  const point = data[index];
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>收盘权重</CardTitle>
          <Select value={selection} onValueChange={setSelection}>
            <SelectTrigger aria-label="查看权重">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部标的与现金</SelectItem>
                {series.map((s) => (
                  <SelectItem key={s.code} value={s.code}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        {selected && (
          <CardDescription>
            目标 {money(selected.target)}%
            {selected.threshold === 0
              ? " · 仅建仓"
              : selected.threshold !== null &&
                " · 允许偏离 ±" + money(selected.threshold) + " 个百分点"}
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <ChartContainer className="h-60 w-full aspect-auto" config={config}>
          <AreaChart
            data={data}
            margin={{ left: 12, right: 8, top: 8 }}
            onClick={({ activeIndex }) => {
              if (activeIndex != null && data[Number(activeIndex)])
                setIndex(Number(activeIndex));
            }}
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickFormatter={(date: string) =>
                portfolio.years > 1 ? date.slice(0, 7) : date.slice(5)
              }
            />
            <YAxis
              domain={selected ? ["auto", "auto"] : [0, 100]}
              orientation="right"
              tickLine={false}
              axisLine={false}
              width={56}
              tickFormatter={(v: number) => v + "%"}
            />
            {selected &&
              selected.threshold !== null &&
              selected.threshold > 0 && (
                <ReferenceArea
                  y1={Math.max(0, selected.target - selected.threshold)}
                  y2={Math.min(100, selected.target + selected.threshold)}
                  fill={selected.color}
                  fillOpacity={0.1}
                  ifOverflow="extendDomain"
                />
              )}
            <ChartTooltip
              isAnimationActive={false}
              content={
                <ChartTooltipContent
                  className="max-h-80 overflow-y-auto"
                  formatter={(v, name) => (
                    <div className="flex w-full items-center justify-between gap-4">
                      <span>{config[String(name)].label}</span>
                      <strong>{money(Number(v))}%</strong>
                    </div>
                  )}
                />
              }
            />
            {(selected ? [selected] : series).map((s) => (
              <Area
                key={s.code}
                dataKey={s.code}
                type="linear"
                stackId={selected ? undefined : "portfolio"}
                dot={data.length === 1}
                activeDot={false}
                isAnimationActive={false}
                stroke={"var(--color-" + s.code + ")"}
                fill={"var(--color-" + s.code + ")"}
                fillOpacity={selected ? 0 : 0.72}
                strokeWidth={selected ? 2 : 1}
              />
            ))}
            {selected && (
              <ReferenceLine
                y={selected.target}
                stroke="var(--foreground)"
                strokeDasharray="4 4"
                ifOverflow="extendDomain"
              />
            )}
            <ReferenceLine
              x={point.date}
              stroke="var(--foreground)"
              strokeOpacity={0.65}
            />
          </AreaChart>
        </ChartContainer>
        {data.length > 1 && (
          <Slider
            min={1}
            max={data.length}
            value={[index + 1]}
            onValueChange={([v]) => setIndex(v - 1)}
            aria-label="权重日期，左右键逐日移动"
            aria-valuetext={point.date}
          />
        )}
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-2">
            <time dateTime={point.date}>{point.date}</time>
            {index !== data.length - 1 && (
              <Button
                variant="link"
                size="xs"
                onClick={() => setIndex(data.length - 1)}
              >
                回到最新
              </Button>
            )}
          </div>
          <span className="text-muted-foreground">
            实际现金 {money(equity[index].cash)} 元 · {money(point.cash)}%
          </span>
        </div>
        <Sheet
          label="当日权重与目标偏离"
          columns={[
            "标的",
            "目标",
            "收盘权重",
            "偏离 / 百分点",
            "阈值 / 百分点",
          ]}
        >
          {series.map((s) => {
            const actual =
              s.code === "cash" ? point.cash : balance.weights[index][s.code];
            const deviation = actual - s.target;
            return (
              <TableRow
                key={s.code}
                data-state={s === selected ? "selected" : undefined}
              >
                <TableCell>
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="size-2 rounded-sm"
                      style={{ backgroundColor: s.color }}
                    />
                    {s.name}
                  </div>
                </TableCell>
                <TableCell>{money(s.target)}%</TableCell>
                <TableCell>{money(actual)}%</TableCell>
                <TableCell>
                  {signed(Math.abs(deviation) < 0.005 ? 0 : deviation)}
                </TableCell>
                <TableCell>
                  {s.threshold === null
                    ? "—"
                    : s.threshold === 0
                      ? "仅建仓"
                      : "±" + money(s.threshold)}
                </TableCell>
              </TableRow>
            );
          })}
        </Sheet>
      </CardContent>
    </Card>
  );
}
