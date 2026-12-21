import { useEffect, useState } from "react";
import { EXPERIMENT_VERSION } from "./experimentMetrics";
import { ArrowRight, ChevronRight, History, Info } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
} from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  SheetClose,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { invoke } from "./api";
import { roundTime } from "./monitorSignals";
import { RequestError } from "./RequestError";
import { ReversalReport } from "./Research";
import { MemberHistory } from "./StockHistory";
import { signed } from "./Sheets";
import { filterNames, money } from "./types";
import type {
  Stock,
  StockResult,
  StockBatch,
  StockSummary,
  StudyRules,
} from "./stockStudy";

export function ruleLabel(r: StudyRules) {
  const filters =
    filterNames.filter((_, i) => r.filters[i]).join("、") || "无过滤";
  return [
    r.years + " 年",
    "每只 " + money(r.capital) + " 元",
    "单只上限 " + money(r.cap) + " 元",
    filters,
    r.giveback ? "回吐 " + r.giveback + "%" : "回吐保护关",
  ].join(" · ");
}

export function BatchHistory({
  batches,
  choose,
}: {
  batches: StockBatch[];
  choose: (id: number) => void;
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" size="sm">
          <History data-icon="inline-start" />
          历史批次
        </Button>
      </SheetTrigger>
      <SheetContent className="sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>历史批次</SheetTitle>
          <SheetDescription>共 {batches.length} 批 · 北京时间</SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1 px-4 pb-4 [&_[data-slot=scroll-area-viewport]>div]:!block">
          <ItemGroup className="gap-3">
            {batches.map((b) => (
              <Item
                key={b.id}
                variant="outline"
                className="min-w-0 flex-nowrap"
              >
                <ItemContent className="min-w-0 gap-2">
                  <ItemTitle
                    className="block max-w-full truncate"
                    title={b.name}
                  >
                    #{b.id} · {b.name}
                  </ItemTitle>
                  <ItemDescription>
                    {roundTime(b.checked)} · {b.years} 年 · 每只{" "}
                    {money(b.capital)} 元
                  </ItemDescription>
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="secondary">
                      已完成 {b.completed} / {b.total}
                    </Badge>
                    {!!b.failed && (
                      <Badge variant="warning">{b.failed} 只失败</Badge>
                    )}
                  </div>
                </ItemContent>
                <ItemActions>
                  <SheetClose asChild>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={"打开批次 #" + b.id}
                      onClick={() => choose(b.id)}
                    >
                      查看
                      <ChevronRight data-icon="inline-end" />
                    </Button>
                  </SheetClose>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

export function StockDetails({
  member,
  batch,
  summary,
  transfer,
}: {
  member: Stock;
  batch?: StockBatch;
  summary?: StockSummary | null;
  transfer: () => void;
}) {
  const ready = !!batch && !!summary;
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="link"
          className="h-auto max-w-full px-0 py-0 text-foreground"
          aria-label={
            member.name + " " + member.code + (ready ? " 独立回测" : " 行情")
          }
        >
          <span className="block max-w-36 truncate" title={member.name}>
            {member.name}
          </span>
        </Button>
      </SheetTrigger>
      <SheetContent className="w-[94vw] gap-0 sm:max-w-5xl">
        <SheetHeader className="gap-2 px-6 pr-12">
          <SheetTitle className="flex flex-wrap items-center gap-2">
            {member.name} · {member.code}
            <Badge variant="secondary">
              {ready ? "独立回测 · 批次 #" + batch.id : "标的行情"}
            </Badge>
          </SheetTitle>
          <SheetDescription className={ready ? undefined : "sr-only"}>
            {ready ? ruleLabel(batch) : "等比前复权日线"}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1 px-6 [&_[data-slot=scroll-area-viewport]>div]:!block">
          {ready ? (
            <Result
              key={batch.id + "/" + member.code}
              member={member}
              id={batch.id}
              summary={summary}
            />
          ) : (
            <MemberHistory member={member} />
          )}
        </ScrollArea>
        <SheetFooter className="flex-row items-center justify-end px-6">
          <SheetClose asChild>
            <Button variant="outline">关闭详情</Button>
          </SheetClose>
          <SheetClose asChild>
            <Button onClick={transfer}>
              带入组合回测
              <ArrowRight data-icon="inline-end" />
            </Button>
          </SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Result({
  id,
  member,
  summary,
}: {
  id: number;
  member: Stock;
  summary: StockSummary;
}) {
  const [result, setResult] = useState<StockResult>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    invoke<StockResult>("stock_result", { id, code: member.code })
      .then((r) => {
        if (active) setResult(r);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [member.code, id, attempt]);
  if (error)
    return (
      <RequestError
        title="无法读取标的回测"
        error={error}
        retry={() => retry((n) => n + 1)}
      />
    );
  if (!result)
    return (
      <Skeleton className="h-80" role="status" aria-label="正在读取单只回测" />
    );
  const { report, hold } = result;
  return (
    <div className="flex min-w-0 flex-col gap-4 pb-4">
      <div className="flex flex-wrap gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button size="xs" variant="outline">
              持有收益 {signed(summary.hold_return * 100)}%
              <Info data-icon="inline-end" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start">
            <PopoverHeader>
              <PopoverTitle>买入并持有</PopoverTitle>
              <PopoverDescription>
                首个可买开盘按整手买入，余款留作现金，不设单只资金上限。
                {report.basis.version >= 6
                  ? `按${report.basis.version >= 7 ? "等比" : ""}前复权价格计算，计入交易成本和成交量限制。`
                  : report.basis.version >= 3 && "计入交易成本、分红送转和成交量限制。"}
              </PopoverDescription>
            </PopoverHeader>
          </PopoverContent>
        </Popover>
        {summary.insufficient_lot && (
          <Badge variant="warning">买入时可用现金或单只上限不足一手（含费用）</Badge>
        )}
        {report.basis.version < EXPERIMENT_VERSION && <Badge variant="warning">旧版快照 · 重新回测可更新</Badge>}
        <Badge variant="outline">成交 {summary.fill_count} 次</Badge>
        <Badge variant="outline">已平仓 {summary.closed} 笔</Badge>
        <Badge variant="outline">
          胜率{" "}
          {summary.win_rate === null
            ? "—"
            : money(summary.win_rate * 100) + "%"}
        </Badge>
        {!!report.notes.length && (
          <Badge variant="warning">行情提示 {report.notes.length} 项</Badge>
        )}
      </div>
      <ReversalReport
        r={report}
        version={report.basis.version}
        seriesName={member.name}
        buyAndHold={hold}
      />
    </div>
  );
}
