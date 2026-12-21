import { Info } from "lucide-react";
import { allocationLabel } from "./allocation";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  filterNames,
  money,
  sameDraft,
  type ResearchDraft,
  strategyLabels,
  strategyOf,
  type Experiment,
} from "./types";
import { versionDescription, versionLabel } from "./experimentMetrics";

function parameters(draft: ResearchDraft, archivedRules?: string): Record<string, string> {
  if ("allocations" in draft) {
    const result: Record<string, string> = {};
    if (archivedRules) result["历史规则"] = archivedRules;
    for (const { code, name } of draft.members) {
      result[name + " · " + code] = allocationLabel(draft.allocations[code], archivedRules);
    }
    return result;
  }
  return {
    "单只目标上限 / 元": money(draft.cap),
    买入条件:
      filterNames.filter((_, i) => draft.filters[i]).join("、") || "关闭",
    回吐保护: draft.giveback ? draft.giveback + "%" : "关闭",
  };
}

export function SnapshotInfo({
  current,
  experiment,
}: {
  current: ResearchDraft;
  experiment: Experiment;
}) {
  const { report, version } = experiment;
  const saved = report.portfolio;
  const first = report.equity[0];
  const last = report.equity.at(-1);
  const replaced =
    current.members.length !== saved.members.length ||
    saved.members.some(
      (m, i) =>
        m.code !== current.members[i].code ||
        m.name !== current.members[i].name,
    );
  const members = (p: ResearchDraft) =>
    replaced && p.members.length
      ? p.members.map((m) => m.name).join("、")
      : p.members.length + " 只";
  const original = parameters(saved, "balance" in report ? report.balance.archived_rules : undefined);
  const editing = parameters(current);
  const rows = [
    [
      "投资策略",
      strategyLabels[strategyOf(saved)],
      strategyLabels[strategyOf(current)],
    ],
    ["运行时名称", saved.name, current.name.trim() || "自动命名"],
    ["初始资金 / 元", money(saved.capital), money(current.capital)],
    ["成分标的", members(saved), members(current)],
    ...Array.from(
      new Set([...Object.keys(original), ...Object.keys(editing)]),
      (label) => [label, original[label] ?? "—", editing[label] ?? "—"],
    ),
  ];
  const changed = !sameDraft(current, saved);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          title="实验快照"
          aria-label={changed ? "对比配置，查看实验快照" : "查看实验快照"}
        >
          <Info />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={12}
        align="start"
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(28rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto"
      >
        <PopoverHeader>
          <PopoverTitle>实验快照 · {versionLabel(version)}</PopoverTitle>
          <PopoverDescription>
            {"allocations" in saved
              ? version >= 9
                ? "首个共同可交易日开盘建仓。股票用同花顺、ETF 用通达信未复权日线。除息日计应收，发放日收盘转入现金，折算时调整份额。"
                : "首个共同可交易日开盘建仓。"
              : versionDescription(version)}
          </PopoverDescription>
          <PopoverDescription>计算于 {report.checked.slice(0, 16).replace("T", " ")}</PopoverDescription>
          {report.basis && (
            <PopoverDescription>
              预热起点 {report.basis.warmup_start} · 计划起点{" "}
              {report.basis.start}
            </PopoverDescription>
          )}
          {version >= 9 && last && (
            <PopoverDescription>
              累计派息（税前）{money(last.dividends_paid ?? 0)} 元 · 应收 {money(last.receivable ?? 0)} 元 · 红利税 {money(last.dividend_tax ?? 0)} 元
            </PopoverDescription>
          )}
          {first && last && (
            <PopoverDescription>
              估值区间 {first.date} 至 {last.date}
            </PopoverDescription>
          )}
        </PopoverHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>参数</TableHead>
              <TableHead className="text-right">实验配置</TableHead>
              {changed && (
                <TableHead className="text-right">当前草稿</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(([name, savedValue, currentValue]) => (
              <TableRow
                key={name}
                data-state={
                  savedValue !== currentValue ||
                  (name === "成分标的" && replaced)
                    ? "selected"
                    : undefined
                }
              >
                <TableCell className="max-w-36 wrap-anywhere whitespace-normal">
                  {name}
                </TableCell>
                <TableCell className="max-w-40 text-right wrap-anywhere whitespace-normal tabular-nums">
                  {savedValue}
                </TableCell>
                {changed && (
                  <TableCell className="max-w-40 text-right wrap-anywhere whitespace-normal tabular-nums">
                    {currentValue}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </PopoverContent>
    </Popover>
  );
}
