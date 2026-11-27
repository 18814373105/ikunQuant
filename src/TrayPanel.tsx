import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke as native } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "./api";
import { cname, px, type Monitor } from "./types";
import "./tray.css";

const dayInShanghai = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

function TrayPanel() {
  const [items, setItems] = useState<Monitor[] | null>(null);
  const [error, setError] = useState("");
  const [day, setDay] = useState(() => dayInShanghai.format(new Date()));
  useEffect(() => {
    const panel = getCurrentWebviewWindow();
    let alive = true, visible = false, revision = 0;
    let interval: number | undefined;
    const refresh = async () => {
      const request = ++revision;
      try {
        const snapshot = await invoke<Monitor[]>("overview");
        if (!alive || request !== revision) return;
        setItems(snapshot);
        setDay(dayInShanghai.format(new Date()));
        setError("");
      } catch (e) {
        if (alive && request === revision) {
          setItems(null);
          setError(String(e));
        }
      }
    };
    const display = (shown: boolean) => {
      if (!alive || visible === shown) return;
      visible = shown;
      ++revision;
      window.clearInterval(interval);
      if (shown) {
        void refresh();
        interval = window.setInterval(refresh, 30000);
      }
    };
    const subscription = panel.listen<boolean>("panel-visibility", (event) => display(event.payload));
    void subscription.then(async () => display(await panel.isVisible())).catch((e) => {
      if (alive) setError(String(e));
    });
    return () => {
      alive = false;
      window.clearInterval(interval);
      void subscription.then((stop) => stop());
    };
  }, []);

  const signals = (items ?? []).flatMap(({ portfolio, events }) =>
    events.filter((e) => e.day === day && (e.kind === "买点成立" || e.kind === "卖点成立"))
      .map((e) => ({ ...e, portfolio })),
  );
  const pending = items?.filter((m) => m.asof !== day || m.error).length ?? 0;
  const problem = items?.filter((m) => m.error).length ?? 0;
  const status = error ? "连接失败" : !items ? "正在读取" : problem ? `${problem} 个组合待核对`
    : items.length === 0 ? "监控未启用" : pending ? "等待收盘数据" : "已确认收盘";
  const counts = [items?.length, signals.filter((s) => s.kind === "买点成立").length,
    signals.filter((s) => s.kind === "卖点成立").length];

  return <section className="panel" aria-label="组合监控速览">
    <header><span className="glyph" aria-hidden="true" /><h1>监控速览</h1>
      <span className={'status ' + (error || problem ? 'warn' : items?.length && !pending ? 'ready' : '')}
        title={error || status}><i />{status}</span></header>
    <div className="stats">{["监控组合", "今日买点", "今日卖点"].map((name, i) =>
      <div key={name}><span>{name}</span><strong className={i === 1 ? "buy" : i === 2 ? "sell" : ""}>
        {items ? counts[i] : "—"}</strong></div>)}</div>
    <div className="sectionTitle"><h2>今日信号</h2><time>{day}</time></div>
    <div className="signals" aria-live="polite">
      {signals.length ? signals.map((s) => <div className="signal" key={s.portfolio.id + s.code + s.kind}>
        <b className={s.kind === "买点成立" ? "buy" : "sell"}>{s.kind.slice(0, 2)}</b>
        <div className="instrument"><strong>{cname(s.portfolio, s.code)}</strong>
          <small>{s.code} · {s.portfolio.name}</small></div>
        <span className="price" title="信号收盘价">{px(s.price)}</span>
      </div>) : <div className="empty">{error ? "暂时无法读取监控，请打开爱坤量化检查连接。" : !items ?
        "正在读取监控…" : !items.length ? "启用组合监控后，可在这里查看信号。" : pending ?
        "尚无今日已确认的买卖点" : "今日未触发买卖点"}</div>}
    </div>
    <footer><button onClick={() => void native("show_workspace")}>打开爱坤量化<span aria-hidden="true">↗</span></button></footer>
  </section>;
}
createRoot(document.getElementById("root")!).render(<TrayPanel />);
