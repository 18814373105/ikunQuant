export const filterNames = ["量比", "G6 普涨"] as const;
export type Member = { code: string; name: string; joined: string };
export type Draft = {
  name: string;
  members: Pick<Member, "code" | "name">[];
  capital: number;
  cap: number;
  years: number;
  filters: boolean[];
  giveback: number;
};
export type Strategy = "reversal" | "balance";
export const strategyLabels = {
  reversal: "日线反转",
  balance: "动态平衡",
} as const;
export const balanceModes = { full: "全额恢复", half: "修正一半" } as const;
export type Allocation = { target: number; threshold: number };
export type BalanceDraft = Pick<
  Draft,
  "name" | "members" | "capital" | "years"
> & {
  allocations: Record<string, Allocation>;
  mode: keyof typeof balanceModes;
};
export type ResearchDraft = Draft | BalanceDraft;
export const strategyOf = (draft: ResearchDraft): Strategy =>
  "allocations" in draft ? "balance" : "reversal";

type PortfolioFields = {
  id: number;
  revision: number;
  members: Member[];
  started: string | null;
  ended: string | null;
};
export type ReversalPortfolio = Omit<Draft, "members"> & PortfolioFields;
export type BalancePortfolio = Omit<BalanceDraft, "members"> & PortfolioFields;
export type Portfolio = ReversalPortfolio | BalancePortfolio;
export type PortfolioRound = {
  portfolio: Portfolio;
  round: string;
  ended: string | null;
  asof: string | null;
  error: string | null;
  snapshot_missing: boolean;
};
export type RoundReport = Omit<Report, "portfolio"> & {
  portfolio: Portfolio;
  balance?: BalanceResult;
};
export type StrategySignal = {
  key: string;
  portfolio_id: number;
  portfolio_name: string;
  names: Record<string, string>;
  round: string;
  day: string;
  kind: "buy" | "sell" | "initial" | "rebalance";
  read: boolean;
  status: BalancePlan["status"] | "cancelled";
  event: Entry | null;
  plan: BalancePlan | null;
  fills: Entry[];
  reason: string;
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
  exit_signal: Bar | null;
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
  basis?: {
    version: number;
    warmup_start: string;
    start: string;
    benchmark: Record<string, number>;
  };
  portfolio: Draft;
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
export type BalancePlan = {
  kind: "initial" | "rebalance";
  date: string;
  value: number;
  cash_before: number;
  cash_after: number;
  status: "filled" | "partial" | "skipped" | "pending";
  orders: BalanceOrder[];
};
export type BalanceOrder = Allocation & {
  code: string;
  before: number;
  after: number;
  triggered: boolean;
  amount: number;
  status: BalancePlan["status"] | "unchanged";
  reason: string;
  day: string | null;
  price: number | null;
  qty: number;
  shares_before: number;
  shares_after: number;
};
export type BalanceResult = {
  plans: BalancePlan[];
  weights: Record<string, number>[];
  hold: Point[];
};
export type BalanceReportData = Omit<Report, "portfolio"> & {
  portfolio: BalanceDraft;
  balance: BalanceResult;
};
export type ResearchReport = Report | BalanceReportData;
export type ExperimentRef = { id: number; name: string };
type Metadata = ExperimentRef & { favorite: boolean; version: number };
export type Experiment = Metadata & { report: ResearchReport };
export type ExperimentSummary = Metadata &
  (
    | ({ strategy: "reversal" } & Pick<Draft, "cap" | "filters" | "giveback">)
    | ({ strategy: "balance"; plan_count: number; hold_value: number } & Pick<
        BalanceDraft,
        "allocations" | "mode"
      >)
  ) & {
    capital: number;
    years: number;
    member_count: number;
    covered_count: number;
    warning_count: number;
    trade_count: number;
    start: string;
    asof: string;
    checked: string;
    value: number;
    drawdown: number;
  };
export type Comparison = {
  summary: ExperimentSummary;
  members: Draft["members"];
  equity: Pick<Point, "date" | "value">[];
  closed: number | null;
  wins: number | null;
  notes: string[];
};

export function toDraft(source: ResearchDraft): ResearchDraft {
  const { name, capital, years } = source;
  const members = source.members.map(({ code, name }) => ({ code, name }));
  const common = { name, members, capital, years };
  if ("allocations" in source) {
    return {
      ...common,
      mode: source.mode,
      allocations: structuredClone(source.allocations),
    };
  }
  return {
    ...common,
    cap: source.cap,
    filters: [...source.filters],
    giveback: source.giveback,
  };
}

export function sameDraft(a: ResearchDraft, b: ResearchDraft) {
  if (
    a.name !== b.name ||
    a.capital !== b.capital ||
    a.years !== b.years ||
    a.members.length !== b.members.length ||
    a.members.some(
      (v, i) => v.code !== b.members[i].code || v.name !== b.members[i].name,
    )
  )
    return false;
  if ("allocations" in a) {
    if (!("allocations" in b) || a.mode !== b.mode) return false;
    return a.members.every(({ code }) => {
      const x = a.allocations[code],
        y = b.allocations[code];
      return x.target === y.target && x.threshold === y.threshold;
    });
  }
  return (
    "cap" in b &&
    a.cap === b.cap &&
    a.giveback === b.giveback &&
    a.filters.every((v, i) => v === b.filters[i])
  );
}

export type Monitor = {
  portfolio: Portfolio;
  summary: Point | null;
  equity: Point[];
  asof: string | null;
  trades: Trade[];
  weights: Record<string, number> | null;
  signals: StrategySignal[];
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
  ({ 模拟买入: "开盘买入", 模拟卖出: "卖出成交" })[kind] ?? kind;
export const pnl = (t: Trade) => ((t.sold ? t.exit : t.mark) - t.price) * t.qty;
export const cname = (p: Pick<Draft, "members">, code: string) =>
  p.members.find((m) => m.code === code)?.name ?? code;
export const color = (v: number) =>
  v > 0 ? "text-positive" : v < 0 ? "text-negative" : "";
export function eventSide(kind: string) {
  if (kind === "买点成立" || kind === "模拟买入") return "buy";
  if (kind === "卖点成立" || kind === "模拟卖出") return "sell";
  return "";
}
