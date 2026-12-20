import { pnl, type Report, type Trade } from "./types";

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

export function memberPerformance(report: Report) {
  return report.portfolio.members.map((member) => {
    const trades = report.trades.filter((trade) => trade.code === member.code);
    return {
      ...member,
      count: trades.length,
      profit: trades.reduce((sum, trade) => sum + pnl(trade), 0),
    };
  });
}
