import type { Bar } from "./types";

export const candleColors = {
  up: "var(--positive)",
  down: "var(--negative)",
  flat: "var(--muted-foreground)",
};

export function candleColor(bar: Bar) {
  if (bar.close === bar.open) return candleColors.flat;
  return bar.close > bar.open ? candleColors.up : candleColors.down;
}
