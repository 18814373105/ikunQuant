import { marketClass } from "./marketColors";
import { type Bar, px } from "./types";

export function CandleReadout({ bar }: { bar?: Bar }) {
  return (
    <div className="candleReadout" aria-label="日 K 行情">
      <time dateTime={bar?.date}>{bar?.date ?? "—"}</time>
      <span>
        开盘价 <b>{bar ? px(bar.open) : "—"}</b>
      </span>
      <span>
        收盘价 <b className={marketClass(bar ? bar.close - bar.open : null)}>{bar ? px(bar.close) : "—"}</b>
      </span>
      <span>
        最高价 <b>{bar ? px(bar.high) : "—"}</b>
      </span>
      <span>
        最低价 <b>{bar ? px(bar.low) : "—"}</b>
      </span>
    </div>
  );
}
