import type { Allocation, BalanceDraft } from "./types";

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

export function allocationLabel({ target, threshold }: Allocation) {
  if (!target) return "待填写";
  return threshold === 0
    ? target + "% · 仅建仓"
    : target + "% ± " + threshold + " 个百分点";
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

export function limits({ target, threshold }: Allocation) {
  if (!validPercent(target) || !validThreshold(threshold)) return "—";
  if (threshold === 0) return "仅建仓";
  const low = Math.round((target - threshold) * 100) / 100;
  const high = Math.round((target + threshold) * 100) / 100;
  return (
    [low >= 0 ? "≤ " + low + "%" : "", high <= 100 ? "≥ " + high + "%" : ""]
      .filter(Boolean)
      .join(" 或 ") || "无法触发"
  );
}
