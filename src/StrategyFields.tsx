import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Check } from "lucide-react";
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
import { invoke } from "./api";
import { filterNames, type Draft } from "./types";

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

export function useListedStocks(stocks: Draft["members"]) {
  const key = [...new Set(stocks.map((m) => m.code))].sort().join(",");
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    setNames({});
    if (!key) return;
    let active = true;
    invoke<Record<string, string>>("listed_stocks", { codes: key.split(",") })
      .then((rows) => {
        if (active) setNames(rows);
      })
      .catch((error) => {
        if (active) toast.error("无法读取同花顺证券目录", { description: String(error) });
      });
    return () => {
      active = false;
    };
  }, [key]);
  return names;
}

export function useStockSearch(keyword: string) {
  const [result, setResult] = useState<{
    keyword: string;
    rows: Draft["members"];
    error?: string;
  }>();
  useEffect(() => {
    setResult(undefined);
    if (!keyword) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const rows = await invoke<Draft["members"]>("search_stocks", { keyword });
        if (active) setResult({ keyword, rows });
      } catch (error) {
        if (active) setResult({ keyword, rows: [], error: String(error) });
      }
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [keyword]);
  return result?.keyword === keyword ? result : undefined;
}

export function MemberFields({
  label = "成分标的",
  members,
  listed,
  change,
  invalid,
  busy = false,
}: {
  members: Draft["members"];
  listed: Record<string, string>;
  change: (members: Draft["members"]) => void;
  label?: string;
  invalid?: boolean;
  busy?: boolean;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const lookup = selectedOnly ? "" : query.trim();
  const result = useStockSearch(lookup);
  const selected = new Set(members.map((m) => m.code));
  const candidates = lookup
    ? result?.rows ?? []
    : selectedOnly
      ? members
      : [
          ...members,
          ...Object.entries(listed)
            .filter(([code]) => !selected.has(code))
            .map(([code, name]) => ({ code, name })),
        ];

  return (
    <FieldSet>
      <FieldLegend variant="label" className="flex w-full items-center gap-2">
        {label}
        <Badge variant="secondary" aria-live="polite">
          已选 {members.length} 只
        </Badge>
        <Label className="ml-auto">
          <Checkbox
            checked={selectedOnly}
            disabled={busy || (!selectedOnly && !members.length)}
            onCheckedChange={(checked) => {
              setSelectedOnly(checked === true);
              setQuery("");
            }}
          />
          仅看已选
        </Label>
      </FieldLegend>
      <Field data-invalid={invalid} data-disabled={busy}>
        <Command label="搜索成分标的" shouldFilter={selectedOnly} className="rounded-lg border">
          <CommandInput
            disabled={busy}
            value={query}
            aria-invalid={invalid}
            aria-describedby={invalid ? id + "-error" : undefined}
            onValueChange={setQuery}
            maxLength={40}
            placeholder={selectedOnly ? "筛选已选标的" : "同花顺 · 搜索名称或代码"}
          />
          <CommandList className="h-[28vh] [@media(max-height:640px)]:h-32">
            <CommandEmpty>
              {selectedOnly && !members.length
                ? "暂无已选标的"
                : lookup && !result
                  ? "正在搜索同花顺…"
                  : result?.error || (lookup ? "同花顺未找到匹配的沪深股票或 ETF" : "无匹配标的")}
            </CommandEmpty>
            <CommandGroup>
              {candidates.map(({ code, name }) => {
                const checked = selected.has(code);
                return (
                  <CommandItem
                    key={code}
                    value={code}
                    keywords={[code, name]}
                    disabled={busy}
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
      </Field>
    </FieldSet>
  );
}
