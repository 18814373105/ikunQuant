import { useState } from "react";
import { toast } from "sonner";
import { X, SlidersHorizontal } from "lucide-react";
import {
  Card,
  CardTitle,
  CardHeader,
  CardContent,
  CardAction,
} from "@/components/ui/card";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogClose,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  allocationsFor,
  allocationTotals,
  distribute,
  limits,
  validPercent,
  validThreshold,
} from "./allocation";
import { balanceModes, money, weightBasis, type BalanceDraft } from "./types";

function PercentField({
  value,
  change,
  label,
  unit,
  threshold = false,
}: {
  value: string;
  change: (value: string) => void;
  label: string;
  unit?: string;
  threshold?: boolean;
}) {
  const [input, setInput] = useState<string>();
  const validate = threshold ? validThreshold : validPercent;
  const invalid = !!value && !validate(Number(value));
  return (
    <Field data-invalid={invalid} className={unit ? "w-32" : "w-21"}>
      <InputGroup className="h-8">
        <InputGroupInput
          aria-label={label}
          aria-invalid={invalid}
          type="number"
          min={threshold ? 0 : 0.01}
          max="100"
          step="0.01"
          value={input ?? value}
          inputMode="decimal"
          className="h-8 text-right tabular-nums"
          onBlur={() => setInput(undefined)}
          onChange={(e) => {
            setInput(e.target.value);
            change(e.target.value);
          }}
        />
        {unit && <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>}
      </InputGroup>
    </Field>
  );
}

function Totals({
  allocations,
  capital,
}: {
  allocations: BalanceDraft["allocations"];
  capital?: number;
}) {
  const { total, cash } = allocationTotals(allocations);
  const amount = (percent: number) =>
    capital && capital > 0 ? (
      <span className="text-muted-foreground">
        ¥{money((capital * percent) / 100)}
      </span>
    ) : null;
  return (
    <div className="flex shrink-0 flex-col gap-2.5">
      <div
        className="flex flex-wrap items-center justify-between gap-2 text-sm tabular-nums"
        aria-live="polite"
      >
        <div className="flex flex-wrap items-center gap-x-2">
          目标持仓 <strong className="font-semibold">{total}%</strong>
          {amount(total)}
        </div>
        {cash < 0 ? (
          <Badge variant="destructive">超出 {-cash}%</Badge>
        ) : (
          <div className="flex flex-wrap items-center gap-x-2">
            初始现金 <strong className="font-semibold">{cash}%</strong>
            {amount(cash)}
          </div>
        )}
      </div>
      <Progress
        aria-label="目标仓位合计"
        value={Math.max(0, Math.min(total, 100))}
      />
    </div>
  );
}

type EditWeights = {
  draft: BalanceDraft;
  change: (values: BalanceDraft["allocations"]) => void;
};
function AllocationEditor({ draft, change }: EditWeights) {
  const [values, set] = useState(draft.allocations);
  return (
    <>
      <DialogHeader>
        <DialogTitle>仓位与偏离阈值</DialogTitle>
        <DialogDescription>
          偏离留空或填 0 的标的只参与首次建仓。
        </DialogDescription>
      </DialogHeader>
      <WeightFields draft={{ ...draft, allocations: values }} change={set} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">取消</Button>
        </DialogClose>
        <DialogClose asChild>
          <Button
            disabled={!allocationTotals(values).valid}
            onClick={() => change(values)}
          >
            确认配置
          </Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
function WeightFields({
  draft,
  change,
  remove,
}: EditWeights & { remove?: (code: string) => void }) {
  const { members, allocations: values } = draft;
  const { cash, incomplete } = allocationTotals(values);
  const [uniform, setUniform] = useState("5");
  function edit(code: string, field: "target" | "threshold", value: string) {
    change({ ...values, [code]: { ...values[code], [field]: Number(value) } });
  }
  return (
    <>
      <Totals allocations={values} capital={draft.capital} />
      <FieldGroup className="flex-row flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className="mr-auto"
          size="sm"
          onClick={() => change(distribute(members, values))}
        >
          满仓均分
        </Button>
        <PercentField
          threshold
          label="统一偏离值"
          value={uniform}
          change={setUniform}
          unit="百分点"
        />
        <Button
          variant="outline"
          disabled={!validThreshold(Number(uniform))}
          size="sm"
          onClick={() =>
            change(
              Object.fromEntries(
                members.map(({ code }) => [
                  code,
                  { ...values[code], threshold: Number(uniform) },
                ]),
              ),
            )
          }
        >
          统一偏离
        </Button>
      </FieldGroup>
      <div
        className={
          remove ? "min-w-0" : "min-h-0 overflow-auto rounded-md border"
        }
      >
        <Table aria-label="标的权重设置" className="table-fixed tabular-nums">
          <TableHeader className="sticky top-0 z-10">
            <TableRow className="bg-muted/50">
              <TableHead>标的</TableHead>
              <TableHead className="w-25 text-center">目标仓位 (%)</TableHead>
              <TableHead className="w-28 text-center">偏离 (百分点)</TableHead>
              {remove && (
                <TableHead className="w-29 @max-[660px]/alloc:hidden text-right">
                  目标金额 / 元
                </TableHead>
              )}
              <TableHead className="w-40 text-right @max-[565px]/alloc:hidden">
                触发条件
              </TableHead>
              {remove && (
                <TableHead className="w-11">
                  <span className="sr-only">移除</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map(({ code, name }) => (
              <TableRow key={code}>
                <TableCell>
                  <div title={name} className="truncate font-medium">
                    {name}
                  </div>
                  <small>{code}</small>
                  {limits(values[code], draft.fixed_capital) !== "—" && (
                    <small className="hidden whitespace-normal @max-[565px]/alloc:block">
                      {limits(values[code], draft.fixed_capital)}
                    </small>
                  )}
                </TableCell>
                <TableCell className="**:data-[slot=field]:mx-auto">
                  <PercentField
                    label={name + " " + code + " 目标仓位"}
                    value={String(values[code].target || "")}
                    change={(v) => edit(code, "target", v)}
                  />
                </TableCell>
                <TableCell className="**:data-[slot=field]:mx-auto">
                  <PercentField
                    threshold
                    label={name + " " + code + " 允许偏离"}
                    value={String(values[code].threshold || "")}
                    change={(v) => edit(code, "threshold", v)}
                  />
                </TableCell>
                {remove && (
                  <TableCell className="@max-[660px]/alloc:hidden text-right whitespace-normal wrap-anywhere">
                    {validPercent(values[code].target) && draft.capital > 0
                      ? money((draft.capital * values[code].target) / 100)
                      : "—"}
                  </TableCell>
                )}
                <TableCell className="text-right whitespace-normal @max-[565px]/alloc:hidden">
                  {limits(values[code], draft.fixed_capital)}
                </TableCell>
                {remove && (
                  <TableCell>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={"移除 " + name + " " + code}
                      onClick={() => remove(code)}
                    >
                      <X />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {members.length < 2 ? (
        <FieldError>动态平衡至少需要 2 只标的</FieldError>
      ) : cash < 0 ? (
        <FieldError>目标仓位合计不能超过 100%。</FieldError>
      ) : incomplete > 0 ? (
        <FieldDescription aria-live="polite">
          {Object.values(values).some(({ target, threshold }) =>
            [target, threshold].some((n) => n !== 0 && !validPercent(n)),
          )
            ? "目标仓位 0.01 至 100，偏离 0 至 100，最多两位小数"
            : incomplete + " 只未配置完成"}
        </FieldDescription>
      ) : null}
    </>
  );
}

export function BalanceFields({
  draft,
  configure,
  disabled,
}: {
  draft: BalanceDraft;
  configure: (value: BalanceDraft) => void;
  disabled: boolean;
}) {
  const { incomplete } = allocationTotals(draft.allocations);
  return (
    <>
      <FieldGroup className="gap-2">
        {!!draft.members.length && <Totals allocations={draft.allocations} />}
        <Dialog
          onOpenChange={(open) => {
            if (open) toast.dismiss();
          }}
        >
          <DialogTrigger asChild>
            <Button
              variant="outline"
              disabled={disabled || draft.members.length < 2}
            >
              <SlidersHorizontal data-icon="inline-start" />
              配置仓位与偏离阈值
              {!!incomplete && (
                <Badge variant="secondary">{incomplete} 待填</Badge>
              )}
            </Button>
          </DialogTrigger>
          <DialogContent className="@container/alloc flex max-h-[92dvh] flex-col gap-5 sm:max-w-3xl">
            <AllocationEditor
              draft={draft}
              change={(allocations) => configure({ ...draft, allocations })}
            />
          </DialogContent>
        </Dialog>
      </FieldGroup>
      <BalanceMode draft={draft} configure={configure} disabled={disabled} />
    </>
  );
}
export function BalanceMode({
  draft,
  configure,
  disabled,
}: {
  draft: BalanceDraft;
  configure: (draft: BalanceDraft) => void;
  disabled: boolean;
}) {
  return (
    <>
      <FieldSet className="gap-2">
        <FieldLegend variant="label">仓位计算基准</FieldLegend>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          className="w-full"
          aria-label="仓位计算基准"
          disabled={disabled}
          value={draft.fixed_capital ? "initial" : "equity"}
          onValueChange={(value) => {
            if (value) configure({ ...draft, fixed_capital: value === "initial" });
          }}
        >
          <ToggleGroupItem className="flex-1 px-1" value="equity">
            {weightBasis(false)}
          </ToggleGroupItem>
          <ToggleGroupItem className="flex-1 px-1" value="initial">
            {weightBasis(true)}
          </ToggleGroupItem>
        </ToggleGroup>
        <FieldDescription>
          {draft.fixed_capital
            ? "目标和偏离按本金计算，余款留作现金，买入不超过可用资金。"
            : "目标和偏离按当前总权益计算，盈亏会影响下次调仓金额。"}
        </FieldDescription>
      </FieldSet>
      <FieldSet className="gap-2">
        <FieldLegend variant="label">再平衡方式</FieldLegend>
        <ToggleGroup
          variant="outline"
          type="single"
          className="w-full"
          value={draft.mode}
          disabled={disabled}
          aria-label="再平衡方式"
          onValueChange={(mode) => {
            if (mode === "half" || mode === "full") configure({ ...draft, mode });
          }}
        >
          {(["full", "half"] as const).map((mode) => (
            <Tooltip key={mode}>
              <TooltipTrigger asChild>
                <ToggleGroupItem className="flex-1" value={mode}>
                  {balanceModes[mode]}
                </ToggleGroupItem>
              </TooltipTrigger>
              <TooltipContent>
                目标 10%，当前 15% → 计划调至 {mode === "full" ? "10%" : "12.5%"}
                。收盘触发，下一可交易日开盘先卖后买。
              </TooltipContent>
            </Tooltip>
          ))}
        </ToggleGroup>
      </FieldSet>
    </>
  );
}
export function AllocationPanel({
  draft,
  configure,
  action,
}: {
  draft: BalanceDraft;
  configure: (draft: BalanceDraft) => void;
  action: React.ReactNode;
}) {
  return (
    <Card className="@container/alloc min-w-0 gap-5">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          仓位配置<Badge variant="secondary">{draft.members.length} 只</Badge>
        </CardTitle>
        <CardAction>{action}</CardAction>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-4">
        <WeightFields
          draft={draft}
          change={(allocations) => configure({ ...draft, allocations })}
          remove={(code) => {
            const members = draft.members.filter((m) => m.code !== code);
            configure({
              ...draft,
              members,
              allocations: allocationsFor(members, draft.allocations),
            });
          }}
        />
      </CardContent>
    </Card>
  );
}
