import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type Workspace = "home" | "library" | "research";
export const workspaceNames = {
  home: "工作台",
  library: "组合",
  research: "回测",
};

export function DeskIcon({ kind }: { kind: Workspace | "detail" }) {
  const paths = {
    home: "M3 4h18v16H3z M3 10h18 M10 10v10",
    library: "M3 8h18v12H3z M8 8V5h8v3 M3 13h18",
    research: "M3 4v16h18 M6 15l4-5 4 2 6-8",
    detail: "M3 5h18v14H3z M15 5v14",
  };
  return (
    <svg viewBox="0 0 24 24" className="deskIcon" aria-hidden="true">
      <path d={paths[kind]} />
    </svg>
  );
}

export function Desk({
  page,
  context,
  actions,
  children,
  inspector,
  revealRequest,
}: {
  page: Workspace;
  context: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  inspector: ReactNode;
  revealRequest?: number;
}) {
  const [open, setOpen] = useState(true);
  useLayoutEffect(() => {
    if (revealRequest !== undefined) setOpen(true);
  }, [revealRequest]);
  const [width, setWidth] = useState<number>();
  const split = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLElement>(null);
  const resize = (value: number) => {
    const available = split.current!.clientWidth;
    setWidth(Math.max(240, Math.min(available - 320, value)));
  };
  return (
    <div className={"desk desk-" + page}>
      <div className="deskTools">
        <h1>{workspaceNames[page]}</h1>
        <small>{context}</small>
        <div className="deskActions">
          {actions}
          <button
            className="detailToggle"
            aria-label={open ? "隐藏详情" : "显示详情"}
            title={open ? "隐藏详情" : "显示详情"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <DeskIcon kind="detail" />
          </button>
        </div>
      </div>
      <div
        ref={split}
        className={"deskSplit" + (open ? "" : " single")}
        style={
          open && width !== undefined
            ? {
                gridTemplateColumns: `minmax(0,1fr) 5px clamp(240px,${width}px,calc(100% - 325px))`,
              }
            : undefined
        }
      >
        <section className="deskLeft">{children}</section>
        <div
          className="splitter"
          hidden={!open}
          tabIndex={0}
          role="separator"
          aria-label="调整详情窗格宽度"
          aria-orientation="vertical"
          onDoubleClick={() => setWidth(undefined)}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              resize(split.current!.getBoundingClientRect().right - e.clientX);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              resize(
                side.current!.clientWidth + (e.key === "ArrowLeft" ? 16 : -16),
              );
            }
          }}
        />
        <section ref={side} className="deskRight" hidden={!open}>
          {inspector}
        </section>
      </div>
    </div>
  );
}
