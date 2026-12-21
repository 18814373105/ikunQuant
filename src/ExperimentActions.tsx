import { useState, type FormEvent } from "react";
import {
  BriefcaseBusiness,
  ChartSpline,
  MoreHorizontal,
  Pencil,
  Columns2,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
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
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogFooter,
  DialogHeader,
  DialogClose,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldError,
} from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { invoke } from "./api";
import { RequestError } from "./RequestError";
import type { ExperimentRef, ExperimentSummary } from "./types";

export const maxExperiments = 5;
export type ExperimentAction = "open" | "continue" | "create";
export type ChooseExperiment = (id: number, action: ExperimentAction) => void;

export function CompareAction({
  item,
  selected,
  change,
  open,
  records,
}: {
  item: ExperimentRef;
  selected: ExperimentRef[];
  change: (items: ExperimentRef[]) => void;
  open: () => void;
  records: () => void;
}) {
  const checked = selected.some((x) => x.id === item.id);
  const full = !checked && selected.length === maxExperiments;
  return (
    <>
      <Toggle
        variant="outline"
        size="sm"
        aria-label={checked ? "移出对比" : "加入对比"}
        pressed={checked}
        disabled={full}
        onPressedChange={(on) =>
          change(
            on
              ? [...selected, { id: item.id, name: item.name }]
              : selected.filter((x) => x.id !== item.id),
          )
        }
      >
        {checked ? (
          <X data-icon="inline-start" />
        ) : (
          <Columns2 data-icon="inline-start" />
        )}
        {checked ? "移出对比" : full ? "对比已满" : "对比"}
      </Toggle>
      {selected.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          onClick={selected.length >= 2 ? open : records}
        >
          <ChartSpline data-icon="inline-start" />
          {selected.length >= 2 ? "对比实验" : "再选实验"} ({selected.length})
        </Button>
      )}
    </>
  );
}

export function Favorite({
  item,
  changed,
}: {
  item: ExperimentSummary;
  changed: (saved: ExperimentSummary) => void;
}) {
  const [pending, setPending] = useState(false);
  async function toggle(favorite: boolean) {
    setPending(true);
    try {
      changed(
        await invoke<ExperimentSummary>("update_experiment", {
          id: item.id,
          favorite,
        }),
      );
    } catch (e) {
      toast.error("收藏状态未保存", { description: String(e) });
    } finally {
      setPending(false);
    }
  }
  const label = item.favorite ? "取消收藏" : "收藏";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle
          size="sm"
          aria-label={label + "实验 #" + item.id}
          disabled={pending}
          pressed={item.favorite}
          onPressedChange={toggle}
        >
          {pending ? (
            <Spinner />
          ) : (
            <Star
              className={cn(
                item.favorite
                  ? "fill-warning text-warning"
                  : "text-muted-foreground",
              )}
            />
          )}
        </Toggle>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function ExperimentActions({
  item,
  choose,
  changed,
  busy,
  recent,
}: {
  item: ExperimentSummary;
  choose: ChooseExperiment;
  changed: (saved: ExperimentRef | null) => void;
  busy: boolean;
  recent: boolean;
}) {
  const [mode, setMode] = useState<"rename" | "delete">();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  function start(action: typeof mode) {
    setName(item.name);
    setError("");
    setMode(action);
  }
  function close(open: boolean) {
    if (!open && !pending) setMode(undefined);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (mode === "rename") {
        const result = await invoke<ExperimentSummary>("update_experiment", {
          id: item.id,
          name: name.trim(),
        });
        changed(result);
        toast.success("已重命名实验 #" + item.id);
      } else {
        await invoke("delete_experiment", { id: item.id });
        changed(null);
        toast.success("已删除实验 #" + item.id);
      }
      setMode(undefined);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  const invalid = !name.trim();
  return (
    <div className="flex items-center justify-end gap-1">
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => choose(item.id, "continue")}
      >
        恢复草稿
      </Button>
      {recent ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => choose(item.id, "create")}
        >
          创建组合
        </Button>
      ) : (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy || pending}
                aria-label={"实验 #" + item.id + " 更多操作"}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={() => choose(item.id, "create")}>
                  <BriefcaseBusiness />
                  创建组合
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => start("rename")}>
                  <Pencil />
                  重命名
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => start("delete")}
                >
                  <Trash2 />
                  删除实验
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Dialog open={mode === "rename"} onOpenChange={close}>
            <DialogContent
              showCloseButton={!pending}
              aria-describedby={undefined}
            >
              <DialogHeader>
                <DialogTitle>重命名实验 #{item.id}</DialogTitle>
              </DialogHeader>
              <form onSubmit={submit}>
                <FieldGroup>
                  <Field data-invalid={invalid} data-disabled={pending}>
                    <FieldLabel htmlFor={"rename-" + item.id}>
                      显示名称
                    </FieldLabel>
                    <Input
                      id={"rename-" + item.id}
                      maxLength={40}
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={pending}
                      aria-invalid={invalid}
                      aria-describedby={
                        invalid ? "rename-error-" + item.id : undefined
                      }
                    />
                    {invalid && (
                      <FieldError id={"rename-error-" + item.id}>
                        请填写实验名称
                      </FieldError>
                    )}
                  </Field>
                  {error && <RequestError title="重命名失败" error={error} />}
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={pending}
                      >
                        取消
                      </Button>
                    </DialogClose>
                    <Button
                      type="submit"
                      disabled={invalid || name.trim() === item.name || pending}
                    >
                      {pending && <Spinner data-icon="inline-start" />}保存
                    </Button>
                  </DialogFooter>
                </FieldGroup>
              </form>
            </DialogContent>
          </Dialog>
          <AlertDialog open={mode === "delete"} onOpenChange={close}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="wrap-anywhere">
                  删除实验 #{item.id}「{item.name}」？
                </AlertDialogTitle>
                <AlertDialogDescription>
                  将从共享服务永久删除这份实验的配置和所有回测区间的收益曲线、成交记录。
                </AlertDialogDescription>
              </AlertDialogHeader>
              {error && <RequestError title="删除实验失败" error={error} />}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  disabled={pending}
                  onClick={submit}
                >
                  {pending && <Spinner data-icon="inline-start" />}确认删除
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  );
}
