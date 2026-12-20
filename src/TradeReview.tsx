import { cn } from "cn";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";
import { CardContent, CardDescription, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { CandleControls } from "./CandleReadout";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TableRow, TableCell } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { returnPct, type TradeColumn, type TradeSort } from "./tradeSort";
import { useMemo, useLayoutEffect, useRef, useState } from "react";
import { average } from "./candleExtremes";
import { tradeEvidence } from "./tradeEvidence";
import { PricePlot, type Evidence } from "./PricePlot";
import {
  type Bar,
  type Report,
  type Trade,
  cname,
  color,
  pnl,
  px,
} from "./types";
import { Sheet, PanelHead, signed } from "./Sheets";

const zoomOutStep = 1.25;

function scaleRange(
  range: { start: number; count: number },
  total: number,
  scale: number,
  from: number,
  to: number,
) {
  const count = Math.min(total, Math.max(12, range.count * scale));
  const start = Math.max(
    0,
    Math.min(total - count, range.start + from * range.count - to * count),
  );
  return { start, count };
}

export function TradeReview({
  r,
  code,
  trades,
  index,
  choose,
  sort,
  sortBy,
  openHistory,
}: {
  r: Report;
  code: string;
  trades: Trade[];
  index: number;
  choose: (index: number) => void;
  openHistory: () => void;
  sort: TradeSort;
  sortBy: (column: TradeColumn) => void;
}) {
  const { portfolio } = r;
  const t = trades[index],
    bars = r.bars[code] ?? [],
    name = code ? cname(portfolio, code) : "个股行情";
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = panel.current,
      row = box?.querySelector("tr[data-state=selected]");
    if (!box || !row) return;
    const a = box.getBoundingClientRect(),
      b = row.getBoundingClientRect(),
      head = box.querySelector("thead")?.clientHeight ?? 0;
    if (b.bottom > a.bottom) box.scrollTop += b.bottom - a.bottom;
    else if (b.top < a.top + head) box.scrollTop -= a.top + head - b.top;
  }, [t, index]);
  const sortable = (label: TradeColumn) => ({
    label,
    direction:
      sort.column === label
        ? sort.ascending
          ? ("ascending" as const)
          : ("descending" as const)
        : undefined,
    sort: () => sortBy(label),
  });
  return (
    <>
      <PanelHead title={[name, code].filter(Boolean).join("　")}>
        <Button
          variant="outline"
          size="sm"
          id="openStockHistory"
          disabled={!code}
          onClick={openHistory}
        >
          完整 K 线 <ArrowUpRight data-icon="inline-end" />
        </Button>
      </PanelHead>
      {t && (
        <CardContent className="tradeStrip flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <CardDescription>
              {t.sold ? "已实现盈亏" : "期末浮盈亏"} / 元
            </CardDescription>
            <strong className={cn("text-lg tabular-nums", color(pnl(t)))}>
              {signed(pnl(t))}
            </strong>
          </div>
          <ButtonGroup className="tradeNav" aria-label="切换复盘交易">
            <Button
              variant="outline"
              disabled={index === 0}
              data-move="prev"
              onClick={() => choose(index - 1)}
            >
              <ChevronLeft data-icon="inline-start" />
              上一笔
            </Button>
            <ButtonGroupText>
              {index + 1} / {trades.length}
            </ButtonGroupText>
            <Button
              variant="outline"
              disabled={index === trades.length - 1}
              data-move="next"
              onClick={() => choose(index + 1)}
            >
              下一笔
              <ChevronRight data-icon="inline-end" />
            </Button>
          </ButtonGroup>
        </CardContent>
      )}
      <Separator />
      <TradeCanvas
        key={t?.bought}
        name={name}
        bars={bars}
        t={t}
        giveback={portfolio.giveback}
      />
      <Separator />
      <PanelHead title="回测成交">
        <Badge variant="secondary">{trades.length} 笔</Badge>
      </PanelHead>
      <CardContent>
        <div
          className="fillsSheet max-h-96 overflow-auto [&>[data-slot=table-container]]:overflow-visible @max-2xl:[&_tr>:nth-child(2)]:hidden @max-2xl:[&_tr>:nth-child(4)]:hidden"
          ref={panel}
        >
          {trades.length ? (
            <Sheet
              label="回测成交"
              columns={[
                sortable("买入日期"),
                "买入价",
                sortable("卖出日期"),
                "卖出价",
                "数量",
                sortable("盈亏 / 元"),
                sortable("收益率"),
              ]}
            >
              {trades.map((x, i) => {
                const profit = pnl(x);
                return (
                  <TableRow
                    key={x.bought}
                    data-state={i === index ? "selected" : undefined}
                  >
                    <TableCell>
                      <Button
                        variant="link"
                        size="sm"
                        aria-current={i === index ? "true" : undefined}
                        aria-label={`复盘 ${x.bought} 买入的交易`}
                        onClick={() => choose(i)}
                      >
                        {x.bought}
                      </Button>
                      <div className="text-muted-foreground @2xl:hidden">
                        买入价 {px(x.price)}
                      </div>
                    </TableCell>
                    <TableCell>{px(x.price)}</TableCell>
                    <TableCell>
                      {x.sold ?? (
                        <Badge
                          variant={x.exit_signal ? "warning" : "secondary"}
                        >
                          {x.exit_signal ? "待开盘卖出" : "持仓中"}
                        </Badge>
                      )}
                      {x.sold && (
                        <div className="text-muted-foreground @2xl:hidden">
                          卖出价 {px(x.exit)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{x.sold ? px(x.exit) : "—"}</TableCell>
                    <TableCell>{x.qty}</TableCell>
                    <TableCell className={color(profit)}>
                      {signed(profit)}
                    </TableCell>
                    <TableCell className={color(profit)}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span>{signed(returnPct(x))}%</span>
                        </TooltipTrigger>
                        <TooltipContent>
                          {x.sold ? "已实现收益率" : "期末浮动收益率"}
                        </TooltipContent>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </Sheet>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyDescription>该标的暂无成交记录</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </CardContent>
    </>
  );
}

function TradeCanvas({
  name,
  bars,
  t,
  giveback,
}: {
  name: string;
  bars: Bar[];
  t?: Trade;
  giveback: number;
}) {
  const last = bars.length - 1;
  const { steps, levels } = t
    ? tradeEvidence(t, giveback)
    : { steps: [], levels: [] };
  const fullEnd = t?.sold
    ? Math.min(last, bars.findIndex((b) => b.date >= t.sold!) + 3)
    : last;
  const anchor = t
    ? Math.max(
        0,
        bars.findIndex((b) => b.date >= t.anchor.date),
      )
    : 0;
  const whole = () => {
    const count = Math.min(
      bars.length,
      t ? Math.max(18, fullEnd - anchor + 5) : 45,
    );
    return { start: Math.max(0, fullEnd - count + 1), count };
  };
  const [range, setRange] = useState(() =>
      scaleRange(whole(), bars.length, zoomOutStep ** 4, 0.5, 0.5),
    ),
    [stage, setStage] = useState<string | null>(null);
  const step = steps.find((s) => s.id === stage) ?? steps.at(-1);
  const count = Math.round(range.count);
  const start = Math.min(bars.length - count, Math.round(range.start));
  const ma20 = useMemo(() => average(bars, 20), [bars]);
  const changeView = (scale: number, from: number, to: number) =>
    setRange((old) => scaleRange(old, bars.length, scale, from, to));
  const pan = (offset: number) => changeView(1, offset / range.count, 0);
  const focusStage = (n: Evidence) => {
    setStage(n.id);
    const i = bars.findIndex((b) => b.date === n.date);
    if (i >= 0 && (i < start || i >= start + count))
      setRange((old) => ({
        ...old,
        start: Math.max(
          0,
          Math.min(bars.length - old.count, i - old.count / 2),
        ),
      }));
  };
  const reset = () => {
    setRange(whole());
    setStage(null);
  };
  return (
    <CardContent className="tradeCanvas @container flex flex-col gap-4">
      <div
        className="chartHead flex flex-wrap items-center justify-between gap-2"
        role="group"
        aria-label="日 K 线视图"
      >
        <CardTitle>日 K 线</CardTitle>
        <CandleControls
          pan={pan}
          disabled={!bars.length}
          zoomIn={() => changeView(0.8, 0.5, 0.5)}
          zoomOut={() => changeView(zoomOutStep, 0.5, 0.5)}
        >
          <Button
            variant="outline"
            size="sm"
            disabled={start + count >= bars.length}
            onClick={() => {
              setStage(null);
              setRange({ start: bars.length - count, count });
            }}
          >
            最新
          </Button>
          {t && (
            <Button variant="outline" size="sm" onClick={reset}>
              整笔
            </Button>
          )}
        </CandleControls>
      </div>
      <PricePlot
        key={start + "-" + count}
        previousClose={bars[start - 1]?.close}
        bars={bars.slice(start, start + count)}
        ma20={ma20.slice(start, start + count)}
        name={name}
        labels={steps}
        levels={levels}
        marked={stage ? step?.date : undefined}
      />
      {step && (
        <>
          <ToggleGroup
            className="stageTabs w-full"
            variant="outline"
            type="single"
            aria-label="核对成交节点"
            value={step.id}
            onValueChange={(id) => {
              focusStage(steps.find((n) => n.id === id) ?? step);
            }}
          >
            {steps.map((n) => (
              <ToggleGroupItem key={n.id} value={n.id} className="flex-1">
                {n.title}
                <span className="hidden text-muted-foreground @2xl:inline">
                  {n.date.slice(5)}
                </span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <CardDescription aria-live="polite">{step.detail}</CardDescription>
        </>
      )}
    </CardContent>
  );
}
