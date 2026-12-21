import { useEffect, useMemo, useState } from "react";
import type { RowSelectionState } from "@tanstack/react-table";
import {
  ArrowLeft,
  ArrowRight,
  FolderPlus,
  RotateCcw,
  MoreHorizontal,
  Pencil,
  Play,
  Search,
  SlidersHorizontal,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { FieldGroup } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupButton,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { invoke } from "./api";
import { YearOptions } from "./ResearchConfig";
import {
  AmountField,
  BuyFilters,
  GivebackField,
  useStockSearch,
  validAmount,
} from "./StrategyFields";
import { SelectionPopover } from "./SelectionPopover";
import { RequestError } from "./RequestError";
import { PoolEditor, DeletePool } from "./StockPools";
import { BatchHistory, ruleLabel } from "./StockDetails";
import { StockTable, type PoolRow } from "./StockTable";
import type { Draft, Portfolio } from "./types";
import {
  rulesOf,
  sameRules,
  stockDraft,
  uniqueStocks,
  type BatchDetail,
  type Stock,
  type StockBatch,
  type StockPool,
  type StudyRules,
} from "./stockStudy";

const defaults: StudyRules = {
  years: 3,
  capital: 100000,
  cap: 100000,
  filters: [true, true],
  giveback: 0,
};
const newPool = (members: Stock[] = []) => ({
  id: 0,
  name: "",
  revision: 0,
  members: uniqueStocks(members),
});

export function StockResearch({
  portfolios,
  revision,
  transfer,
}: {
  portfolios: Portfolio[];
  revision: number;
  transfer: (draft: Draft) => void;
}) {
  const [pools, setPools] = useState<StockPool[]>();
  const [batches, setBatches] = useState<StockBatch[]>([]);
  const [poolId, setPoolId] = useState(0);
  const [archive, setArchive] = useState<number>();
  const [detail, setDetail] = useState<BatchDetail>();
  const [deleting, remove] = useState<StockPool>();
  const [changes, configure] = useState<StudyRules>();
  const [selected, select] = useState<RowSelectionState>({});
  const [query, search] = useState("");
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState<string>();
  const [attempt, refresh] = useState(0);
  const [syncError, setSyncError] = useState("");
  const [batchError, setBatchError] = useState("");
  const [error, setError] = useState("");
  const reload = () => refresh((n) => n + 1);
  const options = useMemo(() => {
    const saved = pools ?? [];
    return [
      { ...newPool(saved.flatMap((p) => p.members)), name: "全部标的" },
      ...saved.filter((p) => p.id !== 0),
    ];
  }, [pools]);
  const pool = options.find((p) => p.id === poolId) ?? options[0];
  const direct = pools?.find((p) => p.id === 0) ?? { ...newPool(), name: "全部标的" };
  const latest = batches.find((b) =>
    archive ? b.id === archive : b.pool_id === pool.id,
  );
  const current = detail?.id === latest?.id ? detail : undefined;
  const batch = current ?? latest;
  const rules = archive && batch ? batch : (changes ?? batch ?? defaults);
  const valid = validAmount(rules.capital) && validAmount(rules.cap);
  const processing = !!batch && batch.completed < batch.total;
  const members = archive ? (current?.items ?? []) : pool.members;
  const lookup = archive ? "" : query.trim();
  const matches = useStockSearch(lookup);
  const existing = new Set(members.map((m) => m.code));
  const additions = matches?.rows.filter((m) => !existing.has(m.code));
  const destination = pool.id ? pool : direct;
  const rows = useMemo<PoolRow[]>(() => {
    const byCode = new Map(current?.items.map((item) => [item.code, item]));
    return members.map(({ code, name }) => ({
      code,
      name,
      result: byCode.get(code),
    }));
  }, [members, current]);
  const chosen = members.filter((m) => selected[m.code]);
  const dirty = !!batch && !sameRules(rules, batch);
  const changed =
    !!current &&
    !archive &&
    (members.length !== current.total ||
      rows.some((r) => r.result?.name !== r.name));

  useEffect(() => {
    let active = true;
    Promise.all([
      invoke<StockPool[]>("stock_pools"),
      invoke<StockBatch[]>("stock_batches"),
    ])
      .then(([list, runs]) => {
        if (!active) return;
        setPools(list);
        setBatches(runs);
        setSyncError("");
        if (poolId && !list.some((p) => p.id === poolId)) {
          setPoolId(0);
          select({});
          search("");
          configure(undefined);
        }
      })
      .catch((e) => {
        if (active) setSyncError(String(e));
      });
    return () => {
      active = false;
    };
  }, [revision, attempt, poolId]);

  const id = batch?.id;
  useEffect(() => {
    setBatchError("");
    if (!id) return;
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const data = await invoke<BatchDetail>("stock_batch", { id });
        if (!active) return;
        setDetail(data);
        setBatchError("");
        const { items, ...summary } = data;
        setBatches((list) => list.map((b) => (b.id === data.id ? summary : b)));
        if (data.completed < data.total) timer = window.setTimeout(read, 850);
      } catch (e) {
        if (active) setBatchError(String(e));
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [id, revision, attempt]);

  function choose(id: number, history?: number) {
    setPoolId(id);
    setArchive(history);
    select({});
    search("");
    setError("");
    if (id !== pool.id) configure(undefined);
  }
  function send(stocks: Stock[], config: StudyRules) {
    const name = archive && batch ? batch.name : pool.name;
    transfer(stockDraft(name, stocks, config));
  }
  async function run() {
    if (loading || processing || !valid || !members.length || archive) return;
    const subset = chosen.length > 0 && chosen.length < members.length;
    const draft = stockDraft(pool.name, subset ? chosen : members, rules);
    setLoading(true);
    setError("");
    try {
      const next = await invoke<StockBatch>("run_stock_batch", {
        pool_id: pool.id,
        draft,
      });
      setBatches((list) => [next, ...list.filter((b) => b.id !== next.id)]);
      configure(undefined);
      if (subset) choose(pool.id, next.id);
      reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  async function retry(code: string) {
    if (!id || retrying) return;
    setRetrying(code);
    setError("");
    try {
      await invoke("retry_stock", { id, code });
      reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setRetrying(undefined);
    }
  }
  const editor = {
    pools: pools ?? [],
    portfolios,
    saved: (next: StockPool) => {
      setPools((list) =>
        [...(list ?? []).filter((p) => p.id !== next.id), next].sort(
          (a, b) => a.id - b.id,
        ),
      );
      choose(next.id);
      reload();
      toast.success("已保存「" + next.name + "」");
    },
  };
  return (
    <>
      {syncError && (
        <RequestError title="标的池同步失败" error={syncError} retry={reload} />
      )}
      {error && (
        <RequestError title="标的回测失败" error={error}>
          <Button size="sm" variant="outline" onClick={() => setError("")}>
            关闭
          </Button>
        </RequestError>
      )}
      {!pools ? (
        !syncError && (
          <Skeleton
            className="h-64"
            role="status"
            aria-label="正在载入标的池"
          />
        )
      ) : (
        <>
          <Card className="min-w-0 gap-4 py-4">
            <CardHeader className="gap-0 px-5">
              <CardTitle className="sr-only">标的池与独立回测</CardTitle>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {archive && batch ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => choose(pool.id)}
                      disabled={loading}
                    >
                      <ArrowLeft data-icon="inline-start" />
                      返回标的列表
                    </Button>
                    <Badge variant="secondary">批次 #{batch.id}</Badge>
                    <strong className="max-w-60 truncate" title={batch.name}>
                      {batch.name}
                    </strong>
                  </>
                ) : (
                  <>
                    <PoolPicker
                      pools={options}
                      value={pool.id}
                      choose={choose}
                      disabled={loading}
                    />
                    {!pool.id && <PoolEditor {...editor} pool={direct}>
                      <Button size="sm" disabled={loading}>
                        <Plus data-icon="inline-start" />
                        添加标的
                      </Button>
                    </PoolEditor>}
                    {!!pool.id && (
                      <>
                        <PoolEditor {...editor} pool={pool}>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={loading}
                          >
                            <Pencil data-icon="inline-start" />
                            添加或移除标的
                          </Button>
                        </PoolEditor>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="标的池更多操作"
                              disabled={loading}
                            >
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuGroup>
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => remove(pool)}
                              >
                                <Trash2 />
                                删除标的池
                              </DropdownMenuItem>
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    )}
                  </>
                )}
                {!!batches.length && (
                  <BatchHistory
                    batches={batches}
                    choose={(value) => choose(pool.id, value)}
                  />
                )}
                {!archive && (
                  <PoolEditor {...editor} pool={newPool()}>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!pools || loading}
                    >
                      <FolderPlus data-icon="inline-start" />
                      新建标的池
                    </Button>
                  </PoolEditor>
                )}
                <InputGroup className="ml-auto w-52 h-8">
                  <InputGroupInput
                    aria-label="搜索标的"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                    maxLength={40}
                    placeholder={archive ? "筛选历史标的" : "同花顺 · 搜索名称或代码"}
                  />
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  {query && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
                        aria-label="清空搜索"
                        onClick={() => search("")}
                      >
                        <X />
                      </InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
              {lookup && (
                <div className="col-span-full mt-3" aria-live="polite">
                  {!matches ? (
                    <small>正在搜索同花顺…</small>
                  ) : matches.error ? (
                    <RequestError title="同花顺搜索失败" error={matches.error} />
                  ) : additions?.length ? (
                    <div className="flex max-h-28 flex-wrap items-center gap-2 overflow-y-auto">
                      <small>同花顺 · 可添加</small>
                      {additions.map((stock) => (
                        <PoolEditor
                          key={stock.code}
                          {...editor}
                          pool={{ ...destination, members: [stock, ...destination.members] }}
                        >
                          <Button size="sm" variant="outline" disabled={loading}>
                            <Plus data-icon="inline-start" />
                            {stock.name} <small>{stock.code}</small>
                          </Button>
                        </PoolEditor>
                      ))}
                    </div>
                  ) : (
                    <small>{matches.rows.length ? "同花顺匹配结果已在当前标的池中" : "同花顺未找到匹配的沪深股票或 ETF"}</small>
                  )}
                </div>
              )}
            </CardHeader>
            <Separator />
            <CardContent className="flex min-w-0 flex-col gap-4 px-5">
              {archive && batch ? (
                <small>{ruleLabel(batch)}</small>
              ) : (
                !!members.length && (
                  <div className="flex flex-wrap items-center gap-4">
                    <span className="font-semibold">日线反转</span>
                    <div className="w-52">
                      <YearOptions
                        compact
                        years={rules.years}
                        disabled={loading}
                        change={(years) =>
                          configure({ ...rulesOf(rules), years })
                        }
                      />
                    </div>
                    <BuyFilters
                      compact
                      filters={rules.filters}
                      change={(filters) =>
                        configure({ ...rulesOf(rules), filters })
                      }
                      disabled={loading}
                    />
                    <Funding
                      valid={valid}
                      rules={rules}
                      change={configure}
                      disabled={loading}
                    />
                    <Button
                      className="ml-auto"
                      size="sm"
                      disabled={
                        loading || processing || !members.length || !valid
                      }
                      onClick={run}
                    >
                      {loading || processing ? (
                        <Spinner data-icon="inline-start" />
                      ) : (
                        <Play data-icon="inline-start" />
                      )}
                      {loading
                        ? "准备回测…"
                        : processing
                          ? "回测中"
                          : (chosen.length || members.length) === 1
                            ? "单只回测"
                            : chosen.length
                            ? "回测所选 · " + chosen.length + " 只"
                            : "批量回测"}
                    </Button>
                  </div>
                )
              )}
              {batch && (
                <div className="flex flex-col gap-2">
                  <div
                    className="flex flex-wrap items-center gap-2"
                    aria-live="polite"
                  >
                    {!archive && (
                      <Badge variant="secondary">批次 #{batch.id}</Badge>
                    )}
                    <small>
                      {batch.start} 至 {batch.asof} · 已完成 {batch.completed} /{" "}
                      {batch.total} 只
                    </small>
                    {batch.g6_delayed && (
                      <Badge variant="outline">G6 数据延迟 · 已使用最近完整交易日</Badge>
                    )}
                    {batch.failed > 0 && (
                      <Badge variant="warning">{batch.failed} 只失败</Badge>
                    )}
                    {!archive && changed && (
                      <Badge variant="outline">成分已变更</Badge>
                    )}
                    {dirty && (
                      <>
                        <Badge variant="warning">
                          参数已改 · 仍显示上次结果
                        </Badge>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={loading}
                          onClick={() => configure(undefined)}
                        >
                          <RotateCcw data-icon="inline-start" />
                          恢复参数
                        </Button>
                      </>
                    )}
                    {!archive && (
                      <Button
                        variant="link"
                        size="sm"
                        className="h-auto px-0"
                        onClick={() => choose(pool.id, batch.id)}
                      >
                        查看原批次
                      </Button>
                    )}
                  </div>
                  {processing && (
                    <Progress
                      value={(batch.completed * 100) / batch.total}
                      aria-label="批次进度"
                    />
                  )}
                </div>
              )}
              {batchError && (
                <RequestError
                  title="无法同步批次"
                  error={batchError}
                  retry={reload}
                />
              )}
              {batch && !current ? (
                !batchError && (
                  <Skeleton
                    className="h-56"
                    role="status"
                    aria-label="正在读取回测摘要"
                  />
                )
              ) : !members.length ? (
                !lookup && <Empty>
                  <EmptyHeader>
                    <EmptyTitle>暂无标的</EmptyTitle>
                  </EmptyHeader>
                  输入股票或 ETF 代码即可开始研究，每只标的独立回测。
                </Empty>
              ) : (
                <StockTable
                  key={[pool.id, archive, members.length].join("/")}
                  rows={rows}
                  batch={batch}
                  query={query}
                  selected={selected}
                  change={select}
                  retry={retry}
                  retrying={retrying}
                  transfer={(stocks, snapshot) =>
                    send(stocks, snapshot ?? rules)
                  }
                />
              )}
            </CardContent>
          </Card>
          {!!chosen.length && (
            <Card className="sticky bottom-3 z-10 flex-row flex-wrap items-center gap-3 px-4 py-3 shadow-md">
              <SelectionPopover
                kind="标的"
                label={"已选 " + chosen.length + " 只标的"}
                items={chosen.map(({ code, name }) => ({
                  id: code,
                  name,
                  remove: () =>
                    select((previous) => {
                      const next = { ...previous };
                      delete next[code];
                      return next;
                    }),
                }))}
              />
              <Button size="sm" variant="ghost" onClick={() => select({})}>
                清空选择
              </Button>
              <PoolEditor {...editor} pool={newPool(chosen)}>
                <Button
                  className="ml-auto"
                  variant="outline"
                  disabled={loading}
                >
                  保存为标的池
                </Button>
              </PoolEditor>
              <Button
                disabled={loading || !valid}
                onClick={() => send(chosen, rules)}
              >
                组合回测
                <ArrowRight data-icon="inline-end" />
              </Button>
            </Card>
          )}
        </>
      )}
      {deleting && (
        <DeletePool
          pool={deleting}
          close={() => remove(undefined)}
          deleted={() => {
            setPools((list) => list?.filter((p) => p.id !== deleting.id));
            remove(undefined);
            choose(0);
            reload();
            toast.success("已删除「" + deleting.name + "」");
          }}
        />
      )}
    </>
  );
}

function PoolPicker({
  pools,
  value,
  choose,
  disabled,
}: {
  pools: StockPool[];
  value: number;
  choose: (id: number) => void;
  disabled: boolean;
}) {
  if (pools.length > 5)
    return (
      <Select
        value={String(value)}
        disabled={disabled}
        onValueChange={(v) => choose(Number(v))}
      >
        <SelectTrigger size="sm" aria-label="选择标的池" className="w-60">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            {pools.map((p) => (
              <SelectItem value={String(p.id)} key={p.id}>
                {p.name} · {p.members.length} 只
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  return (
    <ToggleGroup
      variant="outline"
      type="single"
      aria-label="选择标的池"
      size="sm"
      disabled={disabled}
      value={String(value)}
      onValueChange={(v) => {
        if (v) choose(Number(v));
      }}
    >
      {pools.map((p) => (
        <ToggleGroupItem value={String(p.id)} key={p.id}>
          <span className="max-w-24 truncate" title={p.name}>
            {p.name}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function Funding({
  valid,
  rules,
  change,
  disabled,
}: {
  valid: boolean;
  rules: StudyRules;
  change: (r: StudyRules) => void;
  disabled: boolean;
}) {
  const patch = (edits: Partial<StudyRules>) =>
    change({ ...rulesOf(rules), ...edits });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-invalid={!valid}
          disabled={disabled}
        >
          <SlidersHorizontal data-icon="inline-start" />
          {valid
            ? "单只资金 " +
              (rules.capital % 10000 === 0
                ? rules.capital / 10000 + " 万"
                : rules.capital.toLocaleString("zh-CN") + " 元")
            : "检查资金设置"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <PopoverHeader>
          <PopoverTitle>单只回测参数</PopoverTitle>
        </PopoverHeader>
        <FieldGroup className="gap-3">
          <AmountField
            label="初始资金"
            value={rules.capital}
            change={(capital) => patch({ capital })}
            disabled={disabled}
          />
          <AmountField
            label="单只目标上限"
            value={rules.cap}
            change={(cap) => patch({ cap })}
            disabled={disabled}
          />
          <GivebackField
            value={rules.giveback}
            change={(giveback) => patch({ giveback })}
            disabled={disabled}
          />
        </FieldGroup>
      </PopoverContent>
    </Popover>
  );
}
