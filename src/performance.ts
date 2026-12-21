import type { Monitor } from "./types";

export const fixed = (v: number) => Number(v.toFixed(2));

// 各轮次可能在不同日期启动，只汇总每个组合都有记录的收盘日。
export function commonCloses(rows: Monitor[]) {
  if (!rows.length) return [];
  const others = rows
    .slice(1)
    .map((row) => new Map(row.equity.map((p) => [p.date, p])));
  return rows[0].equity.flatMap(({ date, value, cash, receivable = 0 }) => {
    for (const series of others) {
      const point = series.get(date);
      if (!point) return [];
      value += point.value;
      cash += point.cash;
      receivable += point.receivable ?? 0;
    }
    return [{ date, equity: value, cash, receivable }];
  });
}
export type Closes = ReturnType<typeof commonCloses>;

export function inRange(series: Closes, days: number) {
  if (!series.length) return [];
  const start = new Date(series.at(-1)!.date);
  start.setUTCDate(start.getUTCDate() - days);
  const from = start.toISOString().slice(0, 10);
  return series.slice(series.findIndex((p) => p.date >= from));
}

export function performance(
  series: Closes,
  days: number,
  benchmark?: Record<string, number>,
) {
  const points = inRange(series, days);
  if (!points.length) return [];
  const base = points[0].equity;
  let peak = base;
  // 缺失基准时不拼接或填补指数。
  const prices =
    benchmark && points.every((p) => benchmark[p.date] > 0)
      ? benchmark
      : undefined;
  const first = prices?.[points[0].date];
  let indexPeak = first ?? 0;
  return points.map(({ date, equity }, i) => {
    peak = Math.max(peak, equity);
    const close = prices?.[date];
    if (close) indexPeak = Math.max(indexPeak, close);
    return {
      date,
      equity,
      gain: base ? 100 * (equity / base - 1) : 0,
      dd: peak ? 100 * (equity / peak - 1) : 0,
      pnl: i ? fixed(equity - points[i - 1].equity) : 0,
      index: close && first ? 100 * (close / first - 1) : null,
      benchmarkDD: close ? 100 * (close / indexPeak - 1) : null,
    };
  });
}

export function allocation(rows: Monitor[]) {
  const positions = new Map<string, { name: string; amount: number }>();
  let cash = 0;
  let receivable = 0;
  for (const { summary, portfolio, trades, weights } of rows) {
    if (!summary) return [];
    cash += summary.cash;
    receivable += summary.receivable ?? 0;
    function add(code: string, amount: number) {
      if (amount <= 0) return;
      const entry = positions.get(code) ?? {
        name: portfolio.members.find((m) => m.code === code)?.name || code,
        amount: 0,
      };
      entry.amount += amount;
      positions.set(code, entry);
    }
    if (weights) {
      for (const [code, weight] of Object.entries(weights))
        add(code, (summary.value * weight) / 100);
    } else {
      for (const trade of trades)
        if (!trade.sold) add(trade.code, (trade.adjustments?.at(-1)?.units ?? trade.qty) * trade.mark);
    }
  }
  const list = [...positions.values()].sort((a, b) => b.amount - a.amount);
  if (list.length > 4) {
    const rest = list.splice(3);
    list.push({
      name: "其他持仓",
      amount: rest.reduce((sum, p) => sum + p.amount, 0),
    });
  }
  if (receivable) list.push({ name: "应收红利", amount: receivable });
  return [...list, { name: "现金", amount: cash }];
}

export function monitorMetrics(m: Monitor) {
  const { summary, portfolio, equity } = m;
  const previous = equity.at(-2);
  const profit = summary ? summary.value - portfolio.capital : null;
  return {
    m,
    value: summary?.value ?? null,
    daily: summary && previous ? summary.value - previous.value : null,
    gain:
      profit !== null && portfolio.capital
        ? (100 * profit) / portfolio.capital
        : null,
    profit,
  };
}
