import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Mail, MailOpen, Info } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetClose,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "@/components/ui/sheet";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { invoke } from "./api";
import { PlanExecutions, PlanTargets } from "./BalanceReport";
import { signalSubject, signalKinds, roundTime } from "./monitorSignals";
import { RequestError } from "./RequestError";
import { SignalChart } from "./SignalChart";
import { SignalStatus } from "./SignalRow";
import { SpotPrice, useSpotQuotes } from "./spotQuotes";
import {
  money,
  px,
  reason,
  type BalancePlan,
  type Bar,
  type Entry,
  type RoundReport,
  type StrategySignal,
} from "./types";

export function SignalSheet({
  signalKey,
  revision,
  sync,
  close,
  holdings,
}: {
  signalKey: string;
  revision: number;
  sync: () => void;
  close: () => void;
  holdings?: (signal: StrategySignal) => void;
}) {
  const [signal, setSignal] = useState<StrategySignal>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [pending, setPending] = useState(false);
  const opened = useRef(false);
  const saving = useRef(false);
  async function mark(read: boolean) {
    saving.current = true;
    setPending(true);
    try {
      await invoke("set_signal_read", { key: signalKey, read });
      setSignal((current) => current && { ...current, read });
      sync();
    } catch (e) {
      toast.error("无法同步已读状态", { description: String(e) });
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  useEffect(() => {
    let active = true;
    invoke<StrategySignal[]>("signals", { key: signalKey })
      .then(([next]) => {
        if (!active || saving.current) return;
        if (!next) {
          setSignal(undefined);
          setError("策略信号不存在或组合已删除。");
          return;
        }
        setSignal(next);
        setError("");
        if (!opened.current) {
          opened.current = true;
          if (!next.read) void mark(true);
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [signalKey, revision, attempt]);
  const title = signal?.plan
    ? signal.kind === "initial"
      ? "首次建仓计划"
      : "再平衡计划"
    : signal
      ? signalKinds[signal.kind] + "信号 · " + signalSubject(signal)
      : "信号详情";
  return (
    <Sheet
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <SheetContent
        showCloseButton={!signal}
        className="w-[94vw] gap-0 sm:max-w-2xl"
      >
        <SheetHeader className="border-b p-5 pr-12">
          <SheetTitle className="flex flex-wrap items-center gap-3">
            {title}
            {signal && <SignalStatus status={signal.status} />}
          </SheetTitle>
          <SheetDescription className="wrap-anywhere">
            {signal
              ? signal.portfolio_name +
                " · " +
                signal.day +
                (signal.kind === "initial" ? " 开盘" : " 收盘确认") +
                " · 启动 " +
                roundTime(signal.round)
              : "策略信号"}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1 px-5 py-4 [&_[data-slot=scroll-area-viewport]>div]:!block">
          <div className="flex min-w-0 flex-col gap-4">
            {error && (
              <RequestError
                title="读取信号失败"
                error={error}
                retry={() => retry((i) => i + 1)}
              />
            )}
            {!signal && !error && (
              <Skeleton
                className="h-52"
                aria-label="正在读取策略信号"
                role="status"
              />
            )}
            {signal?.plan && <PlanDetail plan={signal.plan} signal={signal} />}
            {signal?.event && (
              <ReversalDetail signal={signal} event={signal.event} />
            )}
          </div>
        </ScrollArea>
        <SheetFooter className="flex-row flex-wrap justify-end border-t px-5">
          {signal && (
            <>
              <Button
                variant="ghost"
                className="sm:mr-auto"
                disabled={pending}
                onClick={() => void mark(!signal.read)}
              >
                {signal.read ? (
                  <Mail data-icon="inline-start" />
                ) : (
                  <MailOpen data-icon="inline-start" />
                )}
                {signal.read ? "标为未读" : "标为已读"}
              </Button>
              <SheetClose asChild>
                <Button variant="outline">关闭</Button>
              </SheetClose>
              {holdings && (
                <Button onClick={() => holdings(signal)}>
                  查看本轮持仓
                  <ArrowUpRight data-icon="inline-end" />
                </Button>
              )}
            </>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function PlanDetail({
  signal: s,
  plan,
}: {
  signal: StrategySignal;
  plan: BalancePlan;
}) {
  const cancelled = s.status === "cancelled";
  return (
    <>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <strong>
            {s.kind === "initial" ? "建仓前权益" : "调仓前权益"} ¥
            {money(plan.value)}
          </strong>
          <Badge variant="outline">
            {s.kind === "initial" ? "开盘价估算" : "收盘价估算"}
          </Badge>
        </div>
        <span>{signalSubject(s)}</span>
      </div>
      {cancelled && (
        <Alert>
          <Info />
          <AlertDescription>{s.reason}</AlertDescription>
        </Alert>
      )}
      <Tabs defaultValue="plan" className="gap-4">
        <TabsList className="w-full" aria-label="调仓明细">
          <TabsTrigger value="plan">调仓建议</TabsTrigger>
          <TabsTrigger value="orders">
            模拟执行 · 成交 {s.fills.length} 笔
          </TabsTrigger>
        </TabsList>
        <TabsContent value="plan" className="flex min-w-0 flex-col gap-3">
          {s.status === "pending" && <small>预计下一可交易日开盘执行</small>}
          <PlanTargets plan={plan} name={(code) => s.names[code] ?? code} />
        </TabsContent>
        <TabsContent value="orders" className="flex min-w-0 flex-col gap-3">
          <PlanExecutions plan={plan} names={s.names} cancelled={cancelled} />
          <small>
            可用现金 ¥{money(plan.cash_before)} → ¥{money(plan.cash_after)}
          </small>
        </TabsContent>
      </Tabs>
    </>
  );
}

function ReversalDetail({
  signal: s,
  event,
}: {
  signal: StrategySignal;
  event: Entry;
}) {
  const [bars, setBars] = useState<Bar[]>();
  const [error, setError] = useState("");
  const spot = useSpotQuotes([event.code]);
  useEffect(() => {
    let active = true;
    invoke<RoundReport | null>("last_run", {
      id: s.portfolio_id,
      round: s.round,
    })
      .then((report) => {
        if (active) setBars(report?.bars[event.code] ?? []);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [s.portfolio_id, s.round, event.code]);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <strong>
          {event.code} · 信号收盘价 ¥{px(event.price)}
        </strong>
        <div>
          最新价 <SpotPrice feed={spot} code={event.code} />
        </div>
      </div>
      <Alert>
        <Info />
        <AlertTitle>{reason(event.why)}</AlertTitle>
        <AlertDescription>
          {s.fills.map((f) => (
            <p key={f.day}>
              {f.day} · {f.kind} {f.qty} 股/份 × ¥{px(f.price)} · 成交额 ¥
              {money(f.qty * f.price)}
            </p>
          ))}
          {s.status === "pending"
            ? "待下一可交易日开盘模拟成交。"
            : s.status !== "filled" && reason(s.reason)}
        </AlertDescription>
      </Alert>
      {error ? (
        <RequestError title="读取日线失败" error={error} />
      ) : (
        <SignalChart bars={bars ?? []} event={event} loading={!bars} />
      )}
    </>
  );
}
