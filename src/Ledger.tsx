import { useEffect, useState } from "react";
import { ArrowLeft, Copy, Info, Pencil, Play, Square } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "cn";
import { invoke } from "./api";
import { EquityPlot, EquityReadout } from "./EquityPlot";
import { roundTime } from "./monitorSignals";
import { PortfolioBadge, PortfolioSettings } from "./PortfolioSettings";
import { RequestError } from "./RequestError";
import { RoundHoldings, RoundTrades } from "./RoundRecords";
import { SignalList } from "./StrategySignals";
import { signed } from "./Sheets";
import { type SpotFeed } from "./spotQuotes";
import {
  type Portfolio,
  type PortfolioRound,
  type RoundReport,
  type StrategySignal,
  color,
  money,
  strategyLabels,
  strategyOf,
} from "./types";

type LedgerProps = {
  p: Portfolio;
  spot: SpotFeed;
  retryClose: React.ReactNode;
  back: () => void;
  copy: (p: Portfolio) => void;
  edit: (p: Portfolio) => void;
  track: (p: Portfolio, on: boolean) => void;
  busy: boolean;
  openSignal: (s: StrategySignal) => void;
  revision: number;
  focus?: { round: string; tab: "holdings" };
};

export default function Ledger(props: LedgerProps) {
  return (
    <PortfolioDetail key={props.p.id + "/" + props.p.started} {...props} />
  );
}

function PortfolioDetail(props: LedgerProps) {
  const { p, focus, revision, busy, back, track, copy } = props;
  const [rounds, setRounds] = useState<PortfolioRound[]>();
  const [selection, select] = useState(focus?.round);
  const [tab, setTab] = useState<string>(
    focus?.tab ?? (p.started || p.ended ? "overview" : "config"),
  );
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    invoke<PortfolioRound[]>("rounds", { id: p.id })
      .then((rows) => {
        if (!active) return;
        setRounds(rows);
        setError("");
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [p.id, revision, attempt]);
  const selected = selection ?? p.started ?? rounds?.[0]?.round;
  const round = rounds?.find((r) => r.round === selected);
  const historical = !!round?.ended;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Button variant="ghost" size="icon-sm" aria-label="返回" onClick={back}>
          <ArrowLeft />
        </Button>
        <h2
          className="max-w-full truncate text-lg font-semibold tracking-tight"
          title={p.name}
        >
          {p.name}
        </h2>
        <PortfolioBadge portfolio={p} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => copy(p)}>
            <Copy data-icon="inline-start" />
            {historical ? "复制当前配置到研究区" : "复制到研究区"}
          </Button>
          <Button
            size="sm"
            variant={p.started ? "outline" : "default"}
            disabled={busy}
            onClick={() => track(p, !p.started)}
          >
            {p.started ? (
              <Square data-icon="inline-start" />
            ) : (
              <Play data-icon="inline-start" />
            )}
            {p.started ? (historical ? "停止当前轮次" : "停止") : "启动"}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span>
          {historical && "当前配置 · "}
          {strategyLabels[strategyOf(p)]} · {p.members.length} 只标的 ·{" "}
          {money(p.capital)} 元
        </span>
        {!!rounds?.length && (
          <Select value={selected} onValueChange={select}>
            <SelectTrigger size="sm" aria-label="运行轮次" className="ml-auto">
              <SelectValue placeholder="选择运行轮次" />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                {rounds.map((r, i) => (
                  <SelectItem key={r.round} value={r.round}>
                    第 {rounds.length - i} 轮 · {roundTime(r.round)} ·{" "}
                    {r.ended ? "已停止" : "运行中"}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
      </div>
      {error && (
        <RequestError
          title="未能读取轮次"
          error={error}
          retry={() => retry((n) => n + 1)}
        />
      )}
      {historical && (
        <Alert>
          <Info />
          <AlertDescription>
            <p>
              历史轮次 ·{" "}
              {round.ended === "unknown"
                ? "停止时间未知 · "
                : roundTime(round.ended!) + " 停止 · "}
              {round.snapshot_missing
                ? "启动配置缺失"
                : strategyLabels[strategyOf(round.portfolio)] +
                  " · 初始资金 " +
                  money(round.portfolio.capital) +
                  " 元"}
            </p>
          </AlertDescription>
        </Alert>
      )}
      {rounds === undefined ? (
        !error && (
          <Skeleton className="h-60" role="status" aria-label="正在读取轮次" />
        )
      ) : selected && !round ? (
        <RequestError
          title="找不到指定轮次"
          error="请从运行轮次中重新选择。"
          retry={() => retry((n) => n + 1)}
        />
      ) : (
        <RoundView
          key={round?.round}
          {...props}
          round={round}
          tab={tab}
          setTab={setTab}
        />
      )}
    </div>
  );
}

function NoData({ text }: { text: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function RoundView({
  p,
  retryClose,
  round,
  tab,
  setTab,
  busy,
  revision,
  spot,
  edit,
  copy,
  openSignal,
}: LedgerProps & {
  round?: PortfolioRound;
  tab: string;
  setTab: (tab: string) => void;
}) {
  const [report, setReport] = useState<RoundReport | null>();
  const [signals, setSignals] = useState<StrategySignal[]>();
  const [runError, setRunError] = useState("");
  const [signalError, setSignalError] = useState("");
  const [attempt, retry] = useState(0);
  const [symbol, setSymbol] = useState("all");
  const roundId = round?.round;
  useEffect(() => {
    if (!roundId) return;
    let active = true;
    const args = { id: p.id, round: roundId };
    invoke<RoundReport | null>("last_run", args)
      .then((data) => {
        if (!active) return;
        setReport(data);
        setRunError("");
      })
      .catch((e) => {
        if (active) setRunError(String(e));
      });
    invoke<StrategySignal[]>("signals", args)
      .then((rows) => {
        if (!active) return;
        setSignals(rows);
        setSignalError("");
      })
      .catch((e) => {
        if (active) setSignalError(String(e));
      });
    return () => {
      active = false;
    };
  }, [p.id, roundId, revision, attempt]);
  const last = report?.equity.at(-1);
  // 启动时已错过当天开盘或收盘的组合，可能只有启动前的现金基准。
  const baseline =
    !!last &&
    !!roundId &&
    Date.parse(
      last.date + (report?.balance ? "T09:30:00+08:00" : "T15:00:00+08:00"),
    ) <= Date.parse(roundId);
  const waiting = !!round && report === undefined && !runError;
  const previous = !!round?.ended;
  const refresh = () => retry((n) => n + 1);
  const noData = waiting ? (
    <Skeleton role="status" aria-label="正在读取运行快照" className="h-48" />
  ) : (
    <NoData
      text={
        !round
          ? "尚未启动模拟运行"
          : previous
            ? "本轮暂无估值"
            : "等待首次收盘检查"
      }
    />
  );
  const signalPending = !signals && !signalError && !!round;
  const openTrades = (code: string) => {
    setSymbol(code);
    setTab("trades");
  };
  return (
    <>
      {round?.error && (
        <RequestError
          title={
            round.asof
              ? "收盘检查失败，保留 " + round.asof + " 的估值"
              : "收盘检查失败"
          }
          error={round.error}
        >
          {!previous && round.round === p.started && retryClose}
        </RequestError>
      )}
      {runError && (
        <RequestError
          title="未能更新运行快照"
          error={runError}
          retry={refresh}
        />
      )}
      {report && last && round && (
        <RoundSummary report={report} baseline={baseline} />
      )}
      <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
        <TabsList aria-label="组合详情">
          <TabsTrigger value="overview">运行概览</TabsTrigger>
          <TabsTrigger value="holdings">
            {previous ? "期末持仓" : "当前持仓"}
          </TabsTrigger>
          <TabsTrigger value="signals">策略信号</TabsTrigger>
          <TabsTrigger value="trades">交易记录</TabsTrigger>
          <TabsTrigger value="config">组合配置</TabsTrigger>
        </TabsList>
        {signalError && (tab === "signals" || tab === "trades") && (
          <RequestError
            title="未能更新本轮信号与交易"
            error={signalError}
            retry={refresh}
          />
        )}
        <TabsContent value="overview" className="min-w-0">
          <Card>
            {report && last ? (
              <>
                {baseline ? (
                  <CardHeader>
                    <CardTitle>本轮权益走势</CardTitle>
                    <CardDescription>
                      {previous
                        ? "首次估值前已停止，仅有初始现金。"
                        : "等待首次估值"}
                    </CardDescription>
                  </CardHeader>
                ) : (
                  <RoundEquity report={report} />
                )}
                {!!report.notes.length && (
                  <CardContent>
                    <Alert>
                      <Info />
                      <AlertDescription>
                        {previous && <p>本轮最后一次检查</p>}
                        {report.notes.map((note, i) => (
                          <p key={i}>{note}</p>
                        ))}
                      </AlertDescription>
                    </Alert>
                  </CardContent>
                )}
              </>
            ) : (
              noData
            )}
          </Card>
        </TabsContent>
        <TabsContent value="holdings" className="min-w-0">
          <Card>
            {report && last ? (
              <RoundHoldings
                report={report}
                spot={spot}
                historical={previous}
                openTrades={openTrades}
              />
            ) : (
              noData
            )}
          </Card>
        </TabsContent>
        <TabsContent value="signals" className="min-w-0">
          {signalPending ? (
            <Skeleton
              className="h-48"
              role="status"
              aria-label="正在读取信号"
            />
          ) : signals?.length ? (
            <SignalList signals={signals} open={openSignal} />
          ) : (
            !signalError && (
              <Card>
                <NoData text="暂无策略信号" />
              </Card>
            )
          )}
        </TabsContent>
        <TabsContent value="trades" className="min-w-0">
          {signalPending ? (
            <Skeleton
              className="h-48"
              role="status"
              aria-label="正在读取成交"
            />
          ) : signals ? (
            <RoundTrades
              signals={signals}
              code={symbol}
              select={setSymbol}
              open={openSignal}
            />
          ) : (
            !signalError && (
              <Card>
                <NoData text="暂无模拟成交" />
              </Card>
            )
          )}
        </TabsContent>
        <TabsContent value="config" className="flex min-w-0 flex-col gap-4">
          {previous && !round.snapshot_missing && (
            <Card>
              <CardHeader>
                <CardTitle>本轮启动配置</CardTitle>
                <CardDescription className="wrap-anywhere">
                  {round.portfolio.name} · {roundTime(round.round)} 启动
                </CardDescription>
                <CardAction>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => copy(round.portfolio)}
                  >
                    <Copy data-icon="inline-start" />
                    复制本轮到研究区
                  </Button>
                </CardAction>
              </CardHeader>
              <CardContent>
                <PortfolioSettings portfolio={round.portfolio} />
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>当前组合配置</CardTitle>
              <CardAction>
                {p.started ? (
                  <Badge variant="secondary">运行中 · 配置锁定</Badge>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => edit(p)}
                  >
                    <Pencil data-icon="inline-start" />
                    编辑组合
                  </Button>
                )}
              </CardAction>
            </CardHeader>
            <CardContent>
              <PortfolioSettings portfolio={p} />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

function RoundSummary({
  report,
  baseline,
}: {
  report: RoundReport;
  baseline: boolean;
}) {
  const { equity, portfolio } = report;
  const last = equity.at(-1)!;
  const change = baseline
    ? null
    : last.value - (equity.at(-2)?.value ?? portfolio.capital);
  const profit = last.value - portfolio.capital;
  const weight =
    last.value > 0 ? (100 * (last.value - last.cash - (last.receivable ?? 0))) / last.value : 0;
  const items = [
    { label: "模拟权益 / 元", value: money(last.value) },
    {
      label: "累计收益率",
      value: signed((100 * profit) / portfolio.capital) + "%",
      tone: color(profit),
    },
    {
      label: "最近交易日盈亏 / 元",
      value: change === null ? "—" : signed(change),
      tone: color(change ?? 0),
    },
    { label: "可用现金 / 元", value: money(last.cash) },
  ];
  return (
    <Card className="gap-4">
      <CardContent className="grid grid-cols-2 gap-4 @min-[740px]/main:grid-cols-4">
        {items.map(({ label, value, tone }) => (
          <div key={label} className="flex min-w-0 flex-col gap-1">
            <CardDescription>{label}</CardDescription>
            <strong
              className={cn(
                "text-xl font-semibold tabular-nums wrap-anywhere",
                tone,
              )}
            >
              {value}
            </strong>
          </div>
        ))}
      </CardContent>
      <CardContent className="flex items-center gap-3">
        <small className="shrink-0">
          {change === null ? "启动前现金基准" : "估值截至"} {last.date}
        </small>
        <Progress
          aria-label="持仓比例"
          value={Math.max(0, Math.min(100, weight))}
        />
        <small className="shrink-0">
          持仓 {money(weight)}% · 现金 {money(last.value ? 100 * last.cash / last.value : 0)}%
          {!!last.receivable && <> · 应收红利 {money(last.receivable)} 元</>}
        </small>
      </CardContent>
    </Card>
  );
}

function RoundEquity({ report }: { report: RoundReport }) {
  const { equity, portfolio } = report;
  const [lockedDate, lock] = useState<string>();
  const [hover, setHover] = useState<number | null>(null);
  const pinned = equity.findIndex((point) => point.date === lockedDate);
  const index =
    hover !== null && equity[hover]
      ? hover
      : pinned < 0
        ? equity.length - 1
        : pinned;
  const last = equity.at(-1)!;
  return (
    <>
      <CardHeader>
        <CardTitle>本轮权益走势</CardTitle>
        <CardDescription>
          {equity.length > 1 ? equity[0].date + " 至 " : "截至 "}
          {last.date} · 持仓市值 {money(last.value - last.cash - (last.receivable ?? 0))} 元 · 累计盈亏{" "}
          {signed(last.value - portfolio.capital)} 元
        </CardDescription>
      </CardHeader>
      <CardContent className="flex h-72 flex-col">
        <EquityPlot
          points={equity}
          capital={portfolio.capital}
          index={index}
          onHover={setHover}
          onLock={(i) => lock(equity[i].date)}
        />
      </CardContent>
      <EquityReadout
        point={equity[index]}
        pinned={pinned >= 0 && pinned < equity.length - 1}
        reset={() => lock(undefined)}
      />
    </>
  );
}
