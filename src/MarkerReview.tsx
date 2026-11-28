import { signed } from "./Sheets";
import { tradeEvidence } from "./tradeEvidence";
import { returnPct } from "./tradeSort";
import { type Entry, type Report, type Trade, color, eventLabel, pnl, px, reason } from "./types";

export function markerTrade(trades: Trade[], event: Entry) {
  return trades.find(t => {
    if (t.code !== event.code) return false;
    switch (event.kind) {
      case "买点成立": return t.signal.date === event.day;
      case "模拟买入": return t.bought === event.day;
      case "卖点成立":
      case "模拟卖出": return t.sold === event.day;
      default: return false;
    }
  });
}

export function MarkerReview({ event, trade, report, close }: {
  event: Entry; trade?: Trade; report: Report; close: () => void;
}) {
  const steps = trade ? tradeEvidence(trade, report.portfolio.giveback).steps : [];
  const entrySignal = steps.find(s => s.id === "signal");
  const exit = steps.find(s => s.id === "sell");
  const skipped = !trade && event.kind === "买点成立" && report.skipped.find(e =>
    e.kind === "资金不足" && e.code === event.code && e.why === event.day);
  return (
    <section className="markerReview" aria-label="本笔复盘">
      <div className="markerHeading">
        <strong>本笔复盘</strong>
        <span>{event.day} · {eventLabel(event.kind)}</span>
        {trade && <span className="markerReturn">{trade.sold ? "已实现收益率" : "期末浮动收益率"}
          <b className={color(pnl(trade))}>{signed(returnPct(trade))}%</b>
        </span>}
        <button onClick={close} aria-label="收起本笔复盘">收起</button>
      </div>
      {trade ? <>
        <dl className="markerSteps">
          {steps.map(s => <div key={s.id}>
            <dt>{s.title}</dt><dd><time>{s.date}</time>　{px(s.price)}</dd>
          </div>)}
          {!trade.sold && <div><dt>期末持仓</dt><dd>{report.asof}　{px(trade.mark)}</dd></div>}
        </dl>
        <p>买入依据　{entrySignal?.detail}</p>
        <p>{exit ? "卖出原因　" + exit.detail : "截至回测期末仍持仓，尚无卖出记录。"}</p>
      </> : <>
        <p>{reason(event.why)}　·　收盘 {px(event.price)}</p>
        <p>{skipped ? skipped.day + " 资金不足，未开仓。" : "本次回测没有对应的成交记录。"}　收益率 —</p>
      </>}
    </section>
  );
}
