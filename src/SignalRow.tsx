import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemMedia,
  ItemContent,
  ItemTitle,
  ItemDescription,
  ItemActions,
} from "@/components/ui/item";
import type { StrategySignal } from "./types";
import { signalKinds, signalStatuses, signalSubject } from "./monitorSignals";

export function SignalKind({ kind }: { kind: StrategySignal["kind"] }) {
  return (
    <Badge variant={kind === "buy" || kind === "sell" ? kind : "secondary"}>
      {signalKinds[kind]}
    </Badge>
  );
}

export function SignalStatus({ status }: { status: StrategySignal["status"] }) {
  return (
    <Badge
      variant={
        status === "filled"
          ? "success"
          : status === "cancelled"
            ? "secondary"
            : "warning"
      }
    >
      {signalStatuses[status]}
    </Badge>
  );
}

export function SignalRow({ signal: s }: { signal: StrategySignal }) {
  return (
    <Item size="sm" className="min-w-0 flex-1 flex-nowrap p-0">
      <ItemMedia>
        <SignalKind kind={s.kind} />
      </ItemMedia>
      <ItemContent className="w-0">
        <ItemTitle className="max-w-full">
          <span className="truncate">{signalSubject(s)}</span>
        </ItemTitle>
        <ItemDescription>
          <span className="block truncate">
            {s.event && s.event.code + " · "}
            {s.portfolio_name}
          </span>
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <ItemContent className="items-end tabular-nums">
          <ItemTitle>
            {s.status === "filled" ? "模拟成交" : signalStatuses[s.status]}
          </ItemTitle>
          <ItemDescription>
            {!s.read && "未读 · "}
            <time dateTime={s.day}>{s.day.slice(5)}</time>
          </ItemDescription>
        </ItemContent>
      </ItemActions>
    </Item>
  );
}
