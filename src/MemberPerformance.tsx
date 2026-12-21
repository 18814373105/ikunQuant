import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TableCell, TableRow } from "@/components/ui/table";
import { PanelHead, Sheet, signed } from "./Sheets";
import { memberPerformance } from "./tradeSort";
import { color, money, type ResearchReport } from "./types";

type Column = "count" | "bought" | "profit" | "returnPct";
type Sort = { column: Column; direction: "ascending" | "descending" };

export function useMemberPerformance(report: ResearchReport) {
  const [order, setOrder] = useState<Sort | null>(null);
  const rows = useMemo(() => memberPerformance(report), [report]);
  const list = useMemo(() => {
    if (!order) return rows;
    const sign = order.direction === "ascending" ? 1 : -1;
    return rows.toSorted((a, b) => {
      const x = a[order.column];
      const y = b[order.column];
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return sign * (x - y);
    });
  }, [rows, order]);
  const header = (column: Column, label: string) => ({
    label,
    direction: order?.column === column ? order.direction : undefined,
    sort: () =>
      setOrder((old) => ({
        column,
        direction:
          old?.column === column && old.direction === "descending"
            ? "ascending"
            : "descending",
      })),
  });
  return { list, header };
}

export function MemberPerformance({
  list,
  header,
  review,
}: ReturnType<typeof useMemberPerformance> & { review?: (code: string) => void }) {
  return (
    <Card>
      <PanelHead title="个股贡献">
        <Badge variant="secondary">{list.length} 只标的</Badge>
      </PanelHead>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <small>
          个股收益率 = 总盈亏 ÷ 累计买入金额。总盈亏包含期末持仓浮盈亏，未买入显示「—」。
        </small>
        <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-128 **:data-[slot=table-container]:overflow-visible">
          <Sheet
            label="个股贡献"
            columns={[
              "标的",
              header("count", "买入次数"),
              header("bought", "累计买入 / 元"),
              header("profit", "盈亏 / 元"),
              header("returnPct", "收益率"),
              ...(review ? ["操作"] : []),
            ]}
          >
            {list.map((m) => (
              <TableRow key={m.code}>
                <TableCell>
                  <div className="font-medium">{m.name}</div>
                  <div className="text-muted-foreground">{m.code}</div>
                </TableCell>
                <TableCell>{m.count}</TableCell>
                <TableCell>{money(m.bought)}</TableCell>
                <TableCell className={color(m.profit)}>{money(m.profit)}</TableCell>
                <TableCell className={color(m.profit)}>
                  {m.returnPct === null ? "—" : signed(m.returnPct) + "%"}
                </TableCell>
                {review && (
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={"复盘 " + m.name}
                      onClick={() => review(m.code)}
                    >
                      复盘 <ChevronRight data-icon="inline-end" />
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </Sheet>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}