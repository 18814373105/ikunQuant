import { TableRow, TableCell } from "@/components/ui/table";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  PortfolioBadge,
  portfolioStatus,
  PortfolioSettings,
} from "./PortfolioSettings";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { monitorMetrics, commonCloses, inRange } from "./performance";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet as DetailSheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import {
  Card,
  CardHeader,
  CardTitle,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ArrowRight,
  Eye,
  Plus,
  Trash2,
  MoreHorizontal,
  Pencil,
  SlidersHorizontal,
  ScrollText,
  BriefcaseBusiness,
  ChartNoAxesCombined,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { invoke } from "./api";
import { Trace } from "./Trace";
import { Sheet, signed } from "./Sheets";
import { type SpotFeed } from "./spotQuotes";
import { PricePlot } from "./PricePlot";
import { RequestError } from "./RequestError";
import {
  filterNames,
  strategyOf,
  strategyLabels,
  type Monitor,
  type Portfolio,
  type Bar,
  color,
  money,
  px,
} from "./types";
type Quotes = Record<string, Bar[]>;
function useQuotes(p: Portfolio, target: string) {
  const [series, setSeries] = useState<Quotes>({}),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [loading, setLoading] = useState(true),
    [refresh, request] = useState(0);
  useEffect(() => {
    let active = true;
    setSeries({});
    setErrors({});
    setLoading(true);
    async function load(p: Portfolio) {
      const cached = await invoke<Quotes>("member_cache", { id: p.id });
      if (!active) return;
      setSeries(cached);
      const codes = p.members
        .map((m) => m.code)
        .filter((code) => cached[code]?.at(-1)?.date !== target || refresh > 0);
      async function worker() {
        while (active && codes.length) {
          const code = codes.shift()!;
          try {
            const bars = await invoke<Bar[]>("member_quote", { code });
            if (active) setSeries((old) => ({ ...old, [code]: bars }));
          } catch (e) {
            if (active) setErrors((old) => ({ ...old, [code]: String(e) }));
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(4, codes.length) }, worker),
      );
    }
    load(p)
      .catch((e) => {
        if (active) setErrors({ 行情: String(e) });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [p.id, p.revision, refresh, target]);
  return { series, errors, loading, reload: () => request((n) => n + 1) };
}
function Breadth({
  portfolio,
  spot,
  day,
}: {
  portfolio: Portfolio;
  spot: SpotFeed;
  day: string;
}) {
  const counts = [0, 0, 0];
  for (const { code } of portfolio.members) {
    const q = spot.quotes[code];
    if (!q?.previous || q.at.slice(0, 10) !== day) continue;
    counts[q.price > q.previous ? 0 : q.price === q.previous ? 1 : 2]++;
  }
  const covered = counts.reduce((a, b) => a + b, 0);
  if (!covered && !spot.status && !day)
    return <Skeleton className="ml-auto h-4 w-28" />;
  const description = covered
    ? day + " 已报价 " + covered + " / " + portfolio.members.length
    : spot.status || "暂无报价";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="tabular-nums" tabIndex={0} aria-label={description}>
          {covered ? counts.join(" / ") : "—"}
        </span>
      </TooltipTrigger>
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  );
}

type LibraryProps = {
  all: Portfolio[];
  monitors: Monitor[];
  spot: SpotFeed;
  inspect?: { id: number; code?: string };
  loaded: boolean;
  newPortfolio: () => void;
  remove: (portfolio: Portfolio) => void;
  edit: (item: Portfolio, strategy: boolean) => void;
  ledger: (item: Portfolio) => void;
  backtest: (portfolio: Portfolio) => void;
  track: (item: Portfolio, v: boolean) => void;
  busy: boolean;
};

export function Library({
  all,
  monitors,
  spot,
  inspect,
  loaded,
  newPortfolio,
  remove,
  edit,
  ledger,
  backtest,
  track,
  busy,
}: LibraryProps) {
  const [query, setQuery] = useState("");
  const [sort, sortBy] = useState(0);
  const [status, setStatus] = useState("all");
  const keyword = query.trim().toLowerCase();
  const filtered = all.filter((item) => {
    if (status !== "all" && portfolioStatus(item) !== status) return false;
    return (
      item.name.toLowerCase().includes(keyword) ||
      item.members.some(
        (member) =>
          member.code.includes(keyword) ||
          member.name.toLowerCase().includes(keyword),
      )
    );
  });
  const stats = new Map(
    monitors.map((m) => [m.portfolio.id, monitorMetrics(m)]),
  );
  function column(label: string, i: number) {
    return {
      label,
      direction:
        Math.abs(sort) !== i
          ? undefined
          : sort > 0
            ? ("descending" as const)
            : ("ascending" as const),
      sort: () => sortBy(sort === i ? -i : sort === -i ? 0 : i),
    };
  }
  if (sort) {
    const key = (["value", "daily", "gain"] as const)[Math.abs(sort) - 1];
    filtered.sort((a, b) => {
      const x = stats.get(a.id)?.[key],
        y = stats.get(b.id)?.[key];
      return x == null
        ? Number(y != null)
        : y == null
          ? -1
          : Math.sign(sort) * (y - x);
    });
  }
  const quoteDay =
    Object.values(spot.quotes)
      .map((q) => q.at.slice(0, 10))
      .sort()
      .at(-1) ?? "";
  return (
    <>
      <Card className="min-w-0 py-4">
        <CardHeader className="flex flex-wrap items-center gap-3">
          <ToggleGroup
            size="sm"
            type="single"
            variant="outline"
            value={status}
            onValueChange={(v) => v && setStatus(v)}
            aria-label="运行状态"
          >
            {["all", "运行中", "未启动", "已停止"].map((v) => (
              <ToggleGroupItem key={v} value={v}>
                {v === "all" ? "全部" : v}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <InputGroup className="min-w-44 max-w-64 h-8 flex-1">
            <InputGroupInput
              aria-label="搜索组合、标的或代码"
              placeholder="组合、标的或代码"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
          {(query || status !== "all") && (
            <Button
              variant="ghost"
              onClick={() => {
                setQuery("");
                setStatus("all");
              }}
            >
              重置
              <X data-icon="inline-end" />
            </Button>
          )}
          <Button
            className="ml-auto"
            size="sm"
            id="newPortfolio"
            disabled={!loaded || busy}
            onClick={newPortfolio}
          >
            <Plus data-icon="inline-start" />
            新建组合
          </Button>
        </CardHeader>
        {spot.status && (
          <CardContent>
            <Alert>
              <TriangleAlert />
              <AlertDescription>{spot.status}</AlertDescription>
            </Alert>
          </CardContent>
        )}
        <CardContent className="px-0 [&_tr>:first-child]:pl-5 [&_tr>:last-child]:pr-5 @max-[1160px]/main:[&_tr>:nth-child(7)]:hidden @max-[1040px]/main:[&_tr>:nth-child(3)]:hidden @max-[920px]/main:[&_tr>:nth-child(8)]:hidden @max-[790px]/main:[&_tr>:nth-child(5)]:hidden">
          {filtered.length ? (
            <Sheet
              label="我的组合"
              columns={[
                "组合名称",
                "成分行情",
                "初始资金 / 元",
                column("总权益", 1),
                column("单日盈亏", 2),
                column("累计收益率", 3),
                "涨 / 平 / 跌",
                "近30日",
                "运行状态",
                "操作",
              ]}
            >
              {filtered.map((item) => {
                const metric = stats.get(item.id);
                const daily = metric?.daily,
                  gain = metric?.gain;
                return (
                  <TableRow key={item.id}>
                    <TableCell>
                      <Button
                        variant="link"
                        className="h-6 max-w-36 px-0 text-foreground"
                        onClick={() => ledger(item)}
                        title={item.name}
                      >
                        <span className="truncate">{item.name}</span>
                      </Button>
                      <div className="text-xs text-muted-foreground">
                        {strategyLabels[strategyOf(item)]}{" "}
                        {metric?.m.error
                          ? "· 待核对"
                          : metric?.m.asof && "· " + metric.m.asof}
                      </div>
                    </TableCell>
                    <TableCell>
                      <DetailSheet defaultOpen={inspect?.id === item.id}>
                        <SheetTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={item.name + "成分行情"}
                          >
                            {item.members.length} 只{" "}
                            <ArrowRight data-icon="inline-end" />
                          </Button>
                        </SheetTrigger>
                        <SheetContent className="w-[90vw] overflow-y-auto sm:max-w-[920px]">
                          <PortfolioDetail
                            p={item}
                            spot={spot}
                            busy={busy}
                            edit={edit}
                            ledger={ledger}
                            backtest={backtest}
                            initialCode={
                              inspect?.id === item.id ? inspect.code : undefined
                            }
                          />
                        </SheetContent>
                      </DetailSheet>
                    </TableCell>
                    <TableCell className="text-right">
                      {money(item.capital)}
                    </TableCell>
                    <TableCell className="font-medium">
                      {metric?.value != null ? money(metric.value) : "—"}
                    </TableCell>
                    <TableCell className={color(daily ?? 0)}>
                      {daily != null ? signed(daily) : "—"}
                    </TableCell>
                    <TableCell className={color(gain ?? 0)}>
                      {gain != null ? signed(gain) + "%" : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Breadth portfolio={item} spot={spot} day={quoteDay} />
                    </TableCell>
                    <TableCell>
                      {metric ? (
                        <Trace
                          values={inRange(commonCloses([metric.m]), 30).map(
                            (p) => p.equity,
                          )}
                        />
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <PortfolioBadge portfolio={item} />
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => track(item, !item.started)}
                        >
                          {item.started ? "停止" : "启动"}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={item.name + "更多操作"}
                            >
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuGroup>
                              <DropdownMenuItem onSelect={() => backtest(item)}>
                                <ChartNoAxesCombined />
                                复制到研究区
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => ledger(item)}>
                                <ScrollText />
                                组合详情
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={busy}
                                onSelect={() => edit(item, false)}
                              >
                                {item.started ? <Eye /> : <Pencil />}
                                {item.started ? "查看配置" : "编辑组合"}
                              </DropdownMenuItem>
                              {!item.started && (
                                <DropdownMenuItem
                                  disabled={busy}
                                  onSelect={() => edit(item, true)}
                                >
                                  <SlidersHorizontal />
                                  策略配置
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuGroup>
                            <DropdownMenuSeparator />
                            <DropdownMenuGroup>
                              <DropdownMenuItem
                                variant="destructive"
                                disabled={busy || !!item.started}
                                onSelect={() => remove(item)}
                              >
                                <Trash2 />
                                删除组合
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </Sheet>
          ) : loaded ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <BriefcaseBusiness />
                </EmptyMedia>
                <EmptyTitle>
                  {all.length ? "没有匹配的组合" : "暂无组合"}
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <div
              className="grid gap-3 p-4"
              role="status"
              aria-label="正在读取组合"
            >
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          )}
        </CardContent>
        {loaded && all.length > 0 && (
          <CardFooter
            className="text-xs text-muted-foreground"
            aria-live="polite"
          >
            共 {filtered.length} 个组合，
            {filtered.filter((item) => item.started).length} 个运行中
          </CardFooter>
        )}
      </Card>
    </>
  );
}

function PortfolioDetail({
  p,
  initialCode,
  spot,
  busy,
  edit,
  ledger,
  backtest,
}: Pick<LibraryProps, "spot" | "busy" | "edit" | "ledger" | "backtest"> & {
  p: Portfolio;
  initialCode?: string;
}) {
  const marketTime = new Date(spot.now + 8 * 3600000);
  if (marketTime.getUTCHours() < 15)
    marketTime.setUTCDate(marketTime.getUTCDate() - 1);
  while (marketTime.getUTCDay() === 0 || marketTime.getUTCDay() === 6)
    marketTime.setUTCDate(marketTime.getUTCDate() - 1);
  const { series, errors, loading, reload } = useQuotes(
    p,
    marketTime.toISOString().slice(0, 10),
  );
  const [query, setQuery] = useState(""),
    [order, setOrder] = useState("original"),
    [code, setCode] = useState(initialCode ?? ""),
    [period, setPeriod] = useState(60);
  const change = (k: string) => {
    const q = spot.quotes[k];
    return q?.previous ? (q.price / q.previous - 1) * 100 : null;
  };
  const rows = p.members.filter((m) =>
    (m.code + m.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  if (order !== "original")
    rows.sort((a, b) => {
      const x = change(a.code),
        y = change(b.code);
      if (x === null) return y === null ? 0 : 1;
      if (y === null) return -1;
      return (order === "low" ? 1 : -1) * (x - y);
    });
  const available = rows.length ? rows : p.members;
  const member = available.find((m) => m.code === code) ?? available[0];
  const asofs = [
    ...new Set(
      Object.values(series)
        .map((b) => b.at(-1)?.date)
        .filter(Boolean),
    ),
  ].sort();
  const quote = member && spot.quotes[member.code];
  const selectedChange = member ? change(member.code) : null;
  const memberBars = member ? (series[member.code] ?? []) : [];
  return (
    <>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-2 pr-6">
          <span className="wrap-anywhere">{p.name}</span>
          <PortfolioBadge portfolio={p} />
        </SheetTitle>
        <SheetDescription>
          {strategyLabels[strategyOf(p)]} · 初始资金 {money(p.capital)} 元
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-4 px-4 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <ButtonGroup aria-label="组合设置">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => edit(p, false)}
            >
              {p.started ? (
                <Eye data-icon="inline-start" />
              ) : (
                <Pencil data-icon="inline-start" />
              )}
              {p.started ? "查看配置" : "编辑组合"}
            </Button>
            {!p.started && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => edit(p, true)}
              >
                <SlidersHorizontal data-icon="inline-start" />
                策略配置
              </Button>
            )}
          </ButtonGroup>
          <Button size="sm" variant="outline" onClick={() => ledger(p)}>
            <ScrollText data-icon="inline-start" />
            组合详情
          </Button>
          <Button size="sm" className="ml-auto" onClick={() => backtest(p)}>
            复制到研究区 <ArrowRight data-icon="inline-end" />
          </Button>
        </div>
        {member && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {member.name}
                <Badge variant="outline">{member.code}</Badge>
                <span className="tabular-nums">
                  {quote ? px(quote.price) : "—"}
                </span>
                {selectedChange !== null && (
                  <Badge
                    variant={
                      selectedChange > 0
                        ? "buy"
                        : selectedChange < 0
                          ? "sell"
                          : "secondary"
                    }
                  >
                    {signed(selectedChange)}%
                  </Badge>
                )}
              </CardTitle>
              <CardDescription>
                {quote ? "报价 " + quote.at : spot.status || "等待报价"}
                {memberBars.length > 0 &&
                  " · 日线截至 " + memberBars.at(-1)?.date}
              </CardDescription>
              <CardAction>
                <ToggleGroup
                  type="single"
                  size="sm"
                  variant="outline"
                  aria-label="日 K 周期"
                  value={String(period)}
                  onValueChange={(v) => {
                    if (v) setPeriod(Number(v));
                  }}
                >
                  <ToggleGroupItem value="20">20 日</ToggleGroupItem>
                  <ToggleGroupItem value="60">60 日</ToggleGroupItem>
                </ToggleGroup>
              </CardAction>
            </CardHeader>
            <CardContent className="flex h-[clamp(230px,30vh,340px)] flex-col overflow-hidden">
              {loading && !memberBars.length ? (
                <Skeleton
                  className="h-full"
                  role="status"
                  aria-label="正在读取日线"
                />
              ) : (
                <PricePlot
                  volume
                  previousClose={memberBars.at(-period - 1)?.close}
                  name={member.name}
                  bars={memberBars.slice(-period)}
                />
              )}
            </CardContent>
          </Card>
        )}
        <Card>
          <CardHeader className="items-center">
            <CardTitle className="flex items-center gap-2">
              成分标的
              <Badge variant="secondary" aria-live="polite">
                {query ? rows.length + " / " : ""}
                {p.members.length} 只
              </Badge>
            </CardTitle>
            <CardAction>
              <InputGroup className="w-52">
                <InputGroupInput
                  aria-label="查找成分标的"
                  type="search"
                  placeholder="名称或代码"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <InputGroupAddon>
                  <Search />
                </InputGroupAddon>
              </InputGroup>
            </CardAction>
          </CardHeader>
          {spot.status && (
            <CardContent>
              <Alert>
                <TriangleAlert />
                <AlertDescription>{spot.status}</AlertDescription>
              </Alert>
            </CardContent>
          )}
          {!!Object.keys(errors).length && (
            <CardContent>
              <RequestError
                title={"日线更新失败 · " + Object.keys(errors).length + " 项"}
                error={Object.entries(errors)
                  .map(([key, value]) => key + "　" + value)
                  .join("\n\n")}
                retry={loading ? undefined : reload}
              />
            </CardContent>
          )}
          <CardContent>
            <div
              id="memberTable"
              className="overflow-hidden rounded-md border [&>[data-slot=table-container]]:max-h-[38vh] [&>[data-slot=table-container]]:scroll-pt-10"
            >
              {rows.length ? (
                <Sheet
                  label="成分标的"
                  columns={[
                    "证券名称",
                    "代码",
                    "最新价 / 元",
                    {
                      label: "当日涨跌",
                      direction:
                        order === "original"
                          ? undefined
                          : order === "high"
                            ? "descending"
                            : "ascending",
                      sort: () => setOrder(order === "high" ? "low" : "high"),
                    },
                    "近 20 日走势",
                    "市场",
                  ]}
                >
                  {rows.map((m) => {
                    const q = spot.quotes[m.code];
                    const pct = change(m.code);
                    const active = member?.code === m.code;
                    return (
                      <TableRow
                        key={m.code}
                        data-state={active ? "selected" : undefined}
                      >
                        <TableCell>
                          <Button
                            variant="link"
                            className="px-0"
                            aria-pressed={active}
                            onClick={() => setCode(m.code)}
                          >
                            {m.name}
                          </Button>
                        </TableCell>
                        <TableCell className="text-right text-muted-foreground">
                          {m.code}
                        </TableCell>
                        <TableCell className="text-right">
                          {q ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span tabIndex={0}>{px(q.price)}</span>
                              </TooltipTrigger>
                              <TooltipContent>北京时间 {q.at}</TooltipContent>
                            </Tooltip>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className={"text-right " + color(pct ?? 0)}>
                          {pct === null ? "—" : signed(pct) + "%"}
                        </TableCell>
                        <TableCell className="text-right">
                          {loading && !series[m.code] ? (
                            <Skeleton className="ml-auto h-5 w-20" />
                          ) : (
                            <Trace
                              values={(series[m.code] ?? [])
                                .slice(-20)
                                .map((b) => b.close)}
                            />
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {/^[569]/.test(m.code) ? "沪市" : "深市"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </Sheet>
              ) : (
                <Empty>
                  <EmptyHeader>
                    <EmptyTitle>
                      {query ? "没有匹配的标的" : "暂无成分标的"}
                    </EmptyTitle>
                  </EmptyHeader>
                  {query && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setQuery("")}
                    >
                      清除搜索
                    </Button>
                  )}
                </Empty>
              )}
            </div>
          </CardContent>
          <CardFooter className="gap-2 text-sm text-muted-foreground">
            {loading && <Spinner aria-label="日线更新中" />}
            <span>
              等比前复权日线 ·{" "}
              {asofs.length
                ? asofs.join(" / ")
                : loading
                  ? "读取中…"
                  : "暂无日线"}
            </span>
          </CardFooter>
        </Card>
        <StrategyRules portfolio={p} />
      </div>
    </>
  );
}

function StrategyRules({ portfolio: p }: { portfolio: Portfolio }) {
  if ("allocations" in p)
    return (
      <Accordion type="single" collapsible>
        <AccordionItem value="rules">
          <AccordionTrigger>策略规则</AccordionTrigger>
          <AccordionContent>
            <PortfolioSettings portfolio={p} />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    );
  return (
    <Accordion type="single" collapsible>
      <AccordionItem value="rules">
        <AccordionTrigger>策略规则</AccordionTrigger>
        <AccordionContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">单只目标上限 {money(p.cap)} 元</Badge>
            <Badge variant="secondary">
              回吐保护 {p.giveback ? p.giveback + "%" : "关闭"}
            </Badge>
            <Badge variant="secondary">
              买入过滤{" "}
              {filterNames.filter((_, i) => p.filters[i]).join("、") || "关闭"}
            </Badge>
          </div>
          <ItemGroup>
            <Item role="listitem">
              <ItemContent>
                <ItemTitle>成交与止损</ItemTitle>
                <ItemDescription>
                  收盘确认信号，下一可交易日开盘模拟成交。止损线为买入价的 95%。
                </ItemDescription>
              </ItemContent>
            </Item>
            <ItemSeparator />
            <Item role="listitem">
              <ItemContent>
                <ItemTitle>买入条件</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  阴线收盘跌破前一根阴线最低价时形成下跌锚点。此后收盘跌破锚点最低价，改用当日
                  K 线作锚点。收盘突破锚点最高价后检查买入过滤条件。
                </ItemDescription>
              </ItemContent>
            </Item>
            <ItemSeparator />
            <Item role="listitem">
              <ItemContent>
                <ItemTitle>卖出锚点</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  买入信号后，阳线或仅有下影线的平盘线收盘突破信号日以来的最高价时，以当日最低价更新卖出锚点。
                  阳线上下影线之和达到实体的 2
                  倍时，保留原锚点，当日最高价仍参与后续比较。
                </ItemDescription>
              </ItemContent>
            </Item>
          </ItemGroup>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
