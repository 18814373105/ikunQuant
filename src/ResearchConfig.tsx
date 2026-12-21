import { useEffect, useState } from "react";
import { FolderPlus, ListFilter, Play, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  AmountField,
  MemberFields,
  useListedCodes,
  StrategyFields,
  validAmount,
} from "./StrategyFields";
import {
  strategyLabels,
  strategyOf,
  type Draft,
  type Member,
  type ResearchDraft,
} from "./types";
import { allocationTotals } from "./allocation";
import { BalanceMode } from "./BalanceFields";
import { invoke } from "./api";
import { uniqueStocks, type StockPool } from "./stockStudy";
import { RequestError } from "./RequestError";

export function SelectMembers({
  members,
  universe,
  change,
  disabled,
}: {
  members: Draft["members"];
  universe: Member[];
  change: (members: Draft["members"]) => void;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(members);
  const [resolving, setResolving] = useState(false);
  const selectedCodes = new Set(selection.map((m) => m.code));
  const [pools, setPools] = useState<StockPool[]>([]);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const available = [...universe, ...pools.flatMap((p) => p.members)];
  const listed = useListedCodes(open ? available : []);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError("");
    setPools([]);
    invoke<StockPool[]>("stock_pools")
      .then((items) => {
        if (active) setPools(items.map((p) => p.id ? p : { ...p, name: "直接添加的标的" }));
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [open, attempt]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (resolving) return;
        if (next) setSelection(members);
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={disabled}>
          {members.length ? (
            <ListFilter data-icon="inline-start" />
          ) : (
            <Plus data-icon="inline-start" />
          )}
          {members.length ? "调整标的" : "选择标的"}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[92dvh] overflow-y-auto sm:max-w-xl"
        showCloseButton={!resolving}
      >
        <DialogHeader>
          <DialogTitle>选择回测标的</DialogTitle>
          <DialogDescription className="sr-only">
            按名称或六位代码搜索，可多选。
          </DialogDescription>
        </DialogHeader>
        {error && (
          <RequestError
            title="未能读取标的池"
            error={error}
            retry={() => retry((n) => n + 1)}
          />
        )}
        <MemberFields
          universe={available.filter((m) => listed.has(m.code))}
          members={selection}
          change={setSelection}
          pending={resolving ? "resolve" : null}
          setResolving={setResolving}
        />
        <DialogFooter>
          {!!pools.length && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className="sm:mr-auto"
                  disabled={resolving}
                >
                  <FolderPlus data-icon="inline-start" />
                  从标的池添加
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuGroup>
                  {pools.map((p) => {
                    const incoming = p.members.filter(
                      (m) => listed.has(m.code) && !selectedCodes.has(m.code),
                    );
                    const added = incoming.length;
                    return (
                      <DropdownMenuItem
                        key={p.id}
                        disabled={!added}
                        onSelect={() =>
                          setSelection(
                            uniqueStocks([...selection, ...incoming]),
                          )
                        }
                      >
                        <span className="max-w-64 truncate" title={p.name}>
                          {p.name}
                        </span>
                        <small className="ml-auto">
                          {added
                            ? "新增 " + added + " 只"
                            : p.members.length
                              ? "无可新增标的"
                              : "空池"}
                        </small>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <DialogClose asChild>
            <Button variant="outline" disabled={resolving}>
              取消
            </Button>
          </DialogClose>
          <DialogClose asChild>
            <Button disabled={resolving} onClick={() => change(selection)}>
              确认选择 · {selection.length} 只
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function YearOptions({
  years,
  change,
  disabled,
  compact = false,
}: {
  years: number;
  change: (n: number) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      aria-label="回测区间"
      className={compact ? "w-full" : "w-fit"}
      disabled={disabled}
      value={String(years)}
      onValueChange={(value) => {
        if (value) change(Number(value));
      }}
    >
      {[1, 3, 5, 10].map((y) => (
        <ToggleGroupItem key={y} value={String(y)} className="flex-1">
          {compact ? "" : "近 "}{y} 年
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function ResearchConfig({
  draft,
  configure,
  switchStrategy,
  run,
  running,
}: {
  draft: ResearchDraft;
  configure: (draft: ResearchDraft) => void;
  switchStrategy: () => void;
  run: () => void;
  running: boolean;
}) {
  const count = draft.members.length;
  const strategy = strategyOf(draft);
  const balance = "allocations" in draft;
  const valid =
    validAmount(draft.capital) &&
    (balance
      ? count >= 2 && allocationTotals(draft.allocations).valid
      : count > 0 && validAmount(draft.cap));
  return (
    <Card id="research-config" className="min-w-0 gap-4 py-4">
      <CardHeader className="items-center px-5">
        <CardTitle>回测参数</CardTitle>
      </CardHeader>
      <CardContent>
        <FieldGroup className="gap-4">
          <ToggleGroup
            type="single"
            variant="outline"
            className="w-full"
            aria-label="投资策略"
            size="sm"
            value={strategy}
            disabled={running}
            onValueChange={(value) => {
              if (value && value !== strategy) switchStrategy();
            }}
          >
            <ToggleGroupItem className="flex-1" value="reversal">
              日线反转
            </ToggleGroupItem>
            <ToggleGroupItem className="flex-1" value="balance">
              动态平衡
            </ToggleGroupItem>
          </ToggleGroup>
          <Field data-disabled={running}>
            <FieldLabel htmlFor="experiment-name">实验名称（可选）</FieldLabel>
            <Input
              id="experiment-name"
              value={draft.name}
              maxLength={40}
              disabled={running}
              placeholder={
                count
                  ? strategyLabels[strategy] + " · " + count + " 只标的"
                  : "运行时自动命名"
              }
              onChange={(event) =>
                configure({ ...draft, name: event.target.value })
              }
            />
          </Field>
          {balance && (
            <AmountField
              label="初始资金"
              value={draft.capital}
              disabled={running}
              change={(capital) => configure({ ...draft, capital })}
            />
          )}
          {balance ? (
            <BalanceMode
              draft={draft}
              configure={configure}
              disabled={running}
            />
          ) : (
            <StrategyFields
              portfolio={draft}
              patch={(values) => configure({ ...draft, ...values })}
              disabled={running}
            />
          )}
        </FieldGroup>
      </CardContent>
      <CardFooter className="px-5">
        <Button className="w-full" disabled={running || !valid} onClick={run}>
          {running ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <Play data-icon="inline-start" />
          )}
          {running ? "正在回测…" : "运行回测"}
        </Button>
      </CardFooter>
    </Card>
  );
}
