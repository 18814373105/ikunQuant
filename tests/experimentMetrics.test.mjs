import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  EXPERIMENT_VERSION,
  comparisonCurve,
  dateTicks,
  drawdown,
  drawdownPercent,
  metrics,
  versionDescription,
  versionLabel,
} from "../src/experimentMetrics.ts";

test("未复权回测将分红到账和份额折算单独处理", () => {
  assert.equal(EXPERIMENT_VERSION, 9);
  assert.match(versionLabel(9), /未复权成交/);
  assert.match(versionDescription(9), /发放日收盘转入现金/);
  assert.match(versionDescription(9), /基金折算单独入账/);
  assert.doesNotMatch(versionDescription(9), /前复权/);
  assert.match(versionDescription(8), /等比前复权开盘价/);
});

test("前复权回测与旧版现金分红报告分别说明口径", () => {
  assert.equal(versionLabel(7), "等比前复权");
  assert.match(versionDescription(7), /等比前复权开盘价/);
  assert.doesNotMatch(versionDescription(7), /计入应收/);
  assert.equal(versionLabel(6), "前复权回测");
  assert.match(versionDescription(6), /前复权开盘价/);
  assert.match(versionDescription(6), /不另计现金分红/);
  assert.doesNotMatch(versionDescription(6), /计入应收/);
  assert.match(versionDescription(5), /未复权开盘价/);
  assert.match(versionDescription(5), /计入应收/);
});

const [a, b, c, d] = ["2025-01-02", "2025-01-03", "2025-01-06", "2025-01-07"];

function experiment(capital, years, points) {
  return {
    summary: { capital, years },
    activity: {},
    equity: points.map(([date, value]) => ({ date, value })),
  };
}

function near(actual, expected) {
  assert.equal(typeof actual, "number");
  assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≈ ${expected}`);
}

test("单份报告按初始资金计算累计收益，年化采用实际日历天数", () => {
  // 首日已有跨期持仓收益，首末相距 730 天，期间跨过闰日。
  const result = metrics(
    [
      { date: "2023-03-01", value: 1100 },
      { date: "2024-02-29", value: 990 },
      { date: "2025-02-28", value: 1210 },
    ],
    1000,
  );
  near(result.total, 0.21);
  near(result.annual, 0.1);
  near(result.drawdown, 0.1);
});

test("单个估值日保留累计收益，不计算年化", () => {
  assert.deepEqual(metrics([{ date: a, value: 125 }], 100), {
    total: 0.25,
    annual: null,
    drawdown: 0,
  });
});

test("回撤按分取整，定位最近的同值峰顶、谷底和首次收复日期", () => {
  const values = [100, 100.002, 92.001, 86.004, 99.998, 100.02];
  const episode = drawdown(values.map((value) => ({ value })));
  assert.deepEqual(episode, {
    daily: [0, 0, 0.08, 0.14, 0, 0],
    from: 1,
    trough: 3,
    depth: 0.14,
    recovery: 4,
    amount: 14,
  });
  assert.equal(drawdownPercent(episode.depth), "−14.00%");
  assert.equal(drawdownPercent(0), "0.00%");
  assert.equal(
    drawdown([{ value: 100 }, { value: 80 }, { value: 90 }]).recovery,
    -1,
  );
});

test("相同区间的收益曲线使用各自初始资金，保留首日收益", () => {
  const first = experiment(100, 1, [
    [a, 125],
    [b, 150],
  ]);
  const second = experiment(400, 1, [
    [a, 300],
    [b, 450],
  ]);
  const curve = comparisonCurve([first, second]);
  const { stats, ...plot } = curve;
  near(stats[0].total, 0.5);
  near(stats[1].total, 0.125);
  assert.deepEqual(plot, {
    dates: [a, b],
    rebase: false,
    data: [
      { date: a, line0: 25, line1: -25 },
      { date: b, line0: 50, line1: 12.5 },
    ],
  });
  near(curve.data.at(-1).line0, metrics(first.equity, 100).total * 100);
  near(curve.data.at(-1).line1, metrics(second.equity, 400).total * 100);
});

test("跨区间只在共同日期归零，原始权益和完整区间收益保持不变", () => {
  const items = [
    experiment(100, 3, [
      [a, 100],
      [b, 120],
      [c, 180],
    ]),
    experiment(400, 1, [
      [b, 240],
      [c, 180],
      [d, 300],
    ]),
  ];
  const original = structuredClone(items);
  const { stats, ...plot } = comparisonCurve(items);
  assert.deepEqual(plot, {
    dates: [b, c],
    rebase: true,
    data: [
      { date: b, line0: 0, line1: 0 },
      { date: c, line0: 50, line1: -25 },
    ],
  });
  assert.deepEqual(items, original);
  assert.deepEqual(stats.map((x) => [x.base, x.end]), [[120, 180], [240, 180]]);
  near(stats[0].total * 100, plot.data.at(-1).line0);
  near(stats[1].total * 100, plot.data.at(-1).line1);
  near(stats[1].drawdown, 0.25);
  near(stats[1].annual, 0.75 ** (365 / 3) - 1);
  near(metrics(items[0].equity, 100).total, 0.8);
  near(metrics(items[1].equity, 400).total, -0.25);
});

test("不同回测年数即使实际估值日相同也按首日权益归零", () => {
  const curve = comparisonCurve([
    experiment(100, 1, [
      [a, 120],
      [b, 150],
    ]),
    experiment(100, 5, [
      [a, 80],
      [b, 120],
    ]),
  ]);
  assert.equal(curve.rebase, true);
  assert.deepEqual(curve.data, [
    { date: a, line0: 0, line1: 0 },
    { date: b, line0: 25, line1: 50 },
  ]);
});

test("多份实验缺失不同交易日时按实际日期取交集，不补值或按行对齐", () => {
  const curve = comparisonCurve([
    experiment(100, 1, [
      [a, 80],
      [b, 90],
      [d, 100],
    ]),
    experiment(100, 1, [
      [a, 120],
      [c, 110],
      [d, 90],
    ]),
    experiment(100, 1, [
      [a, 90],
      [b, 95],
      [c, 100],
      [d, 135],
    ]),
  ]);
  assert.equal(curve.rebase, true);
  assert.deepEqual(curve.dates, [a, d]);
  assert.deepEqual(curve.data, [
    { date: a, line0: 0, line1: 0, line2: 0 },
    { date: d, line0: 25, line1: -25, line2: 50 },
  ]);
});

test("没有共同日期或只有一个共同日期时不生成对比曲线", () => {
  const first = experiment(100, 1, [
    [a, 100],
    [b, 125],
  ]);
  for (const [start, expectedDates] of [
    [c, []],
    [b, [b]],
  ]) {
    const second = experiment(100, 1, [
      [start, 100],
      [d, 120],
    ]);
    const curve = comparisonCurve([first, second]);
    assert.deepEqual(curve.dates, expectedDates);
    assert.deepEqual(curve.data, []);
    assert.deepEqual(curve.stats, []);
  }
});

test("只统计共同日的调仓、成交、开平仓和回撤，剔除区间外和缺失日", () => {
  const left = experiment(100, 10, [[a, 200], [b, 100], [c, 20], [d, 110]]);
  const right = experiment(200, 10, [[b, 240], [d, 210], ["2025-02-03", 250]]);
  const counts = { plans: 1, trades: 2, closed: 0, wins: 0 };
  left.activity = { [a]: counts, [b]: counts, [c]: counts, [d]: counts };
  right.activity = {
    [b]: { plans: 0, trades: 0, closed: 1, wins: 1 },
    [d]: { plans: 0, trades: 2, closed: 2, wins: 1 },
    "2025-02-03": counts,
  };
  const { stats: [x, y], dates } = comparisonCurve([left, right]);
  assert.deepEqual(dates, [b, d]);
  assert.deepEqual([x.plans, x.trades, x.drawdown], [2, 4, 0]);
  assert.deepEqual([y.trades, y.closed, y.wins, y.end], [2, 3, 2, 210]);
  near(y.drawdown, 0.125);
});

test("初始资金或重基首日权益为零时不生成对比曲线", () => {
  const first = experiment(100, 1, [
    [a, 100],
    [b, 125],
  ]);
  const zeroCapital = experiment(0, 1, [
    [a, 100],
    [b, 125],
  ]);
  const zeroEquity = experiment(100, 3, [
    [a, 0],
    [b, 125],
  ]);
  assert.deepEqual(comparisonCurve([first, zeroCapital]).data, []);
  assert.deepEqual(comparisonCurve([first, zeroEquity]).data, []);
});

// Vite 支持省略扩展名。仅在加载下面两个模块时为 Node 补全本地引用。
const hook = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./types" ? "./types.ts" : specifier, context);
  },
});
const { tradeContribution } = await import("../src/backtestMonth.ts");
const { memberPerformance } = await import("../src/tradeSort.ts");
hook.deregister();

test("日线反转个股盈亏包含送转后的份额、分红和双边成本", () => {
  const [row] = memberPerformance({
    portfolio: { members: [{ code: "A" }] },
    trades: [{
      code: "A", qty: 100, price: 10, buy_cost: 0.6,
      adjustments: [{ date: "2025-01-01", units: 200, income: 100 }],
      sold: "2025-02-03", exit: 5, sell_cost: 1.1,
    }],
  });
  assert.ok(Math.abs(row.profit - 98.3) < 1e-8);
});

test("日线反转个股收益率按累计买入金额加权，计入未平仓盈亏", () => {
  const rows = memberPerformance({
    portfolio: { members: [{ code: "A" }, { code: "B" }] },
    trades: [
      { code: "A", price: 10, qty: 100, sold: b, exit: 12 },
      { code: "A", price: 20, qty: 100, mark: 19 },
    ],
  });
  assert.deepEqual(rows, [
    { code: "A", count: 2, bought: 3000, profit: 100, returnPct: (100 / 3000) * 100 },
    { code: "B", count: 0, bought: 0, profit: 0, returnPct: null },
  ]);
});

test("动态平衡按实际成交和期末权重计算个股收益，忽略未成交计划", () => {
  const rows = memberPerformance({
    portfolio: { members: [{ code: "A" }, { code: "B" }, { code: "C" }] },
    equity: [{ value: 5000 }],
    balance: {
      weights: [{ A: 24, B: 0, C: 0 }],
      dividends: { A: 20, B: 5 },
      plans: [
        {
          orders: [
            { code: "A", amount: 1000, qty: 100, price: 10 },
            { code: "B", amount: 500, qty: 50, price: 10 },
            { code: "C", amount: 100, qty: 0, price: 30 },
          ],
        },
        {
          orders: [
            { code: "A", amount: 1500, qty: 50, price: 20 },
            { code: "B", amount: -500, qty: 50, price: 9 },
          ],
        },
        { orders: [{ code: "A", amount: -950, qty: 50, price: 18 }] },
        { orders: [{ code: "A", amount: 500, qty: 0, price: null }] },
      ],
    },
  });
  assert.deepEqual(rows, [
    { code: "A", count: 2, bought: 2000, profit: 120, returnPct: 6 },
    { code: "B", count: 1, bought: 500, profit: -45, returnPct: -9 },
    { code: "C", count: 0, bought: 0, profit: 0, returnPct: null },
  ]);
});

test("交易整笔归入买入月，分开统计已实现和持仓贡献，不修改原成交", () => {
  const carried = {
    bought: "2024-12-27",
    sold: a,
    price: 10,
    exit: 11,
    qty: 50,
  };
  const closed = {
    bought: b,
    sold: "2025-02-05",
    price: 10,
    exit: 12,
    mark: 9,
    qty: 100,
  };
  const held = { bought: c, sold: null, price: 10, mark: 9.5, qty: 100 };
  const trades = Object.freeze([carried, closed, held].map(Object.freeze));
  assert.deepEqual(tradeContribution(trades, "2025-01"), {
    selected: [held, closed],
    realized: 200,
    unrealized: -50,
    closed: 1,
  });
  assert.equal(tradeContribution(trades, "2025-02").selected.length, 0);
  assert.deepEqual(tradeContribution(trades, ""), {
    selected: [held, closed, carried],
    realized: 250,
    unrealized: -50,
    closed: 2,
  });
});

test("日期刻度保留首末交易日，短序列完整展示，长序列只限制标签数量", () => {
  const dates = Array.from({ length: 2450 }, (_, i) => ({ date: String(i) }));
  assert.deepEqual(dateTicks([]), []);
  assert.deepEqual(dateTicks(dates.slice(0, 2)), ["0", "1"]);
  const ticks = dateTicks(dates);
  assert.equal(ticks.length, 32);
  assert.equal(ticks[0], "0");
  assert.equal(ticks.at(-1), "2449");
  assert.equal(new Set(ticks).size, ticks.length);
  assert.equal(dates.length, 2450);
});
