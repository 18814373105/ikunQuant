import { Fragment, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Info } from "lucide-react";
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
import { BalanceWeights } from "./BalanceWeights";
import { EquityReview } from "./EquityReview";
import { Sheet, signed } from "./Sheets";
import {
  balanceModes,
  cname,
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

export function BalanceReport({ report }: Props) {
  const { plans } = report.balance;
  const [tab, setTab] = useState("overview");
  const [planIndex, setPlanIndex] = useState(plans.length - 1);
  const reviewTab = useRef<HTMLButtonElement>(null);
  function review(index: number) {
    setPlanIndex(index);
    setTab("plans");
    reviewTab.current?.focus();
  }
  return (
    <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
      <TabsList aria-label="动态平衡回测视图">
        <TabsTrigger value="overview">组合表现</TabsTrigger>
        <TabsTrigger value="weights">权重变化</TabsTrigger>
        <TabsTrigger value="plans" ref={reviewTab} className="scroll-mt-20">
          调仓复盘
        </TabsTrigger>
        <TabsTrigger value="orders">成交明细</TabsTrigger>
      </TabsList>
      <TabsContent value="overview" className="flex min-w-0 flex-col gap-4">
        <Overview report={report} review={review} />
      </TabsContent>
      <TabsContent value="weights" className="min-w-0">
        {report.equity.length ? (
          <BalanceWeights report={report} />
        ) : (
          <NoRecords text="暂无权重数据" />
        )}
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
}

function Overview({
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
            交易规则与统计口径 · {balanceModes[portfolio.mode]}
          </AccordionTrigger>
          <AccordionContent className="flex flex-col gap-2">
            <p>
              首个共同可交易日开盘按目标权重建仓。收盘权重以含现金的总权益为分母。
            </p>
            <p>
              有偏离阈值的标的参与调仓，同日合并为一份计划。仅建仓的标的保持份额不变。停牌时沿用最近有效价格估值，暂停生成计划。
              {portfolio.mode === "full"
                ? "计划权重恢复到目标值。"
                : "计划权重取当前权重和目标值的中点。"}
            </p>
            <p>
              理论金额按信号日权益计算，下个可交易日开盘先卖后买，停牌顺延，未成交前不重复下单。卖款到账后可用，资金不足时按待买金额比例分配，按整手向下取整，余款留作现金。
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
              累计收益以初始资金为基准，年化按首末估值日的日历天数折算。指数从首日收盘价起算。未计税费、滑点和涨跌停限制。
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
}

function planName(plan: BalancePlan) {
  return plan.kind === "initial" ? "首次建仓" : "再平衡";
}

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
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle>
              {initial ? "首次建仓" : balanceModes[portfolio.mode]}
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
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectGroup>
                  {plans
                    .map((entry, i) => (
                      <SelectItem key={i} value={String(i)}>
                        {entry.date} · {planName(entry)}
                      </SelectItem>
                    ))
                    .reverse()}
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
        {plans.length === 1 && initial && (
          <CardDescription>建仓后未触发调仓</CardDescription>
        )}
      </CardHeader>
      <CardContent className="grid grid-cols-3 gap-2 tabular-nums [&_b]:block [&_b]:wrap-anywhere">
        <div>
          <small>计划权益 / 元</small>
          <b>{money(plan.value)}</b>
        </div>
        <div>
          <small>执行前现金 / 元</small>
          <b>{money(plan.cash_before)}</b>
        </div>
        <div>
          <small>
            {plan.status === "pending" ? "期末现金" : "执行后现金"} / 元
          </small>
          <b>{money(plan.cash_after)}</b>
        </div>
      </CardContent>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <PlanTargets plan={plan} name={(code) => cname(portfolio, code)} />
      </CardContent>
      <Separator />
      <CardContent className="flex min-w-0 flex-col gap-3">
        <CardTitle>逐笔执行 · {active.length} 笔委托</CardTitle>
        <Executions
          plans={plans}
          nameFor={(code) => cname(portfolio, code)}
          rows={active}
        />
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
