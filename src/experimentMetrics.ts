import type { Comparison, Point } from "./types";

// Limit label measurement without dropping any trading days from the series.
export function dateTicks(points: Pick<Point, "date">[], limit = 32) {
  if (points.length <= limit) return points.map((p) => p.date);
  const step = (points.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, i) => points[Math.round(i * step)].date);
}

export function drawdown(points: Pick<Point, "value">[]) {
  // Compare the same cent amounts displayed in the account, including on recovery.
  const cents = points.map((p) => Math.round(p.value * 100));
  let peak = 0,
    from = 0,
    trough = 0,
    depth = 0;
  const daily = cents.map((value, i) => {
    if (value >= cents[peak]) peak = i;
    const loss = cents[peak] > 0 ? (cents[peak] - value) / cents[peak] : 0;
    if (loss > depth) {
      from = peak;
      trough = i;
      depth = loss;
    }
    return loss;
  });
  const recovery = depth
    ? cents.findIndex((value, i) => i > trough && value >= cents[from])
    : -1;
  return {
    daily,
    from,
    trough,
    depth,
    recovery,
    amount: depth ? (cents[from] - cents[trough]) / 100 : 0,
  };
}

export const drawdownPercent = (loss: number) =>
  (loss > 0 ? "−" : "") + (loss * 100).toFixed(2) + "%";

// The original report uses initial capital, even if a pre-window position moved on day one.
export function metrics(
  equity: Pick<Point, "date" | "value">[],
  capital: number,
) {
  const first = equity[0],
    last = equity.at(-1)!;
  const days = (Date.parse(last.date) - Date.parse(first.date)) / 86_400_000;
  const ratio = last.value / capital;
  const annual = days > 0 && ratio >= 0 ? ratio ** (365 / days) - 1 : NaN;
  return {
    total: ratio - 1,
    annual: Number.isFinite(annual) ? annual : null,
    drawdown: drawdown(equity).depth,
  };
}

export const EXPERIMENT_VERSION = 9;

export function versionLabel(version: number) {
  if (version >= 9) return "未复权成交 · 分红到账";
  if (version >= 7) return "等比前复权";
  if (version === 6) return "前复权回测";
  if (version >= 5) return "共同交易日起算";
  if (version >= 4) return "分红按期到账";
  return version >= 3 ? "未复权成交" : version === 1 ? "旧版预热" : "固定预热";
}
export function versionDescription(version: number) {
  if (version >= 3) {
    const adjusted = version >= 6 && version <= 8;
    const prices = adjusted
      ? `策略按${version >= 7 ? "等比" : ""}前复权开盘价模拟成交、收盘价估值，不另计现金分红、送转、基金折算和红利税。前复权价格可能与历史实际成交价相差较大。`
      : "按未复权开盘价成交，分红送转和基金折算单独入账。";
    const execution = "从现金开始，预热只用于信号。" + prices + "买卖佣金各万一，免最低收费，单边滑点按万五扣减，股票另按交易日期估算印花税。按常规板块涨跌幅估算开盘限制，涨停不买、跌停顺延，买入最多按上个交易日成交量的 1%（有记录时）。";
    const start = version >= 5 ? "从区间内所有标的都有可交易日线的首日开始计算收益。" : "";
    if (adjusted) return start + execution;
    return start + execution + (version >= 4
      ? "按登记日收盘持仓计算现金分红，除息日计入应收，发放日收盘转入现金。A 股按个人账户估算红利税，卖出时按先进先出补扣，ETF 分红不另扣个人红利税。未计送股税、过户费和配股。"
      : "未计过户费、红利税、配股和到账延迟。");
  }
  return version === 1
    ? "旧版使用当时可用的历史行情预热，缓存长度可能影响结果。"
    : "按固定区间预热，窗口前未平仓的交易按买入成本带入。";
}

// Join by actual session date. Never fill a missing observation or match by row number.
export function comparisonCurve(
  items: Pick<Comparison, "equity" | "summary" | "activity">[],
) {
  const series = items.map(
    ({ equity }) => new Map(equity.map((p) => [p.date, p.value])),
  );
  const dates = Array.from(series[0].keys()).filter((date) =>
    series.every((s) => s.has(date)),
  );
  const rebase = items.some(
    ({ summary, equity }) =>
      summary.years !== items[0].summary.years ||
      equity.length !== dates.length,
  );
  const base = series.map((s, i) =>
    rebase ? s.get(dates[0])! : items[i].summary.capital,
  );
  if (dates.length < 2 || base.some((n) => !(n > 0)))
    return { rebase, data: [], dates, stats: [] };
  const stats = series.map((values, i) => {
    const counts = { plans: 0, trades: 0, closed: 0, wins: 0 };
    const points = dates.map((date) => {
      const activity = items[i].activity[date];
      if (activity) {
        counts.plans += activity.plans;
        counts.trades += activity.trades;
        counts.closed += activity.closed;
        counts.wins += activity.wins;
      }
      return { date, value: values.get(date)! };
    });
    return {
      ...metrics(points, base[i]),
      ...counts,
      base: base[i],
      end: points.at(-1)!.value,
    };
  });
  const data = dates.map((date) => {
    const values: Record<string, number> = {};
    series.forEach(
      (s, i) => (values["line" + i] = (s.get(date)! / base[i] - 1) * 100),
    );
    return { date, ...values };
  });
  return { data, dates, rebase, stats };
}
