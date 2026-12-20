import { useState, useMemo } from "react";
import { ChartSpline, CalendarClock } from "lucide-react";
import { RequestError } from "./RequestError";
import { Button } from "@/components/ui/button";
import {
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyMedia,
} from "@/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EquityPlot, EquityReadout } from "./EquityPlot";
import { EquityReview } from "./EquityReview";
import { signed } from "./Sheets";
import { color, money, type Monitor } from "./types";

export function EquityTrend({
  source,
  retry,
  disconnected,
}: {
  source: Monitor;
  retry: React.ReactNode;
  disconnected?: boolean;
}) {
  const { error } = source;
  const [compare, setCompare] = useState(false);
  const [lockedDate, lock] = useState<string>();
  const [hover, setHover] = useState<number | null>(null);
  const [period, setPeriod] = useState("all");
  const { equity, portfolio } = source;
  const points = useMemo(
    () => (period === "all" ? equity : equity.slice(-Number(period))),
    [equity, period],
  );
  const last = equity.at(-1);
  const gain = last ? last.value - portfolio.capital : null;
  const locked = points.findIndex((p) => p.date === lockedDate);
  const index =
    hover !== null && points[hover]
      ? hover
      : locked < 0
        ? points.length - 1
        : locked;
  const point = points[index];
  if (compare && last)
    return (
      <EquityReview
        key={last.date}
        r={
          period === "all"
            ? source
            : {
                portfolio: { ...portfolio, capital: points[0].value },
                equity: points,
              }
        }
        title={
          period === "all" ? "指数对比" : "指数对比 · 近 " + period + " 日"
        }
        extraAction={
          <Button variant="outline" size="sm" onClick={() => setCompare(false)}>
            返回权益走势
          </Button>
        }
      />
    );
  return (
    <>
      <CardHeader className="monitorEquity items-center">
        <CardTitle className="truncate">{portfolio.name} · 权益走势</CardTitle>
        <CardDescription>
          {last
            ? points.length === 1
              ? last.date
              : points[0].date + " – " + last.date
            : "初始资金 ¥" + money(portfolio.capital)}
        </CardDescription>
        {points.length > 1 && (
          <CardAction className="flex items-center gap-2 self-center">
            {equity.length > 20 && (
              <ToggleGroup
                aria-label="显示区间"
                variant="outline"
                type="single"
                value={period}
                onValueChange={(v) => {
                  if (v) {
                    setPeriod(v);
                    lock(undefined);
                    setHover(null);
                  }
                }}
              >
                <ToggleGroupItem value="20">近 20 日</ToggleGroupItem>
                {equity.length > 60 && (
                  <ToggleGroupItem value="60">近 60 日</ToggleGroupItem>
                )}
                <ToggleGroupItem value="all">全部</ToggleGroupItem>
              </ToggleGroup>
            )}
            <Button
              variant="outline"
              onClick={() => {
                setHover(null);
                setCompare(true);
              }}
            >
              <ChartSpline data-icon="inline-start" />
              指数对比
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        {error && (
          <RequestError title="收盘检查未完成" error={error}>
            {retry}
          </RequestError>
        )}
        {last && gain !== null && (
          <dl className="monitorMetrics flex flex-wrap items-center gap-x-6 gap-y-1 text-sm tabular-nums [&_div]:flex [&_div]:items-center [&_div]:gap-2 [&_dt]:text-muted-foreground [&_dd]:font-medium">
            <div>
              <dt>期末权益</dt>
              <dd>¥{money(last.value)}</dd>
            </div>
            <div>
              <dt>本轮收益</dt>
              <dd className={color(gain)}>{signed(gain)} 元</dd>
            </div>
            <div>
              <dt>本轮收益率</dt>
              <dd className={color(gain)}>
                {signed((gain / portfolio.capital) * 100)}%
              </dd>
            </div>
          </dl>
        )}
        {points.length > 1 ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <EquityPlot
              points={points}
              capital={portfolio.capital}
              index={index}
              onHover={setHover}
              onLock={(i) => lock(points[i].date)}
            />
          </div>
        ) : last || !error ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarClock />
              </EmptyMedia>
              <EmptyTitle>
                {last
                  ? "满两个交易日后显示走势"
                  : disconnected
                    ? "共享服务未连接"
                    : "等待首次收盘"}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : null}
      </CardContent>
      {point && (
        <EquityReadout
          point={point}
          pinned={locked >= 0 && locked !== points.length - 1}
          reset={() => lock(undefined)}
        />
      )}
    </>
  );
}
