import { Fragment, memo, useCallback, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Info, Target } from "lucide-react";
import { reviewPlan } from "./allocation";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardDescription,
} from "@/components/ui/card";
import { Empty, EmptyHeader, EmptyDescription } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TableCell, TableRow } from "@/components/ui/table";
import { versionDescription } from "./experimentMetrics";
import { EquityReview } from "./EquityReview";
import { MemberPerformance, useMemberPerformance } from "./MemberPerformance";
import { Sheet, signed } from "./Sheets";
import {
  balanceModes,
  weightBasis,
  cname,
  color,
  money,
  px,
  type BalanceOrder,
  type BalancePlan,
  type BalanceReportData,
} from "./types";

type Props = { report: BalanceReportData };
type Execution = { order: BalanceOrder; planIndex: number };

const statuses = {
  filled: "已成交",
  partial: "部分成交",
  skipped: "已跳过",
  pending: "待成交",
  unchanged: "无需调整",
};

function Status({ status }: { status: BalanceOrder["status"] }) {
  return (
    <Badge
      variant={
        status === "filled"
          ? "success"
          : status === "unchanged"
            ? "secondary"
            : "warning"
      }
    >
      {statuses[status]}
    </Badge>
  );
}

function NoRecords({ text }: { text: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export const BalanceReport = memo(function BalanceReport({ report }: Props) {
  const performance = useMemberPerformance(report);
  const { plans } = report.balance;
  const [tab, setTab] = useState("overview");
  const [planIndex, setPlanIndex] = useState(plans.length - 1);
  const reviewTab = useRef<HTMLButtonElement>(null);
  const review = useCallback((index: number) => {
    setPlanIndex(index);
    setTab("plans");
    reviewTab.current?.focus();
  }, []);
  return (
    <Tabs
      value={tab}
      onValueChange={setTab}
      className="relative min-w-0 gap-4"
    >
      <div className="sticky -top-5 z-20 -my-2 flex bg-background py-2 max-[541px]:-top-2.5 xl:-top-6">
        <TabsList aria-label="动态平衡回测视图">
          <TabsTrigger value="overview">组合表现</TabsTrigger>
          <TabsTrigger value="performance">个股贡献</TabsTrigger>
          <TabsTrigger value="plans" ref={reviewTab} className="scroll-mt-20">
            调仓复盘
          </TabsTrigger>
          <TabsTrigger value="orders">成交明细</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent
        value="overview"
        forceMount
        inert={tab !== "overview"}
        className="balance-chart-panel flex min-w-0 flex-col gap-4"
      >
        <Overview report={report} review={review} />
      </TabsContent>
      <TabsContent value="performance" className="min-w-0">
        <MemberPerformance {...performance} />
      </TabsContent>
      <TabsContent value="plans" className="min-w-0">
        {plans.length ? (
          <PlanReview report={report} index={planIndex} change={setPlanIndex} />
        ) : (
          <NoRecords text="未生成建仓或调仓计划" />
        )}
      </TabsContent>
      <TabsContent value="orders" className="min-w-0">
        <OrderHistory report={report} review={review} />
      </TabsContent>
    </Tabs>
  );
});

const Overview = memo(function Overview({
  report,
  review,
}: Props & { review: (index: number) => void }) {
  const { plans, hold } = report.balance;
  const initial = plans.find((p) => p.kind === "initial");
  const rebalances = plans.filter((p) => p.kind === "rebalance");
  const initialFills = initial?.orders.filter((o) => o.qty > 0).length ?? 0;
  const fills = rebalances.reduce(
    (n, p) => n + p.orders.filter((o) => o.qty > 0).length,
    0,
  );
  const pending = plans.findIndex((p) => p.status === "pending");
  const finalHold = hold.at(-1);
  const { portfolio } = report;
  const sources = Object.entries(report.sources);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{weightBasis(portfolio.fixed_capital)}</Badge>
        <Badge variant="secondary">建仓成交 {initialFills} 笔</Badge>
        <Badge variant="secondary">调仓计划 {rebalances.length} 次</Badge>
        <Badge variant="secondary">调仓成交 {fills} 笔</Badge>
        {pending >= 0 && (
          <Button size="sm" variant="outline" onClick={() => review(pending)}>
            查看待成交计划 <ChevronRight data-icon="inline-end" />
          </Button>
        )}
      </div>
      <Card className="min-w-0">
        {report.equity.length ? (
          <EquityReview r={report} seriesName="动态平衡" />
        ) : (
          <NoRecords text="暂无权益数据" />
        )}
      </Card>
      {!initial && (
        <Alert variant="warning">
          <Info />
          <AlertDescription>区间内未完成首次建仓。</AlertDescription>
        </Alert>
      )}
      <Accordion type="multiple">
        <AccordionItem value="rules">
          <AccordionTrigger>
            交易规则与统计口径 · {weightBasis(portfolio.fixed_capital)} · {balanceModes[portfolio.mode]}
          </AccordionTrigger>
          <AccordionContent className="flex flex-col gap-2">
            <p>
              首个共同可交易日开盘按目标权重建仓。
              {portfolio.fixed_capital
                ? "偏离和调仓金额均按初始本金计算，超出目标的资金留作现金。"
                : "偏离和调仓金额均按含现金的收盘总权益计算。"}
            </p>
            {(report.basis?.version ?? 0) >= 3 ? (
              <p>{versionDescription(report.basis!.version)}</p>
            ) : report.balance.dividends && (
              <p>
                A 股按未复权价格成交和估值。除权除息日开盘前，按前一日持仓计入税前现金分红和送转股，零碎股向下取整。买入并持有采用相同口径。未模拟配股和到账延迟。
              </p>
            )}
            <p>
              有偏离阈值的标的参与调仓，同日合并为一份计划。仅建仓的标的保持份额不变。停牌时沿用最近有效价格估值，暂停生成计划。
              {portfolio.mode === "full"
                ? "计划权重恢复到目标值。"
                : "计划权重取当前权重和目标值的中点。"}
            </p>
            <p>
              下个可交易日开盘先卖后买，停牌顺延，未成交前不重复下单。卖款到账后可用，资金不足时按待买金额比例分配，按整手向下取整，余款留作现金。
            </p>
            {initial && finalHold && (
              <p>
                买入并持有沿用 {initial.date}{" "}
                建仓成交和剩余现金，此后不调仓。期末权益{" "}
                {money(finalHold.value)} 元，累计收益率{" "}
                {signed((finalHold.value / portfolio.capital - 1) * 100)}%。
              </p>
            )}
            <p>
              累计收益以初始资金为基准，年化按首末估值日的日历天数折算。指数从首日收盘价起算。{(report.basis?.version ?? 0) < 3 && "未计税费、滑点和涨跌停限制。"}
            </p>
          </AccordionContent>
        </AccordionItem>
        {(report.notes.length > 0 || sources.length > 0) && (
          <AccordionItem value="notes">
            <AccordionTrigger>
              行情说明与来源
              {report.notes.length > 0 && (
                <Badge variant="warning">{report.notes.length} 条提示</Badge>
              )}
            </AccordionTrigger>
            <AccordionContent>
              <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-56">
                <ul className="flex flex-col gap-2 wrap-anywhere">
                  {report.notes.map((note, i) => (
                    <li key={i}>{note}</li>
                  ))}
                  {sources.map(([code, source]) => (
                    <li key={code}>
                      {cname(portfolio, code)} · {source}
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            </AccordionContent>
          </AccordionItem>
        )}
      </Accordion>
    </>
  );
});

function executions(plan: BalancePlan, planIndex: number): Execution[] {
  return plan.orders
    .filter((o) => o.status !== "unchanged")
    .sort((a, b) => {
      if (a.day !== b.day) {
        if (!a.day) return 1;
        if (!b.day) return -1;
        return a.day.localeCompare(b.day);
      }
      return Math.sign(a.amount) - Math.sign(b.amount);
    })
    .map((order) => ({ order, planIndex }));
}

function PlanReview({
  report,
  index,
  change,
}: Props & { index: number; change: (index: number) => void }) {
  const { plans } = report.balance;
  const plan = plans[index];
  const initial = plan.kind === "initial";
  const active = executions(plan, index);
  const { portfolio } = report;
  const result = reviewPlan(report, plan);
  const triggers = plan.orders.filter((o) => o.triggered);
  return (
    <Card className="@container min-w-0 gap-4">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle>
              {initial ? "首次建仓" : "第 " + index + " 次调仓"}
            </CardTitle>
            <Status status={plan.status} />
          </div>
          <ButtonGroup aria-label="切换计划">
            <Button
              variant="outline"
              size="icon"
              disabled={index === 0}
              aria-label="较早一次"
              onClick={() => change(index - 1)}
            >
              <ChevronLeft />
            </Button>
            <Select
              value={String(index)}
              onValueChange={(v) => change(Number(v))}
            >
              <SelectTrigger aria-label="选择调仓计划">
                <SelectValue>{plan.date} · {initial ? "建仓日" : "触发日"}</SelectValue>
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {plans.map((entry, i) => {
                    const causes = entry.orders.filter((o) => o.triggered);
                    const first = causes[0];
                    return (
                      <SelectItem key={i} value={String(i)}>
                        {entry.date} · {entry.kind === "initial" ? "首次建仓" : "第 " + i + " 次调仓"}
                        {first && (
                          <span className="ml-2 text-muted-foreground">
                            {cname(portfolio, first.code)}
                            {causes.length > 1 ? " 等 " + causes.length + " 只触发"
                              : first.before > first.target ? " 触及上限" : " 触及下限"}
                          </span>
                        )}
                      </SelectItem>
                    );
                  }).reverse()}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              disabled={index === plans.length - 1}
              aria-label="较新一次"
              onClick={() => change(index + 1)}
            >
              <ChevronRight />
            </Button>
          </ButtonGroup>
        </div>
        <CardDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{initial ? "按目标仓位首次买入" : balanceModes[portfolio.mode]}</span>
          <span>{weightBasis(portfolio.fixed_capital)}</span>
          <span>{initial ? "初始资金" : "触发日权益"} ¥{money(plan.value)}</span>
          {plans.length === 1 && initial && <span>建仓后未触发调仓</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4 tabular-nums">
        {!initial && (
          <div className="flex items-start gap-3 rounded-lg bg-warning/5 px-4 py-3 text-sm">
            <Target className="mt-0.5 size-4 shrink-0 text-warning" />
            <div className="flex min-w-0 flex-col gap-1">
              {triggers.map((o) => {
                const high = o.before > o.target;
                const limit = high ? o.target + o.threshold : o.target - o.threshold;
                return (
                  <div key={o.code} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <strong>{cname(portfolio, o.code)}</strong>
                    <span>{portfolio.fixed_capital ? "占初始本金" : "收盘仓位"}</span>
                    <strong className="text-warning">{money(o.before)}%</strong>
                    <span>触及{high ? "上限" : "下限"} {money(limit)}%</span>
                    <span className="text-muted-foreground">
                      目标 {money(o.target)}% · 实际偏离 {signed(o.before - o.target)} 个百分点
                    </span>
                  </div>
                );
              })}
              {!triggers.length && <span>这份快照未记录触发标的</span>}
              <small>
                {portfolio.mode === "full" ? "所有参与调仓的标的向目标仓位调整" : "所有参与调仓的标的修正一半偏差"}，先卖后买。
              </small>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4 @3xl:grid-cols-[1fr_1fr_0.85fr_1.6fr] [&_b]:block [&_b]:text-lg [&_b]:font-semibold">
          <div>
            <small>买入成交 · {result.buys} 笔</small>
            <b className={result.buys ? "text-positive" : undefined}>¥{money(result.bought)}</b>
          </div>
          <div>
            <small>卖出成交 · {result.sells} 笔</small>
            <b className={result.sells ? "text-negative" : undefined}>¥{money(result.sold)}</b>
          </div>
          <div>
            <small>交易成本</small>
            <b>¥{money(result.costs)}</b>
          </div>
          <div>
            <small>{plan.status === "pending" ? "执行前现金 → 当前现金" : "执行前现金 → 执行后现金"}</small>
            <b>¥{money(plan.cash_before)} <span className="text-muted-foreground">→</span> ¥{money(plan.cash_after)}</b>
          </div>
        </div>
        <Separator />
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle>成交与实际仓位</CardTitle>
          <small>
            {initial ? "建仓前空仓" : plan.date + " 收盘"}
            {result.lastFill ? " → " + result.lastFill + " 收盘" : " · 暂无成交"}
            {" · 按总权益计算"}
          </small>
        </div>
        <Sheet label="成交与实际仓位" columns={[
          "标的", "成交量 / 股或份", "成交额 / 元", initial ? "建仓前" : "调仓前",
          initial ? "建仓后" : "调仓后", "变化 / 百分点",
        ]}>
          {result.rows.map(({ order: o, before, after, gross }) => {
            const buy = o.amount > 0;
            const delta = before == null || after == null ? null : after - before;
            return (
              <Fragment key={o.code}>
                <TableRow data-state={o.triggered ? "selected" : undefined}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{cname(portfolio, o.code)}</span>
                      {o.triggered && <Badge variant="warning">触发</Badge>}
                    </div>
                    <small>{o.code}</small>
                  </TableCell>
                  <TableCell>
                    {gross !== null ? (
                      <>
                        <div className="flex items-center justify-end gap-2">
                          <Badge variant={buy ? "buy" : "sell"}>{buy ? "买入" : "卖出"}</Badge>
                          <strong>{o.qty.toLocaleString("zh-CN")}</strong>
                        </div>
                        <small>{o.shares_before.toLocaleString("zh-CN")} → {o.shares_after.toLocaleString("zh-CN")}</small>
                      </>
                    ) : <Status status={o.status} />}
                  </TableCell>
                  <TableCell>
                    {gross !== null ? (
                      <>
                        <div className="font-medium">{money(gross)}</div>
                        <small>{o.day} · ¥{px(o.price!)}</small>
                      </>
                    ) : "—"}
                  </TableCell>
                  <TableCell>{before == null ? "—" : money(before) + "%"}</TableCell>
                  <TableCell className="font-semibold">{after == null ? "—" : money(after) + "%"}</TableCell>
                  <TableCell>
                    {delta == null ? "—" : Math.abs(delta) < 0.005 ? "0.00" :
                      <span className={color(delta)}>{signed(delta)}</span>}
                  </TableCell>
                </TableRow>
                {o.status !== "filled" && o.status !== "unchanged" && (
                  <TableRow>
                    <TableCell colSpan={6} className="whitespace-normal text-warning">
                      {o.status === "partial" && "部分成交 · "}
                      计划{buy ? "买入" : "卖出"} ¥{money(Math.abs(o.amount))} · {o.reason}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </Sheet>
        <Accordion type="single" collapsible>
          <AccordionItem value="details">
            <AccordionTrigger>查看计划仓位、理论金额与逐笔成本</AccordionTrigger>
            <AccordionContent className="flex flex-col gap-3">
              {portfolio.fixed_capital && (
                <small>计划仓位按初始本金 {money(portfolio.capital)} 元计算</small>
              )}
              <PlanTargets plan={plan} name={(code) => cname(portfolio, code)} />
              <Executions plans={plans} nameFor={(code) => cname(portfolio, code)} rows={active} />
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </CardContent>
    </Card>
  );
}

export function PlanTargets({
  plan,
  name,
}: {
  plan: BalancePlan;
  name: (code: string) => string;
}) {
  return (
    <Sheet
      label="计划权重与理论金额"
      columns={["标的", "调整前", "目标", "计划调至", "理论金额 / 元"]}
    >
      {plan.orders.map((o) => (
        <TableRow
          key={o.code}
          data-state={o.triggered ? "selected" : undefined}
        >
          <TableCell>
            <div className="font-medium">{name(o.code)}</div>
            <small>{o.code}</small>
            {o.threshold === 0 && <Badge variant="secondary">仅建仓</Badge>}
            {o.triggered && (
              <div>
                <Badge variant="warning">触发调仓</Badge>
              </div>
            )}
          </TableCell>
          <TableCell>
            {money(o.before)}%
            {o.triggered && (
              <div className="text-muted-foreground">
                {signed(o.before - o.target)} 个百分点
              </div>
            )}
          </TableCell>
          <TableCell>
            {money(o.target)}%
            {o.triggered && (
              <div className="text-muted-foreground">
                阈值 ±{money(o.threshold)} 个百分点
              </div>
            )}
          </TableCell>
          <TableCell>{money(o.after)}%</TableCell>
          <TableCell>
            {o.amount === 0
              ? "—"
              : (o.amount > 0 ? "买入 " : "卖出 ") + money(Math.abs(o.amount))}
          </TableCell>
        </TableRow>
      ))}
    </Sheet>
  );
}
export function PlanExecutions({
  plan,
  names,
  cancelled,
}: {
  plan: BalancePlan;
  names: Record<string, string>;
  cancelled: boolean;
}) {
  return (
    <Executions
      rows={executions(plan, 0)}
      plans={[plan]}
      nameFor={(code) => names[code] ?? code}
      cancelled={cancelled}
    />
  );
}
function Executions({
  plans,
  nameFor,
  cancelled,
  rows,
  review,
}: {
  plans: BalancePlan[];
  nameFor: (code: string) => string;
  cancelled?: boolean;
  rows: Execution[];
  review?: (index: number) => void;
}) {
  if (!rows.length) return <NoRecords text="暂无匹配委托" />;
  return (
    <Sheet
      label={review ? "成交明细" : "逐笔执行"}
      columns={[
        review ? "标的 / 复盘" : "标的",
        "处理日 / 开盘价",
        "成交量 / 持仓变化",
        "成交额 / 元",
      ]}
    >
      {rows.map(({ order: o, planIndex }) => {
        const name = nameFor(o.code);
        const stopped = cancelled && o.status === "pending";
        const plan = plans[planIndex];
        return (
          <Fragment key={planIndex + "/" + o.code}>
            <TableRow>
              <TableCell>
                <div className="font-medium">{name}</div>
                {review ? (
                  <Button
                    variant="link"
                    className="h-auto px-0"
                    size="xs"
                    aria-label={"复盘 " + plan.date + " " + name}
                    onClick={() => review(planIndex)}
                  >
                    {plan.date} · {plan.kind === "initial" ? "建仓" : "调仓"}{" "}
                    <ChevronRight data-icon="inline-end" />
                  </Button>
                ) : (
                  <small>{o.code}</small>
                )}
              </TableCell>
              <TableCell>
                {o.day ?? "—"}
                <div className="text-muted-foreground">
                  {o.price === null ? "—" : px(o.price)}
                </div>
              </TableCell>
              <TableCell>
                <div>
                  {!o.qty && "计划"}
                  {o.amount > 0 ? "买入" : "卖出"}
                  {o.qty > 0 && " " + o.qty.toLocaleString("zh-CN")}
                </div>
                <div className="text-muted-foreground">
                  {o.shares_before.toLocaleString("zh-CN")} →{" "}
                  {o.shares_after.toLocaleString("zh-CN")}
                </div>
              </TableCell>
              <TableCell>
                <div>
                  {o.price !== null && o.qty > 0 ? money(o.price * o.qty) : "—"}
                </div>
                {!!o.costs && <small className="block">成本 ¥{money(o.costs)}</small>}
                {stopped ? (
                  <Badge variant="secondary">已取消</Badge>
                ) : (
                  <Status status={o.status} />
                )}
              </TableCell>
            </TableRow>
            {!stopped && o.status !== "filled" && o.reason && (
              <TableRow>
                <TableCell
                  colSpan={4}
                  className="text-muted-foreground whitespace-normal"
                >
                  {name} · {o.reason}
                </TableCell>
              </TableRow>
            )}
          </Fragment>
        );
      })}
    </Sheet>
  );
}

const pageSize = 30;
function OrderHistory({
  report,
  review,
}: Props & { review: (index: number) => void }) {
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const orders = useMemo(
    () => report.balance.plans.map(executions).reverse().flat(),
    [report],
  );
  const visible =
    filter === "all"
      ? orders
      : orders.filter(({ order }) => order.status === filter);
  const pages = Math.ceil(visible.length / pageSize);
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>委托与成交 · {visible.length} 笔</CardTitle>
          <Select
            value={filter}
            onValueChange={(v) => {
              setFilter(v);
              setPage(0);
            }}
          >
            <SelectTrigger aria-label="执行状态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                {(["filled", "partial", "skipped", "pending"] as const).map(
                  (state) => (
                    <SelectItem key={state} value={state}>
                      {statuses[state]}
                    </SelectItem>
                  ),
                )}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {pages > 1 && (
          <ButtonGroup className="ml-auto" aria-label="委托分页">
            <Button
              variant="outline"
              size="icon"
              aria-label="上一页"
              disabled={!page}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft />
            </Button>
            <ButtonGroupText>
              {page + 1} / {pages}
            </ButtonGroupText>
            <Button
              variant="outline"
              size="icon"
              aria-label="下一页"
              disabled={page + 1 === pages}
              onClick={() => setPage(page + 1)}
            >
              <ChevronRight />
            </Button>
          </ButtonGroup>
        )}
        <Executions
          plans={report.balance.plans}
          nameFor={(code) => cname(report.portfolio, code)}
          rows={visible.slice(page * pageSize, (page + 1) * pageSize)}
          review={review}
        />
      </CardContent>
    </Card>
  );
}
