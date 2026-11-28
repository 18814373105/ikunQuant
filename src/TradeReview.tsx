import { marketClass, marketColors } from "./marketColors";
import { returnPct, type TradeColumn, type TradeSort } from "./tradeSort";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { PricePlot, type Evidence, type PriceLevel } from "./PricePlot";
import {
  type Report,
  type Portfolio,
  type Trade,
  cname,
  pnl,
  px,
  money,
  reason,
} from "./types";
import { Sheet, PanelHead, signed } from "./Sheets";

const zoomOutStep = 1.25;

function scaleRange(
  range: { start: number; count: number },
  total: number,
  scale: number,
  from: number,
  to: number,
) {
  const count = Math.min(total, Math.max(12, range.count * scale));
  const start = Math.max(0, Math.min(total - count, range.start + from * range.count - to * count));
  return { start, count };
}

function evidence(
  t: Trade,
  giveback: number,
): { steps: Evidence[]; levels: PriceLevel[] } {
  const steps = [
    {
      id: "anchor",
      title: "下跌锚点",
      date: t.anchor.date,
      price: t.anchor.high,
      color: "#edbd73",
      caption: "最高 " + px(t.anchor.high),
      detail: `${t.anchor.date} 下跌锚点收盘 ${px(t.anchor.close)}，本根最高价 ${px(t.anchor.high)} 作为突破价。`,
    },
    {
      id: "signal",
      title: "买入信号",
      date: t.signal.date,
      price: t.signal.close,
      color: "#c0a3ff",
      caption: "阳线收 " + px(t.signal.close),
      detail: `${t.signal.date} 阳线收盘 ${px(t.signal.close)}，高于锚点 ${px(t.anchor.high)}。过滤通过，下一交易日可买入，模拟成交价取当日开盘价。`,
    },
    {
      id: "buy",
      title: "模拟买入",
      date: t.bought,
      price: t.price,
      color: marketColors.up,
      caption: "开盘 " + px(t.price),
      detail: `${t.bought} 按开盘价 ${px(t.price)} 模拟买入 ${t.qty.toLocaleString()} 股 / 份，成交额 ¥${money(t.price * t.qty)}，买前现金 ¥${money(t.available)}。`,
    },
  ];
  const levels = [
    {
      from: t.anchor.date,
      to: t.signal.date,
      price: t.anchor.high,
      color: steps[0].color,
    },
  ];
  if (t.sold) {
    const threshold =
      t.reason === "ANCHOR"
        ? t.exit_anchor.low
        : t.reason === "HARD_STOP"
          ? t.price * 0.95
          : t.highest_close * (1 - giveback / 100);
    const rule =
      t.reason === "ANCHOR"
        ? t.exit_anchor.date + " 卖出锚点最低价"
        : t.reason === "HARD_STOP"
          ? "买入价 × 95%"
          : "持有期最高收盘价 × " + (100 - giveback) + "%";
    const why = reason(t.reason);
    const nextAnchor = t.exit_day_entry_anchor_high == null
      ? ""
      : ` 同日形成下一轮下跌锚点，突破价 ${px(t.exit_day_entry_anchor_high)}。`;
    steps.push({
      id: "sell",
      title: "模拟卖出",
      date: t.sold,
      price: t.exit,
      color: marketColors.down,
      caption: "收盘 " + px(t.exit) + " · " + why,
      detail: `${why}。收盘 ${px(t.exit)} ${t.reason === "ANCHOR" ? "<" : "≤"} ${px(threshold)}（${rule}）。${nextAnchor}`,
    });
    levels.push({
      from: t.reason === "ANCHOR" ? t.exit_anchor.date : t.bought,
      to: t.sold,
      price: threshold,
      color: marketColors.down,
    });
  }
  return { steps, levels };
}

export function TradeReview({
  r,
  portfolio,
  code,
  trades,
  index,
  choose,
  sort,
  sortBy,
}: {
  r: Report | null;
  portfolio: Portfolio;
  code: string;
  trades: Trade[];
  index: number;
  choose: (index: number) => void;
  sort: TradeSort;
  sortBy: (column: TradeColumn) => void;
}) {
  const t = trades[index],
    bars = r?.bars[code] ?? [],
    name = code ? cname(portfolio, code) : "个股行情",
    last = bars.length - 1;
  const { steps, levels } = t
    ? evidence(t, portfolio.giveback)
    : { steps: [], levels: [] };
  const fullEnd = t?.sold
    ? Math.min(last, bars.findIndex((b) => b.date >= t.sold!) + 3)
    : last;
  const anchor = t
    ? Math.max(
        0,
        bars.findIndex((b) => b.date >= t.anchor.date),
      )
    : 0;
  const whole = () => {
    const count = Math.min(
      bars.length,
      t ? Math.max(18, fullEnd - anchor + 5) : 45,
    );
    return { start: Math.max(0, fullEnd - count + 1), count };
  };
  const [range, setRange] = useState(() => scaleRange(whole(), bars.length, zoomOutStep ** 4, 0.5, 0.5)),
    [stage, setStage] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const step = steps.find((s) => s.id === stage) ?? steps.at(-1);
  const count = Math.round(range.count);
  const start = Math.min(bars.length - count, Math.round(range.start));
  const changeView = useCallback(
    (scale: number, from: number, to: number) => {
      setRange((old) => scaleRange(old, bars.length, scale, from, to));
    },
    [bars.length],
  );
  const pan = (offset: number) => changeView(1, offset / range.count, 0);
  const focusStage = (n: Evidence) => {
    setStage(n.id);
    const i = bars.findIndex((b) => b.date === n.date);
    if (i >= 0 && (i < start || i >= start + count))
      setRange((old) => ({
        ...old,
        start: Math.max(
          0,
          Math.min(bars.length - old.count, i - old.count / 2),
        ),
      }));
  };
  useLayoutEffect(() => {
    const box = panel.current,
      row = box?.querySelector("tr.sel");
    if (!box || !row) return;
    const a = box.getBoundingClientRect(),
      b = row.getBoundingClientRect(),
      head = box.querySelector("thead")?.clientHeight ?? 0;
    if (b.bottom > a.bottom) box.scrollTop += b.bottom - a.bottom;
    else if (b.top < a.top + head) box.scrollTop -= a.top + head - b.top;
  }, [t, index]);
  const moveTrade = (next: number, target: "prev" | "next" | "row") => {
    choose(next);
    requestAnimationFrame(() => {
      const node =
        document.querySelector<HTMLElement>(
          `.tradeNav [data-move="${target}"]:not(:disabled)`,
        ) ?? document.querySelector<HTMLElement>(".fillsSheet tr.sel");
      node?.focus({ preventScroll: true });
    });
  };
  const sortable = (label: TradeColumn) => ({
    label,
    direction:
      sort.column === label
        ? sort.ascending
          ? ("ascending" as const)
          : ("descending" as const)
        : undefined,
    sort: () => sortBy(label),
  });
  const reset = () => {
    setRange(whole());
    setStage(null);
  };
  return (
    <>
      <PanelHead title={[name, code].filter(Boolean).join("　")}>
        <small>日 K · 成交复盘</small>
      </PanelHead>
      <div className="tradeStrip">
        <div className="fillResult">
          <small>
            本笔{t ? (t.sold ? "已实现盈亏" : "期末浮动盈亏") : "盈亏"} / 元
          </small>
          <b className={t ? marketClass(pnl(t)) : ""}>{t ? signed(pnl(t)) : "—"}</b>
        </div>
        <div className="tradeNav">
          <button
            disabled={!t || index === 0}
            data-move="prev"
            onClick={() => moveTrade(index - 1, "prev")}
          >
            ‹ 上一笔
          </button>
          <span>
            {index + 1} / {trades.length}
          </span>
          <button
            disabled={!t || index === trades.length - 1}
            data-move="next"
            onClick={() => moveTrade(index + 1, "next")}
          >
            下一笔 ›
          </button>
        </div>
      </div>
      <section className="tradeCanvas">
        <div className="chartHead" role="group" aria-label="日 K 线视图">
          <small title="双指捏合缩放 · 横滑平移 · Ctrl 加滚轮缩放">日 K 线</small>
          <div>
            <button
              disabled={!bars.length}
              title="向前平移十根日线"
              onClick={() => pan(-10)}
            >
              ‹
            </button>
            <button
              disabled={!bars.length}
              title="向后平移十根日线"
              onClick={() => pan(10)}
            >
              ›
            </button>
            {t && <button onClick={reset}>整笔</button>}
            <button
              disabled={!bars.length}
              onClick={() => changeView(0.8, 0.5, 0.5)}
            >
              放大
            </button>
            <button
              disabled={!bars.length}
              onClick={() => changeView(zoomOutStep, 0.5, 0.5)}
            >
              缩小
            </button>
          </div>
        </div>
        <PricePlot
          bars={bars.slice(start, start + count)}
          name={name}
          labels={steps}
          levels={levels}
          marked={stage ? step?.date : undefined}
          onView={changeView}
        />
        {step && (
          <div className="stageDeck">
            <div className="stageTabs" aria-label="核对成交节点">
              {steps.map((n) => (
                <button
                  key={n.id}
                  aria-pressed={n.id === step.id}
                  onClick={() => focusStage(n)}
                >
                  <small>{n.date.slice(5)}</small>
                  {
                    {
                      anchor: "下跌锚点",
                      signal: "买入信号",
                      buy: "开盘买入",
                      sell: "收盘卖出",
                    }[n.id]
                  }
                </button>
              ))}
            </div>
            <div className="stageReadout" aria-live="polite">
              {step.detail}
            </div>
          </div>
        )}
      </section>
      <section className="fillLedger">
        <PanelHead title="模拟成交">
          <small>{trades.length} 笔</small>
        </PanelHead>

        <div className="fillsSheet" ref={panel}>
          <Sheet
            columns={[
              sortable("买入日期"),
              "买入价",
              sortable("卖出日期"),
              "卖出价",
              "数量",
              sortable("盈亏 / 元"),
              sortable("收益率"),
            ]}
          >
            {trades.map((x, i) => {
              const profit = pnl(x);
              return (
                <tr
                  key={x.bought}
                  className={i === index ? "sel" : ""}
                  tabIndex={i === index ? 0 : -1}
                  aria-selected={i === index}
                  onClick={() => moveTrade(i, "row")}
                  onKeyDown={(e) => {
                    if (
                      e.key !== "ArrowUp" &&
                      e.key !== "ArrowDown" &&
                      e.key !== "Enter"
                    )
                      return;
                    e.preventDefault();
                    choose(
                      Math.max(
                        0,
                        Math.min(
                          trades.length - 1,
                          i +
                            (e.key === "ArrowUp"
                              ? -1
                              : e.key === "ArrowDown"
                                ? 1
                                : 0),
                        ),
                      ),
                    );
                    requestAnimationFrame(() =>
                      document
                        .querySelector<HTMLElement>(".fillsSheet tr.sel")
                        ?.focus({ preventScroll: true }),
                    );
                  }}
                >
                  <td>{x.bought}</td>
                  <td>{px(x.price)}</td>
                  <td>{x.sold ?? "持仓中"}</td>
                  <td>{x.sold ? px(x.exit) : "—"}</td>
                  <td>{x.qty}</td>
                  <td className={marketClass(profit)}>{signed(profit)}</td>
                  <td
                    className={marketClass(profit)}
                    title={x.sold ? "已实现收益率" : "期末浮动收益率"}
                  >
                    {signed(returnPct(x))}%
                  </td>
                </tr>
              );
            })}
          </Sheet>
          {!trades.length && (
            <p className="empty">
              {r ? "该标的在本次回测区间内没有模拟成交。" : "暂无成交记录"}
            </p>
          )}
        </div>
      </section>
    </>
  );
}
