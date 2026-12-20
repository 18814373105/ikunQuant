import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableRow, TableCell } from "@/components/ui/table";
import { tradeContribution } from "./backtestMonth";
import { Sheet, signed } from "./Sheets";
import { cname, color, pnl, type Report } from "./types";

const pageSize = 50;

function PageSelect({
  label,
  count,
  page,
  setPage,
}: {
  label: string;
  count: number;
  page: number;
  setPage: (i: number) => void;
}) {
  const pages = Math.ceil(count / pageSize);
  if (pages <= 1) return null;
  return (
    <ButtonGroup className="ml-auto" aria-label={label}>
      <Button
        variant="outline"
        size="icon"
        aria-label="上一页"
        disabled={page === 0}
        onClick={() => setPage(page - 1)}
      >
        <ChevronLeft />
      </Button>
      <Select
        value={String(page)}
        onValueChange={(value) => setPage(Number(value))}
      >
        <SelectTrigger aria-label="跳转到页">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            {Array.from({ length: pages }, (_, i) => (
              <SelectItem key={i} value={String(i)}>
                {i + 1} / {pages}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <Button
        variant="outline"
        size="icon"
        aria-label="下一页"
        disabled={page === pages - 1}
        onClick={() => setPage(page + 1)}
      >
        <ChevronRight />
      </Button>
    </ButtonGroup>
  );
}

export function MonthlyTrades({
  report,
  month,
  changeMonth,
  review,
}: {
  report: Report;
  month: string;
  changeMonth: (month: string) => void;
  review: (code: string, bought: string) => void;
}) {
  const [page, setPage] = useState(0);
  const months = useMemo(
    () =>
      [...new Set(report.trades.map((trade) => trade.bought.slice(0, 7)))]
        .sort()
        .reverse(),
    [report.trades],
  );
  const { selected, realized, unrealized, closed } = useMemo(
    () => tradeContribution(report.trades, month),
    [report.trades, month],
  );
  const total = realized + unrealized;
  const start = report.equity[0]?.date;
  return (
    <Card className="min-w-0 gap-4">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>成交明细 · {selected.length} 笔</CardTitle>
          {!!months.length && (
            <Field orientation="horizontal" className="w-auto">
              <FieldLabel htmlFor="buy-month">买入月份</FieldLabel>
              <Select
                value={month || "all"}
                onValueChange={(value) => {
                  changeMonth(value === "all" ? "" : value);
                  setPage(0);
                }}
              >
                <SelectTrigger id="buy-month">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    <SelectItem value="all">全部月份</SelectItem>
                    {months.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          )}
        </div>
      </CardHeader>
      {selected.length ? (
        <>
          <CardContent
            aria-live="polite"
            className="grid grid-cols-3 gap-3 tabular-nums [&_b]:block [&_b]:text-lg"
          >
            <div>
              <small>已实现盈亏 · {closed} 笔</small>
              <b className={color(realized)}>{signed(realized)} 元</b>
            </div>
            <div>
              <small>期末浮盈亏 · {selected.length - closed} 笔</small>
              <b className={color(unrealized)}>{signed(unrealized)} 元</b>
            </div>
            <div>
              <small>合计贡献</small>
              <b className={color(total)}>{signed(total)} 元</b>
            </div>
          </CardContent>
          <CardContent className="flex min-w-0 flex-col gap-4">
            <ScrollArea
              key={month + "/" + page}
              className="**:data-[slot=scroll-area-viewport]:max-h-112 **:data-[slot=table-container]:overflow-visible"
            >
              <Sheet
                label="成交明细"
                columns={["标的", "买入日期", "卖出日期", "盈亏 / 元", "操作"]}
              >
                {selected
                  .slice(page * pageSize, (page + 1) * pageSize)
                  .map((trade) => {
                    const name = cname(report.portfolio, trade.code);
                    const profit = pnl(trade);
                    return (
                      <TableRow key={trade.code + "/" + trade.bought}>
                        <TableCell>
                          <div className="font-medium">{name}</div>
                          <div className="text-muted-foreground">
                            {trade.code}
                          </div>
                        </TableCell>
                        <TableCell>
                          {trade.bought}
                          {start && trade.bought < start && (
                            <div>
                              <Badge variant="outline">期初带入</Badge>
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          {trade.sold ?? (
                            <Badge variant="secondary">持仓中</Badge>
                          )}
                        </TableCell>
                        <TableCell className={color(profit)}>
                          {signed(profit)}
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={"复盘 " + name + " " + trade.bought}
                            onClick={() => review(trade.code, trade.bought)}
                          >
                            复盘 <ChevronRight data-icon="inline-end" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
              </Sheet>
            </ScrollArea>
            <PageSelect
              label="成交明细分页"
              count={selected.length}
              page={page}
              setPage={setPage}
            />
          </CardContent>
        </>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>暂无成交记录</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </Card>
  );
}

export function SkippedTrades({ report }: { report: Report }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    results.current
      ?.querySelector("[data-slot=scroll-area-viewport]")
      ?.scrollTo(0, 0);
  }, [page, search]);
  const entries = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query
      ? report.skipped.filter((entry) =>
          [
            entry.day,
            entry.code,
            entry.kind,
            cname(report.portfolio, entry.code),
          ].some((value) => value.toLowerCase().includes(query)),
        )
      : report.skipped;
  }, [report, search]);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <InputGroup className="max-w-sm">
          <InputGroupInput
            type="search"
            aria-label="搜索跳过记录"
            placeholder="日期、标的、代码或原因"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupAddon align="inline-end" aria-live="polite">
            {entries.length} 条
          </InputGroupAddon>
        </InputGroup>
        <PageSelect
          label="跳过记录分页"
          count={entries.length}
          page={page}
          setPage={setPage}
        />
      </div>
      {entries.length ? (
        <ScrollArea
          ref={results}
          className="h-72 **:data-[slot=table-container]:overflow-visible"
        >
          <Sheet label="跳过记录" columns={["交易日", "标的", "代码", "原因"]}>
            {entries
              .slice(page * pageSize, (page + 1) * pageSize)
              .map((entry, i) => (
                <TableRow key={i}>
                  <TableCell>{entry.day}</TableCell>
                  <TableCell>{cname(report.portfolio, entry.code)}</TableCell>
                  <TableCell>{entry.code}</TableCell>
                  <TableCell>
                    <Badge variant="outline">{entry.kind}</Badge>
                  </TableCell>
                </TableRow>
              ))}
          </Sheet>
        </ScrollArea>
      ) : (
        <Empty className="h-72">
          <EmptyHeader>
            <EmptyDescription>没有匹配的跳过记录</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
