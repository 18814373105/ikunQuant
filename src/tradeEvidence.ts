import type { Evidence, PriceLevel } from "./PricePlot";
import { candleColors } from "./candleColors";
import { type Trade, money, px, reason } from "./types";

export function tradeEvidence(
  t: Trade,
  giveback: number,
): { steps: Evidence[]; levels: PriceLevel[] } {
  const steps = [
    {
      id: "anchor",
      title: "下跌锚点",
      date: t.anchor.date,
      price: t.anchor.high,
      color: "var(--chart-2)",
      caption: "最高 " + px(t.anchor.high),
      detail: `${t.anchor.date} 下跌锚点收盘 ${px(t.anchor.close)}，本根最高价 ${px(t.anchor.high)} 作为突破价。`,
    },
    {
      id: "signal",
      title: "买入信号",
      date: t.signal.date,
      price: t.signal.close,
      color: "var(--chart-3)",
      caption: "阳线收 " + px(t.signal.close),
      detail: `${t.signal.date} 阳线收盘 ${px(t.signal.close)}，高于锚点 ${px(t.anchor.high)}。过滤通过，按下一交易日开盘价买入。`,
    },
    {
      id: "buy",
      title: "开盘买入",
      date: t.bought,
      price: t.price,
      color: candleColors.up,
      caption: "开盘 " + px(t.price),
      detail: `${t.bought} 按开盘价 ${px(t.price)} 买入 ${t.qty.toLocaleString()} 股 / 份，成交额 ¥${money(t.price * t.qty)}，买前现金 ¥${money(t.available)}。` + (t.buy_cost ? `交易成本 ¥${money(t.buy_cost)}。` : ""),
    },
  ];
  const levels = [
    {
      from: t.anchor.date,
      to: t.signal.date,
      price: t.anchor.high,
      color: steps[0].color,
    },
  ];
  if (t.exit_signal) {
    const threshold =
      t.reason === "ANCHOR"
        ? t.exit_anchor.low
        : t.reason === "HARD_STOP"
          ? (t.stop_basis ?? t.price) * 0.95
          : t.highest_close * (1 - giveback / 100);
    const rule =
      t.reason === "ANCHOR"
        ? t.exit_anchor.date + " 卖出锚点最低价"
        : t.reason === "HARD_STOP"
          ? t.stop_basis ? "除权后成本 × 95%" : "买入价 × 95%"
          : "持有期最高收盘价 × " + (100 - giveback) + "%";
    const why = reason(t.reason);
    const nextAnchor = t.exit_day_entry_anchor_high == null
      ? ""
      : ` 同日形成下一轮下跌锚点，突破价 ${px(t.exit_day_entry_anchor_high)}。`;
    steps.push({
      id: "sell-signal",
      title: "卖出信号",
      date: t.exit_signal.date,
      price: t.exit_signal.close,
      color: candleColors.down,
      caption: "收盘 " + px(t.exit_signal.close) + " · " + why,
      detail: `${why}。收盘 ${px(t.exit_signal.close)} ${t.reason === "ANCHOR" ? "<" : "≤"} ${px(threshold)}（${rule}）。${nextAnchor}`,
    });
    levels.push({
      from: t.reason === "ANCHOR" ? t.exit_anchor.date : t.bought,
      to: t.exit_signal.date,
      price: threshold,
      color: candleColors.down,
    });
  }
  if (t.sold) {
    steps.push({
      id: "sell", title: "卖出成交", date: t.sold, price: t.exit,
      color: candleColors.down, caption: "成交 " + px(t.exit),
      detail: `${t.sold} 卖出 ${(t.adjustments?.at(-1)?.units ?? t.qty).toLocaleString()} 股 / 份，成交价 ${px(t.exit)}。` + (t.sell_cost ? `交易成本 ¥${money(t.sell_cost)}。` : ""),
    });
  }
  return { steps, levels };
}
