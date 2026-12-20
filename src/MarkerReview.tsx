import { ChevronUp, Info } from "lucide-react";
import { useEffect, useRef } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import {
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { signed } from "./Sheets";
import { tradeEvidence } from "./tradeEvidence";
import { returnPct } from "./tradeSort";
import {
  type Entry,
  type Report,
  type Trade,
  color,
  eventLabel,
  pnl,
  px,
  reason,
} from "./types";

export function markerTrade(trades: Trade[], event: Entry) {
  return trades.find((t) => {
    if (t.code !== event.code) return false;
    switch (event.kind) {
      case "买点成立":
        return t.signal.date === event.day;
      case "模拟买入":
        return t.bought === event.day;
      case "卖点成立":
        return t.exit_signal?.date === event.day;
      case "模拟卖出":
        return t.sold === event.day;
      default:
        return false;
    }
  });
}

export function MarkerReview({
  event,
  trade,
  report,
  close,
}: {
  event: Entry;
  trade?: Trade;
  report: Report;
  close: () => void;
}) {
  const details = useRef<HTMLDivElement>(null);
  useEffect(() => {
    details.current?.scrollIntoView({ block: "nearest" });
  }, [event]);
  const steps = trade
    ? tradeEvidence(trade, report.portfolio.giveback).steps
    : [];
  const entrySignal = steps.find((s) => s.id === "signal");
  const exit = steps.find((s) => s.id === "sell-signal");
  const skipped =
    !trade &&
    event.kind === "买点成立" &&
    report.skipped.find(
      (e) =>
        e.kind === "资金不足" && e.code === event.code && e.why === event.day,
    );
  return (
    <>
      <Separator />
      <CardHeader className="markerReview">
        <CardTitle>本笔复盘</CardTitle>
        <CardDescription className="flex items-center gap-2">
          <time dateTime={event.day}>{event.day}</time>
          <Badge variant="secondary">{eventLabel(event.kind)}</Badge>
        </CardDescription>
        <CardAction className="flex items-center gap-4">
          {trade && (
            <CardDescription className="flex items-center gap-2">
              {trade.sold ? "已实现收益率" : "期末浮动收益率"}
              <strong className={color(pnl(trade))}>
                {signed(returnPct(trade))}%
              </strong>
            </CardDescription>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={close}
            aria-label="收起本笔复盘"
          >
            收起
            <ChevronUp data-icon="inline-end" />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent
        ref={details}
        aria-label="本笔复盘"
        className="@container flex flex-col gap-4"
      >
        {trade ? (
          <>
            <ItemGroup className="grid grid-cols-3 gap-2 @3xl:grid-cols-5">
              {steps.map((s) => (
                <Item key={s.id} variant="muted" size="sm">
                  <ItemContent>
                    <ItemTitle>{s.title}</ItemTitle>
                    <ItemDescription>
                      <time dateTime={s.date}>{s.date}</time>
                    </ItemDescription>
                    <span>{px(s.price)}</span>
                  </ItemContent>
                </Item>
              ))}
              {!trade.sold && (
                <Item variant="muted" size="sm">
                  <ItemContent>
                    <ItemTitle>
                      {trade.exit_signal ? "待开盘卖出" : "期末持仓"}
                    </ItemTitle>
                    <ItemDescription>{report.asof}</ItemDescription>
                    <span>{px(trade.mark)}</span>
                  </ItemContent>
                </Item>
              )}
            </ItemGroup>
            <CardDescription>
              <p>买入依据　{entrySignal?.detail}</p>
              <p>
                {trade.reason
                  ? "卖出原因　" + (exit?.detail ?? reason(trade.reason))
                  : "期末持仓，未触发卖出。"}
              </p>
            </CardDescription>
          </>
        ) : (
          <Alert role="status">
            <Info />
            <AlertDescription>
              {event.kind === "资金不足" ? (
                <p>
                  {event.why} 买点成立，{event.day} 开盘价 {px(event.price)}{" "}
                  元，资金不足一手。
                </p>
              ) : (
                <>
                  <p>
                    {reason(event.why)}　·　收盘 {px(event.price)}
                  </p>
                  <p>
                    {skipped
                      ? skipped.day + " 资金不足，未成交。"
                      : "无对应成交记录。"}
                  </p>
                </>
              )}
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </>
  );
}
