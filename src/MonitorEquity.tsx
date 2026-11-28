import { useState } from "react";
import { EquityReview } from "./EquityReview";
import { shanghaiDay } from "./monitorSignals";
import { PanelHead, signed } from "./Sheets";
import { color, money, type Monitor } from "./types";

export function MonitorEquity({
  monitor,
  loaded,
  disconnected,
}: {
  monitor?: Monitor;
  loaded: boolean;
  disconnected: boolean;
}) {
  const [compare, setCompare] = useState(false);
  const [lockedDate, lock] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const points = monitor?.equity ?? [];
  const count = points.length;
  const last = points.at(-1);
  const capital = monitor?.portfolio.capital;
  const gain = last && capital !== undefined ? last.value - capital : null;
  const title = monitor
    ? monitor.portfolio.name + "　·　权益走势"
    : "组合权益走势";
  const start = monitor?.portfolio.started;
  const day = last?.date ?? (start ? shanghaiDay.format(new Date(start)) : "—");
  const lockedIndex = points.findIndex((p) => p.date === lockedDate);
  const selected = hover ?? (lockedIndex < 0 ? count - 1 : lockedIndex);
  const reading = points[selected];
  const controls = count > 0 && (
    <button className="equityMode" onClick={() => setCompare(!compare)}>
      {compare ? "返回本轮监控" : "指数对比"}
    </button>
  );
  if (compare && monitor && last) {
    return (
      <EquityReview
        key={last.date}
        r={monitor}
        title={title}
        extraAction={controls}
      />
    );
  }
  let caption = count ? "首日权益已记录" : "等待首次收盘";
  let detail = count
    ? "下一个交易日收盘后连接第二个记录点。"
    : "收盘检查完成后，记录第一个权益点。";
  if (!count) {
    if (disconnected) {
      caption = "暂时无法更新权益";
      detail = "连接共享服务后自动读取记录。";
    } else if (!loaded) {
      caption = "正在读取权益记录";
      detail = "";
    } else if (!monitor) {
      caption = "暂无监控组合";
      detail = "在「组合」中开启监控后，可在这里跟踪权益。";
    } else if (monitor.error) {
      caption = "收盘检查待核对";
      detail = "检查详情见右侧组合面板。";
    }
  }
  const values = points.map((p) => p.value);
  const low = Math.min(capital ?? 0, ...values),
    high = Math.max(capital ?? 0, ...values);
  const x = (i: number) => (count <= 1 ? 8 : 8 + (84 * i) / (count - 1));
  const y = (value: number) =>
    high === low ? 64 : 84 - (70 * (value - low)) / (high - low);
  const curvePoints = values.map((value, i) => x(i) + "," + y(value)).join(" ");
  const baseline = y(capital ?? 0);
  const markerY = reading ? y(reading.value) : baseline;
  return (
    <section className="panel researchchart monitorEquity">
      <PanelHead title={title}>
        <div>
          <small>本轮监控</small>
          {controls}
        </div>
      </PanelHead>
      <dl className="monitorMetrics">
        <div>
          <dt>{last ? "期末权益" : "初始资金"} / 元</dt>
          <dd>
            {last
              ? money(last.value)
              : capital !== undefined
                ? money(capital)
                : "—"}
          </dd>
        </div>
        <div>
          <dt>累计收益 / 元</dt>
          <dd className={gain === null ? "muted" : color(gain)}>
            {gain === null ? "—" : signed(gain)}
          </dd>
        </div>
        <div>
          <dt>收益率</dt>
          <dd className={gain === null ? "muted" : color(gain)}>
            {gain !== null && capital
              ? signed((100 * gain) / capital) + "%"
              : "—"}
          </dd>
        </div>
      </dl>
      <div
        className="monitorPlot"
        role="group"
        aria-label="组合权益走势"
        tabIndex={count > 1 ? 0 : undefined}
        onPointerMove={(e) => {
          if (count < 2) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const fraction = ((e.clientX - rect.left) / rect.width - 0.08) / 0.84;
          setHover(
            Math.max(
              0,
              Math.min(count - 1, Math.round(fraction * (count - 1))),
            ),
          );
        }}
        onPointerLeave={() => setHover(null)}
        onClick={() => {
          if (count > 1 && reading) lock(reading.date);
        }}
        onKeyDown={(e) => {
          if (count > 1 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            e.preventDefault();
            setHover(null);
            lock(
              points[
                Math.max(
                  0,
                  Math.min(
                    count - 1,
                    selected + (e.key === "ArrowLeft" ? -1 : 1),
                  ),
                )
              ].date,
            );
          }
        }}
      >
        {monitor && (
          <div className="capitalGuide" style={{ top: baseline + "%" }}>
            <span>初始资金基准</span>
          </div>
        )}
        {count > 1 && [high, (high + low) / 2, low].filter((v, i, all) => all.indexOf(v) === i).map((v) => (
          <span key={v} className="monitorTick" style={{ top: y(v) + "%" }}>
            {(v / 10000).toFixed(2)}万
          </span>
        ))}
        {count > 1 && (
          <svg
            className="monitorCurve"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <polygon points={`8,100 ${curvePoints} 92,100`} />
            <polyline points={curvePoints} />
          </svg>
        )}
        {count <= 1 && (
          <div
            className={"equityCaption" + (markerY < 46 ? " below" : "")}
            style={{ top: markerY + "%" }}
            role="status"
          >
            <strong>{caption}</strong>
            {detail && <small>{detail}</small>}
          </div>
        )}
        {monitor && (
          <i
            aria-hidden="true"
            className={"monitorPoint" + (count ? " confirmed" : "")}
            style={{ left: x(Math.max(0, selected)) + "%", top: markerY + "%" }}
          />
        )}
      </div>
      {count > 1 && (
        <div className="monitorAxisDates">
          <time>{points[0].date}</time>
          {count > 2 && <time>{points[Math.floor(count / 2)].date}</time>}
          <time>{last!.date}</time>
        </div>
      )}
      <div className="monitorLegend">
        <span>
          {monitor && (
            <>
              <i />
              初始资金
            </>
          )}
          {last && (
            <>
              <b />
              组合权益
            </>
          )}
        </span>
        <span>
          {count > 1 && reading
            ? reading.date +
              "　¥" +
              money(reading.value) +
              "　现金 ¥" +
              money(reading.cash)
            : last?.date.slice(5)}
        </span>
      </div>
      <div className="monitorDates">
        <span>已记录 {monitor ? count : "—"} 个交易日</span>
        <span>
          {last ? "最新收盘" : "启用日期"}　{day}
        </span>
      </div>
    </section>
  );
}
