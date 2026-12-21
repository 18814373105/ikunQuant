import type { Draft, Point, Report } from "./types";

export type Stock = Draft["members"][number];
export type StockPool = {
  id: number;
  revision: number;
  name: string;
  members: Stock[];
};
export type StudyRules = Omit<Draft, "name" | "members"> & { years: number };
export type StockBatch = StudyRules & {
  id: number;
  pool_id: number;
  name: string;
  checked: string;
  total: number;
  completed: number;
  failed: number;
  start: string | null;
  asof: string | null;
  g6_delayed?: boolean;
};
export type StockSummary = {
  total: number;
  annual: number | null;
  drawdown: number;
  win_rate: number | null;
  trade_count: number;
  closed: number;
  fill_count: number;
  hold_return: number;
  trend: number[];
  warning_count: number;
  insufficient_lot?: boolean;
};
export type StockRow = Stock & {
  summary: StockSummary | null;
  error: string | null;
};
export type BatchDetail = StockBatch & { items: StockRow[] };
export type StockResult = {
  report: Report & { basis: NonNullable<Report["basis"]> };
  hold: Point[];
};

export function uniqueStocks(stocks: Stock[]) {
  const byCode = new Map<string, Stock>();
  for (const { code, name } of stocks) {
    if (!byCode.has(code)) byCode.set(code, { code, name });
  }
  return [...byCode.values()];
}

export function splitCodes(text: string) {
  const parts = text
    .trim()
    .split(/[\s,，;；、]+/)
    .filter(Boolean);
  const codes = [...new Set(parts)];
  return {
    codes: codes.filter((c) => /^\d{6}$/.test(c)),
    invalid: codes.filter((c) => !/^\d{6}$/.test(c)),
    duplicates: parts.length - codes.length,
  };
}

export function rulesOf({
  capital,
  cap,
  years,
  filters,
  giveback,
}: StudyRules): StudyRules {
  return { capital, cap, years, filters: [...filters], giveback };
}

export function stockDraft(
  name: string,
  members: Stock[],
  rules: StudyRules,
): Draft {
  return { name, members: uniqueStocks(members), ...rulesOf(rules) };
}

export function sameRules(a: StudyRules, b: StudyRules) {
  return (
    a.years === b.years &&
    a.capital === b.capital &&
    a.cap === b.cap &&
    a.giveback === b.giveback &&
    a.filters.every((f, i) => f === b.filters[i])
  );
}
