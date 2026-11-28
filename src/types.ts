export const filterNames = ["极端波动", "量比", "G6 普涨"] as const;
export type Member = { code: string; name: string; joined: string };
export type Portfolio = {
  id: number;
  revision: number;
  name: string;
  members: Member[];
  capital: number;
  cap: number;
  years: number;
  filters: boolean[];
  giveback: number;
  started: string | null;
};
export type Bar = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
export type Trade = {
  code: string;
  anchor: Bar;
  signal: Bar;
  bought: string;
  price: number;
  qty: number;
  available: number;
  exit_anchor: Bar;
  exit_day_entry_anchor_high: number | null;
  sold: string | null;
  exit: number;
  reason: string;
  high: number;
  highest_close: number;
  mark: number;
};
export type Entry = {
  code: string;
  day: string;
  kind: string;
  price: number;
  qty: number;
  why: string;
};
export type Point = {
  date: string;
  value: number;
  cash: number;
  held: string[];
};
export type Report = {
  portfolio: Portfolio;
  kind: string;
  asof: string;
  checked: string;
  bars: Record<string, Bar[]>;
  equity: Point[];
  trades: Trade[];
  events: Entry[];
  skipped: Entry[];
  notes: string[];
  sources: Record<string, string>;
};
export type Monitor = {
  portfolio: Portfolio;
  summary: Point | null;
  equity: Point[];
  asof: string | null;
  trades: Trade[];
  events: Entry[];
  error: string | null;
  days: number;
};
export const money = (v: number) =>
  v.toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
export const px = (v: number) => v.toFixed(3);
export const reason = (v: string) =>
  ({
    ANCHOR: "阴线跌破卖出锚点",
    HARD_STOP: "触及 5% 硬止损",
    GIVEBACK: "触发回吐保护",
  })[v] ?? v.replace("开盘模拟买入", "开盘买入");

export const eventLabel = (kind: string) =>
  ({ 模拟买入: "开盘买入", 模拟卖出: "收盘卖出" })[kind] ?? kind;
export const pnl = (t: Trade) => ((t.sold ? t.exit : t.mark) - t.price) * t.qty;
export const cname = (p: Portfolio, code: string) =>
  p.members.find((m) => m.code === code)?.name ?? code;
export const color = (v: number) => (v > 0 ? "gain" : v < 0 ? "loss" : "");
export function eventSide(kind: string) {
  if (kind === "买点成立" || kind === "模拟买入") return "buy";
  if (kind === "卖点成立" || kind === "模拟卖出") return "sell";
  return "";
}
