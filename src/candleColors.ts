import type { Bar } from "./types";

export const candleColors = {
  up: "#ff727c",
  down: "#40c697",
  flat: "#a5acb2",
} as const;

export function candleColor(bar: Bar) {
  if (bar.close === bar.open) return candleColors.flat;
  return bar.close > bar.open ? candleColors.up : candleColors.down;
}
