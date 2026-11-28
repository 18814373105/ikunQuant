import { cname, eventSide, px } from "./types";
import type { MonitorSignal } from "./monitorSignals";
import "./signalRow.css";

export function SignalRow({
  signal,
  expanded,
  onClick,
}: {
  signal: MonitorSignal;
  expanded?: boolean;
  onClick: () => void;
}) {
  const { event, portfolio } = signal;
  return (
    <button
      type="button"
      className="daySignalRow"
      aria-expanded={expanded}
      onClick={onClick}
    >
      <b className={"signalBadge " + eventSide(event.kind)}>
        {event.kind.slice(0, 2)}
      </b>
      <span className="signalInstrument">
        <strong>{cname(portfolio, event.code)}</strong>
        <small>
          {event.code} · {portfolio.name}
        </small>
      </span>
      <span className="signalPrice">
        {px(event.price)}
        {expanded === undefined && <small><time dateTime={event.day}>{event.day.slice(5)}</time> 收盘</small>}
      </span>
      {expanded !== undefined && (
        <span className="signalChevron" aria-hidden="true">
          {expanded ? "⌄" : "›"}
        </span>
      )}
    </button>
  );
}
