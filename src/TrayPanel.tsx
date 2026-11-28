import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke as native } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "./api";
import { type Monitor } from "./types";
import { shanghaiDay, todaySignals } from "./monitorSignals";
import { SignalRow } from "./SignalRow";
import "./tray.css";

function TrayPanel() {
  const [items, setItems] = useState<Monitor[] | null>(null);
  const [error, setError] = useState("");
  const [day, setDay] = useState(() => shanghaiDay.format(new Date()));
  useEffect(() => {
    const panel = getCurrentWebviewWindow();
    let alive = true,
      visible = false,
      revision = 0;
    let interval: number | undefined;
    const refresh = async () => {
      const request = ++revision;
      try {
        const snapshot = await invoke<Monitor[]>("overview");
        if (!alive || request !== revision) return;
        setItems(snapshot);
        setDay(shanghaiDay.format(new Date()));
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
    const subscription = panel.listen<boolean>("panel-visibility", (event) =>
      display(event.payload),
    );
    void subscription
      .then(async () => display(await panel.isVisible()))
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
      window.clearInterval(interval);
      void subscription.then((stop) => stop());
    };
  }, []);

  const signals = todaySignals(items ?? [], day);
  const [openError, setOpenError] = useState("");
  function openWorkspace(signalKey: string | null = null) {
    setOpenError("");
    void native("show_workspace", { signalKey }).catch((e) =>
      setOpenError(String(e)),
    );
  }
  const pending = items?.filter((m) => m.asof !== day || m.error).length ?? 0;
  const problem = items?.filter((m) => m.error).length ?? 0;
  const status = error
    ? "连接失败"
    : !items
      ? "正在读取"
      : problem
        ? `${problem} 个组合待核对`
        : items.length === 0
          ? "监控未启用"
          : pending
            ? "等待收盘数据"
            : "收盘检查完成";
  const counts = [
    items?.length,
    signals.filter((s) => s.event.kind === "买点成立").length,
    signals.filter((s) => s.event.kind === "卖点成立").length,
  ];

  return (
    <section className="panel" aria-label="组合监控速览">
      <header>
        <span className="glyph" aria-hidden="true" />
        <h1>爱坤量化</h1>
        <span
          className={
            "status " +
            (error || problem
              ? "warn"
              : items?.length && !pending
                ? "ready"
                : "")
          }
          title={error || status}
        >
          <i />
          {status}
        </span>
      </header>
      <div className="stats">
        {["监控组合", "今日买点", "今日卖点"].map((name, i) => (
          <div key={name}>
            <span>{name}</span>
            <strong className={i === 1 ? "buy" : i === 2 ? "sell" : ""}>
              {items ? counts[i] : "—"}
            </strong>
          </div>
        ))}
      </div>
      <div className="sectionTitle">
        <h2>今日信号</h2>
        <time dateTime={day}>
          {day.slice(5).replace("-", " 月 ")} 日 · 按组合
        </time>
      </div>
      <div className="signals" aria-live="polite">
        {signals.length ? (
          signals
            .slice(0, 3)
            .map((s) => (
              <SignalRow
                key={s.key}
                signal={s}
                onClick={() => openWorkspace(s.key)}
              />
            ))
        ) : (
          <div className="empty">
            {error
              ? "暂时无法读取监控，请打开爱坤量化检查连接。"
              : !items
                ? "正在读取监控…"
                : !items.length
                  ? "启用组合监控后，可在这里查看信号。"
                  : pending
                    ? "尚无今日已确认的买卖点"
                    : "今日未触发买卖点"}
          </div>
        )}
      </div>
      {openError ? (
        <div className="openError" role="alert" title={openError}>
          打开工作台失败，请重试。
        </div>
      ) : (
        <button className="more" onClick={() => openWorkspace()}>
          {items ? `查看全部 ${signals.length} 条信号` : "查看全部信号"}　→
        </button>
      )}
      <footer>
        <button onClick={() => openWorkspace()}>
          打开工作台<span aria-hidden="true">↗</span>
        </button>
      </footer>
    </section>
  );
}
createRoot(document.getElementById("root")!).render(<TrayPanel />);
