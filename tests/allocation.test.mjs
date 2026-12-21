import assert from "node:assert/strict";
import test from "node:test";
import {
  allocationsFor,
  allocationLabel,
  allocationTotals,
  distribute,
  reviewPlan,
  limits,
  validPercent,
  validThreshold,
} from "../src/allocation.ts";
import { sameDraft, toDraft } from "../src/types.ts";

const members = ["159919", "512100", "512800", "159928", "515000"].map(
  (code) => ({ code, name: code }),
);
const allocations = Object.fromEntries(
  members.map(({ code }, i) => [
    code,
    { target: [30, 25, 20, 15, 10][i], threshold: [5, 5, 3, 3, 5][i] },
  ]),
);

test("三只 ETF 各占 25%，余下 25% 自动作为目标现金", () => {
  const targets = Object.fromEntries(
    ["511010", "518880", "510300"].map((code) => [
      code,
      { target: 25, threshold: 5 },
    ]),
  );
  assert.deepEqual(allocationTotals(targets), {
    total: 75,
    cash: 25,
    incomplete: 0,
    valid: true,
  });
});

test("合计按百分数校验，允许满仓，保留目标现金，拒绝超额", () => {
  assert.deepEqual(allocationTotals(allocations), {
    valid: true,
    total: 100,
    cash: 0,
    incomplete: 0,
  });
  const tweak = (target) =>
    allocationTotals({ ...allocations, 515000: { target, threshold: 5 } });
  assert.equal(tweak(10.01).valid, false);
  assert.equal(tweak(4.15).cash, 5.85);
  assert.equal(tweak(0).valid, false);
  assert.equal(
    allocationTotals({ 515000: allocations["515000"] }).valid,
    false,
  );
  for (const x of [-1, 0, NaN, Infinity, 0.001, 100.01])
    assert.equal(validPercent(x), false);
  assert.equal(validPercent(0.01), true);
});
test("调换顺序、增删成分按证券代码保留设置，新增的不自动分配", () => {
  const after = allocationsFor(
    [members[4], { code: "510500", name: "新" }, members[0]],
    allocations,
  );
  assert.deepEqual(after, {
    515000: { target: 10, threshold: 5 },
    159919: { target: 30, threshold: 5 },
    510500: { target: 0, threshold: 0 },
  });
  assert.equal(allocationTotals(after).valid, false);
  assert.equal(allocations["515000"].target, 10);
});
test("显式平均分配时保留阈值，三等分准确合计 100%", () => {
  const even = distribute(members.slice(0, 3), allocations);
  assert.equal(allocationTotals(even).valid, true);
  assert.equal(allocationTotals(even).cash, 0);
  assert.equal(even["159919"].target, 33.34);
  assert.equal(even["512800"].threshold, 3);
});
test("偏离留空和 0 只建仓，目标仓位仍须为正", () => {
  const a = { target: 25, threshold: Number("") };
  assert.equal(validThreshold(0), true);
  assert.equal(validPercent(0), false);
  for (const v of [-1, 0.001, 100.01, Infinity, NaN])
    assert.equal(validThreshold(v), false);
  assert.equal(limits(a), "仅建仓");
  assert.equal(allocationLabel(a), "25% · 仅建仓");
  assert.deepEqual(allocationTotals({ 511010: a, 511260: a }), {
    valid: true,
    total: 50,
    cash: 50,
    incomplete: 0,
  });
  assert.equal(
    allocationTotals({ 511010: a, 511260: { ...a, target: 0 } }).valid,
    false,
  );
});
test("触发边界用百分点，超出可行区间的边界不截断成假信号", () => {
  assert.equal(limits(allocations["515000"]), "≤ 5% 或 ≥ 15%");
  assert.equal(limits({ target: 3, threshold: 5 }), "≥ 8%");
  assert.equal(limits({ target: 96, threshold: 5 }), "≤ 91%");
  assert.equal(limits({ target: 50, threshold: 60 }), "无法触发");
  assert.equal(limits({ target: 50, threshold: 60 }, true), "≥ 110%");
});
test("恢复实验参数与快照隔离，策略切换及单只阈值变更可识别", () => {
  const draft = {
    name: "test",
    capital: 120000,
    years: 1,
    members,
    allocations,
    mode: "full",
  };
  const copy = toDraft(draft);
  assert.ok(!("years" in copy));
  assert.ok(sameDraft(copy, { ...draft, years: 10 }));
  assert.ok(sameDraft(copy, draft));
  assert.ok(!sameDraft(copy, { ...draft, mode: "half" }));
  assert.ok(sameDraft(copy, { ...draft, fixed_capital: false }));
  const fixed = toDraft({ ...draft, fixed_capital: true });
  assert.equal(fixed.fixed_capital, true);
  assert.ok(!sameDraft(copy, fixed));
  const { allocations: _, mode, ...common } = draft;
  const reversal = {
    ...common,
    cap: 50000,
    filters: [false, true],
    giveback: 3,
  };
  assert.ok(!sameDraft(draft, reversal) && !sameDraft(reversal, draft));
  assert.ok(!("years" in toDraft(reversal)));
  assert.ok(sameDraft(reversal, { ...reversal, years: 0 }));
  copy.allocations["515000"].threshold = 3;
  assert.ok(!sameDraft(copy, draft));
  assert.equal(draft.allocations["515000"].threshold, 5);
});

test("调仓按实际成交汇总，所有标的统一用最后成交日收盘仓位", () => {
  const report = {
    equity: ["01", "02", "03"].map((date) => ({ date })),
    balance: { weights: [{ a: 35, b: 15 }, { a: 20, b: 16 }, { a: 21, b: 29 }] },
  };
  const plan = {
    kind: "rebalance",
    orders: [
      { code: "b", day: "03", qty: 100, price: 11, amount: 2000, costs: 1, triggered: false },
      { code: "a", day: "02", qty: 200, price: 10, amount: -3000, costs: 2, triggered: true },
      { code: "c", day: "02", qty: 0, price: 12, amount: 500, triggered: false },
    ],
    date: "01",
  };
  const result = reviewPlan(report, plan);
  assert.equal(result.lastFill, "03");
  assert.equal(result.bought, 1100);
  assert.equal(result.sold, 2000);
  assert.equal(result.costs, 3);
  assert.equal(result.buys, 1);
  assert.equal(result.sells, 1);
  assert.deepEqual(result.rows.map((r) => [r.order.code, r.before, r.after, r.gross]), [
    ["a", 35, 21, 2000],
    ["b", 15, 29, 1100],
    ["c", undefined, undefined, null],
  ]);
});

test("建仓从空仓开始，未成交的计划不拿计划仓位代替实际仓位", () => {
  const report = { equity: [{ date: "01" }], balance: { weights: [{ a: 28 }] } };
  const order = { code: "a", amount: 3000, qty: 100, day: "01", price: 28, after: 30 };
  const plan = { kind: "initial", date: "01", orders: [order] };
  const first = reviewPlan(report, plan).rows[0];
  assert.equal(first.before, 0);
  assert.equal(first.after, 28);
  const pending = reviewPlan(report, {
    ...plan, kind: "rebalance", orders: [{ ...order, qty: 0, day: null, price: null }],
  });
  assert.equal(pending.bought, 0);
  assert.equal(pending.rows[0].before, 28);
  assert.equal(pending.rows[0].after, undefined);
});
