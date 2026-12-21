import { TableRow, TableCell } from "@/components/ui/table";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Ellipsis,
  ChartNoAxesCombined,
  Info,
  History,
  SlidersHorizontal,
  RefreshCw,
  Plus,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MonthlyTrades, SkippedTrades } from "./ResearchTrades";
import { EXPERIMENT_VERSION, versionDescription } from "./experimentMetrics";
import { Card, CardContent } from "@/components/ui/card";

import { cn } from "cn";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Spinner } from "@/components/ui/spinner";
import { EquityReview } from "./EquityReview";
import { SnapshotInfo } from "./SnapshotInfo";
import { StockHistory, StockPicker } from "./StockHistory";
import { TradeReview } from "./TradeReview";
import { allocationsFor } from "./allocation";
import { AllocationPanel } from "./BalanceFields";
import { BalanceReport } from "./BalanceReport";
import { ResearchConfig, SelectMembers, YearOptions } from "./ResearchConfig";
import { PanelHead, Sheet } from "./Sheets";
import {
  money,
  pnl,
  sameDraft,
  toDraft,
  type Experiment,
  type ResearchDraft,
  type Report,
  type Member,
} from "./types";
import { compareTrades, type TradeSort } from "./tradeSort";
import { MemberPerformance, useMemberPerformance } from "./MemberPerformance";

export function Research({
  draft,
  configure,
  switchStrategy,
  experiment,
  running,
  run,
  newDraft,
  history,
  record,
  create,
  compareAction,
  universe,
  expanded,
  edit,
}: {
  draft: ResearchDraft;
  configure: (draft: ResearchDraft) => void;
  experiment: Experiment | null;
  switchStrategy: () => void;
  running: boolean;
  run: (years?: number, reuse?: boolean) => void;
  record: boolean;
  newDraft: () => void;
  history: () => void;
  create: () => void;
  compareAction: ReactNode;
  universe: Member[];
  expanded: boolean;
  edit: (expanded: boolean) => void;
}) {
  const select = (
    <SelectMembers
      universe={universe}
      members={draft.members}
      disabled={running}
      change={(members) =>
        configure(
          "allocations" in draft
            ? {
                ...draft,
                members,
                allocations: allocationsFor(members, draft.allocations),
              }
            : { ...draft, members },
        )
      }
    />
  );
  return (
    <div className="@container/lab flex min-w-0 flex-col gap-4">
      {expanded && (
        <div className="flex flex-wrap justify-end items-center gap-2">
          {experiment && (
            <Button
              size="sm"
              className="mr-auto"
              variant="outline"
              onClick={() => edit(false)}
              disabled={running}
            >
              <SlidersHorizontal data-icon="inline-start" />
              查看上次结果
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={history}>
            <History data-icon="inline-start" />
            {record ? "返回实验记录" : "载入实验"}
          </Button>
          <Button variant="outline" size="sm" onClick={newDraft}>
            <Plus data-icon="inline-start" />
            新建
          </Button>
        </div>
      )}
      <div
        className={cn(
          "grid min-w-0 grid-cols-1 items-start gap-4",
          expanded &&
            "@min-[740px]/lab:grid-cols-[16rem_minmax(0,1fr)] @min-[880px]/lab:grid-cols-[17.5rem_minmax(0,1fr)]",
        )}
      >
        {expanded && (
          <ResearchConfig
            draft={draft}
            configure={configure}
            switchStrategy={switchStrategy}
            run={() => run()}
            running={running}
          />
        )}
        {!expanded && experiment ? (
          <Results
            key={experiment.id + "/" + experiment.report.portfolio.years + "/" + experiment.report.checked}
            experiment={experiment}
            edit={() => edit(true)}
            record={record}
            history={history}
            newDraft={newDraft}
            compareAction={compareAction}
            run={run}
            draft={draft}
            configure={configure}
            create={create}
            running={running}
          />
        ) : running ? (
          <Skeleton
            role="status"
            className="flex min-h-96 items-center justify-center gap-2"
          >
            <Spinner /> 正在回测…
          </Skeleton>
        ) : "allocations" in draft && draft.members.length ? (
          <AllocationPanel
            draft={draft}
            configure={configure}
            action={select}
          />
        ) : !("allocations" in draft) && draft.members.length ? (
          <Card className="min-w-0 gap-4">
            <PanelHead title="组合成分">
              <div className="flex items-center gap-2">
                <Badge variant="secondary">
                  共用资金 {money(draft.capital)} 元
                </Badge>
                {select}
              </div>
            </PanelHead>
            <CardContent>
              <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-96">
                <Sheet label="回测组合成分" columns={["名称", "代码", "操作"]}>
                  {draft.members.map(({ code, name }) => (
                    <TableRow key={code}>
                      <TableCell className="max-w-56 truncate" title={name}>
                        {name}
                      </TableCell>
                      <TableCell className="tabular-nums">{code}</TableCell>
                      <TableCell>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={"移除 " + name + " " + code}
                          onClick={() =>
                            configure({
                              ...draft,
                              members: draft.members.filter(
                                (m) => m.code !== code,
                              ),
                            })
                          }
                        >
                          移除
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </Sheet>
              </ScrollArea>
            </CardContent>
          </Card>
        ) : (
          <Card className="min-h-96 self-stretch">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ChartNoAxesCombined />
                </EmptyMedia>
                <EmptyTitle>
                  {"allocations" in draft
                    ? "选择至少 2 只标的"
                    : "选择回测标的"}
                </EmptyTitle>
              </EmptyHeader>
              {select}
            </Empty>
          </Card>
        )}
      </div>
    </div>
  );
}

function Results({
  edit,
  record,
  history,
  newDraft,
  experiment,
  run,
  compareAction,
  draft,
  configure,
  create,
  running,
}: {
  edit: () => void;
  record: boolean;
  history: () => void;
  newDraft: () => void;
  experiment: Experiment;
  run: (years: number, reuse?: boolean) => void;
  compareAction: ReactNode;
  draft: ResearchDraft;
  configure: (draft: ResearchDraft) => void;
  create: () => void;
  running: boolean;
}) {
  const { report: r } = experiment;
  const saved = r.portfolio;
  const archivedRules = "balance" in r ? r.balance.archived_rules : undefined;
  const outdated = !sameDraft(draft, saved);
  const missing = saved.members.filter((m) => !r.bars[m.code]?.length);
  const range = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-xs tabular-nums text-muted-foreground">
        {r.equity[0]?.date} 至 {r.asof}
      </span>
      <YearOptions years={saved.years} change={run} disabled={outdated || running} />
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={outdated || running}
        aria-label={archivedRules ? "按现行规则回测" : "刷新回测"}
        title={archivedRules ? "按现行规则回测，保留原报告" : "重新计算当前区间"}
        onClick={() => run(saved.years || 10, !!archivedRules)}
      >
        {running ? <Spinner /> : <RefreshCw />}
      </Button>
    </div>
  );
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In a narrow window the configuration sits above the new result.
    const panel = result.current;
    if (panel && panel.getBoundingClientRect().top > window.innerHeight / 2)
      panel.scrollIntoView({ block: "start" });
  }, []);
  return (
    <div
      ref={result}
      className="@container flex min-w-0 scroll-mt-20 flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-xl font-semibold" title={experiment.name}>
            {experiment.name}
          </h3>
          <span className="flex shrink-0 items-center text-sm text-muted-foreground">
            #{experiment.id}
            <SnapshotInfo current={draft} experiment={experiment} />
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={running} onClick={edit}>
            <SlidersHorizontal data-icon="inline-start" />
            {record ? "恢复草稿" : "调整参数"}
          </Button>
          {compareAction}
          <Button size="sm" disabled={outdated || running} onClick={create}>
            <Plus data-icon="inline-start" />
            创建组合
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="更多实验操作">
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={history}>
                <History />{record ? "返回实验记录" : "载入实验"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={newDraft}><Plus />新建回测</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {archivedRules ? (
        <Alert variant="warning">
          <Info />
          <AlertDescription>
            历史规则为「{archivedRules}」。重新回测或创建组合时，偏离值按目标仓位的百分比计算，原报告保留。
          </AlertDescription>
        </Alert>
      ) : experiment.version < EXPERIMENT_VERSION && (
        <Alert variant="warning">
          <Info />
          <AlertDescription>
            {!saved.years
              ? "这是旧版历史报告。点击「刷新」按未复权重算近 10 年，原报告会保留。"
              : "这是旧版快照。点击「刷新」按未复权重算当前区间，原报告会保留。"}
          </AlertDescription>
        </Alert>
      )}
      {missing.length > 0 && (
        <Alert variant="warning">
          <Info />
          <AlertDescription className="wrap-anywhere">
            {missing.map((m) => m.name + "（" + m.code + "）").join("、")}{" "}
            缺少行情，未计入回测。实际参与{" "}
            {saved.members.length - missing.length} / {saved.members.length}{" "}
            只。
          </AlertDescription>
        </Alert>
      )}
      {(outdated || running) && (
        <Alert variant={running ? "default" : "warning"}>
          {running ? <Spinner /> : <Info />}
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {running
              ? "正在回测，暂显示上次结果。"
              : "配置已修改，当前仍显示上次结果。"}
            {!running && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => configure(toDraft(saved))}
              >
                恢复原配置
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {"balance" in r ? (
        <BalanceReport report={r} range={range} />
      ) : (
        <ReversalReport
          r={r}
          range={range}
          seriesName="组合"
          version={experiment.version}
        />
      )}
    </div>
  );
}

export const ReversalReport = memo(function ReversalReport({
  r,
  seriesName,
  version,
  standalone = false,
  range,
}: {
  r: Report;
  seriesName: string;
  version: number;
  standalone?: boolean;
  range?: ReactNode;
}) {
  const saved = r.portfolio;
  const [month, setMonth] = useState("");
  const [code, setCode] = useState(r.trades[0]?.code ?? saved.members[0].code);
  const [selectedBuyDate, setBuyDate] = useState<string | null>(null);
  const [tradeSort, setTradeSort] = useState<TradeSort>({
    column: "买入日期",
    ascending: false,
  });
  const performance = useMemberPerformance(r);
  const [view, setView] = useState("overview");
  const tradesTab = useRef<HTMLButtonElement>(null);
  const [historyCode, openHistory] = useState("");
  const trades = useMemo(
    () =>
      r.trades
        .filter((t) => t.code === code)
        .sort((a, b) => compareTrades(a, b, tradeSort)),
    [r, code, tradeSort],
  );
  const current = trades.length
    ? Math.max(
        0,
        trades.findIndex((t) => t.bought === selectedBuyDate),
      )
    : -1;
  const chosen = trades[current],
    last = r.equity.at(-1);
  const select = (v: string) => {
    setCode(v);
    setBuyDate(null);
  };
  const review = (symbol: string, bought: string | null = null) => {
    setCode(symbol);
    setBuyDate(bought);
    setView("trades");
    requestAnimationFrame(() => {
      tradesTab.current?.focus({ preventScroll: true });
      tradesTab.current?.scrollIntoView({ block: "nearest" });
    });
  };

  return (
    <>
      {historyCode ? (
        <StockHistory
          report={r}
          code={historyCode}
          select={
            standalone
              ? undefined
              : (next) => {
                  openHistory(next);
                  select(next);
                }
          }
          back={() => {
            openHistory("");
            requestAnimationFrame(() =>
              document.getElementById("openStockHistory")?.focus(),
            );
          }}
        />
      ) : (
        <Tabs value={view} onValueChange={setView} className="min-w-0 gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList variant="line" className="gap-2 px-0" aria-label="回测视图">
              <TabsTrigger value="overview">
                {standalone ? "独立表现" : "组合表现"}
              </TabsTrigger>
              {!standalone && (
                <TabsTrigger value="performance">成分贡献</TabsTrigger>
              )}
              <TabsTrigger
                ref={tradesTab}
                className="scroll-mt-20"
                value="trades"
              >
                成交复盘
              </TabsTrigger>
              <TabsTrigger value="details">成交明细</TabsTrigger>
            </TabsList>
            {range ?? <small>{r.equity[0]?.date} 至 {r.asof}</small>}
          </div>
          {!standalone && view === "trades" && (
            <StockPicker
              label="复盘标的"
              code={code}
              members={performance.list}
              select={select}
            />
          )}
          <TabsContent value="overview" className="flex min-w-0 flex-col gap-4">
            <Card className="min-w-0">
              {last ? (
                <EquityReview
                  r={r}
                  seriesName={seriesName}
                  onTrade={(t) => review(t.code, t.bought)}
                />
              ) : (
                <Empty>
                  <EmptyHeader>
                    <EmptyDescription>暂无权益数据</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              )}
            </Card>
            <ReportStats report={r} version={version} />
          </TabsContent>
          <TabsContent value="performance" className="min-w-0">
            <MemberPerformance {...performance} review={review} />
          </TabsContent>
          <TabsContent value="trades" className="min-w-0">
            <Card id="stockPane">
              <TradeReview
                key={r.checked + "/" + code}
                r={r}
                code={code}
                openHistory={() => openHistory(code)}
                trades={trades}
                index={current}
                choose={(i) => setBuyDate(trades[i].bought)}
                sort={tradeSort}
                sortBy={(column) => {
                  setBuyDate(chosen?.bought ?? null);
                  setTradeSort((old) => ({
                    column,
                    ascending: old.column === column && !old.ascending,
                  }));
                }}
              />
            </Card>
          </TabsContent>
          <TabsContent value="details" className="min-w-0">
            <MonthlyTrades
              report={r}
              month={month}
              changeMonth={setMonth}
              review={review}
            />
          </TabsContent>
        </Tabs>
      )}
    </>
  );
});

function ReportStats({ report, version }: { report: Report; version: number }) {
  const closed = report.trades.filter((trade) => trade.sold);
  const wins = closed.filter((trade) => pnl(trade) > 0).length;
  const last = report.equity.at(-1);
  return (
    <Accordion type="multiple">
      <AccordionItem value="stats">
        <AccordionTrigger>回测统计与口径</AccordionTrigger>
        <AccordionContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {last ? (
              <>
                <Badge variant="secondary">已平仓 {closed.length} 笔</Badge>
                <Badge variant="secondary">
                  胜率{" "}
                  {closed.length
                    ? money((100 * wins) / closed.length) + "%"
                    : "—"}
                </Badge>
                <Badge variant="secondary">
                  期末持仓 {last.held.length} 只
                </Badge>
              </>
            ) : (
              <small>暂无统计数据</small>
            )}
          </div>
          <p>{versionDescription(version)}</p>
          <p>
            累计收益率以初始资金为基准。年化按首末估值日的日历天数折算，单日不计算。
          </p>
          <p>
            成交按买入月归类，盈亏含已平仓收益和期末持仓浮盈亏。
            {report.portfolio.members.length > 1 &&
              "成分贡献按组合共用资金的实际成交计算。"}
          </p>
          {report.basis && (
            <p>
              预热起点 {report.basis.warmup_start} · 计划起点{" "}
              {report.basis.start} · 估值日 {report.asof}
            </p>
          )}
        </AccordionContent>
      </AccordionItem>
      {!!report.notes.length && (
        <AccordionItem value="notes">
          <AccordionTrigger>
            行情说明 · {report.notes.length} 项
          </AccordionTrigger>
          <AccordionContent>
            <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-56">
              <ul className="flex flex-col gap-2 wrap-anywhere">
                {report.notes.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            </ScrollArea>
          </AccordionContent>
        </AccordionItem>
      )}
      {!!report.skipped.length && (
        <AccordionItem value="skipped">
          <AccordionTrigger>
            跳过记录 · {report.skipped.length} 次
          </AccordionTrigger>
          <AccordionContent>
            <SkippedTrades report={report} />
          </AccordionContent>
        </AccordionItem>
      )}
    </Accordion>
  );
}
