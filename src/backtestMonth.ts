import { pnl, type Trade } from "./types";

// Assign the entire trade to its buy month, including pre-window positions.
export function tradeContribution(trades: Trade[], month: string) {
  const selected = trades.filter(
    (trade) => !month || trade.bought.slice(0, 7) === month,
  );
  selected.sort((a, b) => b.bought.localeCompare(a.bought));

  let realized = 0;
  let unrealized = 0;
  let closed = 0;
  for (const trade of selected) {
    if (trade.sold) {
      realized += pnl(trade);
      closed++;
    } else {
      unrealized += pnl(trade);
    }
  }
  return { selected, realized, unrealized, closed };
}
