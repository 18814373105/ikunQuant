import { useDeferredValue, useState, useEffect } from "react";
import {
  ArrowDown,
  ArrowUp,
  CornerDownLeft,
  Search,
  Radio,
  Telescope,
  BriefcaseBusiness,
  ChartCandlestick,
  ChartNoAxesCombined,
  Folder,
  History,
  LayoutDashboard,
  Moon,
  Bell,
  Sun,
} from "lucide-react";
import {
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbPage,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
} from "@/components/ui/command";
import { Separator } from "@/components/ui/separator";
import { useSidebar } from "@/components/ui/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { SidebarToggle, shortcut, type Workspace } from "./WorkspaceSidebar";
import { SignalItems } from "./Topline";
import { recentSignals } from "./monitorSignals";
import { invoke } from "./api";
import { Titlebar, customTitlebar } from "@/components/ui/titlebar";
import { cn } from "cn";
import {
  Popover,
  PopoverTrigger,
  PopoverHeader,
  PopoverContent,
  PopoverTitle,
} from "@/components/ui/popover";
import type {
  Monitor,
  StrategySignal,
  ExperimentRef,
  Portfolio,
} from "./types";

const titles = {
  home: "工作看板",
  library: "我的组合",
  stocks: "标的研究",
  research: "策略回测",
  experiments: "实验记录",
  experiment: "实验详情",
  compare: "实验对比",
  signals: "策略信号",
  ledger: "组合详情",
};

export function WorkspaceHeader({
  page,
  portfolios,
  monitors,
  signal,
  actions,
  experiment,
  loaded,
  navigate,
  inspect,
}: {
  page: keyof typeof titles;
  portfolios: Portfolio[];
  actions: React.ReactNode;
  monitors: Monitor[];
  signal: (s: StrategySignal) => void;
  experiment: (id: number) => void;
  loaded: boolean;
  navigate: (view: Workspace) => void;
  inspect: (id: number, code?: string) => void;
}) {
  const { isMobile } = useSidebar();
  const [searching, show] = useState(false);
  const showPortfolios = useDeferredValue(searching);
  const [notifications, notify] = useState(false);
  const recent = recentSignals(monitors);
  const [query, setQuery] = useState("");
  const [records, setRecords] = useState<ExperimentRef[]>([]);
  useEffect(() => {
    if (!searching) {
      setQuery("");
      return;
    }
    let active = true;
    setRecords([]);
    const timer = setTimeout(() => {
      invoke<{ items: ExperimentRef[] }>("experiments", {
        offset: 0,
        limit: 5,
        query: query.trim(),
        favorite: false,
        sort: "id",
        descending: true,
      })
        .then((result) => {
          if (active) setRecords(result.items);
        })
        .catch(() => {
          if (active) setRecords([]);
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searching, query]);
  const [dark, setDark] = useState(() =>
    document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !e.isComposing
      ) {
        if (
          !searching &&
          document.querySelector('[role="dialog"],[role="alertdialog"]')
        )
          return;
        e.preventDefault();
        show(!searching);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searching]);
  function run(action: () => void) {
    show(false);
    action();
  }
  const themeLabel = dark ? "切换到浅色" : "切换到深色";
  return (
    <>
      <Toaster
        theme={dark ? "dark" : "light"}
        closeButton
        offset={{
          bottom: page === "experiments" || page === "stocks" ? 88 : 24,
        }}
      />
      <Titlebar>
        {isMobile && (
          <>
            <SidebarToggle label="展开侧栏" />
            <Separator
              orientation="vertical"
              className="data-[orientation=vertical]:h-4"
            />
          </>
        )}
        <Breadcrumb>
          <BreadcrumbList>
            {page === "ledger" && (
              <>
                <BreadcrumbItem>
                  <BreadcrumbLink asChild>
                    <Button
                      size="sm"
                      variant="link"
                      onClick={() => navigate("library")}
                    >
                      我的组合
                    </Button>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
              </>
            )}
            {(page === "compare" || page === "experiment") && (
              <>
                <BreadcrumbItem>
                  <BreadcrumbLink asChild>
                    <Button
                      variant="link"
                      className="h-auto p-0"
                      onClick={() => navigate("experiments")}
                    >
                      实验记录
                    </Button>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
              </>
            )}
            <BreadcrumbItem>
              <h1>
                <BreadcrumbPage
                  data-tauri-drag-region={customTitlebar || undefined}
                  className="text-base font-semibold whitespace-nowrap"
                >
                  {titles[page]}
                </BreadcrumbPage>
              </h1>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        {actions}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="搜索工作区"
          title={`搜索工作区 (${shortcut} K)`}
          onClick={() => show(true)}
          className={cn(
            "text-muted-foreground lg:w-48 lg:justify-start lg:border lg:bg-muted lg:px-2.5 lg:font-normal lg:hover:bg-accent xl:w-56",
            page !== "home" && "ml-auto",
          )}
        >
          <Search />
          <span className="hidden lg:inline">搜索工作区</span>
          <Kbd className="ml-auto hidden border bg-card lg:inline-flex">
            {shortcut} K
          </Kbd>
        </Button>
        <Popover open={notifications} onOpenChange={notify}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="最近信号"
              className="relative"
            >
              <Bell />
              {recent.some((s) => !s.read) && (
                <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-88 max-h-[min(460px,var(--radix-popover-content-available-height))] overflow-auto p-0"
          >
            <PopoverHeader className="flex-row items-center justify-between px-4 pt-3">
              <PopoverTitle>最近信号</PopoverTitle>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  notify(false);
                  navigate("signals");
                }}
              >
                全部信号
              </Button>
            </PopoverHeader>
            <SignalItems
              signals={recent.slice(0, 5)}
              onSignal={(s) => {
                notify(false);
                signal(s);
              }}
            />
          </PopoverContent>
        </Popover>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={themeLabel}
              onClick={() => {
                document.documentElement.classList.toggle("dark", !dark);
                localStorage.setItem("theme", dark ? "light" : "dark");
                setDark(!dark);
              }}
            >
              {dark ? <Sun /> : <Moon />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{themeLabel}</TooltipContent>
        </Tooltip>
        <CommandDialog
          open={searching}
          onOpenChange={show}
          title="搜索工作区"
          description="查找页面、组合、实验或成分标的"
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder="搜索页面、组合、实验或标的"
          />
          <CommandList>
            <CommandEmpty>无匹配结果</CommandEmpty>
            <CommandGroup heading="页面">
              <CommandItem onSelect={() => run(() => navigate("home"))}>
                <LayoutDashboard />
                工作看板
              </CommandItem>
              <CommandItem
                disabled={!loaded}
                onSelect={() => run(() => navigate("library"))}
              >
                <BriefcaseBusiness />
                我的组合
              </CommandItem>
              <CommandItem onSelect={() => run(() => navigate("signals"))}>
                <Radio />
                策略信号
              </CommandItem>
              <CommandItem onSelect={() => run(() => navigate("stocks"))}>
                <Telescope /> 标的研究
              </CommandItem>
              <CommandItem onSelect={() => run(() => navigate("research"))}>
                <ChartNoAxesCombined />
                策略回测
              </CommandItem>
              <CommandItem onSelect={() => run(() => navigate("experiments"))}>
                <History />
                实验记录
              </CommandItem>
            </CommandGroup>
            {!!records.length && (
              <>
                <CommandSeparator />
                <CommandGroup heading="实验">
                  {records.map((r) => (
                    <CommandItem
                      key={r.id}
                      value={"实验 #" + r.id + " " + r.name}
                      keywords={[query]}
                      onSelect={() => run(() => experiment(r.id))}
                    >
                      <History />
                      <span className="truncate">{r.name}</span>
                      <CommandShortcut>#{r.id}</CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
            {!!portfolios.length && showPortfolios && (
              <>
                <CommandSeparator />
                <CommandGroup heading="组合">
                  {portfolios.map((p) => (
                    <CommandItem
                      key={p.id}
                      value={"portfolio-" + p.id}
                      keywords={[p.name]}
                      onSelect={() => run(() => inspect(p.id))}
                    >
                      <Folder />
                      <span className="truncate">{p.name}</span>
                      <CommandShortcut className="shrink-0">
                        {p.members.length} 只
                      </CommandShortcut>
                    </CommandItem>
                  ))}
                </CommandGroup>
                <CommandSeparator />
                <CommandGroup heading="标的 · 所属组合">
                  {portfolios.flatMap((p) =>
                    p.members.map((m) => (
                      <CommandItem
                        key={p.id + "-" + m.code}
                        value={p.id + "-" + m.code}
                        keywords={[m.name, m.code]}
                        onSelect={() => run(() => inspect(p.id, m.code))}
                      >
                        <ChartCandlestick />
                        <span className="truncate">{m.name}</span>
                        <span className="font-mono text-xs text-muted-foreground">
                          {m.code}
                        </span>
                        <CommandShortcut className="max-w-44 truncate">
                          {p.name}
                        </CommandShortcut>
                      </CommandItem>
                    )),
                  )}
                </CommandGroup>
              </>
            )}
          </CommandList>
          <Separator />
          <div
            aria-hidden="true"
            className="flex items-center gap-4 px-4 py-2.5 text-xs text-muted-foreground"
          >
            <span className="flex items-center gap-1.5">
              <KbdGroup>
                <Kbd>
                  <ArrowUp />
                </Kbd>
                <Kbd>
                  <ArrowDown />
                </Kbd>
              </KbdGroup>
              选择
            </span>
            <span className="flex items-center gap-1.5">
              <Kbd>
                <CornerDownLeft />
              </Kbd>
              打开
            </span>
            <span className="ml-auto flex items-center gap-1.5">
              <Kbd>Esc</Kbd>关闭
            </span>
          </div>
        </CommandDialog>
      </Titlebar>
    </>
  );
}
