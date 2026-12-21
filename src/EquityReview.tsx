import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Toggle } from "@/components/ui/toggle";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Separator } from "@/components/ui/separator";
import { CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Badge } from "@/components/ui/badge";
import { ChevronRight, Focus } from "lucide-react";
import { EquityPlot, EquityReadout } from "./EquityPlot";
import { RequestError } from "./RequestError";
import { Button } from "@/components/ui/button";
import { useState, useMemo, useEffect, type ReactNode } from "react";
import {
  type Report,
  type ResearchReport,
  type Trade,
  tradeValue,
  money,
  cname,
  color,
} from "./types";
import { drawdown, drawdownPercent, holdCurve, metrics } from "./experimentMetrics";

import { invoke } from "./api";
import { PanelHead, signed } from "./Sheets";
export function EquityReview({
  r,
  extraAction,
  onTrade,
  buyAndHold: hold,
  seriesName = r.portfolio.name,
  title = "回测权益走势",
}: {
  r:
    | ResearchReport
    | {
        equity: Report["equity"];
        portfolio: Pick<Report["portfolio"], "name" | "capital" | "members">;
      };
  title?: string;
  seriesName?: string;
  extraAction?: ReactNode;
  buyAndHold?: Report["equity"];
  onTrade?: (t: Trade) => void;
}) {
  const points = r.equity,
    n = points.length;
  const episode = useMemo(() => drawdown(points), [points]);
  const { from, trough, depth, recovery } = episode;
  const [focused, setFocused] = useState(false);
  const [day, setDay] = useState(n - 1),
    [hover, setHover] = useState<number | null>(null);
  const i = Math.min(n - 1, day),
    point = points[i],
    last = points[n - 1];
  const research = "bars" in r;
  const passiveAccount = "balance" in r ? r.balance.hold : "hold" in r ? r.hold : undefined;
  const [showPassive, setShowPassive] = useState(true);
  const indexOnly = research && !hold && !passiveAccount?.length;
  const stored = "basis" in r ? r.basis?.benchmark : undefined;
  const [symbol, setSymbol] = useState(
    hold ? "hold" : stored ? "sh000001" : "sh000300",
  );
  const [unit, setUnit] = useState<"%" | "元">("%");
  const [liveQuotes, setQuotes] = useState<Record<string, number>>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const firstDate = points[0].date,
    lastDate = last.date;
  const frozen = symbol === "sh000001" ? stored : undefined;
  const quotes = frozen ?? liveQuotes;
  useEffect(() => {
    let active = true;
    setQuotes(undefined);
    setError("");
    if (frozen) {
      setStatus(
        frozen[firstDate] ? "" : "实验快照缺少首日上证指数收盘价，无法比较",
      );
      return;
    }
    if (!symbol || symbol === "hold") {
      setStatus("");
      return;
    }
    setStatus("正在读取指数…");
    invoke<Record<string, number>>("benchmark_closes", {
      symbol,
      start: firstDate,
      end: lastDate,
    })
      .then((data) => {
        if (!active) return;
        setQuotes(data);
        setStatus(data[firstDate] ? "" : "缺少起始日收盘，无法比较");
      })
      .catch((cause) => {
        if (active) {
          setError(String(cause));
          setStatus("");
        }
      });
    return () => {
      active = false;
    };
  }, [symbol, firstDate, lastDate, attempt, frozen]);
  const capital = r.portfolio.capital;
  const original = useMemo(
    () => (research ? metrics(points, capital) : null),
    [research, points, capital],
  );
  const percent = unit === "%";
  const base = quotes?.[firstDate];
  const benchmark = useMemo(() => {
    if (symbol === "hold" && hold) return holdCurve(points, hold, capital, percent);
    return points.map((p) => {
      const close = quotes?.[p.date];
      if (!base || !close) return null;
      return percent ? (close / base - 1) * 100 : (capital * close) / base;
    });
  }, [points, quotes, base, capital, percent, symbol, hold]);
  const readIndex = hover !== null && points[hover] ? hover : i;
  const selected = points[readIndex];
  const strategyValue = percent
    ? (selected.value / capital - 1) * 100
    : selected.value;
  const benchmarkValue = benchmark[readIndex];
  const delta = benchmarkValue === null ? null : strategyValue - benchmarkValue;
  const passive = useMemo(
    () => showPassive && passiveAccount?.length
      ? holdCurve(points, passiveAccount, capital, percent)
      : undefined,
    [showPassive, passiveAccount, points, capital, percent],
  );
  const heldValue = passive?.[readIndex];
  const vsHold = heldValue == null ? null : strategyValue - heldValue;
  const valueLabel = (v: number | null) =>
    v === null ? "—" : percent ? signed(v) + "%" : "¥" + money(v);
  const csi = research ? "沪深300 · 联网" : "沪深300";
  const shanghai = research
    ? stored
      ? "上证指数 · 快照"
      : "上证指数 · 联网"
    : "上证指数";
  const indexName =
    symbol === "hold" ? "买入并持有" : symbol === "sh000300" ? csi : shanghai;

  const involved = useMemo(
    () =>
      onTrade && "bars" in r
        ? r.trades
            .filter(
              (t) =>
                t.bought <= point.date && (!t.sold || t.sold >= point.date),
            )
            .map((t) => {
              const mark = r.bars[t.code]?.findLast(
                (b) => b.date <= point.date,
              )?.close;
              return {
                t,
                v: tradeValue(t, t.sold === point.date ? t.exit : (mark ?? t.price), point.date),
              };
            })
            .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
        : [],
    [r, point.date, onTrade],
  );
  return (
    <section className="researchchart flex min-h-0 flex-1 flex-col gap-4 overflow-auto [&_.equityPlot]:min-h-56">
      <PanelHead title={title}>
        {extraAction}
        {!!passiveAccount?.length && (
          <Label
            className="mr-2 h-8 cursor-pointer whitespace-nowrap font-control"
            title={"balance" in r
              ? "按首次实际建仓持有至回测结束，保留余款，不再调仓"
              : "本金等分且不超过单只上限，各标的首次可买时按整手买入，余款留作现金"}
          >
            买入并持有
            <Switch checked={showPassive} onCheckedChange={setShowPassive} />
          </Label>
        )}
        <Select
          value={symbol || "none"}
          onValueChange={(value) => {
            setQuotes(undefined);
            setSymbol(value === "none" ? "" : value);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-30 font-control"
            aria-label={indexOnly ? "指数基准" : hold ? "对照基准" : "对比指数"}
          >
            <SelectValue>
              {symbol === "sh000300" ? "沪深300" : symbol === "sh000001" ? "上证指数" : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {!indexOnly && (
              <SelectGroup>
                <SelectItem value="none">{passiveAccount ? "不对比指数" : "不对比"}</SelectItem>
                {hold && <SelectItem value="hold">买入并持有</SelectItem>}
              </SelectGroup>
            )}
            {hold && <SelectSeparator />}
            <SelectGroup>
              {hold && <SelectLabel>指数基准</SelectLabel>}
              <SelectItem value="sh000300">{csi}</SelectItem>
              <SelectItem value="sh000001">{shanghai}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="权益图单位"
          value={unit}
          onValueChange={(u) => {
            if (u === "%" || u === "元") setUnit(u);
          }}
        >
          <ToggleGroupItem value="%" title="收益率（%）">收益率</ToggleGroupItem>
          <ToggleGroupItem value="元" title="权益金额（元）">金额</ToggleGroupItem>
        </ToggleGroup>
      </PanelHead>
      {"hold_error" in r && r.hold_error && (
        <CardContent>
          <Alert variant="warning"><AlertDescription>
            买入并持有对照不可用 · {r.hold_error}
          </AlertDescription></Alert>
        </CardContent>
      )}
      {original && (
        <>
          <CardContent className="ddStats grid grid-cols-2 items-center gap-3 tabular-nums @xl:grid-cols-4 [&_b]:block [&_b]:text-xl [&_b]:font-semibold">
            <div>
              <small>累计收益率</small>
              <b className={color(original.total)}>
                {signed(original.total * 100)}%
              </b>
            </div>
            <div>
              <small>年化收益率</small>
              <b className={color(original.annual ?? 0)}>
                {original.annual === null
                  ? "—"
                  : signed(original.annual * 100) + "%"}
              </b>
            </div>
            <div>
              <small>最大回撤</small>
              <b>{drawdownPercent(original.drawdown)}</b>
            </div>
            <div>
              <small>峰谷损失 / 元</small>
              <b>{money(episode.amount)}</b>
            </div>
          </CardContent>
          <CardContent className="flex flex-wrap items-center justify-between gap-2">
            <small>
              {firstDate} 至 {lastDate}
            </small>
            <Toggle
              variant="outline"
              size="sm"
              disabled={!depth}
              pressed={focused}
              onPressedChange={(active) => {
                setFocused(active);
                setHover(null);
                setDay(active ? trough : n - 1);
              }}
            >
              <Focus data-icon="inline-start" />
              {focused ? "收起回撤详情" : "定位最大回撤"}
            </Toggle>
          </CardContent>
          <Separator />
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-6 text-sm tabular-nums">
        <span className="flex items-center gap-1.5">
          <i className="size-2 rounded-sm bg-primary" />
          <span className="max-w-32 truncate">{seriesName}</span>
          <strong>{valueLabel(strategyValue)}</strong>
        </span>
        {passive && (
          <>
            <span className="flex items-center gap-1.5">
              <i className="w-5 border-t-2 border-dashed border-negative" />
              买入并持有
              <strong>{valueLabel(passive[readIndex])}</strong>
            </span>
            {vsHold !== null && (
              <span className="flex items-center gap-1.5">
                较持有<strong className={color(vsHold)}>
                  {signed(vsHold)}{percent ? " 个百分点" : " 元"}
                </strong>
              </span>
            )}
          </>
        )}
        {symbol && (
          <>
            <span className="flex items-center gap-1.5">
              <i className="size-2 rounded-sm bg-warning" />
              {indexName}
              <strong>{valueLabel(benchmarkValue)}</strong>
            </span>
            <span className="flex items-center gap-1.5">
              {passive ? "较指数" : percent ? "收益差" : "权益差"}
              <strong className={delta === null ? undefined : color(delta)}>
                {delta === null
                  ? "—"
                  : signed(delta) + (percent ? " 个百分点" : " 元")}
              </strong>
            </span>
          </>
        )}
      </div>
      <EquityPlot
        points={points}
        capital={capital}
        percent={percent}
        benchmark={symbol ? benchmark : undefined}
        passive={passive}
        indexName={indexName}
        episode={research ? episode : undefined}
        focused={focused}
        index={readIndex}
        onHover={setHover}
        onLock={setDay}
      />
      {symbol && (status || benchmarkValue === null) && (
        <CardContent>
          {error ? (
            <RequestError
              title="无法读取对比指数"
              error={error}
              retry={() => retry((n) => n + 1)}
            />
          ) : status === "正在读取指数…" ? (
            <div
              className="flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner />
              {status}
            </div>
          ) : (
            <Alert variant="warning" className="py-2">
              <AlertDescription className="flex items-center gap-3">
                {status ||
                  (symbol === "hold"
                    ? "该日缺少买入并持有估值"
                    : "该日缺少指数收盘价")}
                {status && !frozen && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => retry((a) => a + 1)}
                  >
                    重试
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      )}
      <EquityReadout
        point={selected}
        pinned={i !== n - 1}
        reset={() => setDay(n - 1)}
      />
      {focused && (
        <CardContent className="ddStages grid grid-cols-3 gap-3 text-sm [&_b]:my-1 [&_b]:block [&_b]:font-mono [&_span]:text-muted-foreground">
          <div>
            <small>前高</small>
            <b>{points[from].date}</b>
            <span>¥{money(points[from].value)}</span>
          </div>
          <div>
            <small>谷底</small>
            <b>{points[trough].date}</b>
            <span>
              ¥{money(points[trough].value)} · 下行 {trough - from} 个交易日
            </span>
          </div>
          <div>
            <small>收复前高</small>
            <b>{recovery < 0 ? "尚未收复" : points[recovery].date}</b>
            <span>
              {recovery < 0
                ? "截至回测期末"
                : "谷底后 " + (recovery - trough) + " 个交易日"}
            </span>
          </div>
        </CardContent>
      )}
      {onTrade && (
        <>
          <Separator />
          <Accordion type="single" collapsible className="px-6">
            <AccordionItem value="exposure">
              <AccordionTrigger className="items-center py-3">
                <span className="flex items-center gap-2">
                  持仓与成交 <Badge variant="secondary">{point.date}</Badge>{" "}
                  <small className="text-muted-foreground">
                    收盘持仓 {point.held.length} 只
                  </small>
                </span>
              </AccordionTrigger>
              <AccordionContent>
                {involved.map(({ t, v }) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full justify-between"
                    key={t.code + t.bought}
                    onClick={() => onTrade(t)}
                  >
                    <span>
                      {cname(r.portfolio, t.code)}　
                      <small>
                        {t.sold === point.date ? "当日平仓" : "持仓中"}
                      </small>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className={color(v)}>{signed(v)}</span>
                      <ChevronRight data-icon="inline-end" />
                    </span>
                  </Button>
                ))}
                {!involved.length && (
                  <Empty className="p-3 md:p-3">
                    <EmptyDescription>当日无持仓或平仓记录</EmptyDescription>
                  </Empty>
                )}
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </>
      )}
    </section>
  );
}
