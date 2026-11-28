import type { Bar } from "./types";

export const candleColors = {
  up: "#f44336",
  down: "#2fa332",
  flat: "#a5acb2",
} as const;

export function candleColor(bar: Bar) {
  if (bar.close === bar.open) return candleColors.flat;
  return bar.close > bar.open ? candleColors.up : candleColors.down;
}
