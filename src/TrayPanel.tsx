import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke as native } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "./api";
import { type Monitor } from "./types";
import { shanghaiDay, recentSignals } from "./monitorSignals";
import { SignalRow } from "./SignalRow";
import "./tray.css";

function TrayPanel() {
  const [items, setItems] = useState<Monitor[] | null>(null);
  const [open, setOpen] = useState(false);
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
      setOpen(shown);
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

  const signals = recentSignals(items ?? []);
  const today = signals.filter((s) => s.event.day === day);
  const weekday = new Date(day + "T00:00:00Z").getUTCDay();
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
            ? (weekday === 0 || weekday === 6 ? "周末休市" : "等待收盘检查")
            : "收盘检查完成";
  const counts = [
    items?.length,
    today.filter((s) => s.event.kind === "买点成立").length,
    today.filter((s) => s.event.kind === "卖点成立").length,
  ];

  return (
    <section className={open ? "panel is-open" : "panel"} aria-label="组合监控速览">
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
        <h2>近期信号</h2>
        <small>近 5 个交易日</small>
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
                  : "近 5 个交易日暂无已确认信号"}
          </div>
        )}
      </div>
      {openError ? (
        <div className="openError" role="alert" title={openError}>
          打开工作台失败，请重试。
        </div>
      ) : (
        <button className="more" onClick={() => openWorkspace()}>
          查看全部近期信号　→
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
