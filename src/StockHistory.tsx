import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArrowLeft, Check, ChevronsUpDown } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RequestError } from "./RequestError";
import { Badge } from "@/components/ui/badge";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";

import { useEffect, useMemo, useState } from "react";
import { invoke } from "./api";
import { CandleControls } from "./CandleReadout";
import { PricePlot } from "./PricePlot";
import { average } from "./candleExtremes";
import { CandleOverview, lastYear, useCandleWindow } from "./candleWindow";
import { shanghaiDay } from "./monitorSignals";
import {
  cname,
  eventLabel,
  type Bar,
  type Entry,
  type Draft,
  type Report,
} from "./types";
import { MarkerReview, markerTrade } from "./MarkerReview";

const markerId = (e: Entry) => e.day + "/" + e.kind;
const emptyBars: Bar[] = [];
export function StockPicker({
  label,
  code,
  members,
  select,
}: {
  label: string;
  code: string;
  members: Draft["members"];
  select: (code: string) => void;
}) {
  return (
    <ReviewPicker
      label={label}
      value={code}
      options={members.map((m) => ({
        id: m.code,
        title: m.name,
        detail: m.code,
      }))}
      placeholder="选择标的"
      search="搜索名称或代码…"
      select={select}
    />
  );
}

function ReviewPicker({
  label,
  value,
  options,
  placeholder,
  search,
  select,
}: {
  label: string;
  value: string;
  options: { id: string; title: string; detail: string }[];
  placeholder: string;
  search: string;
  select: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          disabled={!options.length}
          className="w-60 justify-between"
        >
          <span className="truncate">
            {current ? current.title + " " + current.detail : placeholder}
          </span>
          <ChevronsUpDown data-icon="inline-end" className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="p-0">
        <Command label={label} defaultValue={value}>
          <CommandInput placeholder={search} />
          <CommandList>
            <CommandEmpty>没有匹配结果</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.id}
                  value={option.id}
                  keywords={[option.title, option.detail]}
                  onSelect={(value) => {
                    select(value);
                    setOpen(false);
                  }}
                >
                  {option.title}
                  <span className="text-muted-foreground">{option.detail}</span>
                  {value === option.id && <Check className="ml-auto" />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function StockHistory({
  report,
  code,
  select,
  back,
  backLabel = "返回回测",
}: {
  report: Report;
  code: string;
  select?: (code: string) => void;
  back: () => void;
  backLabel?: string;
}) {
  const [full, setFull] = useState(!!select);
  const [signals, setSignals] = useState(false);
  return (
    <Card className="stockHistory min-w-0 flex-1" aria-label="个股 K 线全景">
      <CardHeader>
        <CardTitle>
          {select ? "个股 K 线" : cname(report.portfolio, code) + " · " + code}
        </CardTitle>
        <CardDescription className="truncate">
          {report.portfolio.name}
        </CardDescription>
        <CardAction className="flex flex-wrap items-center gap-2">
          <Button variant="outline" autoFocus onClick={back}>
            <ArrowLeft data-icon="inline-start" />
            {backLabel}
          </Button>
          {select && (
            <StockPicker
              label="选择标的"
              code={code}
              members={report.portfolio.members}
              select={select}
            />
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="historyControls flex flex-wrap items-center gap-2">
        <HistoryScope full={full} setFull={setFull} report />
        <ToggleGroup
          type="single"
          variant="outline"
          aria-label="买卖标记"
          value={signals ? "signals" : "trades"}
          onValueChange={(value) => {
            if (value) setSignals(value === "signals");
          }}
        >
          <ToggleGroupItem value="trades">成交点</ToggleGroupItem>
          <ToggleGroupItem value="signals">策略信号</ToggleGroupItem>
        </ToggleGroup>
      </CardContent>
      <HistoryPrices
        key={code + "/" + report.asof}
        code={code}
        report={report}
        full={full}
        showRange={() => setFull(false)}
        signals={signals}
      />
    </Card>
  );
}

export function MemberHistory({
  member,
}: {
  member: Draft["members"][number];
}) {
  const [full, setFull] = useState(false);
  return (
    <Card className="min-w-0" aria-label="个股行情">
      <CardHeader>
        <CardTitle className="wrap-anywhere">
          {member.name} · {member.code}
        </CardTitle>
        <CardDescription>未复权日线</CardDescription>
        <CardAction>
          <HistoryScope full={full} setFull={setFull} />
        </CardAction>
      </CardHeader>
      <HistoryPrices
        key={member.code}
        code={member.code}
        full={full}
        showRange={() => setFull(false)}
      />
    </Card>
  );
}

function HistoryScope({
  full,
  setFull,
  report = false,
}: {
  full: boolean;
  setFull: (v: boolean) => void;
  report?: boolean;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      aria-label="日线范围"
      value={full ? "full" : "range"}
      onValueChange={(value) => {
        if (value) setFull(value === "full");
      }}
    >
      <ToggleGroupItem value="full">全部历史</ToggleGroupItem>
      <ToggleGroupItem value="range">
        {report ? "回测区间" : "近期行情"}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function HistoryPrices({
  report,
  code,
  full,
  showRange,
  signals,
}: {
  report?: Report;
  code: string;
  full: boolean;
  showRange: () => void;
  signals?: boolean;
}) {
  const [history, setHistory] = useState<Bar[]>();
  const [recent, setRecent] = useState<Bar[]>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const end = report?.asof ?? shanghaiDay.format(new Date());
  const bars = full
    ? history
    : report
      ? (report.bars[code] ?? emptyBars)
      : recent;
  useEffect(() => {
    if (bars) return;
    let active = true;
    setError("");
    const request = full
      ? invoke<Bar[]>("stock_history", { code, end })
      : invoke<Bar[]>("member_quote", { code });
    request
      .then((rows) => {
        if (active) (full ? setHistory : setRecent)(rows);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [bars, code, end, full, attempt]);
  if (!bars)
    return (
      <CardContent>
        {error ? (
          <RequestError
            title={full ? "无法读取完整日线" : "无法读取近期行情"}
            error={error}
            retry={() => retry((n) => n + 1)}
          >
            {full && (
              <Button variant="outline" size="sm" onClick={showRange}>
                {report ? "查看回测区间" : "查看近期行情"}
              </Button>
            )}
          </RequestError>
        ) : (
          <Skeleton
            role="status"
            className="flex min-h-80 items-center justify-center gap-2"
          >
            <Spinner />
            {full ? "正在读取完整日线…" : "正在读取近期行情…"}
          </Skeleton>
        )}
      </CardContent>
    );
  const first = report && !full ? report.equity[0]?.date : bars[0]?.date;
  const start = bars.findIndex((b) => first !== undefined && b.date >= first);
  if (start < 0)
    return (
      <CardContent>
        <Empty>
          <EmptyHeader>
            <EmptyDescription>
              {report && !full
                ? "本次回测没有该标的的日线"
                : "该标的暂无日线记录"}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </CardContent>
    );
  return (
    <HistoryChart
      key={full ? "full" : "range"}
      report={report}
      code={code}
      signals={signals}
      bars={bars}
      start={start}
      full={full}
    />
  );
}

function HistoryChart({
  report,
  code,
  signals,
  bars,
  start,
  full,
}: {
  report?: Report;
  code: string;
  signals?: boolean;
  bars: Bar[];
  start: number;
  full: boolean;
}) {
  const source = useMemo(() => bars.slice(start), [bars, start]);
  const { visible, range, change, pan, zoom, focus, latest } = useCandleWindow(
    source,
    () => lastYear(source),
  );
  const averages = useMemo(
    () => [60, 90, 120].map((period) => average(bars, period)),
    [bars],
  );
  const from = start + range.startIndex;
  const lines = useMemo(() => {
    const [ma60, ma90, ma120] = averages.map((values) =>
      values.slice(from, from + visible.length),
    );
    return { ma60, ma90, ma120 };
  }, [averages, from, visible.length]);
  const events = useMemo(() => {
    if (!report) return [];
    const dates = new Set(source.map((b) => b.date));
    return report.events
      .filter(
        (e) =>
          e.code === code &&
          dates.has(e.day) &&
          (signals
            ? e.kind === "买点成立" || e.kind === "卖点成立"
            : e.kind === "模拟买入" || e.kind === "模拟卖出"),
      )
      .concat(
        report.skipped.filter(
          (e) => e.code === code && dates.has(e.day) && e.kind === "资金不足",
        ),
      )
      .sort((a, b) => a.day.localeCompare(b.day));
  }, [report, source, code, signals]);
  const [selected, setSelected] = useState<Entry>();
  useEffect(() => setSelected(undefined), [signals]);
  const trade =
    selected && report ? markerTrade(report.trades, selected) : undefined;
  const markerOptions = useMemo(
    () =>
      events
        .map((e) => ({
          id: markerId(e),
          title: e.day,
          detail: eventLabel(e.kind),
        }))
        .reverse(),
    [events],
  );
  function chooseMarker(id: string) {
    const event = events.find((e) => markerId(e) === id);
    if (event) {
      setSelected(event);
      focus(event.day);
    }
  }
  return (
    <>
      <CardContent className="historyCanvas flex min-w-0 flex-1 flex-col gap-2">
        <PricePlot
          bars={visible}
          name={code}
          averages={lines}
          previousClose={bars[from - 1]?.close}
          events={events}
          selected={selected}
          anchor={trade?.anchor.date}
          marked={selected?.day}
          onEvent={setSelected}
          legend={
            report && (
              <div className="ml-auto flex gap-2" aria-label="本次回测标记">
                <Badge variant="buy">{signals ? "买点" : "买入"}</Badge>
                <Badge variant="sell">{signals ? "卖点" : "卖出"}</Badge>
                <Badge variant="warning">资金不足</Badge>
              </div>
            )
          }
        />
        <CandleOverview bars={source} range={range} change={change} />
      </CardContent>
      <CardFooter className="historyFoot @container flex-wrap justify-between gap-3">
        <CardDescription className="basis-full @4xl:basis-auto @4xl:mr-auto">
          {report && (full ? "未复权 · 回测标记 · " : "回测快照 · ")}
          {visible[0].date} — {visible.at(-1)!.date}　·　{visible.length} 根日线
          {report && "　·　共 " + events.length + " 个标记"}
        </CardDescription>
        {report && (
          <ReviewPicker
            label="选择复盘标记"
            search="搜索日期或买卖类型…"
            placeholder={events.length ? "选择复盘标记" : "暂无复盘标记"}
            value={selected ? markerId(selected) : ""}
            options={markerOptions}
            select={chooseMarker}
          />
        )}
        <CandleControls
          disabled={source.length < 2}
          pan={pan}
          zoomIn={() => zoom(0.7, selected?.day)}
          zoomOut={() => zoom(1.4, selected?.day)}
        >
          <ButtonGroup aria-label="切换可视范围">
            <Button
              variant="outline"
              size="sm"
              disabled={range.endIndex === source.length - 1}
              onClick={latest}
            >
              最新
            </Button>
            {(report || full) && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => change(lastYear(source))}
              >
                近一年
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                change({ startIndex: 0, endIndex: source.length - 1 })
              }
            >
              全览
            </Button>
          </ButtonGroup>
        </CandleControls>
      </CardFooter>
      {report && selected && (
        <MarkerReview
          event={selected}
          trade={trade}
          report={report}
          close={() => setSelected(undefined)}
        />
      )}
      {report && full && report.basis && report.basis.version >= 6 && report.basis.version <= 8 && (
        <CardFooter>
          <Badge variant="warning">旧版回测使用前复权价，成交标记与未复权日线可能不同</Badge>
        </CardFooter>
      )}
    </>
  );
}
