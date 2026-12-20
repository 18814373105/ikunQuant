import { useEffect, useState } from "react";
import {
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Info,
  Radio,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";
import {
  Card,
  CardHeader,
  CardContent,
  CardFooter,
  CardDescription,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
} from "@/components/ui/popover";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectGroup,
  SelectValue,
  SelectItem,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { TableCell, TableRow } from "@/components/ui/table";
import { Toggle } from "@/components/ui/toggle";
import { invoke } from "./api";
import {
  matchesKind,
  roundTime,
  signalStatuses,
  signalSubject,
} from "./monitorSignals";
import { DirectionFilter } from "./RecentSignals";
import { RequestError } from "./RequestError";
import { Sheet } from "./Sheets";
import { SignalKind, SignalStatus } from "./SignalRow";
import type { Portfolio, StrategySignal } from "./types";

type OpenSignal = (s: StrategySignal) => void;
export function StrategySignals({
  revision,
  portfolios,
  open,
  sync,
}: {
  revision: number;
  portfolios: Portfolio[];
  open: OpenSignal;
  sync: () => void;
}) {
  const [signals, setSignals] = useState<StrategySignal[]>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    invoke<StrategySignal[]>("signals")
      .then((items) => {
        if (active) {
          setSignals(items);
          setError("");
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [revision, attempt]);
  const unread = signals?.filter((s) => !s.read) ?? [];
  async function markAll() {
    setBusy(true);
    try {
      const keys = unread.map((s) => s.key);
      await invoke("mark_signals_read", { keys });
      sync();
      toast.success(keys.length + " 条信号已读");
    } catch (e) {
      toast.error("无法同步已读状态", { description: String(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {error && (
        <RequestError
          title="信号同步失败"
          error={error}
          retry={() => retry((i) => i + 1)}
        />
      )}
      {signals ? (
        <SignalList
          action={
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto"
              onClick={markAll}
              disabled={busy || !unread.length}
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <CheckCheck data-icon="inline-start" />
              )}
              全部标为已读
            </Button>
          }
          signals={signals}
          portfolios={portfolios}
          open={open}
        />
      ) : (
        !error && (
          <Skeleton
            className="h-52"
            role="status"
            aria-label="正在读取策略信号"
          />
        )
      )}
    </>
  );
}

const pageSize = 20;
export function SignalList({
  action,
  signals,
  portfolios,
  open,
}: {
  action?: React.ReactNode;
  signals: StrategySignal[];
  portfolios?: Portfolio[];
  open: OpenSignal;
}) {
  const [side, setSide] = useState("全部");
  const [status, setStatus] = useState("all");
  const [portfolio, setPortfolio] = useState("all");
  const [unread, setUnread] = useState(false);
  const [index, setIndex] = useState(0);
  const scope = portfolios?.some((p) => String(p.id) === portfolio)
    ? portfolio
    : "all";
  const visible = signals.filter(
    (s) =>
      (scope === "all" || String(s.portfolio_id) === scope) &&
      (status === "all" || status === s.status) &&
      (!unread || !s.read) &&
      matchesKind(s, side),
  );
  const pages = Math.ceil(visible.length / pageSize);
  const page = Math.max(0, Math.min(index, pages - 1));
  const filtered =
    scope !== "all" || status !== "all" || unread || side !== "全部";
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader className="gap-3">
        <CardTitle className="sr-only">策略信号列表</CardTitle>
        <div className="flex flex-wrap items-center gap-3">
          <DirectionFilter
            value={side}
            change={(v) => {
              setSide(v);
              setIndex(0);
            }}
          />
          {portfolios && (
            <Select
              value={scope}
              onValueChange={(v) => {
                setPortfolio(v);
                setIndex(0);
              }}
            >
              <SelectTrigger
                aria-label="筛选组合"
                className="max-w-52"
                size="sm"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="all">全部组合</SelectItem>
                  {portfolios.map((p) => (
                    <SelectItem value={String(p.id)} key={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
          <Select
            value={status}
            onValueChange={(v) => {
              setStatus(v);
              setIndex(0);
            }}
          >
            <SelectTrigger aria-label="筛选成交状态" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                <SelectItem value="all">全部状态</SelectItem>
                {Object.entries(signalStatuses).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Toggle
            variant="outline"
            size="sm"
            pressed={unread}
            onPressedChange={(v) => {
              setUnread(v);
              setIndex(0);
            }}
          >
            只看未读 {signals.filter((s) => !s.read).length}
          </Toggle>
          {filtered && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSide("全部");
                setPortfolio("all");
                setStatus("all");
                setUnread(false);
                setIndex(0);
              }}
            >
              重置筛选
            </Button>
          )}
          {action}
          <Popover>
            <PopoverTrigger asChild>
              <Button
                className={action ? undefined : "ml-auto"}
                variant="ghost"
                size="icon-sm"
                aria-label="信号说明"
              >
                <Info />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" aria-label="信号说明">
              <PopoverHeader>
                <PopoverTitle>策略信号与模拟成交</PopoverTitle>
                <PopoverDescription>
                  信号按北京时间记录。调仓含首次建仓，每份计划计一条，模拟成交按笔统计。
                </PopoverDescription>
                <PopoverDescription>打开详情会标为已读。</PopoverDescription>
              </PopoverHeader>
            </PopoverContent>
          </Popover>
        </div>
      </CardHeader>
      <CardContent className="px-0 [&_tr>:first-child]:pl-5 [&_tr>:last-child]:pr-5 [&_tr>:not(:last-child)]:text-left!">
        {visible.length ? (
          <Sheet
            label="策略信号"
            columns={[
              "确认日",
              "类型",
              "策略建议",
              ...(portfolios ? ["组合 / 轮次启动"] : []),
              "模拟成交",
              "操作",
            ]}
          >
            {visible.slice(page * pageSize, (page + 1) * pageSize).map((s) => (
              <TableRow key={s.key}>
                <TableCell>
                  <span className="inline-flex items-center gap-2">
                    <span
                      className={
                        s.read ? "size-2" : "size-2 rounded-full bg-primary"
                      }
                    >
                      <span className="sr-only">
                        {s.read ? "已读" : "未读"}
                      </span>
                    </span>
                    <time dateTime={s.day}>{s.day}</time>
                  </span>
                </TableCell>
                <TableCell>
                  <SignalKind kind={s.kind} />
                </TableCell>
                <TableCell>
                  <span
                    id={"subject-" + s.key}
                    className="block max-w-44 truncate"
                    title={signalSubject(s)}
                  >
                    {signalSubject(s)}
                  </span>
                  {s.event && <small className="block">{s.event.code}</small>}
                </TableCell>
                {portfolios && (
                  <TableCell>
                    <span
                      className="block max-w-44 truncate"
                      title={s.portfolio_name}
                    >
                      {s.portfolio_name}
                    </span>
                    <small>{roundTime(s.round)}</small>
                  </TableCell>
                )}
                <TableCell>
                  <SignalStatus status={s.status} />
                  {s.plan && s.fills.length > 0 && (
                    <small className="block">{s.fills.length} 笔</small>
                  )}
                </TableCell>
                <TableCell>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-describedby={"subject-" + s.key}
                    onClick={() => open(s)}
                  >
                    {s.plan ? "查看计划" : "查看信号"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </Sheet>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Radio />
              </EmptyMedia>
              <EmptyTitle>
                {signals.length ? "没有符合条件的信号" : "暂无策略信号"}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
      <CardFooter className="justify-between">
        <CardDescription>共 {visible.length} 条</CardDescription>
        {pages > 1 && (
          <ButtonGroup aria-label="信号分页">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="上一页"
              disabled={!page}
              onClick={() => setIndex(page - 1)}
            >
              <ChevronLeft />
            </Button>
            <ButtonGroupText>
              {page + 1} / {pages}
            </ButtonGroupText>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="下一页"
              disabled={page + 1 === pages}
              onClick={() => setIndex(page + 1)}
            >
              <ChevronRight />
            </Button>
          </ButtonGroup>
        )}
      </CardFooter>
    </Card>
  );
}
