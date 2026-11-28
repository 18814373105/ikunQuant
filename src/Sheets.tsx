import type { ReactNode, KeyboardEvent } from "react";
import { money } from "./types";

export const signed = (v: number) => (v > 0 ? "+" : "") + money(v);

export function stepping(
  e: KeyboardEvent<HTMLTableRowElement>,
  choose: (index: number) => void,
) {
  if (
    e.target !== e.currentTarget &&
    e.key !== "ArrowDown" &&
    e.key !== "ArrowUp"
  )
    return;
  const keys = ["ArrowDown", "ArrowUp", "Enter", " "];
  if (!keys.includes(e.key)) return;
  e.preventDefault();
  const row = e.currentTarget;
  const rows = (row.parentElement as HTMLTableSectionElement).rows;
  const delta = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  const index = Math.max(
    0,
    Math.min(rows.length - 1, row.sectionRowIndex + delta),
  );
  choose(index);
  rows[index].focus();
}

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
    <div className="sheet">
      <table aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) =>
              typeof c === "string" ? (
                <th key={c} scope="col">
                  {c}
                </th>
              ) : (
                <th key={c.label} scope="col" aria-sort={c.direction}>
                  <button
                    className="sortHeading"
                    onClick={c.sort}
                    title={
                      "按" +
                      c.label +
                      (c.direction === "descending" ? "升序" : "降序") +
                      "排列"
                    }
                  >
                    {c.label}
                  </button>
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
export function PanelHead({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="panelHead">
      <h3>{title}{meta && <small className="panelMeta">{meta}</small>}</h3>
      {children}
    </div>
  );
}
