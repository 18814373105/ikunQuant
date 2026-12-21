import { useState, useEffect } from "react";
import {
  ArrowRight,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChartSpline,
  Search,
  Star,
  SlidersHorizontal,
  Info,
  TriangleAlert,
  X,
  Play,
  Layers,
  ChartNoAxesCombined,
  BriefcaseBusiness,
  ChevronLeft,
  ChevronRight,
  History,
  Plus,
} from "lucide-react";
import {
  getCoreRowModel,
  useReactTable,
  functionalUpdate,
  type SortingState,
  type ColumnDef,
} from "@tanstack/react-table";
import { Checkbox } from "@/components/ui/checkbox";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
} from "@/components/ui/popover";
import { FieldSet, FieldLegend } from "@/components/ui/field";
import { SelectionPopover } from "./SelectionPopover";
import {
  Favorite,
  ExperimentActions,
  maxExperiments,
  type ChooseExperiment,
} from "./ExperimentActions";
import { drawdownPercent, EXPERIMENT_VERSION, versionLabel } from "./experimentMetrics";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardContent,
  CardTitle,
  CardFooter,
  CardAction,
} from "@/components/ui/card";
import {
  Empty,
  EmptyMedia,
  EmptyTitle,
  EmptyHeader,
} from "@/components/ui/empty";
import { PortfolioBadge } from "./PortfolioSettings";
import { allocationTotals } from "./allocation";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { invoke } from "./api";
import { RequestError } from "./RequestError";
import {
  color,
  money,
  type ExperimentSummary,
  strategyOf,
  strategyLabels,
  type ExperimentRef,
  type Portfolio,
} from "./types";
import { signed } from "./Sheets";

function ExperimentDetails({ item }: { item: ExperimentSummary }) {
  const partial = item.covered_count < item.member_count;
  const warning = partial || item.version < EXPERIMENT_VERSION || item.warning_count > 0;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto"
          aria-label={
            "实验 #" + item.id + " 详情" + (warning ? "，有提示" : "")
          }
        >
          {warning ? (
            <TriangleAlert className="text-warning" />
          ) : (
            <Info className="text-muted-foreground" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 flex-col gap-3">
        <PopoverHeader>
          <PopoverTitle className="wrap-anywhere">
            #{item.id} · {item.name}
          </PopoverTitle>
        </PopoverHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:text-right">
          <dt>保存时间</dt>
          <dd>{item.checked.slice(0, 16).replace("T", " ")}</dd>
          <dt>策略</dt>
          <dd>{strategyLabels[item.strategy]}</dd>
          <dt>回测区间</dt>
          <dd>
            {item.start} 至 {item.asof}
          </dd>
          <dt>初始资金</dt>
          <dd>{money(item.capital)} 元</dd>
          <dt>参与标的</dt>
          <dd>
            {item.covered_count} / {item.member_count} 只
          </dd>
          <dt>交易</dt>
          <dd>{item.trade_count} 笔</dd>
          {item.strategy === "balance" && (
            <>
              <dt>调仓计划</dt>
              <dd>{item.plan_count} 份</dd>
            </>
          )}
          <dt>行情口径</dt>
          <dd>{versionLabel(item.version)}</dd>
        </dl>
        {(partial || item.warning_count > 0) && (
          <div className="flex flex-wrap gap-2">
            {partial && (
              <Badge variant="warning">
                {item.member_count - item.covered_count} 只缺少行情
              </Badge>
            )}
            {item.warning_count > 0 && (
              <Badge variant="warning">{item.warning_count} 条行情提示</Badge>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

type ExperimentRow = ExperimentSummary & { yearError?: string };
type Results = { total: number; items: ExperimentRow[] };
const columns: ColumnDef<ExperimentRow>[] = [
  { accessorKey: "id" },
  { id: "return", accessorFn: (item) => item.value / item.capital },
  { accessorKey: "drawdown" },
];
const empty: ExperimentRow[] = [];
const defaults = { query: "", favorite: false, strategy: "all" };
type Selection = {
  selected: ExperimentRef[];
  change: (items: ExperimentRef[]) => void;
  compare: () => void;
};

function SelectionBar({ selected, change, compare }: Selection) {
  return (
    <Card className="sticky bottom-3 z-10 flex-row flex-wrap items-center gap-3 px-4 py-3 shadow-md">
      <SelectionPopover
        kind="实验"
        label={"已选 " + selected.length + " / " + maxExperiments}
        items={selected.map(({ id, name }) => ({
          id: "#" + id,
          name,
          remove: () => change(selected.filter((x) => x.id !== id)),
        }))}
      />
      {selected.length === 1 && <small>再选 1 份即可对比</small>}
      <div className="ml-auto flex gap-2">
        <Button variant="ghost" size="sm" onClick={() => change([])}>
          清空选择
        </Button>
        <Button size="sm" disabled={selected.length < 2} onClick={compare}>
          <ChartSpline data-icon="inline-start" />
          对比实验
        </Button>
      </div>
    </Card>
  );
}

export function Experiments({
  recent,
  revision,
  busy,
  newDraft,
  choose,
  updated,
  selected,
  change,
  compare,
}: Selection & {
  recent?: () => void;
  revision: number;
  busy: boolean;
  newDraft: () => void;
  choose: ChooseExperiment;
  updated: (id: number, name: string | null) => void;
}) {
  const [pagination, setPagination] = useState({
    pageIndex: 0,
    pageSize: recent ? 4 : 10,
  });
  const [sorting, setSorting] = useState<SortingState>([
    { id: "id", desc: true },
  ]);
  const [filters, setFilters] = useState(defaults);
  const [page, setPage] = useState<Results>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const refresh = () => setReload((n) => n + 1);
  const { pageIndex, pageSize } = pagination;
  const { query, favorite, strategy } = filters;
  function filter(patch: Partial<typeof defaults>) {
    setFilters({ ...filters, ...patch });
    setPagination({ ...pagination, pageIndex: 0 });
  }
  useEffect(() => {
    let current = true;
    setError("");
    const timer = window.setTimeout(
      () => {
        invoke<Results>("experiments", {
          offset: pageIndex * pageSize,
          limit: pageSize,
          query,
          favorite,
          strategy: strategy === "all" ? undefined : strategy,
          sort: sorting[0].id,
          descending: sorting[0].desc,
        })
          .then(async (data) => {
            if (!current) return;
            const last = Math.max(0, Math.ceil(data.total / pageSize) - 1);
            if (pageIndex > last) {
              setPagination({ pageIndex: last, pageSize });
              return;
            }
            setPage(data);
            if (recent) return;
            // Fill only the visible page, one backtest at a time.
            for (const item of data.items) {
              if (!current) return;
              if (item.version !== EXPERIMENT_VERSION || item.years === 1 || item.year_value != null) continue;
              if (item.strategy === "balance" && item.archived_rules) continue;
              let result: ExperimentRow;
              try {
                const year_value = await invoke<number>("experiment_year_value", {
                  id: item.id,
                });
                result = { ...item, year_value };
              } catch (error) {
                result = { ...item, yearError: String(error) };
              }
              if (!current) return;
              setPage((page) => page && {
                ...page,
                items: page.items.map((row) => row === item ? result : row),
              });
            }
          })
          .catch((e) => {
            if (current) setError(String(e));
          });
      },
      query ? 160 : 0,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [
    !!recent,
    pageIndex,
    pageSize,
    query,
    strategy,
    favorite,
    sorting,
    revision,
    reload,
  ]);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 30000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, []);
  const items = page?.items ?? empty;
  const rowSelection = Object.fromEntries(
    selected.map((item) => [item.id, true]),
  );
  const table = useReactTable({
    data: items,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (item) => String(item.id),
    state: { pagination, sorting, rowSelection },
    manualPagination: true,
    manualSorting: true,
    rowCount: page?.total ?? 0,
    onPaginationChange: setPagination,
    enableSortingRemoval: false,
    enableMultiSort: false,
    onSortingChange: (update) => {
      setSorting(update);
      setPagination({ ...pagination, pageIndex: 0 });
    },
    enableRowSelection: (row) =>
      !!rowSelection[row.id] || selected.length < maxExperiments,
    onRowSelectionChange: (update) => {
      const next = functionalUpdate(update, rowSelection);
      change([
        ...selected.filter((x) => next[x.id]),
        ...items
          .filter((x) => next[x.id] && !rowSelection[x.id])
          .map(({ id, name }) => ({ id, name })),
      ]);
    },
  });
  function sortable(id: string, title: string) {
    const column = table.getColumn(id)!;
    const sort = column.getIsSorted();
    const Icon =
      sort === "desc" ? ArrowDown : sort === "asc" ? ArrowUp : ArrowUpDown;
    return (
      <TableHead
        aria-sort={sort === "desc" ? "descending" : sort ? "ascending" : "none"}
        className="text-right"
      >
        <Button
          size="xs"
          className="-mx-1.5"
          variant="ghost"
          onClick={column.getToggleSortingHandler()}
        >
          {title}
          <Icon data-icon="inline-end" />
        </Button>
      </TableHead>
    );
  }
  const strategyFilter =
    strategy === "balance" || strategy === "reversal"
      ? strategyLabels[strategy]
      : "";
  const filtered = !!query.trim() || favorite || !!strategyFilter;
  return (
    <>
      <Card className="min-w-0 gap-4">
        {recent ? (
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              最近实验
              {page && <Badge variant="secondary">共 {page.total} 份</Badge>}
            </CardTitle>
            <CardAction>
              <Button size="sm" variant="ghost" onClick={recent}>
                全部记录
                <ArrowRight data-icon="inline-end" />
              </Button>
            </CardAction>
          </CardHeader>
        ) : (
          <CardContent className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              variant="outline"
              type="single"
              size="sm"
              aria-label="收藏筛选"
              value={favorite ? "star" : "all"}
              onValueChange={(v) => {
                if (v) filter({ favorite: v === "star" });
              }}
            >
              <ToggleGroupItem value="all">
                全部实验{!filtered && page ? " · " + page.total : ""}
              </ToggleGroupItem>
              <ToggleGroupItem value="star">
                <Star data-icon="inline-start" />
                已收藏
              </ToggleGroupItem>
            </ToggleGroup>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant={strategyFilter ? "secondary" : "outline"}
                  size="sm"
                >
                  <SlidersHorizontal data-icon="inline-start" />
                  {strategyFilter || "筛选"}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="flex w-80 flex-col gap-3"
              >
                <FieldSet className="gap-2">
                  <FieldLegend variant="label">投资策略</FieldLegend>
                  <ToggleGroup
                    type="single"
                    size="sm"
                    className="w-full"
                    variant="outline"
                    aria-label="投资策略"
                    value={strategy}
                    onValueChange={(strategy) => {
                      if (strategy) filter({ strategy });
                    }}
                  >
                    <ToggleGroupItem className="flex-1" value="all">
                      全部
                    </ToggleGroupItem>
                    <ToggleGroupItem className="flex-1" value="balance">
                      动态平衡
                    </ToggleGroupItem>
                    <ToggleGroupItem className="flex-1" value="reversal">
                      日线反转
                    </ToggleGroupItem>
                  </ToggleGroup>
                </FieldSet>
                <Button
                  className="self-end"
                  variant="ghost"
                  size="sm"
                  disabled={!strategyFilter}
                  onClick={() => filter({ strategy: "all" })}
                >
                  重置筛选
                </Button>
              </PopoverContent>
            </Popover>
            <InputGroup className="h-8 min-w-36 max-w-60 flex-1">
              <InputGroupInput
                aria-label="搜索实验"
                placeholder="实验名称、#编号或标的"
                value={query}
                onChange={(e) => filter({ query: e.target.value })}
              />
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    aria-label="清空搜索"
                    size="icon-xs"
                    onClick={() => filter({ query: "" })}
                  >
                    <X />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
            {filtered && page && (
              <Badge variant="secondary">{page.total} 份</Badge>
            )}
            <Button className="ml-auto" size="sm" onClick={newDraft}>
              <Plus data-icon="inline-start" />
              新建回测
            </Button>
          </CardContent>
        )}
        <CardContent>
          {error ? (
            <RequestError
              title="读取实验记录失败"
              error={error}
              retry={refresh}
            />
          ) : !page ? (
            <Skeleton
              className="h-32"
              role="status"
              aria-label="读取实验记录"
            />
          ) : !page.total ? (
            <Empty className="border py-8 md:p-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <History />
                </EmptyMedia>
                <EmptyTitle>
                  {filtered ? "没有匹配的实验" : "还没有实验记录"}
                </EmptyTitle>
              </EmptyHeader>
              {filtered && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => filter(defaults)}
                >
                  清除筛选
                </Button>
              )}
            </Empty>
          ) : (
            <Table
              aria-label="实验记录"
              className="tabular-nums @max-[1020px]/main:[&_td]:px-1 @max-[1020px]/main:[&_th]:px-1"
            >
              <TableHeader>
                <TableRow>
                  {!recent && (
                    <>
                      <TableHead className="w-10 text-center">对比</TableHead>
                      <TableHead className="w-10">
                        <span className="sr-only">收藏</span>
                      </TableHead>
                    </>
                  )}
                  <TableHead>实验名称</TableHead>
                  <TableHead>策略</TableHead>
                  {recent ? (
                    <>
                      <TableHead className="text-right">累计收益率</TableHead>
                      <TableHead className="text-right">最大回撤</TableHead>
                    </>
                  ) : (
                    <>
                      {sortable("return", "累计收益率")}
                      <TableHead
                        className="text-right"
                        title="与结果页「近 1 年」一致，以初始资金独立回测"
                      >
                        近1年收益率
                      </TableHead>
                      {sortable("drawdown", "最大回撤")}
                    </>
                  )}
                  <TableHead className="hidden text-right @min-[900px]/main:table-cell">
                    交易笔数
                  </TableHead>
                  {recent ? (
                    <TableHead className="text-right">保存时间</TableHead>
                  ) : (
                    sortable("id", "保存时间")
                  )}
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => {
                  const item = row.original;
                  const pct = (item.value / item.capital - 1) * 100;
                  const yearValue = item.years === 1 ? item.value : item.year_value;
                  const yearPct = yearValue == null ? null : (yearValue / item.capital - 1) * 100;
                  return (
                    <TableRow
                      key={row.id}
                      data-state={
                        !recent && row.getIsSelected() ? "selected" : undefined
                      }
                    >
                      {!recent && (
                        <>
                          <TableCell className="text-center">
                            <Checkbox
                              aria-label={"选择实验 #" + item.id}
                              checked={row.getIsSelected()}
                              disabled={!row.getCanSelect()}
                              onCheckedChange={(v) =>
                                row.toggleSelected(v === true)
                              }
                            />
                          </TableCell>
                          <TableCell className="text-center">
                            <Favorite item={item} changed={refresh} />
                          </TableCell>
                        </>
                      )}
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <small className="min-w-6">#{item.id}</small>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="min-w-0 max-w-28 justify-start px-1 @min-[920px]/main:max-w-36 @min-[1100px]/main:max-w-56"
                            disabled={busy}
                            onClick={() => choose(item.id, "open")}
                          >
                            <span className="truncate" title={item.name}>
                              {item.name}
                              {item.strategy === "balance" && item.archived_rules && " · 历史规则"}
                            </span>
                          </Button>
                          <ExperimentDetails item={item} />
                        </div>
                      </TableCell>
                      <TableCell>{strategyLabels[item.strategy]}</TableCell>
                      <TableCell
                        className={"text-right font-medium " + color(pct)}
                      >
                        {signed(pct)}%
                      </TableCell>
                      {!recent && (
                        <TableCell className="text-right font-medium">
                          {yearPct !== null ? (
                            <span className={color(yearPct)}>{signed(yearPct)}%</span>
                          ) : item.strategy === "balance" && item.archived_rules ? (
                            "—"
                          ) : item.yearError ? (
                            <Button variant="ghost" size="xs" title={item.yearError} onClick={refresh}>
                              重试
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">计算中…</span>
                          )}
                        </TableCell>
                      )}
                      <TableCell className="text-right">
                        {drawdownPercent(item.drawdown)}
                      </TableCell>
                      <TableCell className="hidden text-right @min-[900px]/main:table-cell">
                        {item.trade_count}
                      </TableCell>
                      <TableCell className="text-right">
                        <small>
                          <time dateTime={item.checked}>
                            <span className="hidden @min-[960px]/main:inline">
                              {item.checked.slice(0, 5)}
                            </span>
                            {item.checked.slice(5, 16).replace("T", " ")}
                          </time>
                        </small>
                      </TableCell>
                      <TableCell>
                        <ExperimentActions
                          item={item}
                          choose={choose}
                          changed={(saved) => {
                            updated(item.id, saved?.name ?? null);
                            refresh();
                          }}
                          busy={busy}
                          recent={!!recent}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
        {!recent && page && page.total > pageSize && (
          <CardFooter className="justify-end gap-2">
            <small className="mr-auto">
              第 {pageIndex + 1} / {table.getPageCount()} 页
            </small>
            <Button
              size="sm"
              variant="outline"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
            >
              <ChevronLeft data-icon="inline-start" />
              上一页
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
            >
              下一页
              <ChevronRight data-icon="inline-end" />
            </Button>
          </CardFooter>
        )}
      </Card>
      {!recent && !!selected.length && (
        <SelectionBar selected={selected} change={change} compare={compare} />
      )}
    </>
  );
}

export function InactivePortfolios({
  all,
  library,
  copy,
  add,
  open,
  start,
  busy,
}: {
  all: Portfolio[];
  library: () => void;
  copy: (p: Portfolio) => void;
  add: () => void;
  open: (id: number) => void;
  start: (p: Portfolio) => void;
  busy: boolean;
}) {
  if (!all.length)
    return (
      <Card>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <BriefcaseBusiness />
            </EmptyMedia>
            <EmptyTitle>暂无正式组合</EmptyTitle>
          </EmptyHeader>
          <Button variant="outline" onClick={add}>
            <Plus data-icon="inline-start" />
            新建组合
          </Button>
        </Empty>
      </Card>
    );
  return (
    <section aria-label="正式组合" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-base font-semibold">正式组合</h2>
        <Badge variant="secondary">{all.length} 个</Badge>
        <Button className="ml-auto" variant="ghost" size="sm" onClick={library}>
          管理组合
          <ArrowRight data-icon="inline-end" />
        </Button>
      </div>
      <div className="grid gap-4 @min-[600px]/main:grid-cols-2 @min-[746px]/main:grid-cols-3">
        {all.slice(0, 3).map((p) => {
          const balance = "allocations" in p;
          const Icon = balance ? Layers : ChartNoAxesCombined;
          return (
            <Card
              key={p.id}
              className="min-w-0 gap-4 @max-[970px]/main:[&>[data-slot]]:px-4"
            >
              <CardHeader className="flex items-start gap-3">
                <div className="flex size-10 @max-[970px]/main:size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-sidebar-accent-foreground">
                  <Icon className="size-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <CardTitle>
                    <Button
                      variant="link"
                      className="h-auto max-w-full p-0"
                      title={p.name}
                      onClick={() => open(p.id)}
                    >
                      <span className="truncate">{p.name}</span>
                    </Button>
                  </CardTitle>
                  <small>
                    {strategyLabels[strategyOf(p)]} · {p.members.length} 只
                  </small>
                </div>
                <PortfolioBadge portfolio={p} />
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div className="min-w-0">
                    <small>初始资金 / 元</small>
                    <div className="text-2xl @max-[970px]/main:text-xl font-semibold tracking-tight break-all">
                      {money(p.capital)}
                    </div>
                  </div>
                  <small className="shrink-0">
                    {balance
                      ? "目标现金 " + allocationTotals(p.allocations).cash + "%"
                      : "单只上限 " + p.cap.toLocaleString("zh-CN")}
                  </small>
                </div>
                <div
                  className="truncate text-sm text-muted-foreground"
                  title={p.members.map((m) => m.name).join("、")}
                >
                  {p.members.map((m) => m.name).join("、")}
                </div>
              </CardContent>
              <CardFooter className="mt-auto gap-2 border-t pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-2"
                  onClick={() => copy(p)}
                >
                  复制到研究区
                </Button>
                <Button
                  className="ml-auto"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={"启动" + p.name}
                  onClick={() => start(p)}
                >
                  <Play data-icon="inline-start" />
                  启动
                </Button>
              </CardFooter>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
