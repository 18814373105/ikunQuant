import { useMemo, useState } from "react";
import { ChevronRight, Info, Search } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableCell, TableRow } from "@/components/ui/table";

import { Sheet, signed } from "./Sheets";
import { allocationTotals } from "./allocation";
import { type SpotFeed, SpotPrice } from "./spotQuotes";
import {
  type RoundReport,
  type StrategySignal,
  cname,
  color,
  eventLabel,
  eventSide,
  money,
  pnl,
  px,
  reason,
} from "./types";

export function RoundHoldings({
  report,
  spot,
  historical,
  openTrades,
}: {
  report: RoundReport;
  spot: SpotFeed;
  historical: boolean;
  openTrades: (code: string) => void;
}) {
  const { portfolio, balance, equity } = report;
  const point = equity.at(-1)!;
  const holdings = report.trades.filter((trade) => !trade.sold);
  const title = historical ? "期末持仓" : "当前持仓";
  if ("allocations" in portfolio && balance) {
    const plan = balance.plans.at(-1);
    const weights = balance.weights.at(-1)!;
    const orders = new Map(plan?.orders.map((order) => [order.code, order]));
    return (
      <>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <CardDescription>
            {plan
              ? point.date +
                " 收盘 · 实际现金 " +
                money((100 * point.cash) / point.value) +
                (portfolio.fixed_capital ? "% · 固定本金 · 初始现金 " : "% · 目标现金 ") +
                allocationTotals(portfolio.allocations).cash +
                "%"
              : historical
                ? "本轮未建仓"
                : "等待首个共同可交易日开盘"}
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0">
          <Sheet
            label={title}
            columns={[
              "标的 / 份额",
              "实际仓位",
              ...(portfolio.fixed_capital ? ["占初始本金"] : []),
              "目标仓位",
              "偏离 / 百分点",
              "状态",
            ]}
          >
            {portfolio.members.map(({ code, name }) => {
              const order = orders.get(code);
              const allocation = portfolio.allocations[code];
              const actual = weights[code];
              const ratio = portfolio.fixed_capital
                ? (actual * point.value) / portfolio.capital
                : actual;
              const delta = ratio - allocation.target;
              const triggered = order?.triggered && plan?.date === point.date;
              const pending = order?.status === "pending";
              const state = !plan
                ? historical
                  ? "未建仓"
                  : "待建仓"
                : pending && historical
                  ? "已取消"
                  : triggered
                    ? "触发调仓"
                    : pending
                      ? "待成交"
                      : order?.day === point.date && order.status === "skipped"
                        ? "已跳过"
                        : order?.day === point.date &&
                            order.status === "partial"
                          ? "部分成交"
                          : allocation.threshold === 0
                            ? "仅建仓"
                            : "未触发";
              return (
                <TableRow key={code}>
                  <TableCell>
                    <Button
                      variant="link"
                      size="sm"
                      className="px-0"
                      aria-label={"查看" + name + "交易记录"}
                      onClick={() => openTrades(code)}
                    >
                      {name}
                    </Button>
                    <div className="text-muted-foreground">
                      {code} ·{" "}
                      {(balance.shares?.[code] ?? order?.shares_after ?? 0).toLocaleString("zh-CN")} 份
                    </div>
                  </TableCell>
                  <TableCell>{money(actual)}%</TableCell>
                  {portfolio.fixed_capital && <TableCell>{money(ratio)}%</TableCell>}
                  <TableCell>{money(allocation.target)}%</TableCell>
                  <TableCell>
                    {signed(Math.abs(delta) < 0.005 ? 0 : delta)}
                    {allocation.threshold > 0 && (
                      <div className="text-muted-foreground">
                        阈值 ±{allocation.threshold}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        (pending && !historical) || (triggered && !historical)
                          ? "warning"
                          : "secondary"
                      }
                    >
                      {state}
                    </Badge>
                  </TableCell>
                </TableRow>
              );
            })}
          </Sheet>
        </CardContent>
      </>
    );
  }
  return (
    <>
      <CardHeader>
        <CardTitle>
          {title} · {holdings.length} 只
        </CardTitle>
        {!!holdings.length && (
          <CardDescription>{point.date} 收盘估值</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        {holdings.length ? (
          <Accordion type="multiple">
            {holdings.map((trade) => (
              <AccordionItem key={trade.code} value={trade.code}>
                <AccordionTrigger className="items-center gap-3">
                  <div className="flex flex-1 flex-wrap items-center justify-between gap-3 text-left tabular-nums">
                    <div>
                      {cname(portfolio, trade.code)}
                      <div className="text-muted-foreground">
                        {trade.code} · {(trade.adjustments?.at(-1)?.units ?? trade.qty).toLocaleString("zh-CN")} 股 /
                        份
                      </div>
                    </div>
                    <div>
                      买入价 {px(trade.price)}
                      <div className="text-muted-foreground">
                        估值 {px(trade.mark)}
                      </div>
                    </div>
                    <div>
                      浮动盈亏 / 元
                      <div className={color(pnl(trade))}>
                        {signed(pnl(trade))}
                      </div>
                    </div>
                  </div>
                </AccordionTrigger>
                <AccordionContent className="flex flex-col gap-3">
                  <div className="grid grid-cols-2 gap-3 @min-[820px]/main:grid-cols-4">
                    <div>
                      买入日期<div>{trade.bought}</div>
                    </div>
                    <div>
                      下跌锚点最高价
                      <div>
                        {trade.anchor.date} · {px(trade.anchor.high)}
                      </div>
                    </div>
                    <div>
                      卖出锚点最低价
                      <div>
                        {trade.exit_anchor.date} · {px(trade.exit_anchor.low)}
                      </div>
                    </div>
                    <div>
                      收盘止损线<div>{px(trade.price * 0.95)}</div>
                    </div>
                  </div>
                  {"giveback" in portfolio &&
                    portfolio.giveback > 0 &&
                    trade.highest_close > trade.price && (
                      <p>
                        最高收盘价 {px(trade.highest_close)} · 回吐保护线{" "}
                        {px(
                          trade.highest_close * (1 - portfolio.giveback / 100),
                        )}
                      </p>
                    )}
                  {trade.exit_signal && (
                    <p>
                      {reason(trade.reason)} ·{" "}
                      {historical ? "轮次已停止，卖单已取消" : "待开盘模拟卖出"}
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    {!historical && (
                      <div className="flex items-center gap-2">
                        最新报价 <SpotPrice feed={spot} code={trade.code} />
                      </div>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openTrades(trade.code)}
                    >
                      查看交易记录 <ChevronRight data-icon="inline-end" />
                    </Button>
                  </div>
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>
                {historical ? "期末空仓" : "当前空仓"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {!historical && spot.status && (
          <Alert>
            <Info />
            <AlertDescription>{spot.status}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </>
  );
}

export function RoundTrades({
  signals,
  code,
  select,
  open,
}: {
  signals: StrategySignal[];
  code: string;
  select: (code: string) => void;
  open: (signal: StrategySignal) => void;
}) {
  const [kind, filter] = useState("all");
  const [query, search] = useState("");
  const keyword = query.trim().toLowerCase();
  const fills = useMemo(
    () =>
      signals
        .flatMap((signal) =>
          signal.fills.map((entry) => ({
            signal,
            entry,
            name: signal.names[entry.code],
          })),
        )
        .sort(
          (a, b) =>
            b.entry.day.localeCompare(a.entry.day) ||
            (a.signal === b.signal && a.signal.plan
              ? Number(a.entry.kind === "模拟买入") -
                Number(b.entry.kind === "模拟买入")
              : 0),
        ),
    [signals],
  );
  const members = new Map(fills.map(({ entry, name }) => [entry.code, name]));
  const records = fills.filter(
    ({ entry, name }) =>
      (code === "all" || code === entry.code) &&
      (kind === "all" || entry.kind === kind) &&
      (!keyword ||
        [entry.day, entry.code, name, eventLabel(entry.kind), reason(entry.why)]
          .join(" ")
          .toLowerCase()
          .includes(keyword)),
  );
  const filtered = kind !== "all" || code !== "all" || query !== "";
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <CardTitle>模拟成交 · {records.length} 笔</CardTitle>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="min-w-44 flex-1">
            <InputGroupInput
              aria-label="搜索交易记录"
              type="search"
              placeholder="名称、代码、日期或原因"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
          <Select value={code} onValueChange={select}>
            <SelectTrigger aria-label="成交标的">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部标的</SelectItem>
                {code !== "all" && !members.has(code) && (
                  <SelectItem value={code}>{code}</SelectItem>
                )}
                {Array.from(members, ([symbol, name]) => (
                  <SelectItem key={symbol} value={symbol}>
                    {name} · {symbol}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Select value={kind} onValueChange={filter}>
            <SelectTrigger aria-label="成交方向">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部方向</SelectItem>
                <SelectItem value="模拟买入">买入</SelectItem>
                <SelectItem value="模拟卖出">卖出</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          {filtered && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                filter("all");
                select("all");
                search("");
              }}
            >
              重置
            </Button>
          )}
        </div>
        {records.length ? (
          <ScrollArea
            key={code + kind + keyword}
            className="**:data-[slot=scroll-area-viewport]:max-h-112 **:data-[slot=table-container]:overflow-visible"
          >
            <Sheet
              label="交易记录"
              columns={[
                "标的",
                "成交日期",
                "方向",
                "成交价 × 数量",
                "成交额 / 元",
                "策略信号",
              ]}
            >
              {records.map(({ signal, entry, name }) => (
                <TableRow key={signal.key + "/" + entry.code}>
                  <TableCell>
                    <div className="font-medium">{name}</div>
                    <small>{entry.code}</small>
                  </TableCell>
                  <TableCell>{entry.day}</TableCell>
                  <TableCell>
                    <Badge variant={eventSide(entry.kind) || "secondary"}>
                      {entry.kind === "模拟买入" ? "买入" : "卖出"}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {px(entry.price)} × {entry.qty.toLocaleString("zh-CN")}
                  </TableCell>
                  <TableCell>{money(entry.price * entry.qty)}</TableCell>
                  <TableCell>
                    <Button
                      variant="link"
                      className="px-0"
                      size="sm"
                      aria-label={
                        "查看" + entry.day + " " + entry.code + "对应信号"
                      }
                      onClick={() => open(signal)}
                    >
                      {signal.plan ? "查看计划" : "查看信号"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </Sheet>
          </ScrollArea>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>
                {filtered ? "没有匹配的成交" : "本轮暂无模拟成交"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}
