import { useId, useState } from "react";
import { Check, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldGroup,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { RequestError } from "./RequestError";
import { invoke } from "./api";
import { filterNames, type Draft, type Member } from "./types";

export function validAmount(value: number) {
  return Number.isFinite(value) && value >= 1 && +value.toFixed(2) === value;
}

export function AmountField({
  label,
  value,
  change,
  disabled,
}: {
  label: string;
  value: number;
  change: (value: number) => void;
  disabled: boolean;
}) {
  const id = useId();
  const invalid = !validAmount(value);
  return (
    <Field data-disabled={disabled} data-invalid={invalid} className="gap-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          id={id}
          type="number"
          min="1"
          step="0.01"
          required
          disabled={disabled}
          value={value || ""}
          aria-invalid={invalid}
          aria-describedby={invalid ? id + "-error" : undefined}
          onChange={(event) => change(Number(event.target.value))}
        />
        <InputGroupAddon align="inline-end">元</InputGroupAddon>
      </InputGroup>
      {invalid && (
        <FieldError id={id + "-error"}>
          金额至少 1 元，最多两位小数。
        </FieldError>
      )}
    </Field>
  );
}

type Parameters = Pick<Draft, "capital" | "cap" | "filters" | "giveback">;

export function StrategyFields({
  portfolio,
  patch,
  disabled,
}: {
  portfolio: Parameters;
  patch: (values: Partial<Parameters>) => void;
  disabled: boolean;
}) {
  return (
    <>
      <FieldGroup className="grid gap-3 @min-[18rem]/field-group:grid-cols-2">
        <AmountField
          label="初始资金"
          value={portfolio.capital}
          change={(capital) => patch({ capital })}
          disabled={disabled}
        />
        <AmountField
          label="单只目标上限"
          value={portfolio.cap}
          change={(cap) => patch({ cap })}
          disabled={disabled}
        />
      </FieldGroup>
      <BuyFilters
        filters={portfolio.filters}
        change={(filters) => patch({ filters })}
        disabled={disabled}
      />
      <GivebackField
        value={portfolio.giveback}
        change={(giveback) => patch({ giveback })}
        disabled={disabled}
      />
    </>
  );
}

export function BuyFilters({
  filters,
  change,
  disabled,
  compact = false,
}: {
  filters: boolean[];
  change: (filters: boolean[]) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  const id = useId();
  return (
    <FieldSet className={compact ? "w-40 shrink-0" : "gap-3"}>
      <FieldLegend className={compact ? "sr-only" : undefined} variant="label">
        买入条件
      </FieldLegend>
      <FieldGroup className="flex-row flex-wrap items-center gap-5">
        {filterNames.map((name, i) => (
          <Field
            key={name}
            orientation="horizontal"
            className="w-auto gap-2"
            data-disabled={disabled}
          >
            <Checkbox
              id={id + "-filter-" + i}
              disabled={disabled}
              checked={filters[i]}
              onCheckedChange={(checked) =>
                change(filters.map((f, j) => (j === i ? checked === true : f)))
              }
            />
            <FieldLabel htmlFor={id + "-filter-" + i}>{name}</FieldLabel>
          </Field>
        ))}
      </FieldGroup>
    </FieldSet>
  );
}
export function GivebackField({
  value,
  change,
  disabled,
}: {
  value: number;
  change: (value: number) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <Field orientation="horizontal" data-disabled={disabled}>
      <FieldLabel htmlFor={id + "-giveback"}>回吐保护</FieldLabel>
      <Select
        value={String(value)}
        disabled={disabled}
        onValueChange={(v) => change(Number(v))}
      >
        <SelectTrigger id={id + "-giveback"} className="ml-auto w-24">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {[0, 2, 3, 5].map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n ? n + "%" : "关闭"}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

export function MemberFields({
  members,
  universe,
  change,
  monitored = false,
  invalid,
  pending,
  setResolving,
}: {
  members: Draft["members"];
  universe: Draft["members"];
  change: (members: Draft["members"]) => void;
  monitored?: boolean;
  invalid?: boolean;
  pending: "resolve" | "save" | null;
  setResolving: (resolving: boolean) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [error, setError] = useState("");
  const busy = pending !== null;
  const candidates =
    monitored || selectedOnly
      ? [...members]
      : [
          ...new Map(
            [...universe, ...members].map((m) => [m.code, m]),
          ).values(),
        ];
  const selected = new Set(members.map((m) => m.code));
  const keyword = query.trim();
  const canResolve =
    !monitored &&
    !selectedOnly &&
    /^\d{6}$/.test(keyword) &&
    !candidates.some((m) => m.code.includes(keyword));

  async function resolve() {
    if (!canResolve || busy) return;
    setResolving(true);
    setError("");
    try {
      const { code, name } = await invoke<Member>("resolve", { code: keyword });
      if (!selected.has(code)) change([...members, { code, name }]);
    } catch (e) {
      setError(String(e));
    } finally {
      setResolving(false);
    }
  }

  return (
    <FieldSet>
      <FieldLegend variant="label" className="flex w-full items-center gap-2">
        成分标的
        <Badge variant="secondary" aria-live="polite">
          已选 {members.length} 只
        </Badge>
        {!monitored && (
          <Label className="ml-auto">
            <Checkbox
              checked={selectedOnly}
              disabled={busy || (!selectedOnly && !members.length)}
              onCheckedChange={(checked) => {
                setSelectedOnly(checked === true);
                setQuery("");
                setError("");
              }}
            />
            仅看已选
          </Label>
        )}
      </FieldLegend>
      <Field data-invalid={invalid} data-disabled={busy}>
        <Command label="搜索成分标的" className="rounded-lg border">
          <CommandInput
            disabled={busy}
            value={query}
            aria-invalid={invalid}
            aria-describedby={invalid ? id + "-error" : undefined}
            onValueChange={(value) => {
              setQuery(value);
              setError("");
            }}
            placeholder="按名称或六位代码搜索"
          />
          <CommandList className="h-[28vh] [@media(max-height:640px)]:h-32">
            <CommandEmpty>
              {selectedOnly && !members.length
                ? "暂无已选标的"
                : monitored || selectedOnly
                  ? "无匹配标的"
                  : "无本地匹配，可用六位代码联网查询"}
            </CommandEmpty>
            <CommandGroup>
              {canResolve && (
                <CommandItem value={keyword} disabled={busy} onSelect={resolve}>
                  {pending === "resolve" ? <Spinner /> : <Plus />}
                  联网解析并添加
                  <CommandShortcut>{keyword}</CommandShortcut>
                </CommandItem>
              )}
              {candidates
                .sort((a, b) => a.code.localeCompare(b.code))
                .map(({ code, name }) => {
                  const checked = selected.has(code);
                  return (
                    <CommandItem
                      key={code}
                      value={code}
                      keywords={[code, name]}
                      disabled={busy || monitored}
                      aria-checked={checked}
                      onSelect={() =>
                        change(
                          checked
                            ? members.filter((m) => m.code !== code)
                            : [...members, { code, name }],
                        )
                      }
                    >
                      <Check className={checked ? undefined : "invisible"} />
                      {name}
                      <CommandShortcut>{code}</CommandShortcut>
                    </CommandItem>
                  );
                })}
            </CommandGroup>
          </CommandList>
        </Command>
        {invalid && (
          <FieldError id={id + "-error"}>至少选择 1 只标的。</FieldError>
        )}
        {error && <RequestError title="未能添加标的" error={error} />}
      </Field>
    </FieldSet>
  );
}
