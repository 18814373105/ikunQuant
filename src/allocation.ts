import type { Allocation, BalanceDraft, BalancePlan, BalanceReportData } from "./types";

type Targets = BalanceDraft["allocations"];

// A blank threshold means the position is held after initial allocation.
export function allocationsFor(
  members: BalanceDraft["members"],
  existing: Targets,
) {
  return Object.fromEntries(
    members.map(({ code }) => [
      code,
      existing[code] ?? { target: 0, threshold: 0 },
    ]),
  );
}

export function distribute(
  members: BalanceDraft["members"],
  existing: Targets,
): Targets {
  const count = members.length;
  const units = Math.floor(10000 / count);
  return Object.fromEntries(
    members.map(({ code }, i) => [
      code,
      {
        ...existing[code],
        target: (units + (i < 10000 % count ? 1 : 0)) / 100,
      },
    ]),
  );
}

export function validPercent(value: number) {
  return (
    Number.isFinite(value) &&
    value > 0 &&
    value <= 100 &&
    Number(value.toFixed(2)) === value
  );
}

export function validThreshold(value: number) {
  return value === 0 || validPercent(value);
}

export function allocationLabel({ target, threshold }: Allocation, archivedRules?: string) {
  if (!target) return "待填写";
  if (!threshold) return target + "% · 仅建仓";
  return target + "% · " + (archivedRules ? "偏离值 " + threshold : "相对 ±" + threshold + "%");
}

export function allocationTotals(allocations: Targets) {
  const values = Object.values(allocations);
  const units = values.reduce(
    (n, value) => n + Math.round(value.target * 100),
    0,
  );
  const incomplete = values.filter(
    (x) => !validPercent(x.target) || !validThreshold(x.threshold),
  ).length;
  return {
    total: units / 100,
    cash: (10000 - units) / 100,
    incomplete,
    valid: units <= 10000 && !incomplete && values.length >= 2,
  };
}

// Two percentage inputs with two decimals give up to six decimals in points.
export const precisePercent = (n: number) => Number(n.toFixed(6)) + "%";

export function limits({ target, threshold }: Allocation) {
  if (!validPercent(target) || !validThreshold(threshold)) return "—";
  if (threshold === 0) return "仅建仓";
  const band = (target * threshold) / 100;
  const low = Number((target - band).toFixed(6));
  const high = Number((target + band).toFixed(6));
  return "≤ " + low + "%" + (high <= 100 ? " 或 ≥ " + high + "%" : "");
}

// Use the same closing snapshot for every member, including orders filled on different days.
export function reviewPlan(report: BalanceReportData, plan: BalancePlan) {
  const { equity, balance } = report;
  const initial = plan.kind === "initial";
  let bought = 0, sold = 0, buys = 0, sells = 0, costs = 0;
  let lastFill = "";
  for (const o of plan.orders) {
    if (o.qty && o.day && o.day > lastFill) lastFill = o.day;
  }
  const before = balance.weights[equity.findIndex((p) => p.date === plan.date)];
  const after = balance.weights[equity.findIndex((p) => p.date === lastFill)];
  const rows = plan.orders.map((o) => {
    const gross = o.qty && o.day && o.price != null ? o.qty * o.price : null;
    if (gross !== null) {
      if (o.amount > 0) {
        bought += gross;
        buys++;
      } else {
        sold += gross;
        sells++;
      }
      costs += o.costs ?? 0;
    }
    return { order: o, before: initial ? 0 : before?.[o.code], after: after?.[o.code], gross };
  });
  rows.sort((a, b) =>
    Number(b.order.triggered) - Number(a.order.triggered) ||
    Number(a.gross === null) - Number(b.gross === null) ||
    Math.sign(a.order.amount) - Math.sign(b.order.amount)
  );
  return { bought, sold, buys, sells, costs, lastFill, rows };
}
