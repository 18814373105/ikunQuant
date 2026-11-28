import { marketClass } from "./marketColors";
import { drawdownPercent, type drawdown } from "./drawdown";

export function DrawdownPlot({
  episode, x, left, right, top, bottom, index, focused,
}: {
  episode: ReturnType<typeof drawdown>;
  x: (i: number) => number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  index: number;
  focused: boolean;
}) {
  const { daily, depth, from, trough, recovery } = episode;
  // Round the axis to two significant steps, including for very shallow drawdowns.
  const step = depth ? 10 ** Math.floor(Math.log10(depth)) / 2 : 0.01;
  const limit = depth ? Math.ceil(depth / step) * step : step;
  const y = (loss: number) => top + (loss / limit) * (bottom - top);
  const path = daily.map((loss, i) => (i ? "L" : "M") + x(i) + " " + y(loss)).join(" ");
  const loss = daily[index];
  const previous = daily[Math.max(0, index - 1)];
  const direction = loss === 0
    ? (previous ? "已收复前高" : "处于前高")
    : loss > previous ? "↓ 回撤扩大" : loss < previous ? "↑ 回撤收窄" : "回撤持平";
  return (
    <g className="ddPlot">
      <text className="ddPlotHeading" x={left} y={top - 11}>组合回撤</text>
      <text className="ddReadout" x={left + 63} y={top - 11}>
        <tspan fill="currentColor" className={marketClass(-loss)}>{drawdownPercent(loss)}</tspan>　
        <tspan fill="currentColor" className={marketClass(previous - loss)}>{direction}</tspan>
      </text>
      <path className="ddArea" d={path + ` L${x(daily.length - 1)} ${top}H${x(0)}Z`} />
      <line className="ddGrid" x1={left} x2={right} y1={bottom} y2={bottom} />
      <text x={right + 6} y={bottom + 3}>{Number.isInteger(limit * 100) ? "−" + (limit * 100) + "%" : drawdownPercent(limit)}</text>
      <line className="ddZero" x1={left} x2={right} y1={top} y2={top} />
      <text className="ddZeroLabel" x={right + 6} y={top + 4}>0% 前高</text>
      <path className="ddLine" d={path} />
      {depth > 0 && (
        <path className="ddTrough" transform={`translate(${x(trough)},${y(depth)})`} d="M-4 -2H4L0 4Z">
          <title>最大回撤谷底 {drawdownPercent(depth)}</title>
        </path>
      )}
      {focused && [from, recovery].filter((j) => j >= 0).map((j) => (
        <circle key={j} className="ddPeak" cx={x(j)} cy={top} r="3.5">
          <title>{j === from ? "前高" : "收复前高"}</title>
        </circle>
      ))}
      <circle className="ddCursor" cx={x(index)} cy={y(loss)} r="2.5">
        <title>{drawdownPercent(loss)}　{direction}</title>
      </circle>
    </g>
  );
}
