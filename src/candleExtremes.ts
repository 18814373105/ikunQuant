import type { Bar } from "./types";

export function average(bars: Bar[], days: number) {
  let sum = 0;
  return bars.map((b, i) => {
    sum += b.close;
    if (i >= days) sum -= bars[i - days].close;
    return i + 1 < days ? null : sum / days;
  });
}

export function candleExtremes(bars: Bar[], first: number, last: number) {
  if (first > last || !bars[first]) return [];
  let high = first,
    low = first;
  for (let i = first + 1; i <= last; i++) {
    if (bars[i].high > bars[high].high) high = i;
    if (bars[i].low < bars[low].low) low = i;
  }
  return [
    { index: high, day: bars[high].date, price: bars[high].high, label: "高" },
    { index: low, day: bars[low].date, price: bars[low].low, label: "低" },
  ];
}
