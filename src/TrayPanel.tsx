import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { ItemGroup, ItemSeparator } from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "cn";
import { Activity, ArrowRight, ArrowUpRight, CircleAlert } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke as native } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "./api";
import { type Monitor } from "./types";
import { shanghaiDay, recentSignals } from "./monitorSignals";
import { SignalRow } from "./SignalRow";
import "./tray.css";

function TrayPanel() {
  const [items, setItems] = useState<Monitor[] | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [day, setDay] = useState(() => shanghaiDay.format(new Date()));
  useEffect(() => {
    const panel = getCurrentWebviewWindow();
    let alive = true,
      visible = false,
      revision = 0;
    let interval: number | undefined;
    const refresh = async () => {
      const request = ++revision;
      try {
        const snapshot = await invoke<Monitor[]>("overview");
        if (!alive || request !== revision) return;
        setItems(snapshot);
        setDay(shanghaiDay.format(new Date()));
        setError("");
      } catch (e) {
        if (alive && request === revision) {
          setItems(null);
          setError(String(e));
        }
      }
    };
    const display = (shown: boolean) => {
      if (!alive || visible === shown) return;
      visible = shown;
      setOpen(shown);
      ++revision;
      window.clearInterval(interval);
      if (shown) {
        void refresh();
        interval = window.setInterval(refresh, 30000);
      }
    };
    const subscription = panel.listen<boolean>("panel-visibility", (event) =>
      display(event.payload),
    );
    void subscription
      .then(async () => display(await panel.isVisible()))
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
      window.clearInterval(interval);
      void subscription.then((stop) => stop());
    };
  }, []);

  const signals = recentSignals(items ?? []);
  const today = signals.filter((s) => s.day === day);
  const weekday = new Date(day + "T00:00:00Z").getUTCDay();
  const [openError, setOpenError] = useState("");
  function openWorkspace(
    showSignals: boolean,
    signalKey: string | null = null,
  ) {
    setOpenError("");
    void native("show_workspace", { showSignals, signalKey }).catch((e) =>
      setOpenError(String(e)),
    );
  }
  const pending = items?.filter((m) => m.asof !== day || m.error).length ?? 0;
  const problem = items?.filter((m) => m.error).length ?? 0;
  const status = error
    ? "连接失败"
    : !items
      ? "正在读取"
      : problem
        ? `${problem} 个组合待核对`
        : items.length === 0
          ? "暂无运行组合"
          : pending
            ? weekday === 0 || weekday === 6
              ? "周末休市"
              : "等待收盘检查"
            : "收盘检查完成";
  const counts = [
    { label: "运行组合", count: items?.length },
    {
      label: "今日买点",
      count: today.filter((s) => s.kind === "buy").length,
      tone: "text-positive",
    },
    {
      label: "今日卖点",
      count: today.filter((s) => s.kind === "sell").length,
      tone: "text-negative",
    },
    { label: "今日调仓", count: today.filter((s) => s.plan).length },
  ];
  return (
    <Card
      className={cn(
        "h-dvh gap-0 overflow-hidden py-0",
        open
          ? "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150"
          : "invisible",
      )}
      aria-label="模拟运行速览"
    >
      <CardContent className="flex items-center px-0 py-2">
        {counts.map(({ label, count, tone }, i) => (
          <Fragment key={label}>
            {i > 0 && <Separator orientation="vertical" />}
            <div className="flex flex-1 flex-col gap-1 px-3">
              <CardDescription>{label}</CardDescription>
              {items || error ? (
                <strong
                  className={cn("text-xl font-semibold tabular-nums", tone)}
                >
                  {items ? count : "—"}
                </strong>
              ) : (
                <Skeleton className="h-8 w-10" />
              )}
            </div>
          </Fragment>
        ))}
      </CardContent>
      <Separator />
      <CardHeader className="items-center gap-0 px-4 py-2">
        <div className="flex items-center gap-2">
          <CardTitle>策略信号</CardTitle>
          <CardDescription>近 5 个交易日</CardDescription>
        </div>
        <CardAction className="self-center">
          {error ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="warning" tabIndex={0}>
                  {status}
                </Badge>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-72 wrap-anywhere">
                {error}
              </TooltipContent>
            </Tooltip>
          ) : (
            <Badge
              variant={
                problem
                  ? "warning"
                  : items?.length && !pending
                    ? "success"
                    : "secondary"
              }
            >
              {status}
            </Badge>
          )}
        </CardAction>
      </CardHeader>
      <ScrollArea className="min-h-0 flex-1">
        <CardContent className="flex flex-col px-2" aria-live="polite">
          {error ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>
                无法读取模拟运行数据，请检查连接。
              </AlertDescription>
            </Alert>
          ) : !items ? (
            <div role="status" className="flex flex-col gap-2 px-2">
              <span className="sr-only">正在读取模拟运行数据</span>
              {[0, 1, 2].map((i) => (
                <Skeleton className="h-12 w-full" key={i} />
              ))}
            </div>
          ) : signals.length ? (
            <ItemGroup>
              {signals.slice(0, 3).map((s, i) => (
                <Fragment key={s.key}>
                  {i > 0 && <ItemSeparator />}
                  <div role="listitem">
                    <Button
                      variant="ghost"
                      className="daySignalRow h-auto w-full px-2 py-1.5 text-left"
                      onClick={() => openWorkspace(true, s.key)}
                    >
                      <SignalRow signal={s} />
                    </Button>
                  </div>
                </Fragment>
              ))}
            </ItemGroup>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Activity />
                </EmptyMedia>
                <EmptyDescription>暂无策略信号</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </CardContent>
      </ScrollArea>
      {openError && (
        <Alert variant="destructive" className="py-1">
          <CircleAlert />
          <AlertDescription>打开工作台失败，请重试。</AlertDescription>
        </Alert>
      )}
      <Separator />
      <CardFooter className="gap-2 p-3">
        <Button
          variant="ghost"
          size="sm"
          className="flex-1"
          onClick={() => openWorkspace(true)}
        >
          全部策略信号
          <ArrowRight data-icon="inline-end" />
        </Button>
        <Button
          size="sm"
          className="flex-1"
          onClick={() => openWorkspace(false)}
        >
          打开工作台
          <ArrowUpRight data-icon="inline-end" />
        </Button>
      </CardFooter>
    </Card>
  );
}
createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <TrayPanel />
  </TooltipProvider>,
);
