export const marketColors = {
  up: "#f44336",
  down: "#2fa332",
  flat: "#a5acb2",
} as const;

export function marketDirection(change: number): keyof typeof marketColors {
  return change > 0 ? "up" : change < 0 ? "down" : "flat";
}

export function marketClass(change: number | null) {
  return change === null ? "" : "market-" + marketDirection(change);
}
