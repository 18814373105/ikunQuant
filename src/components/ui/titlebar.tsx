import { useEffect, useState, type ReactNode } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { cn } from "cn";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { toast } from "sonner";

export const customTitlebar = isTauri() && navigator.platform.startsWith("Win");

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    const sync = () => {
      getCurrentWindow().isMaximized().then(setMaximized).catch(console.error);
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  const controls = [
    { label: "最小化", icon: Minus, action: "minimize" },
    {
      label: maximized ? "还原窗口" : "最大化",
      icon: maximized ? Copy : Square,
      action: "toggleMaximize",
    },
    { label: "关闭到托盘", icon: X, action: "close" },
  ] as const;

  return (
    <>
      <Separator
        orientation="vertical"
        className="data-[orientation=vertical]:h-5"
      />
      <div
        role="group"
        aria-label="窗口控制"
        className="flex gap-1 text-muted-foreground"
      >
        {controls.map(({ label, icon: Icon, action }) => (
          <Button
            key={action}
            data-window-action={action}
            variant="ghost"
            size="icon-sm"
            className="lg:w-9"
            title={label}
            aria-label={label}
            onClick={() =>
              getCurrentWindow()[action]().catch((error) =>
                toast.error("窗口操作失败", { description: String(error) }),
              )
            }
          >
            <Icon />
          </Button>
        ))}
      </div>
    </>
  );
}

export function Titlebar({ children }: { children: ReactNode }) {
  return (
    <header
      data-tauri-drag-region={customTitlebar ? "deep" : undefined}
      className={cn(
        "sticky top-0 z-20 flex h-14 shrink-0 items-center border-b bg-card",
        customTitlebar
          ? "gap-2 px-3 lg:gap-3 lg:pl-4 xl:pl-6"
          : "gap-3 px-4 xl:px-6",
      )}
    >
      {children}
      {customTitlebar && <WindowControls />}
    </header>
  );
}