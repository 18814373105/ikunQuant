import assert from "node:assert/strict";
import test from "node:test";
import {
  matchesKind,
  recentSignals,
  signalNotices,
  signalSubject,
  shanghaiDay,
} from "../src/monitorSignals.ts";

const day = "2026-12-14";
const plan = {
  portfolio_id: 1,
  day,
  key: "server-assigned-key",
  kind: "rebalance",
  read: false,
  status: "pending",
  plan: {
    orders: [-6000, 2400, 1200, 1200, 1200, 0].map((amount) => ({ amount })),
  },
};
const snapshot = (...signals) => [{ signals }];

test("看板与托盘沿用服务端计划 ID，一卖四买只显示一条", () => {
  const filled = { ...plan, status: "filled", fills: Array(5) };
  assert.deepEqual(recentSignals(snapshot(filled)), [filled]);
  assert.equal(signalSubject(filled), "减持 1 只 · 增持 4 只");
  assert.equal(matchesKind(filled, "买入"), false);
  assert.equal(matchesKind(filled, "卖出"), false);
  assert.equal(matchesKind(filled, "调仓"), true);
  assert.equal(matchesKind({ ...plan, kind: "initial" }, "调仓"), true);
});

test("当天提醒仅限首次新增，重复刷新、失败恢复、更新成交或重启不重复提醒", () => {
  const check = signalNotices();
  const earlier = { ...plan, key: "older" };
  assert.deepEqual(check(snapshot(earlier), day), []);
  assert.deepEqual(check(snapshot(earlier, plan, plan), day), [plan]);
  assert.deepEqual(check([], day), []);
  assert.deepEqual(
    check(snapshot({ ...plan, status: "filled", fills: Array(5) }), day),
    [],
  );
  assert.deepEqual(signalNotices()(snapshot(plan), day), []);
  const another = { ...plan, key: "another-round" };
  assert.deepEqual(check(snapshot(another), day), [another]);
});

test("历史、跨端已读和已取消的信号不弹窗，跨日以北京时间为准", () => {
  const check = signalNotices();
  const next = shanghaiDay.format(new Date("2026-12-14T16:00:00Z"));
  assert.equal(next, "2026-12-15");
  check([], day);
  const seen = { ...plan, key: "seen", day: next, read: true };
  const cancelled = { ...plan, key: "stopped", day: next, status: "cancelled" };
  assert.deepEqual(check(snapshot(plan, seen, cancelled), next), []);
  assert.deepEqual(check(snapshot({ ...seen, read: false }), next), []);
});
