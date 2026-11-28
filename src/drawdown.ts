import type { Point } from "./types";

export function drawdown(points: Point[]) {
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
