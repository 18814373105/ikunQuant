import assert from "node:assert/strict";
import test from "node:test";
import {
  rulesOf,
  sameRules,
  splitCodes,
  stockDraft,
  uniqueStocks,
} from "../src/stockStudy.ts";

const rules = {
  capital: 120000,
  cap: 50000,
  years: 3,
  filters: [false, true],
  giveback: 5,
};

test("批量输入保留前导零并列出无法识别的代码", () => {
  assert.deepEqual(
    splitCodes(" 000063,510300；000063、510500\n 12，510300;A00001 "),
    {
      codes: ["000063", "510300", "510500"],
      invalid: ["12", "A00001"],
      duplicates: 2,
    },
  );
  assert.deepEqual(splitCodes(" \n,，"), {
    codes: [],
    invalid: [],
    duplicates: 0,
  });
});

test("跨池合并按代码保留首次出现的名称和顺序", () => {
  const first = { code: "510300", name: "沪深300" };
  const second = { code: "159919", name: "沪深300" };
  assert.deepEqual(
    uniqueStocks([first, second, { code: first.code, name: "别名" }]),
    [first, second],
  );
});

test("带入组合只复制规则、名称与代码，修改草稿不影响原批次", () => {
  const batch = { ...rules, id: 5, pool_id: 2, checked: "2026-12-18" };
  const member = { code: "000063", name: "中兴通讯" };
  const item = { ...member, joined: "2024-01-03", summary: { total: 0.5 } };
  const draft = stockDraft("候选", [item, item], batch);
  assert.deepEqual(draft, { ...rules, members: [member], name: "候选" });
  assert.ok(sameRules(batch, draft));
  draft.filters[0] = true;
  draft.members[0].name = "新名称";
  assert.ok(!sameRules(batch, draft));
  assert.equal(batch.filters[0], false);
  assert.equal(item.name, member.name);
});

test("只要资金、年数、过滤项或回吐保护不同就提示结果条件已变", () => {
  assert.deepEqual(rulesOf({ ...rules, id: 7 }), rules);
  for (const change of [
    { years: 1 },
    { capital: 100000 },
    { cap: 10000 },
    { giveback: 0 },
    { filters: [true, true] },
    { filters: [false, false] },
  ]) {
    assert.ok(!sameRules(rules, { ...rules, ...change }));
  }
});
