import { useState, type FormEvent } from "react";
import { Info, Play } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldGroup,
  FieldDescription,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Modal } from "./Modal";
import { RequestError } from "./RequestError";
import { BalanceFields } from "./BalanceFields";
import { PortfolioSettings, StartDialog } from "./PortfolioSettings";
import { allocationsFor, allocationTotals } from "./allocation";
import {
  AmountField,
  MemberFields,
  useListedCodes,
  StrategyFields,
  validAmount,
} from "./StrategyFields";
import { invoke } from "./api";
import {
  strategyOf,
  money,
  type Member,
  type Portfolio,
  type ReversalPortfolio,
} from "./types";

export const blank = (): ReversalPortfolio => ({
  id: 0,
  revision: 0,
  name: "",
  members: [],
  capital: 200000,
  cap: 50000,
  filters: [true, true],
  giveback: 0,
  years: 1,
  started: null,
  ended: null,
});

export function Edit({
  initial,
  strategyOnly,
  sourceCapital,
  universe,
  close,
  done,
}: {
  initial: Portfolio;
  strategyOnly: boolean;
  sourceCapital?: number;
  universe: Member[];
  close: () => void;
  done: (p: Portfolio, track: boolean) => void;
}) {
  const [p, setPortfolio] = useState(initial);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"resolve" | "save" | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const busy = pending !== null;
  const monitored = !!p.started;
  const listed = useListedCodes(monitored || strategyOnly ? [] : universe);
  const fromExperiment = sourceCapital !== undefined;
  const balance = "allocations" in p;
  const requiredMembers = balance ? 2 : 1;
  const nameInvalid = submitted && !p.name.trim();
  const membersInvalid = submitted && p.members.length < requiredMembers;
  const capitalChanged =
    sourceCapital !== undefined && sourceCapital !== p.capital;
  const validConfiguration =
    validAmount(p.capital) &&
    (balance ? allocationTotals(p.allocations).valid : validAmount(p.cap));

  function update(next: Portfolio) {
    setPortfolio(next);
    setError("");
  }
  function switchStrategy(value: string) {
    if (!value || value === strategyOf(p)) return;
    if ("allocations" in p) {
      const { allocations, mode, fixed_capital, ...common } = p;
      update({ ...blank(), ...common });
    } else {
      const { cap, filters, giveback, ...common } = p;
      update({
        ...common,
        allocations: allocationsFor(p.members, {}),
        mode: "full",
      });
    }
  }
  function validate() {
    if (busy || monitored) return false;
    setSubmitted(true);
    return (
      !!p.name.trim() &&
      p.members.length >= requiredMembers &&
      validConfiguration
    );
  }
  async function save(track: boolean) {
    if (!validate()) return;
    setError("");
    setPending("save");
    try {
      const saved = await invoke<Portfolio>("save_portfolio", {
        portfolio: { ...p, name: p.name.trim() },
        track,
      });
      done(saved, track);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(null);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(false);
  }

  return (
    <Modal
      title={
        monitored
          ? "组合配置 · " + p.name
          : strategyOnly
            ? "策略配置 · " + p.name
            : p.id
              ? "编辑组合"
              : fromExperiment
                ? "从实验创建组合"
                : "新建组合"
      }
      description={
        monitored
          ? "模拟运行中，停止后可编辑。"
          : p.ended
            ? "下轮运行生效"
            : undefined
      }
      close={close}
      busy={busy}
    >
      <form className="flex flex-col gap-5" noValidate onSubmit={submit}>
        <FieldGroup className="gap-5">
          {!monitored && !strategyOnly && (
            <Field data-disabled={busy} data-invalid={nameInvalid}>
              <FieldLabel htmlFor="portfolio-name">组合名称</FieldLabel>
              <Input
                id="portfolio-name"
                required
                disabled={busy}
                maxLength={40}
                value={p.name}
                aria-invalid={nameInvalid}
                aria-describedby={
                  nameInvalid ? "portfolio-name-error" : undefined
                }
                onChange={(e) => update({ ...p, name: e.target.value })}
              />
              {nameInvalid && (
                <FieldError id="portfolio-name-error">
                  请填写组合名称。
                </FieldError>
              )}
            </Field>
          )}
          {monitored || fromExperiment ? (
            <>
              {fromExperiment && (
                <AmountField
                  label="初始资金"
                  disabled={busy}
                  value={p.capital}
                  change={(capital) => update({ ...p, capital })}
                />
              )}
              {capitalChanged && (
                <Alert variant="warning">
                  <Info />
                  <AlertDescription>
                    原实验资金 {money(sourceCapital)} 元，新金额尚未回测。
                  </AlertDescription>
                </Alert>
              )}
              <PortfolioSettings portfolio={p} showCapital={!fromExperiment} />
            </>
          ) : (
            <>
              <Field orientation="horizontal" data-disabled={busy}>
                <FieldLabel id="portfolio-strategy">投资策略</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby="portfolio-strategy"
                  value={strategyOf(p)}
                  disabled={busy}
                  onValueChange={switchStrategy}
                >
                  <ToggleGroupItem value="reversal">日线反转</ToggleGroupItem>
                  <ToggleGroupItem value="balance">动态平衡</ToggleGroupItem>
                </ToggleGroup>
              </Field>
              {!strategyOnly && (
                <MemberFields
                  universe={universe.filter((m) => listed.has(m.code))}
                  members={p.members}
                  change={(selection) => {
                    const members = selection.map(
                      (m) =>
                        p.members.find((old) => old.code === m.code) ?? {
                          ...m,
                          joined: "",
                        },
                    );
                    update(
                      "allocations" in p
                        ? {
                            ...p,
                            members,
                            allocations: allocationsFor(members, p.allocations),
                          }
                        : { ...p, members },
                    );
                  }}
                  pending={pending}
                  setResolving={(resolving) =>
                    setPending(resolving ? "resolve" : null)
                  }
                  invalid={membersInvalid && !p.members.length}
                />
              )}
              {balance ? (
                <>
                  <AmountField
                    label="初始资金"
                    value={p.capital}
                    disabled={busy}
                    change={(capital) => update({ ...p, capital })}
                  />
                  <BalanceFields
                    draft={p}
                    disabled={busy}
                    configure={({ mode, allocations, fixed_capital }) =>
                      update({ ...p, mode, allocations, fixed_capital })
                    }
                  />
                  {p.members.length < 2 && (
                    <FieldDescription>
                      动态平衡至少需要两只标的。
                      {strategyOnly && "请在「编辑组合」中添加。"}
                    </FieldDescription>
                  )}
                </>
              ) : (
                <StrategyFields
                  portfolio={p}
                  patch={(values) => update({ ...p, ...values })}
                  disabled={busy}
                />
              )}
            </>
          )}
          {error && !confirming && (
            <RequestError title="未能保存组合" error={error} />
          )}
        </FieldGroup>
        <DialogFooter>
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={close}
          >
            {monitored ? "关闭" : "取消"}
          </Button>
          {!monitored && (
            <Button
              type="submit"
              variant="outline"
              disabled={busy || !validConfiguration}
            >
              {pending === "save" && <Spinner data-icon="inline-start" />}
              {pending === "save"
                ? "正在保存…"
                : fromExperiment
                  ? "创建组合"
                  : "保存组合"}
            </Button>
          )}
          {!monitored && (
            <Button
              type="button"
              disabled={busy || !validConfiguration}
              onClick={() => {
                if (validate()) setConfirming(true);
              }}
            >
              <Play data-icon="inline-start" />
              保存并启动
            </Button>
          )}
        </DialogFooter>
      </form>
      {confirming && (
        <StartDialog
          portfolio={p}
          sourceCapital={sourceCapital}
          pending={busy}
          error={error}
          onCancel={() => {
            setConfirming(false);
            setError("");
          }}
          onConfirm={() => void save(true)}
        />
      )}
    </Modal>
  );
}
