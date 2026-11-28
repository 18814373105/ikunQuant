import type { Entry, Monitor, Portfolio } from "./types";

export const shanghaiDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
});
export type MonitorSignal = { portfolio: Portfolio; event: Entry; key: string };
export type SignalRequest = { sequence: number; key: string | null };

export function recentSignals(monitors: Monitor[]): MonitorSignal[] {
  return monitors.flatMap(({ portfolio, events }) =>
    events.map((event) => ({
      portfolio,
      event,
      key: [portfolio.id, portfolio.started, event.day, event.code, event.kind].join("/"),
    })),
  ).sort((a, b) =>
    b.event.day.localeCompare(a.event.day) ||
    a.portfolio.id - b.portfolio.id ||
    a.event.code.localeCompare(b.event.code) ||
    a.event.kind.localeCompare(b.event.kind),
  );
}
