import { useLayoutEffect, useRef, useState } from "react";
import { PanelHead } from "./Sheets";
import { SignalRow } from "./SignalRow";
import type { DaySignal, SignalRequest } from "./monitorSignals";
import { reason, type Entry, type Monitor } from "./types";

const sides = ["全部", "买点", "卖点"] as const;
export function TodaySignals({
  monitors,
  signals,
  day,
  loaded,
  request,
  showChart,
}: {
  monitors: Monitor[];
  signals: DaySignal[];
  day: string;
  loaded: boolean;
  request?: SignalRequest;
  showChart: (id: number, event: Entry) => void;
}) {
  const [scope, setScope] = useState("");
  const [side, setSide] = useState<string>("全部");
  const [expanded, expand] = useState(request?.key ?? "");
  const list = useRef<HTMLDivElement>(null);
  const target = useRef(request ? (request.key ?? "all") : null);
  const allButton = useRef<HTMLButtonElement>(null);
  const [range, setRange] = useState({ first: 0, last: 0, more: false });
  const portfolio = monitors.some((m) => String(m.portfolio.id) === scope)
    ? scope
    : "";
  const scoped = signals.filter(
    (s) => !portfolio || String(s.portfolio.id) === portfolio,
  );
  const matches = (s: DaySignal, filter: string) =>
    filter === "全部" || s.event.kind.startsWith(filter);
  const visible = scoped.filter((s) => matches(s, side));
  const pending = monitors.some(
    (m) =>
      (!portfolio || String(m.portfolio.id) === portfolio) &&
      (m.error || m.asof !== day),
  );
  function measure() {
    const box = list.current;
    if (!box || !box.clientHeight) return;
    if (target.current) {
      const row = Array.from(box.children).find(
        (el) => el.getAttribute("data-signal") === target.current,
      );
      const node =
        row?.querySelector("button") ??
        (target.current === "all" ? allButton.current : null);
      if (node?.getClientRects().length) {
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: "nearest" });
        target.current = null;
      }
    }
    const bounds = box.getBoundingClientRect();
    let first = 0,
      last = 0;
    Array.from(box.children).forEach((row, i) => {
      if (!row.hasAttribute("data-signal")) return;
      const rect = row.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) {
        if (!first) first = i + 1;
        last = i + 1;
      }
    });
    const more = box.scrollHeight - box.clientHeight - box.scrollTop > 1;
    setRange((old) =>
      old.first === first && old.last === last && old.more === more
        ? old
        : { first, last, more },
    );
  }
  useLayoutEffect(() => {
    const box = list.current!;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    list.current!.scrollTop = 0;
  }, [portfolio, side, day]);
  useLayoutEffect(() => {
    measure();
  }, [signals, expanded, portfolio, side, request]);
  return (
    <>
      <PanelHead title="今日信号" meta={loaded ? signals.length + " 条" : undefined}>
        <time dateTime={day}>{day.slice(5).replace("-", " 月 ")} 日</time>
      </PanelHead>
      <div className="dayFilters">
        {sides.map((s) => (
          <button
            ref={s === "全部" ? allButton : undefined}
            key={s}
            aria-pressed={side === s}
            onClick={() => {
              setSide(s);
              expand("");
            }}
          >
            {s} {scoped.filter((item) => matches(item, s)).length}
          </button>
        ))}
        <div className="dayScope">
          <select
            aria-label="今日信号组合"
            value={portfolio}
            onChange={(e) => {
              setScope(e.target.value);
              expand("");
            }}
          >
            <option value="">全部监控组合</option>
            {monitors.map((m) => (
              <option key={m.portfolio.id} value={m.portfolio.id}>
                {m.portfolio.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div
        className="todaySignals"
        ref={list}
        onScroll={measure}
        aria-label="今日信号列表"
      >
        {visible.map((s) => (
          <div key={s.key} data-signal={s.key}>
            <SignalRow
              signal={s}
              expanded={expanded === s.key}
              onClick={() => expand(expanded === s.key ? "" : s.key)}
            />
            {expanded === s.key && (
              <div className="signalReason">
                <p>{reason(s.event.why)}</p>
                {s.event.kind === "买点成立" && (
                  <p>收盘确认，下一交易日可买入。</p>
                )}
                <button onClick={() => showChart(s.portfolio.id, s.event)}>
                  查看信号日 K 线
                </button>
              </div>
            )}
          </div>
        ))}
        {!visible.length && (
          <p className="empty">
            {!loaded
              ? "正在读取收盘信号…"
              : !monitors.length
                ? "暂无开启监控的组合"
                : scoped.length
                  ? "当前筛选无对应信号"
                  : pending
                    ? "暂无今日已确认信号"
                    : "今日未触发买卖点"}
          </p>
        )}
      </div>
      <div className="dayRange">
        <span>
          {visible.length && range.first
            ? `第 ${range.first}–${range.last} 条 / `
            : ""}
          共 {visible.length} 条
        </span>
        {range.more && <span>向下滚动查看更多 ↓</span>}
      </div>
    </>
  );
}
