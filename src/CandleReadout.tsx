import { type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { type Bar, px } from "./types";

export function CandleReadout({
  bar,
  previousClose,
}: {
  bar?: Bar;
  previousClose?: number;
}) {
  const change =
    bar && previousClose != null && previousClose > 0
      ? (bar.close / previousClose - 1) * 100
      : undefined;
  return (
    <div
      className="candleReadout flex flex-wrap items-center gap-x-4 gap-y-2 text-sm tabular-nums"
      aria-label="日 K 行情"
    >
      <Badge variant="outline">
        <time dateTime={bar?.date}>{bar?.date ?? "—"}</time>
      </Badge>
      <span>
        <span className="text-muted-foreground">开盘价</span>{" "}
        {bar ? px(bar.open) : "—"}
      </span>
      <span>
        <span className="text-muted-foreground">收盘价</span>{" "}
        {bar ? px(bar.close) : "—"}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="inline-flex items-center gap-1 text-muted-foreground"
          >
            涨跌幅
            <Badge
              variant={change ? (change > 0 ? "buy" : "sell") : "secondary"}
            >
              {change == null
                ? "—"
                : (change > 0 ? "+" : "") + change.toFixed(2) + "%"}
            </Badge>
          </span>
        </TooltipTrigger>
        <TooltipContent>相对上一交易日收盘价</TooltipContent>
      </Tooltip>
      <span>
        <span className="text-muted-foreground">最高价</span>{" "}
        {bar ? px(bar.high) : "—"}
      </span>
      <span>
        <span className="text-muted-foreground">最低价</span>{" "}
        {bar ? px(bar.low) : "—"}
      </span>
    </div>
  );
}

export function CandleControls({
  pan,
  zoomIn,
  zoomOut,
  disabled,
  children,
}: {
  pan?: (offset: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  disabled: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {pan && (
        <ButtonGroup aria-label="平移日线">
          {[-10, 10].map((offset) => {
            const Icon = offset < 0 ? ChevronLeft : ChevronRight;
            const label = offset < 0 ? "向前平移十根日线" : "向后平移十根日线";
            return (
              <Tooltip key={offset}>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={label}
                    disabled={disabled}
                    onClick={() => pan(offset)}
                  >
                    <Icon data-icon="inline-start" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            );
          })}
        </ButtonGroup>
      )}
      <ButtonGroup aria-label="缩放日线">
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={zoomIn}
        >
          <ZoomIn data-icon="inline-start" />
          放大
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={zoomOut}
        >
          <ZoomOut data-icon="inline-start" />
          缩小
        </Button>
      </ButtonGroup>
      {children}
    </div>
  );
}
