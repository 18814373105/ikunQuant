import assert from "node:assert/strict";
import test from "node:test";
import {
  allocationsFor,
  allocationLabel,
  allocationTotals,
  distribute,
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
  assert.ok(sameDraft(copy, draft));
  assert.ok(!sameDraft(copy, { ...draft, mode: "half" }));
  const { allocations: _, mode, ...common } = draft;
  const reversal = {
    ...common,
    cap: 50000,
    filters: [false, true],
    giveback: 3,
  };
  assert.ok(!sameDraft(draft, reversal) && !sameDraft(reversal, draft));
  copy.allocations["515000"].threshold = 3;
  assert.ok(!sameDraft(copy, draft));
  assert.equal(draft.allocations["515000"].threshold, 5);
});
