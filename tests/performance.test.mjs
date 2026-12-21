import assert from "node:assert/strict";
import test from "node:test";
import {
  allocation,
  commonCloses,
  monitorMetrics,
  performance,
} from "../src/performance.ts";

function monitor(id, points) {
  const equity = points.map(([day, value, cash]) => ({
    date: "2026-06-" + day,
    value,
    cash,
  }));
  return {
    portfolio: {
      id,
      capital: 100,
      members: [{ code: "123456", name: "同一标的" }],
    },
    equity,
    summary: equity.at(-1) ?? null,
    trades: [],
    weights: null,
  };
}

test("看板只按共同交易日合计权益和现金，日盈亏与各账户一致", () => {
  const a = monitor(1, [
    [10, 100, 50],
    [11, 98, 10],
    [12, 109, 0],
    [15, 130, 0],
  ]);
  const b = monitor(2, [
    [11, 120, 20],
    [12, 117, 0],
  ]);
  const series = commonCloses([a, b]);
  assert.deepEqual(series, [
    { date: "2026-06-11", equity: 218, cash: 30, receivable: 0 },
    { date: "2026-06-12", equity: 226, cash: 0, receivable: 0 },
  ]);
  const chart = performance(series, 90);
  assert.equal(chart[1].pnl, 8);
  assert.equal(chart[0].gain, 0);
  assert.equal(monitorMetrics(a).daily, 21);
  assert.equal(monitorMetrics(b).daily, -3);
  assert.equal(monitorMetrics(a).gain, 30);
});

test("应收红利计入共同权益，单列且不增加可用现金或持仓", () => {
  const a = monitor(1, [[10, 108, 3]]);
  a.summary.receivable = 5;
  a.weights = { "123456": 10000 / 108 };
  const b = monitor(2, [[10, 102, 100]]);
  b.summary.receivable = 2;
  assert.deepEqual(commonCloses([a, b]), [
    { date: "2026-06-10", equity: 210, cash: 103, receivable: 7 },
  ]);
  assert.deepEqual(allocation([a, b]), [
    { name: "同一标的", amount: 100 },
    { name: "应收红利", amount: 7 },
    { name: "现金", amount: 103 },
  ]);
});

test("空组合、待收盘、没有共同交易日和只有一个点不产生虚构收益", () => {
  const a = monitor(1, [[10, 105, 1]]);
  const b = monitor(2, [[11, 98, 2]]);
  const c = monitor(3, []);
  assert.deepEqual(commonCloses([]), []);
  assert.deepEqual(commonCloses([a, b]), []);
  assert.deepEqual(commonCloses([a, c]), []);
  assert.equal(monitorMetrics(c).profit, null);
  assert.equal(monitorMetrics(a).daily, null);
  assert.deepEqual(performance([], 30), []);
  assert.equal(performance(commonCloses([a]), 30).length, 1);
});

test("区间收益、最大回撤和基准均从所选区间起点计算，基准缺收盘价时不补点", () => {
  const series = commonCloses([
    monitor(1, [
      [10, 200, 0],
      [11, 100, 0],
      [12, 125, 0],
      [15, 100, 0],
    ]),
  ]);
  const prices = { "2026-06-11": 100, "2026-06-12": 120, "2026-06-15": 90 };
  const data = performance(series, 4, prices);
  assert.equal(data.length, 3);
  assert.equal(data[1].gain, 25);
  assert.equal(data.at(-1).pnl, -25);
  assert.equal(data.at(-1).benchmarkDD, -25);
  assert.ok(Math.abs(data.at(-1).dd + 20) < 1e-6);
  assert.ok(Math.abs(data.at(-1).index + 10) < 1e-6);
  delete prices["2026-06-12"];
  assert.ok(
    performance(series, 4, prices).every(
      (p) => p.index === null && p.benchmarkDD === null,
    ),
  );
});

test("资产分布合并实际权重与未平仓市值，用真实现金余额", () => {
  const a = monitor(1, [[10, 100, 25]]);
  const b = monitor(2, [[10, 150, 50]]);
  a.weights = { 123456: 75 };
  b.trades = [
    { code: "123456", qty: 10, mark: 10, sold: null },
    { code: "654321", qty: 2, mark: 5, sold: "2026-06-10" },
  ];
  assert.deepEqual(allocation([a, b]), [
    { name: "同一标的", amount: 175 },
    { name: "现金", amount: 75 },
  ]);
});
