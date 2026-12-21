import { pnl, type ResearchReport, type Trade } from "./types";

export type TradeColumn = "买入日期" | "卖出日期" | "盈亏 / 元" | "收益率";
export type TradeSort = { column: TradeColumn; ascending: boolean };

export const returnPct = (trade: Trade) =>
  (100 * pnl(trade)) / (trade.price * trade.qty);

export function compareTrades(a: Trade, b: Trade, sort: TradeSort) {
  let diff: number;
  switch (sort.column) {
    case "卖出日期":
      if (!a.sold || !b.sold)
        return (
          Number(!a.sold) - Number(!b.sold) || b.bought.localeCompare(a.bought)
        );
      diff = a.sold.localeCompare(b.sold);
      break;
    case "买入日期":
      diff = a.bought.localeCompare(b.bought);
      break;
    case "盈亏 / 元":
      diff = pnl(a) - pnl(b);
      break;
    case "收益率":
      diff = returnPct(a) - returnPct(b);
      break;
  }
  return (sort.ascending ? diff : -diff) || b.bought.localeCompare(a.bought);
}

export function memberPerformance(report: ResearchReport) {
  const rows = new Map(
    report.portfolio.members.map((member) => [
      member.code,
      { ...member, count: 0, bought: 0, profit: 0 },
    ]),
  );
  if ("balance" in report) {
    for (const plan of report.balance.plans) {
      for (const order of plan.orders) {
        if (!order.qty || order.price === null) continue;
        const row = rows.get(order.code)!;
        const amount = order.price * order.qty;
        row.profit -= order.costs ?? 0;
        if (order.amount > 0) {
          row.count++;
          row.bought += amount;
          row.profit -= amount;
        } else {
          row.profit += amount;
        }
      }
    }
    // Use the same closing marks as the equity curve, including suspended stocks.
    const last = report.equity.at(-1);
    const weights = report.balance.weights.at(-1);
    if (last && weights) {
      for (const row of rows.values()) {
        row.profit += (last.value * weights[row.code]) / 100;
        row.profit += report.balance.dividends?.[row.code] ?? 0;
      }
    }
  } else {
    for (const trade of report.trades) {
      const row = rows.get(trade.code)!;
      row.count++;
      row.bought += trade.price * trade.qty;
      row.profit += pnl(trade);
    }
  }
  return Array.from(rows.values(), (row) => ({
    ...row,
    returnPct: row.bought ? (100 * row.profit) / row.bought : null,
  }));
}
