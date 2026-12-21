import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { CardAction, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import { money } from "./types";

export const signed = (v: number) => (v > 0 ? "+" : "") + money(v);

export function Sheet({
  columns,
  children,
  label,
}: {
  columns: (
    | string
    | {
        label: string;
        direction?: "ascending" | "descending";
        sort: () => void;
      }
  )[];
  children: ReactNode;
  label?: string;
}) {
  return (
    <Table aria-label={label} className="[&_td:not(:first-child)]:text-right">
      <TableHeader className="sticky top-0 z-10 bg-card [&_th:not(:first-child)]:text-right">
        <TableRow>
          {columns.map((column) => {
            if (typeof column === "string")
              return (
                <TableHead key={column} scope="col">
                  {column}
                </TableHead>
              );
            const Icon =
              column.direction === "descending"
                ? ArrowDown
                : column.direction === "ascending"
                  ? ArrowUp
                  : ArrowUpDown;
            return (
              <TableHead
                key={column.label}
                scope="col"
                aria-sort={column.direction ?? "none"}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  className="sortHeading -mx-2"
                  onClick={column.sort}
                >
                  {column.label}
                  <Icon data-icon="inline-end" />
                </Button>
              </TableHead>
            );
          })}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  );
}
export function PanelHead({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <CardHeader className="panelHead flex flex-wrap items-center justify-between">
      <CardTitle role="heading" aria-level={2} className="min-w-0 truncate">
        {title}
      </CardTitle>
      {children && (
        <CardAction className="flex min-w-0 flex-wrap items-center gap-2 self-center">
          {children}
        </CardAction>
      )}
    </CardHeader>
  );
}
