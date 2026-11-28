import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "./api";
import { invoke as native } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { shanghaiDay, type SignalRequest } from "./monitorSignals";
import { Connection } from "./Connection";
import {
  type Portfolio,
  type Monitor,
  type Report,
  type Entry,
  cname,
  eventSide,
  px,
  reason,
} from "./types";
import { Modal } from "./Modal";
import { Edit, blank } from "./Edit";
import { Dashboard } from "./Dashboard";
import { Ledger } from "./Ledger";
import { Library } from "./Library";
import { Research, type BacktestOptions } from "./Research";
import { useSpotQuotes, SpotPrice } from "./spotQuotes";
import { SignalChart } from "./SignalChart";
import { DeskIcon, workspaceNames, type Workspace } from "./Desk";
import "./style.css";
import "./desk.css";
type Page = "home" | "library" | "research" | "ledger" | "signal";
type BacktestRequest = BacktestOptions & {
  view: number;
};
function App() {
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [signalRequest, setSignalRequest] = useState<SignalRequest>();
  const [syncError, setSyncError] = useState("");
  const announced = useRef<Set<string> | null>(null);
  const [page, P] = useState<Page>("home"),
    [all, L] = useState<Portfolio[]>([]),
    [mon, M] = useState<Monitor[]>([]),
    [id, S] = useState(0),
    [error, E] = useState(""),
    [mutation, B] = useState(""),
    [runningId, setRunningId] = useState<number | null>(null),
    [loaded, F] = useState(false),
    [deleteTarget, setDeleteTarget] = useState<Portfolio | null>(null),
    [deleteError, setDeleteError] = useState(""),
    [edit, V] = useState<Portfolio | null>(null),
    [r, R] = useState<Report | null>(null),
    [backtestOptions, setBacktestOptions] = useState<BacktestOptions | null>(null),
    [reportLoading, setReportLoading] = useState(false),
    [journal, J] = useState<Entry[]>([]),
    [entry, Q] = useState<Entry | null>(null),
    [via, G] = useState<Page>("home"),
    [libraryId, setLibraryId] = useState(0),
    [libraryVisited, visitLibrary] = useState(false),
    [researchCode, setResearchCode] = useState(""),
    [strategyOnly, setStrategyOnly] = useState(false);
  const libraryPortfolio = all.find((a) => a.id === libraryId) ?? all[0];
  const busy = mutation || (runningId !== null ? "run" : "");
  const pendingRun = useRef<BacktestRequest | null>(null);
  const drainingRuns = useRef(false);
  const serial = useRef(0),
    refreshCount = useRef(0);
  const p = all.find((x) => x.id === id),
    m = mon.find((x) => x.portfolio.id === id);
  const symbols =
    page === "home"
      ? mon.flatMap((m) => m.trades.map((t) => t.code))
      : page === "library"
        ? all.flatMap((item) => item.members.map((m) => m.code))
        : page === "ledger"
          ? m?.trades.map((t) => t.code)
          : page === "signal" && entry
            ? [entry.code]
            : [];
  const spot = useSpotQuotes(symbols ?? []);
  async function refresh() {
    const ticket = ++refreshCount.current;
    const [ps, ms] = await Promise.all([
      invoke<Portfolio[]>("portfolios"),
      invoke<Monitor[]>("overview"),
    ]);
    if (ticket !== refreshCount.current) return;
    const today = shanghaiDay.format(new Date());
    const seen = new Set<string>();
    for (const m of ms) {
      for (const e of m.events.filter((e) => e.day === today)) {
        const key = JSON.stringify([
          m.portfolio.id,
          m.portfolio.started,
          e.day,
          e.code,
          e.kind,
        ]);
        seen.add(key);
        if (announced.current && !announced.current.has(key)) {
          void native("signal_notice", {
            title: m.portfolio.name + " · " + e.kind,
            body: [cname(m.portfolio, e.code), e.code, px(e.price), e.why].join(
              "　",
            ),
          }).catch(() => {});
        }
      }
    }
    announced.current = seen;
    setSyncError("");
    L(ps);
    M(ms);
    F(true);
  }
  useEffect(() => {
    const sync = () => {
      void refresh().catch((e) => setSyncError(String(e)));
    };
    const subscription = getCurrentWebviewWindow().listen<string | null>(
      "show-today-signals",
      ({ payload }) => {
        serial.current++;
        pendingRun.current = null;
        P("home");
        E("");
        setSignalRequest((old) => ({
          sequence: (old?.sequence ?? 0) + 1,
          key: payload,
        }));
        sync();
      },
    );
    const syncVisible = () => {
      if (!document.hidden) sync();
    };
    sync();
    const timer = window.setInterval(syncVisible, 30000);
    window.addEventListener("focus", syncVisible);
    document.addEventListener("visibilitychange", syncVisible);
    return () => {
      void subscription.then((stop) => stop());
      window.clearInterval(timer);
      window.removeEventListener("focus", syncVisible);
      document.removeEventListener("visibilitychange", syncVisible);
    };
  }, []);
  function route(pg: Page, n = id) {
    if (pg === "library") visitLibrary(true);
    serial.current++;
    pendingRun.current = null;
    P(pg);
    S(n);
    E("");
    V(null);
  }
  async function openReport(
    pg: "research" | "ledger" | "signal",
    n: number,
    e: Entry | null = null,
  ) {
    const source = page;
    route(pg, n);
    const ticket = serial.current;
    setReportLoading(true);
    R(null);
    J([]);
    Q(e);
    G(source);
    try {
      const [rep, log] = await Promise.all([
        invoke<Report | null>("last_run", {
          id: n,
          monitor: pg !== "research",
        }),
        pg === "ledger"
          ? invoke<Entry[]>("ledger", { id: n })
          : Promise.resolve([]),
      ]);
      if (ticket === serial.current) {
        R(rep);
        J(log);
        if (pg === "research") {
          const portfolio = all.find((item) => item.id === n);
          if (portfolio)
            void execute({
              id: n,
              years: rep?.portfolio.years ?? portfolio.years,
              filters: portfolio.filters,
            });
        }
      }
    } catch (ex) {
      if (ticket === serial.current) E(String(ex));
    } finally {
      if (ticket === serial.current) setReportLoading(false);
    }
  }
  function openBacktest(n: number, code = "") {
    setLibraryId(n);
    setResearchCode(code);
    setBacktestOptions(null);
    void openReport("research", n);
  }
  function changeBacktest(options: BacktestOptions) {
    if (options.id !== id) {
      route("research", options.id);
      setLibraryId(options.id);
      setResearchCode("");
      setReportLoading(false);
      R(null);
    }
    void execute(options);
  }
  async function execute(options: BacktestOptions) {
    setBacktestOptions(options);
    pendingRun.current = { ...options, view: serial.current };
    setRunningId(options.id);
    E("");
    if (drainingRuns.current) return;
    drainingRuns.current = true;
    try {
      while (pendingRun.current) {
        const request: BacktestRequest = pendingRun.current;
        pendingRun.current = null;
        const { id, years, filters, view } = request;
        try {
          const report = await invoke<Report>("run", { id, years, filters });
          if (view === serial.current && !pendingRun.current) R(report);
        } catch (error) {
          if (view === serial.current && !pendingRun.current) E(String(error));
        }
      }
    } finally {
      drainingRuns.current = false;
      setRunningId(null);
    }
  }
  async function stateChange(a: Portfolio, track: boolean) {
    B("save");
    try {
      await invoke("save_portfolio", { portfolio: a, track });
      await refresh();
    } catch (e) {
      E(String(e));
    } finally {
      B("");
    }
  }
  async function confirmDelete(target: Portfolio) {
    if (busy) return;
    B("delete");
    setDeleteError("");
    try {
      await invoke("delete_portfolio", {
        id: target.id,
        revision: target.revision,
      });
      ++refreshCount.current;
      const index = all.findIndex((a) => a.id === target.id);
      setLibraryId((all[index + 1] ?? all[index - 1])?.id ?? 0);
      L((items) => items.filter((a) => a.id !== target.id));
      M((items) => items.filter((m) => m.portfolio.id !== target.id));
      setDeleteTarget(null);
      await refresh().catch((e) => E(String(e)));
      requestAnimationFrame(() =>
        (
          document.querySelector<HTMLElement>(".catalogRail tr.sel") ??
          document.querySelector<HTMLElement>(
            ".libraryPage .deskActions button",
          )
        )?.focus(),
      );
    } catch (e) {
      setDeleteError(String(e));
      await refresh().catch((err) => E(String(err)));
    } finally {
      B("");
    }
  }
  const homeTab =
    page === "home" ||
    page === "signal" ||
    (page === "ledger" && via === "home");
  return (
    <>
      <aside className="deskRail">
        <img
          src={new URL("../src-tauri/icons/64x64.png", import.meta.url).href}
          alt="爱坤量化"
        />
        <nav aria-label="工作区">
          {(Object.keys(workspaceNames) as Workspace[]).map((k) => {
            const active =
              k ===
              (homeTab ? "home" : page === "research" ? "research" : "library");
            return (
              <button
                key={k}
                aria-current={active ? "page" : undefined}
                disabled={k === "research" && !loaded}
                onClick={() => {
                  if (page === k) return;
                  if (k === "research" && libraryPortfolio)
                    openBacktest(libraryPortfolio.id);
                  else route(k);
                }}
              >
                <DeskIcon kind={k} />
                <span>{workspaceNames[k]}</span>
              </button>
            );
          })}
        </nav>
      </aside>
      {connectionOpen && <Connection close={() => setConnectionOpen(false)} />}
      <main data-view={page}>
        {syncError && (
          <div className="note" role="alert">
            {syncError}{" "}
            <button onClick={() => setConnectionOpen(true)}>连接服务</button>
          </div>
        )}
        {error && (
          <div className="note" role="alert">
            {error} <button onClick={() => E("")}>收起</button>
          </div>
        )}
        <div className="homePage" hidden={page !== "home"}>
          <Dashboard
            signalRequest={signalRequest}
            disconnected={!!syncError}
            monitors={mon}
            loaded={loaded}
            spot={spot}
            library={() => route("library")}
            signal={(n, e) => openReport("signal", n, e)}
            ledger={(n) => openReport("ledger", n)}
          />
        </div>
        {libraryVisited && (
          <div className="libraryPage" hidden={page !== "library"}>
            <Library
              spot={spot}
              loaded={loaded}
              all={all}
              p={libraryPortfolio}
              select={setLibraryId}
              busy={!!busy}
              remove={(a) => {
                setDeleteError("");
                setDeleteTarget(a);
              }}
              newPortfolio={() => {
                setStrategyOnly(false);
                V(blank());
              }}
              edit={(strategy) => {
                setStrategyOnly(strategy);
                if (libraryPortfolio) V(libraryPortfolio);
              }}
              track={(v) =>
                libraryPortfolio && stateChange(libraryPortfolio, v)
              }
              ledger={() =>
                libraryPortfolio && openReport("ledger", libraryPortfolio.id)
              }
              backtest={(code) => {
                if (!libraryPortfolio) return;
                openBacktest(libraryPortfolio.id, code);
              }}
            />
          </div>
        )}
        {page === "research" && !p && (
          <section className="panel">
            <h1>组合回测</h1>
            <p className="empty">暂无可回测的组合</p>
            <button
              onClick={() => {
                setStrategyOnly(false);
                V(blank());
              }}
            >
              新建组合
            </button>
          </section>
        )}
        {page === "research" && p && (
          <Research
            key={p.id}
            p={p}
            portfolios={all}
            options={backtestOptions ?? { id: p.id, years: p.years, filters: p.filters }}
            running={runningId === p.id}
            r={r}
            busy={!!busy}
            run={changeBacktest}
            loading={reportLoading}
            initialCode={researchCode}
            go={() => route("library")}
          />
        )}
        {page === "ledger" && p && (
          <Ledger
            key={id}
            p={p}
            monitor={m}
            spot={spot}
            events={journal}
            loading={reportLoading}
            source={via === "home" ? "组合监控" : "组合研究"}
            back={() => route(via)}
          />
        )}
        {page === "signal" && entry && p && (
          <>
            <button className="back" onClick={() => route("home")}>
              ‹　组合监控
            </button>
            <div className="heading">
              <h1>{cname(p, entry.code)}</h1>
              <small>
                {p.name} · {entry.code}　最新价{" "}
                <SpotPrice feed={spot} code={entry.code} />
              </small>
            </div>
            <SignalChart
              bars={r?.bars[entry.code] ?? []}
              event={entry}
              loading={reportLoading}
            />
            <article>
              <h3>
                {entry.day}　
                <span className={eventSide(entry.kind)}>{entry.kind}</span>
              </h3>
              {entry.kind === "买点成立" && (
                <p>
                  {entry.day === shanghaiDay.format(new Date())
                    ? "信号日收盘确认，下一交易日可买入。"
                    : "当日收盘确认的历史买点。"}模拟记账按信号后下一交易日开盘价计算。
                </p>
              )}
              <p>
                {reason(entry.why)}　收盘 {px(entry.price)}
              </p>
            </article>
          </>
        )}
      </main>
      <footer>
        <button
          className="connectionState"
          onClick={() => setConnectionOpen(true)}
        >
          <i className={loaded && !syncError ? "healthy" : ""} />
          {syncError
            ? "服务连接失败"
            : loaded
              ? "共享服务已连接"
              : "正在连接服务"}
        </button>
        <span>
          {mon.length
            ? mon.every((m) => m.asof && !m.error && m.asof === mon[0].asof)
              ? "最近确认收盘　" + mon[0].asof
              : "部分组合待确认"
            : "暂无监控组合"}
        </span>
        <span className="push">
          {busy ? "后台任务进行中" : "模拟记账　│　北京时间"}
        </span>
      </footer>
      {deleteTarget && (
        <Modal
          title="删除组合"
          busy={busy === "delete"}
          close={() => setDeleteTarget(null)}
        >
          <h2>删除「{deleteTarget.name}」？</h2>
          <p>
            {deleteTarget.started ? "删除后将停止该组合的跟踪提醒。" : ""}
            组合配置、历史回测、持仓快照和买卖日志将永久删除。
          </p>
          {deleteError && (
            <p className="note" role="alert">
              {deleteError}
            </p>
          )}
          <div className="actions end">
            <button
              autoFocus
              disabled={busy === "delete"}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </button>
            <button
              className="deleteConfirm"
              disabled={!!busy}
              onClick={() => confirmDelete(deleteTarget)}
            >
              {busy === "delete" ? "正在删除…" : "确认删除"}
            </button>
          </div>
        </Modal>
      )}
      {edit && (
        <Edit
          initial={edit}
          strategyOnly={strategyOnly}
          universe={all.flatMap((a) => a.members)}
          close={() => V(null)}
          done={async (a) => {
            V(null);
            setLibraryId(a.id);
            route("library", a.id);
            await refresh().catch((e) => E(String(e)));
          }}
        />
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
