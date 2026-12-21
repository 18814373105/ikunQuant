import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Info } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Spinner } from "@/components/ui/spinner";
import { RequestError } from "./RequestError";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TableCell, TableRow } from "@/components/ui/table";
import { allocationTotals, limits } from "./allocation";
import { Sheet } from "./Sheets";
import {
  balanceModes,
  weightBasis,
  filterNames,
  money,
  strategyLabels,
  strategyOf,
  type Portfolio,
} from "./types";

export function portfolioStatus(p: Portfolio) {
  return p.started ? "运行中" : p.ended ? "已停止" : "未启动";
}

export function PortfolioBadge({ portfolio: p }: { portfolio: Portfolio }) {
  return (
    <Badge variant={p.started ? "success" : p.ended ? "secondary" : "outline"}>
      {portfolioStatus(p)}
    </Badge>
  );
}

export function StartDialog({
  portfolio,
  onConfirm,
  onCancel,
  pending,
  error,
  sourceCapital,
}: {
  portfolio: Portfolio;
  onConfirm: () => void;
  onCancel: () => void;
  pending: boolean;
  error: string;
  sourceCapital?: number;
}) {
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <AlertDialogContent className="max-h-[92dvh] overflow-auto sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            启动模拟运行 · {portfolio.name.trim()}
          </AlertDialogTitle>
          <AlertDialogDescription>
            从空仓开始，运行期间锁定资金、标的和策略。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <PortfolioSettings portfolio={portfolio} />
        <p className="text-sm text-muted-foreground">
          {"allocations" in portfolio
            ? "首次建仓 · 北京时间 09:30 前启动可参与当日开盘，否则顺延至下个共同交易日。"
            : "首次检查 · 北京时间 15:00 前启动可检查当日收盘信号，否则顺延至下个交易日。"}
        </p>
        {sourceCapital !== undefined && portfolio.capital !== sourceCapital && (
          <Alert variant="warning">
            <Info />
            <AlertDescription>
              原实验资金 {money(sourceCapital)} 元，新金额尚未回测。
            </AlertDescription>
          </Alert>
        )}
        {error && <RequestError title="未能启动组合" error={error} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {pending && <Spinner data-icon="inline-start" />}
            {pending ? "正在启动…" : "确认启动"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PortfolioSettings({
  portfolio: p,
  showCapital = true,
}: {
  portfolio: Portfolio;
  showCapital?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{strategyLabels[strategyOf(p)]}</Badge>
        {showCapital && (
          <span>
            初始资金{" "}
            <strong className="tabular-nums">{money(p.capital)} 元</strong>
          </span>
        )}
        <span>{p.members.length} 只标的</span>
      </div>
      {"allocations" in p ? (
        <>
          <p>
            {weightBasis(p.fixed_capital)} · {balanceModes[p.mode]} · 初始现金{" "}
            {allocationTotals(p.allocations).cash}%
          </p>

          <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-80">
            <Sheet
              label="目标仓位与触发条件"
              columns={["标的", "目标仓位", "阈值 / 百分点", "触发条件"]}
            >
              {p.members.map(({ code, name }) => {
                const a = p.allocations[code];
                return (
                  <TableRow key={code}>
                    <TableCell>
                      <div className="font-medium">{name}</div>
                      <small>{code}</small>
                    </TableCell>
                    <TableCell>{a.target}%</TableCell>
                    <TableCell>
                      {a.threshold === 0 ? "—" : "±" + a.threshold}
                    </TableCell>
                    <TableCell>{limits(a, p.fixed_capital)}</TableCell>
                  </TableRow>
                );
              })}
            </Sheet>
          </ScrollArea>
        </>
      ) : (
        <>
          <p>
            单只目标上限 {money(p.cap)} 元 · 回吐保护{" "}
            {p.giveback ? p.giveback + "%" : "关闭"}
          </p>
          <p>
            买入过滤 ·{" "}
            {filterNames.filter((_, i) => p.filters[i]).join("、") || "关闭"}
          </p>
          <p className="text-muted-foreground">
            收盘确认 · 下一可交易日开盘成交 · 止损 5%
          </p>
          <ScrollArea className="**:data-[slot=scroll-area-viewport]:max-h-52">
            <div className="flex flex-wrap gap-2">
              {p.members.map((m) => (
                <Badge key={m.code} variant="outline">
                  {m.name} · {m.code}
                </Badge>
              ))}
            </div>
          </ScrollArea>
        </>
      )}
    </div>
  );
}
