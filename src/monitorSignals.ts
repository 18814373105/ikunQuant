import type { Entry, Monitor, Portfolio } from "./types";

export const shanghaiDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
});
export type DaySignal = { portfolio: Portfolio; event: Entry; key: string };
export type SignalRequest = { sequence: number; key: string | null };

export function todaySignals(monitors: Monitor[], day: string): DaySignal[] {
  return monitors.flatMap(({ portfolio, events }) =>
    events
      .filter(
        (e) =>
          e.day === day && (e.kind === "买点成立" || e.kind === "卖点成立"),
      )
      .map((event) => ({
        portfolio,
        event,
        key: [
          portfolio.id,
          portfolio.started,
          day,
          event.code,
          event.kind,
        ].join("/"),
      })),
  );
}
