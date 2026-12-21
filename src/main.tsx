import { SignalSheet } from "./SignalSheet";
import { StockResearch } from "./StockResearch";
import { StrategySignals } from "./StrategySignals";
import { StartDialog } from "./PortfolioSettings";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { RequestError } from "./RequestError";
import { useResearch, fromExperiment } from "./useResearch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar";
import { WorkspaceSidebar, type Workspace } from "./WorkspaceSidebar";
import { Plus, RefreshCw } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Activity,
  lazy,
  Suspense,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "./api";
import { invoke as native } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  shanghaiDay,
  signalKinds,
  signalNotices,
  signalSubject,
} from "./monitorSignals";
import { Connection } from "./Connection";
import {
  type Portfolio,
  type Experiment,
  type ExperimentRef,
  type Monitor,
  type StrategySignal,
  px,
} from "./types";
import { Edit, blank } from "./Edit";
import { Experiments, InactivePortfolios } from "./ResearchDashboard";
import { CompareAction, type ExperimentAction } from "./ExperimentActions";

import { Dashboard, FilterScope } from "./Dashboard";

import { Library } from "./Library";
import { Research } from "./Research";
import { useSpotQuotes } from "./spotQuotes";

const Ledger = lazy(() => import("./Ledger"));
const ExperimentComparison = lazy(() => import("./ExperimentComparison"));

type Page = Workspace | "compare" | "experiment" | "ledger";
const wide = window.matchMedia("(min-width: 1090px)");
function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const [expanded, setExpanded] = useState(wide.matches);
  useEffect(() => {
    const resize = () => setExpanded(wide.matches);
    wide.addEventListener("change", resize);
    return () => wide.removeEventListener("change", resize);
  }, []);

  return (
    <SidebarProvider
      open={expanded}
      onOpenChange={setExpanded}
      style={
        {
          "--sidebar-width": "12.5rem",
          "--sidebar-width-icon": "3.5rem",
        } as React.CSSProperties
      }
      className="h-dvh min-h-0"
    >
      {children}
    </SidebarProvider>
  );
}

function App() {
  const workspace = useRef<HTMLDivElement>(null);
  const [monitorId, selectMonitor] = useState(0);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [signalKey, setSignalKey] = useState<string>();
  const [revision, bump] = useState(0);
  const [focus, setFocus] = useState<{ round: string; tab: "holdings" }>();
  const [syncError, setSyncError] = useState("");
  const [checking, setChecking] = useState(false);
  const notices = useRef(signalNotices());
  const [page, setPage] = useState<Page>("home"),
    [all, setPortfolios] = useState<Portfolio[]>([]),
    [mon, setMonitors] = useState<Monitor[]>([]),
    [id, setId] = useState(0),
    [error, setError] = useState(""),
    [mutation, setMutation] = useState(""),
    [loaded, setLoaded] = useState(false),
    [deleteTarget, setDeleteTarget] = useState<Portfolio | null>(null),
    [deleteError, setDeleteError] = useState(""),
    [edit, setEdit] = useState<Portfolio | null>(null),
    [startTarget, setStartTarget] = useState<Portfolio>(),
    [startError, setStartError] = useState(""),
    [via, setVia] = useState<Page>("home"),
    [inspect, setInspect] = useState<{ id: number; code?: string }>(),
    [opening, setOpening] = useState(false),
    [sourceCapital, setSourceCapital] = useState<number>(),
    [stopTarget, setStopTarget] = useState<Portfolio>(),
    [stopError, setStopError] = useState(""),
    [strategyOnly, setStrategyOnly] = useState(false);
  const study = useResearch(route);
  const viewingReport = page === "research" || page === "experiment";
  const [selected, setSelected] = useState<ExperimentRef[]>([]);
  const recordScroll = useRef(0);
  useEffect(() => {
    if (!viewingReport) return;
    const viewport = workspace.current!;
    let timer: number;
    function pauseChartHover() {
      if (!viewport.classList.contains("scrolling"))
        viewport.classList.add("scrolling");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => viewport.classList.remove("scrolling"), 100);
    }
    viewport.addEventListener("scroll", pauseChartHover, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", pauseChartHover);
      window.clearTimeout(timer);
      viewport.classList.remove("scrolling");
    };
  }, [viewingReport]);
  useLayoutEffect(() => {
    if (page === "experiments")
      workspace.current?.scrollTo(0, recordScroll.current);
  }, [page]);
  function updated(id: number, name: string | null) {
    study.syncExperiment(id, name);
    setSelected((items) =>
      name === null
        ? items.filter((item) => item.id !== id)
        : items.map((item) => (item.id === id ? { id, name } : item)),
    );
  }
  const selection = {
    selected,
    change: setSelected,
    compare: () => route("compare"),
  };
  const records = () => route("experiments");
  const experimentProps = {
    ...selection,
    updated,
    busy: opening,
    revision: study.revision,
    newDraft: study.newDraft,
    choose: chooseExperiment,
  };
  const busy = mutation;
  const serial = useRef(0),
    refreshCount = useRef(0);
  const p = all.find((x) => x.id === id);
  const symbols =
    page === "library"
      ? all.flatMap((item) => item.members.map((m) => m.code))
      : page === "ledger" && p?.started
        ? p.members.map((m) => m.code)
        : [];
  const spot = useSpotQuotes(symbols);
  async function refresh() {
    const ticket = ++refreshCount.current;
    const [ps, ms] = await Promise.all([
      invoke<Portfolio[]>("portfolios"),
      invoke<Monitor[]>("overview"),
    ]);
    if (ticket !== refreshCount.current) return;
    for (const s of notices.current(ms, shanghaiDay.format(new Date()))) {
      const body = s.event
        ? [signalSubject(s), s.event.code, px(s.event.price), s.reason].join(
            " · ",
          )
        : signalSubject(s);
      void native("signal_notice", {
        key: s.key,
        title: s.portfolio_name + " · " + signalKinds[s.kind],
        body,
      }).catch((e) =>
        toast.error("无法显示系统通知", { description: String(e) }),
      );
    }
    bump((n) => n + 1);
    setSyncError("");
    setPortfolios(ps);
    setMonitors(ms);
    setLoaded(true);
    return ms;
  }
  function sync() {
    void refresh().catch((e) => setSyncError(String(e)));
  }
  async function checkCloses(targets: Portfolio[]) {
    if (checking || !targets.length) return;
    setChecking(true);
    const failures: string[] = [];
    try {
      for (const { id, revision, name } of targets) {
        try {
          await invoke("refresh_monitor", { id, revision });
        } catch (e) {
          const message = String(e);
          const code = message.match(/(\d{6}) 行情失败/);
          const detail = code
            ? code[1] + " 行情暂不可用"
            : /https?:\/\/|^Error:|\n/i.test(message)
              ? "无法更新收盘数据"
              : message;
          failures.push(name + " · " + detail);
        }
      }
      const latest = await refresh();
      if (failures.length) {
        toast.error(
          failures.length > 1
            ? failures.length + " 个组合检查失败"
            : "收盘检查失败",
          {
            description: failures[0],
          },
        );
      } else if (latest) {
        const pending = latest.some(
          (m) => m.error && targets.some((p) => p.id === m.portfolio.id),
        );
        if (pending) toast.warning("尚未取得最新收盘行情");
        else toast.success("收盘数据已刷新");
      }
    } catch (e) {
      setSyncError(String(e));
    } finally {
      setChecking(false);
    }
  }
  const showSignals = useEffectEvent((key: string | null) => {
    // Keep an unfinished portfolio edit open when the user follows a notification.
    if (!edit) route("signals");
    else if (!key) {
      toast.info("正在编辑组合，暂时无法切换页面。");
      return;
    }
    setSignalKey(key ?? undefined);
    sync();
  });
  useEffect(() => {
    const subscription = getCurrentWebviewWindow().listen<string | null>(
      "show-today-signals",
      ({ payload }) => showSignals(payload),
    );
    const syncVisible = () => {
      if (!document.hidden) sync();
    };
    sync();
    const timer = window.setInterval(sync, 30000);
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
    if (page === "experiments")
      recordScroll.current = workspace.current?.scrollTop ?? 0;
    workspace.current?.scrollTo(0, 0);
    serial.current++;

    setPage(pg);
    setFocus(undefined);
    setSignalKey(undefined);
    setOpening(false);
    setInspect(undefined);
    setSourceCapital(undefined);
    setId(n);
    setError("");
    setEdit(null);
  }
  function openLedger(id: number, signal?: StrategySignal) {
    if (page !== "ledger") setVia(page);
    route("ledger", id);
    if (signal) setFocus({ round: signal.round, tab: "holdings" });
  }
  function openSignal(signal: StrategySignal) {
    setSignalKey(signal.key);
  }
  function editPortfolio(item: Portfolio, strategy = false) {
    setSourceCapital(undefined);
    setStrategyOnly(strategy);
    setEdit(item);
  }
  function track(p: Portfolio, on: boolean) {
    if (on) {
      setStartTarget(p);
      setStartError("");
    } else {
      setStopTarget(p);
      setStopError("");
    }
  }
  function createPortfolio(saved?: Experiment) {
    const draft = saved?.report.portfolio;
    setStrategyOnly(false);
    setSourceCapital(draft?.capital);
    setEdit(draft ? fromExperiment(draft, all) : blank());
  }
  async function chooseExperiment(id: number, action: ExperimentAction) {
    if (opening) return;
    const ticket = ++serial.current;
    setOpening(true);
    setError("");
    try {
      const saved = await invoke<Experiment>("experiment", { id });
      if (ticket !== serial.current) return;
      if (action === "create") createPortfolio(saved);
      else study.load(saved, action === "continue");
    } catch (e) {
      if (ticket === serial.current) setError(String(e));
    } finally {
      if (ticket === serial.current) setOpening(false);
    }
  }
  async function afterSave(a: Portfolio, track: boolean, message: string) {
    const updated = await refresh().catch((e) => {
      setSyncError(String(e));
      return [];
    });
    if (track && updated?.find((m) => m.portfolio.id === a.id)?.error) {
      toast.warning("已启动「" + a.name + "」", {
        description: "首次收盘检查失败。",
        action: {
          label: "查看原因",
          onClick: () => {
            selectMonitor(a.id);
            route("home");
          },
        },
      });
    } else toast.success(message, { description: a.name });
  }
  async function stateChange(a: Portfolio, track: boolean) {
    setMutation("save");
    setStartError("");
    setStopError("");
    try {
      await invoke("save_portfolio", { portfolio: a, track });
      setStartTarget(undefined);
      setStopTarget(undefined);
      setFocus(undefined);
      await afterSave(a, track, track ? "已启动模拟运行" : "已停止运行");
    } catch (e) {
      if (track) setStartError(String(e));
      else setStopError(String(e));
    } finally {
      setMutation("");
    }
  }
  async function confirmDelete(target: Portfolio) {
    if (busy) return;
    setMutation("delete");
    setDeleteError("");
    try {
      await invoke("delete_portfolio", {
        id: target.id,
        revision: target.revision,
      });
      ++refreshCount.current;
      setPortfolios((items) => items.filter((a) => a.id !== target.id));
      setMonitors((items) => items.filter((m) => m.portfolio.id !== target.id));
      setDeleteTarget(null);
      toast.success("已删除「" + target.name + "」");
      await refresh().catch((e) => setError(String(e)));
    } catch (e) {
      setDeleteError(String(e));
      await refresh().catch((err) => setError(String(err)));
    } finally {
      setMutation("");
    }
  }
  const selectedMonitor = mon.find((item) => item.portfolio.id === monitorId);
  const scope = selectedMonitor ? [selectedMonitor] : mon;
  const refreshLabel = selectedMonitor
    ? "刷新当前组合收盘数据"
    : "刷新全部组合收盘数据";
  function retryButton(targets: Portfolio[]) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={checking || !!syncError}
        onClick={() => checkCloses(targets)}
      >
        {checking ? (
          <Spinner aria-hidden data-icon="inline-start" />
        ) : (
          <RefreshCw data-icon="inline-start" />
        )}
        {checking ? "正在检查" : "重新检查"}
      </Button>
    );
  }
  const active: Workspace =
    page === "compare" || page === "experiment"
      ? "experiments"
      : page === "ledger" ? "library" : page;
  function navigate(k: Workspace) {
    if (page !== k) route(k);
    else if (k === "experiments") {
      study.refreshExperiments();
      toast.info("正在刷新实验记录", { id: "refresh-experiments", duration: 1000 });
    }
  }
  const universe = all.flatMap((p) => p.members);
  return (
    <WorkspaceLayout>
      <WorkspaceSidebar
        active={active}
        portfolios={all}
        monitors={mon}
        selected={page === "home" ? selectedMonitor : undefined}
        source={viewingReport ? study.experiment?.report : undefined}
        loaded={loaded}
        connected={!syncError}
        busy={!!busy}
        running={study.busy}
        connect={() => setConnectionOpen(true)}
        choose={openLedger}
        navigate={navigate}
      />
      {connectionOpen && <Connection close={() => setConnectionOpen(false)} />}
      <SidebarInset
        data-view={page}
        className="min-w-0 overflow-hidden bg-background"
      >
        <WorkspaceHeader
          page={page}
          loaded={loaded}
          portfolios={all}
          monitors={mon}
          signal={openSignal}
          experiment={(id) => chooseExperiment(id, "open")}
          actions={
            page === "home" && (
              <>
                {!!mon.length && (
                  <FilterScope
                    monitors={mon}
                    scope={selectedMonitor?.portfolio.id ?? 0}
                    select={selectMonitor}
                  />
                )}
                {!!mon.length && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={refreshLabel}
                        disabled={checking || !!syncError}
                        onClick={() =>
                          checkCloses(scope.map((m) => m.portfolio))
                        }
                      >
                        {checking ? <Spinner /> : <RefreshCw />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{refreshLabel}</TooltipContent>
                  </Tooltip>
                )}
                <span className="hidden xl:inline text-xs text-muted-foreground">
                  {selectedMonitor?.asof ||
                    (mon.length &&
                    mon.every((m) => m.asof && m.asof === mon[0].asof)
                      ? mon[0].asof
                      : "")}
                </span>
                <Button size="sm" className="ml-auto" onClick={study.newDraft}>
                  <Plus data-icon="inline-start" />
                  新建回测
                </Button>
              </>
            )
          }
          navigate={navigate}
          inspect={(id, code) => {
            if (!code) return openLedger(id);
            route("library");
            setInspect({ id, code });
          }}
        />
        <div
          ref={workspace}
          className="body-area flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-auto p-5 xl:p-6"
        >
          {syncError && (
            <RequestError title="无法同步工作区" error={syncError} retry={sync}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConnectionOpen(true)}
              >
                连接服务
              </Button>
            </RequestError>
          )}
          {error && (
            <RequestError title="操作未完成" error={error}>
              <Button size="sm" variant="outline" onClick={() => setError("")}>
                关闭
              </Button>
            </RequestError>
          )}
          {opening && (
            <div role="status" className="flex items-center gap-2 text-sm">
              <Spinner />
              正在读取实验…
            </div>
          )}
          {page === "home" && (
            <>
              {!loaded ? (
                syncError ? null : (
                  <Spinner aria-label="正在读取组合" />
                )
              ) : !mon.length ? (
                <InactivePortfolios
                  open={openLedger}
                  start={(p) => track(p, true)}
                  busy={!!busy || !!syncError}
                  all={all}
                  add={() => createPortfolio()}
                  copy={study.copy}
                  library={() => route("library")}
                />
              ) : (
                <Dashboard
                  retry={retryButton}
                  selected={selectedMonitor}
                  select={selectMonitor}
                  allSignals={() => route("signals")}
                  disconnected={!!syncError}
                  monitors={mon}
                  library={() => route("library")}
                  signal={openSignal}
                  ledger={(n) => openLedger(n)}
                />
              )}
            </>
          )}
          {page === "home" && (
            <Experiments {...experimentProps} recent={records} />
          )}
          <Activity mode={page === "experiments" ? "visible" : "hidden"}>
            <Experiments {...experimentProps} />
          </Activity>
          {page === "compare" && (
            <Suspense fallback={<Spinner aria-label="正在载入页面" />}>
              {" "}
              <ExperimentComparison
                selected={selected}
                back={records}
                busy={opening}
                choose={chooseExperiment}
              />
            </Suspense>
          )}
          {page === "library" && (
            <Library
              monitors={mon}
              spot={spot}
              loaded={loaded}
              all={all}
              key={serial.current}
              inspect={inspect}
              busy={!!busy}
              remove={(a) => {
                setDeleteError("");
                setDeleteTarget(a);
              }}
              newPortfolio={() => createPortfolio()}
              edit={editPortfolio}
              track={track}
              ledger={(item) => openLedger(item.id)}
              backtest={study.copy}
            />
          )}
          <Activity mode={page === "stocks" ? "visible" : "hidden"}>
            <StockResearch
              portfolios={all}
              revision={revision}
              transfer={study.fromStocks}
            />
          </Activity>
          {viewingReport && (
            <>
              {study.failure && (
                <RequestError
                  title={study.failure.reuse ? "回测失败" : "刷新失败，仍显示上次结果"}
                  error={study.failure.message}
                  retry={() => study.run(study.failure?.years, study.failure?.reuse)}
                />
              )}
              <Research
                key={study.session}
                record={page === "experiment"}
                expanded={study.expanded}
                edit={(expanded) => {
                  if (page === "experiment") route("research");
                  study.edit(expanded);
                }}
                draft={study.draft}
                configure={study.configure}
                switchStrategy={study.switchStrategy}
                experiment={study.experiment}
                compareAction={
                  study.experiment && (
                    <CompareAction
                      item={study.experiment}
                      selected={selected}
                      change={setSelected}
                      open={selection.compare}
                      records={records}
                    />
                  )
                }
                running={study.running}
                run={study.run}
                newDraft={study.newDraft}
                history={() => route("experiments")}
                create={() => {
                  if (study.experiment) createPortfolio(study.experiment);
                }}
                universe={universe}
              />
            </>
          )}
          {page === "signals" && (
            <StrategySignals
              revision={revision}
              portfolios={all}
              open={openSignal}
              sync={sync}
            />
          )}
          {page === "ledger" && p && (
            <Suspense fallback={<Spinner aria-label="正在载入页面" />}>
              {" "}
              <Ledger
                retryClose={retryButton([p])}
                key={serial.current}
                p={p}
                spot={spot}
                busy={!!busy}
                back={() => route(via)}
                copy={study.copy}
                edit={editPortfolio}
                track={track}
                focus={focus}
                openSignal={openSignal}
                revision={revision}
              />
            </Suspense>
          )}
          {page === "ledger" && loaded && !p && (
            <RequestError title="组合不存在" error="组合可能已在其他设备删除。">
              <Button variant="outline" onClick={() => route("library")}>
                返回我的组合
              </Button>
            </RequestError>
          )}
        </div>
      </SidebarInset>
      <AlertDialog
        open={!!study.confirm}
        onOpenChange={(open) => {
          if (!open) study.cancel();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃当前草稿的修改？</AlertDialogTitle>
            <AlertDialogDescription>当前草稿将被替换。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留草稿</AlertDialogCancel>
            <AlertDialogAction onClick={study.confirm}>
              放弃修改并继续
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {signalKey && (
        <SignalSheet
          key={signalKey}
          signalKey={signalKey}
          revision={revision}
          sync={sync}
          close={() => setSignalKey(undefined)}
          holdings={edit ? undefined : (s) => openLedger(s.portfolio_id, s)}
        />
      )}
      {startTarget && (
        <StartDialog
          portfolio={startTarget}
          pending={!!busy}
          error={startError}
          onCancel={() => setStartTarget(undefined)}
          onConfirm={() => void stateChange(startTarget, true)}
        />
      )}
      {stopTarget && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setStopTarget(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                停止运行「{stopTarget.name}」？
              </AlertDialogTitle>
              <AlertDialogDescription>
                将取消本轮待成交计划和提醒。下次启动从空仓开始。
              </AlertDialogDescription>
            </AlertDialogHeader>
            {stopError && (
              <RequestError title="未能停止运行" error={stopError} />
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={!!busy}>取消</AlertDialogCancel>
              <AlertDialogAction
                disabled={!!busy}
                onClick={(e) => {
                  e.preventDefault();
                  void stateChange(stopTarget, false);
                }}
              >
                停止运行
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {deleteTarget && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && busy !== "delete") setDeleteTarget(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>删除「{deleteTarget.name}」？</AlertDialogTitle>
              <AlertDialogDescription>
                将永久删除组合、全部运行轮次、信号和成交记录。
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteError && (
              <RequestError title="未能删除组合" error={deleteError} />
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy === "delete"}>
                取消
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={!!busy}
                onClick={(event) => {
                  event.preventDefault();
                  void confirmDelete(deleteTarget);
                }}
              >
                {busy === "delete" ? (
                  <>
                    <Spinner data-icon="inline-start" />
                    正在删除…
                  </>
                ) : (
                  "确认删除"
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {edit && (
        <Edit
          initial={edit}
          strategyOnly={strategyOnly}
          sourceCapital={sourceCapital}
          universe={universe}
          close={() => setEdit(null)}
          done={async (a, track) => {
            setEdit(null);
            if (page !== "ledger") route("library", a.id);
            await afterSave(
              a,
              track,
              track
                ? "已保存并启动模拟运行"
                : !edit.id
                  ? "已创建组合"
                  : strategyOnly
                    ? "已保存策略设置"
                    : "已更新组合",
            );
          }}
        />
      )}
    </WorkspaceLayout>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
