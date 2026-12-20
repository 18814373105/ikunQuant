import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  comparisonCurve,
  drawdown,
  drawdownPercent,
  metrics,
} from "../src/experimentMetrics.ts";

const [a, b, c, d] = ["2025-01-02", "2025-01-03", "2025-01-06", "2025-01-07"];

function experiment(capital, years, points) {
  return {
    summary: { capital, years },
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
  assert.deepEqual(curve, {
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
  assert.deepEqual(comparisonCurve(items), {
    dates: [b, c],
    rebase: true,
    data: [
      { date: b, line0: 0, line1: 0 },
      { date: c, line0: 50, line1: -25 },
    ],
  });
  assert.deepEqual(items, original);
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
  }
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

test("交易整笔归入买入月，分开统计已实现和持仓贡献，不修改原成交", async (t) => {
  // Vite 支持省略扩展名。仅在这项测试加载模块时为 Node 补全本地引用。
  const hook = registerHooks({
    resolve(specifier, context, next) {
      return next(specifier === "./types" ? "./types.ts" : specifier, context);
    },
  });
  t.after(() => hook.deregister());
  const { tradeContribution } = await import("../src/backtestMonth.ts");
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
