import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  RotateCw,
  Search,
} from "lucide-react";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type RowSelectionState,
  type OnChangeFn,
} from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Trace } from "./Trace";
import { StockDetails } from "./StockDetails";
import { drawdownPercent } from "./experimentMetrics";
import { signed } from "./Sheets";
import { color, money } from "./types";
import type { Stock, StockBatch, StockRow } from "./stockStudy";

export type PoolRow = Stock & { result?: StockRow };
const metrics = [
  ["total", "累计收益"],
  ["annual", "年化收益"],
  ["drawdown", "最大回撤"],
  ["win_rate", "胜率"],
  ["fill_count", "成交次数"],
  ["closed", "已平仓"],
] as const;
const labels: Partial<Record<(typeof metrics)[number][0], string>> = {
  annual: "按首末估值日间隔的自然天数折算",
  win_rate: "盈利的已平仓交易 ÷ 全部已平仓交易",
  fill_count: "区间内每次买入、卖出各计一次",
};
const columns: ColumnDef<PoolRow>[] = [
  {
    id: "stock",
    accessorFn: (r) => r.name + " " + r.code,
    filterFn: (row, column, value: string) => {
      const stock = row.getValue<string>(column).toLowerCase();
      return value.toLowerCase().split(/\s+/).every((term) => stock.includes(term));
    },
  },
  ...metrics.map(([key]) => ({
    id: key,
    accessorFn: (r: PoolRow) => r.result?.summary?.[key] ?? undefined,
    sortUndefined: "last" as const,
    sortDescFirst: key !== "drawdown",
  })),
];

export function StockTable({
  rows,
  batch,
  query,
  selected,
  change,
  retry,
  retrying,
  transfer,
}: {
  rows: PoolRow[];
  batch?: StockBatch;
  query: string;
  selected: RowSelectionState;
  change: OnChangeFn<RowSelectionState>;
  retry: (code: string) => void;
  retrying?: string;
  transfer: (stocks: Stock[], snapshot?: StockBatch) => void;
}) {
  const [sorting, setSorting] = useState<SortingState>([
    { id: "total", desc: true },
  ]);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [query]);
  const pageSize = 15;
  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (r) => r.code,
    state: {
      sorting,
      rowSelection: selected,
      columnFilters: [{ id: "stock", value: query.trim() }],
      pagination: { pageIndex: index, pageSize },
    },
    onSortingChange: (next) => {
      setSorting(next);
      setIndex(0);
    },
    onRowSelectionChange: change,
    enableMultiSort: false,
    enableSortingRemoval: false,
    autoResetPageIndex: false,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });
  const count = table.getFilteredRowModel().rows.length;
  const pages = table.getPageCount();
  if (!count)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Search />
          </EmptyMedia>
          <EmptyTitle>当前列表无匹配标的</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  return (
    <>
      <Table
        aria-label="标的独立回测"
        className="tabular-nums [&_td:nth-child(n+3)]:text-right [&_th:nth-child(n+3)]:text-right"
      >
        <TableHeader>
          <TableRow>
            <TableHead className="w-9">
              <Checkbox
                aria-label="全选当前页"
                checked={
                  table.getIsAllPageRowsSelected() ||
                  (table.getIsSomePageRowsSelected() && "indeterminate")
                }
                onCheckedChange={(v) =>
                  table.toggleAllPageRowsSelected(v === true)
                }
              />
            </TableHead>
            <TableHead>标的</TableHead>
            {batch &&
              metrics.map(([key, label]) => {
                const column = table.getColumn(key)!;
                const order = column.getIsSorted();
                const Icon =
                  order === "desc"
                    ? ArrowDown
                    : order === "asc"
                      ? ArrowUp
                      : ArrowUpDown;
                const sortButton = (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="-mx-2 gap-1 px-2"
                    onClick={column.getToggleSortingHandler()}
                  >
                    {label}
                    <Icon data-icon="inline-end" />
                  </Button>
                );
                return (
                  <TableHead
                    key={key}
                    className={
                      key === "closed" ? "@max-[900px]/main:hidden" : undefined
                    }
                    aria-sort={
                      order === "desc"
                        ? "descending"
                        : order === "asc"
                          ? "ascending"
                          : "none"
                    }
                  >
                    {labels[key] ? (
                      <Tooltip>
                        <TooltipTrigger asChild>{sortButton}</TooltipTrigger>
                        <TooltipContent>{labels[key]}</TooltipContent>
                      </Tooltip>
                    ) : (
                      sortButton
                    )}
                  </TableHead>
                );
              })}
            <TableHead
              className={batch ? "@max-[900px]/main:hidden" : undefined}
            >
              {batch ? "收益走势" : "代码"}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => {
            const { code, name, result } = row.original;
            const summary = result?.summary;
            return (
              <TableRow
                key={code}
                data-state={row.getIsSelected() ? "selected" : undefined}
              >
                <TableCell>
                  <Checkbox
                    aria-label={"选择 " + name + " " + code}
                    checked={row.getIsSelected()}
                    onCheckedChange={(v) => row.toggleSelected(v === true)}
                  />
                </TableCell>
                <TableCell>
                  <StockDetails
                    member={{ code, name }}
                    batch={batch}
                    summary={summary}
                    transfer={() =>
                      transfer([{ code, name }], summary ? batch : undefined)
                    }
                  />
                  {batch && (
                    <div className="flex items-center gap-2">
                      <small>{code}</small>
                      {summary?.insufficient_lot && (
                        <Badge variant="warning" title="买入时可用现金或单只上限不足以支付一手及交易成本">不足一手</Badge>
                      )}
                      {!!summary?.warning_count && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Badge variant="warning" tabIndex={0}>
                              提示
                            </Badge>
                          </TooltipTrigger>
                          <TooltipContent>
                            {summary.warning_count} 项行情提示
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  )}
                </TableCell>
                {!batch ? (
                  <TableCell>{code}</TableCell>
                ) : summary ? (
                  <>
                    {metrics.map(([key]) => {
                      const v = summary[key];
                      const ratio = key === "total" || key === "annual";
                      return (
                        <TableCell
                          key={key}
                          className={
                            ratio
                              ? color(v ?? 0)
                              : key === "closed"
                                ? "@max-[900px]/main:hidden"
                                : key === "drawdown" && v
                                  ? "text-negative"
                                  : undefined
                          }
                        >
                          {v === null
                            ? "—"
                            : key === "drawdown"
                              ? drawdownPercent(v)
                              : key === "win_rate"
                                ? money(v * 100) + "%"
                                : ratio
                                  ? signed(v * 100) + "%"
                                  : v}
                        </TableCell>
                      );
                    })}
                    <TableCell className="@max-[900px]/main:hidden">
                      <Trace values={summary.trend} />
                    </TableCell>
                  </>
                ) : (
                  <TableCell colSpan={metrics.length + 1}>
                    {result?.error ? (
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2 text-left whitespace-normal">
                          <Badge variant="warning">失败</Badge>
                          <span className="max-w-lg wrap-anywhere text-muted-foreground">
                            {result.error}
                          </span>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!!retrying}
                          onClick={() => retry(code)}
                          aria-label={"重试 " + code}
                        >
                          {retrying === code ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <RotateCw data-icon="inline-start" />
                          )}
                          重试
                        </Button>
                      </div>
                    ) : result ? (
                      <Badge variant="secondary">
                        <Spinner />
                        计算中
                      </Badge>
                    ) : (
                      <small>未回测</small>
                    )}
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
        <small>共 {count} 只</small>
        {pages > 1 && (
          <ButtonGroup aria-label="标的分页">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="上一页"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
            >
              <ChevronLeft />
            </Button>
            <ButtonGroupText>
              {index + 1} / {pages}
            </ButtonGroupText>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label="下一页"
              disabled={index >= pages - 1}
              onClick={() => setIndex(index + 1)}
            >
              <ChevronRight />
            </Button>
          </ButtonGroup>
        )}
      </div>
    </>
  );
}
