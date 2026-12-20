import type { Comparison, Point } from "./types";

export function drawdown(points: Pick<Point, "value">[]) {
  // Compare the same cent amounts displayed in the account, including on recovery.
  const cents = points.map((p) => Math.round(p.value * 100));
  let peak = 0,
    from = 0,
    trough = 0,
    depth = 0;
  const daily = cents.map((value, i) => {
    if (value >= cents[peak]) peak = i;
    const loss = cents[peak] > 0 ? (cents[peak] - value) / cents[peak] : 0;
    if (loss > depth) {
      from = peak;
      trough = i;
      depth = loss;
    }
    return loss;
  });
  const recovery = depth
    ? cents.findIndex((value, i) => i > trough && value >= cents[from])
    : -1;
  return {
    daily,
    from,
    trough,
    depth,
    recovery,
    amount: depth ? (cents[from] - cents[trough]) / 100 : 0,
  };
}

export const drawdownPercent = (loss: number) =>
  (loss > 0 ? "−" : "") + (loss * 100).toFixed(2) + "%";

// The original report uses initial capital, even if a pre-window position moved on day one.
export function metrics(
  equity: Pick<Point, "date" | "value">[],
  capital: number,
) {
  const first = equity[0],
    last = equity.at(-1)!;
  const days = (Date.parse(last.date) - Date.parse(first.date)) / 86_400_000;
  const ratio = last.value / capital;
  const annual = days > 0 && ratio >= 0 ? ratio ** (365 / days) - 1 : NaN;
  return {
    total: ratio - 1,
    annual: Number.isFinite(annual) ? annual : null,
    drawdown: drawdown(equity).depth,
  };
}

export function versionLabel(version: number) {
  return version === 1 ? "旧版预热" : "固定预热";
}
export function versionDescription(version: number) {
  return version === 1
    ? "旧版使用当时可用的历史行情预热，缓存长度可能影响结果。"
    : "按固定区间预热，窗口前未平仓的交易按买入成本带入。";
}

// Join by actual session date. Never fill a missing observation or match by row number.
export function comparisonCurve(
  items: Pick<Comparison, "equity" | "summary">[],
) {
  const series = items.map(
    ({ equity }) => new Map(equity.map((p) => [p.date, p.value])),
  );
  const dates = Array.from(series[0].keys()).filter((date) =>
    series.every((s) => s.has(date)),
  );
  const rebase = items.some(
    ({ summary, equity }) =>
      summary.years !== items[0].summary.years ||
      equity.length !== dates.length,
  );
  const base = series.map((s, i) =>
    rebase ? s.get(dates[0])! : items[i].summary.capital,
  );
  if (dates.length < 2 || base.some((n) => !(n > 0)))
    return { rebase, data: [], dates };
  const data = dates.map((date) => {
    const values: Record<string, number> = {};
    series.forEach(
      (s, i) => (values["line" + i] = (s.get(date)! / base[i] - 1) * 100),
    );
    return { date, ...values };
  });
  return { data, dates, rebase };
}
