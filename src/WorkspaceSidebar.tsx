import {
  Radio,
  Telescope,
  BriefcaseBusiness,
  ChartNoAxesCombined,
  LayoutDashboard,
  History,
  Folder,
  Server,
  ChevronsUpDown,
} from "lucide-react";
import { memo } from "react";
import { AreaChart, Area, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  SidebarTrigger,
  SidebarGroupContent,
  SidebarMenuBadge,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Kbd } from "@/components/ui/kbd";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { customTitlebar } from "@/components/ui/titlebar";
import {
  money,
  type Portfolio,
  type Monitor,
  type ResearchReport,
} from "./types";

export const shortcut = navigator.platform.includes("Mac") ? "⌘" : "Ctrl";

export function SidebarToggle({ label }: { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <SidebarTrigger aria-label={label} />
      </TooltipTrigger>
      <TooltipContent>
        {label} <Kbd>{shortcut} B</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

const groups = [
  {
    title: "",
    items: [{ id: "home", label: "工作看板", icon: LayoutDashboard }],
  },
  {
    title: "研究区",
    items: [
      { id: "stocks", label: "标的研究", icon: Telescope },
      { id: "research", label: "策略回测", icon: ChartNoAxesCombined },
      { id: "experiments", label: "实验记录", icon: History },
    ],
  },
  {
    title: "运行区",
    items: [
      { id: "library", label: "我的组合", icon: BriefcaseBusiness },
      { id: "signals", label: "策略信号", icon: Radio },
    ],
  },
] as const;
export type Workspace = (typeof groups)[number]["items"][number]["id"];

const Exposure = memo(function Exposure({ source }: { source: Monitor | ResearchReport }) {
  const data = source.equity.slice(-100).map(({ date, value, cash }) => ({
    date,
    weight: value > 0 ? (1 - cash / value) * 100 : 0,
  }));
  if (!data.length) return null;
  return (
    <Card className="gap-2 overflow-hidden py-4">
      <CardHeader className="px-4">
        <CardDescription className="truncate">
          {"kind" in source ? "回测仓位" : "模拟仓位"} · {source.portfolio.name}
        </CardDescription>
        <CardTitle className="text-xl tabular-nums">
          {money(data.at(-1)!.weight)}%
        </CardTitle>
      </CardHeader>
      <CardContent className="px-4">
        <ChartContainer
          fixedSize={{ width: 148, height: 64 }}
          className="h-16 w-full aspect-auto"
          config={{ weight: { label: "持仓比例", color: "var(--primary)" } }}
        >
          <AreaChart
            data={data}
            margin={{ top: 3, right: 3, left: 3, bottom: 3 }}
          >
            <XAxis hide dataKey="date" />
            <YAxis hide domain={[0, 100]} />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  formatter={(v) => "仓位 " + money(Number(v)) + "%"}
                />
              }
            />
            <Area
              dataKey="weight"
              fill="var(--color-weight)"
              stroke="var(--color-weight)"
              dot={data.length === 1}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
        <small>近 {data.length} 个交易日</small>
      </CardContent>
    </Card>
  );
});

export function WorkspaceSidebar({
  active,
  monitors,
  portfolios,
  selected,
  source,
  choose,
  navigate,
  connected,
  loaded,
  busy,
  connect,
  running,
}: {
  active: Workspace;
  monitors: Monitor[];
  portfolios: Portfolio[];
  selected?: Monitor;
  source?: ResearchReport;
  choose: (id: number) => void;
  navigate: (workspace: Workspace) => void;
  connected: boolean;
  loaded: boolean;
  busy: boolean;
  connect: () => void;
  running: boolean;
}) {
  const { open, isMobile } = useSidebar();
  const connection = connected
    ? loaded
      ? "共享服务已连接"
      : "正在连接服务"
    : "服务连接失败";
  const chart = source ?? selected;
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader
        data-tauri-drag-region={customTitlebar ? "deep" : undefined}
        className="h-14 flex-row items-center justify-end px-3 group-data-[collapsible=icon]:justify-center"
      >
        <SidebarToggle label={open || isMobile ? "收起侧栏" : "展开侧栏"} />
      </SidebarHeader>
      <SidebarContent className="gap-1">
        {groups.map(({ title, items }) => (
          <SidebarGroup className="desktop-nav" key={title}>
            {open && title && <SidebarGroupLabel>{title}</SidebarGroupLabel>}
            <SidebarGroupContent>
              <SidebarMenu>
                {items.map(({ id, label, icon: Icon }) => (
                  <SidebarMenuItem key={id}>
                    <SidebarMenuButton
                      className="nav-link"
                      tooltip={label}
                      aria-label={label}
                      aria-current={active === id ? "page" : undefined}
                      isActive={active === id}
                      onClick={() => navigate(id)}
                    >
                      {id === "research" && running ? <Spinner /> : <Icon />}
                      <span>{label}</span>
                    </SidebarMenuButton>
                    {id === "library" && monitors.length > 0 && (
                      <SidebarMenuBadge aria-label="运行中的组合数">
                        {monitors.length}
                      </SidebarMenuBadge>
                    )}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
        {open && portfolios.length > 0 && (
          <SidebarGroup className="desktop-nav">
            <SidebarGroupLabel>快速访问</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {[...portfolios]
                  .sort((a, b) => Number(!!b.started) - Number(!!a.started))
                  .slice(0, 5)
                  .map((p) => (
                    <SidebarMenuItem key={p.id}>
                      <SidebarMenuButton
                        className="shortcut"
                        tooltip={p.name}
                        onClick={() => choose(p.id)}
                      >
                        <Folder />
                        <span>{p.name}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {open && chart && (
          <SidebarGroup className="mt-auto hidden [@media(min-height:900px)]:flex">
            <Exposure source={chart} />
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarSeparator />
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              tooltip={connection}
              aria-label={connection}
              onClick={connect}
            >
              {busy || (!loaded && connected) ? (
                <Spinner />
              ) : (
                <Server
                  className={connected ? "text-success" : "text-destructive"}
                />
              )}
              <span className="flex-1 text-xs">{connection}</span>
              <ChevronsUpDown />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
