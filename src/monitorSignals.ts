import type { Monitor, StrategySignal } from "./types";

export const shanghaiDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
});
export const roundTime = (value: string) =>
  new Date(value).toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" });
export const signalKinds = {
  buy: "买入",
  sell: "卖出",
  rebalance: "调仓",
  initial: "首建",
};
export const signalStatuses = {
  pending: "待成交",
  filled: "全部成交",
  partial: "部分成交",
  skipped: "未成交",
  cancelled: "已取消",
};
export const filterKinds = ["全部", "买入", "卖出", "调仓"] as const;
export const matchesKind = (s: StrategySignal, label: string) =>
  label === "全部" ||
  (s.kind === "initial" ? label === "调仓" : signalKinds[s.kind] === label);

export function signalSubject({ event, plan, names }: StrategySignal) {
  if (event) return names[event.code] ?? event.code;
  if (!plan) return "";
  const sell = plan.orders.filter((o) => o.amount < 0).length;
  const buy = plan.orders.filter((o) => o.amount > 0).length;
  return (
    [sell && "减持 " + sell + " 只", buy && "增持 " + buy + " 只"]
      .filter(Boolean)
      .join(" · ") || "无需调整"
  );
}

export function recentSignals(monitors: Monitor[]) {
  return monitors
    .flatMap((m) => m.signals)
    .sort(
      (a, b) =>
        b.day.localeCompare(a.day) ||
        a.portfolio_id - b.portfolio_id ||
        a.key.localeCompare(b.key),
    );
}

// 首次同步只建立基线。当天已经见过的计划，即使因检查失败短暂消失，也不重复提醒。
export function signalNotices() {
  let day: string | undefined;
  const seen = new Set<string>();
  return (monitors: Monitor[], today: string) => {
    const first = day === undefined;
    if (day !== today) seen.clear();
    day = today;
    return recentSignals(monitors).filter((signal) => {
      if (signal.day !== today || seen.has(signal.key)) return false;
      seen.add(signal.key);
      return !first && !signal.read && signal.status !== "cancelled";
    });
  };
}
