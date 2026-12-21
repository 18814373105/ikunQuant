import { useState, type ReactElement } from "react";
import { Copy, FileInput } from "lucide-react";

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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldError,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { invoke } from "./api";
import { RequestError } from "./RequestError";
import { MemberFields, useListedCodes } from "./StrategyFields";
import {
  splitCodes,
  uniqueStocks,
  type Stock,
  type StockPool,
} from "./stockStudy";
import type { Portfolio } from "./types";

type PoolProps = { pool: StockPool; close: () => void };
type EditorProps = {
  pool: StockPool;
  pools: StockPool[];
  portfolios: Portfolio[];
  saved: (next: StockPool) => void;
};

export function PoolEditor({
  children,
  pool,
  saved,
  ...sources
}: EditorProps & { children: ReactElement }) {
  // Capture the revision at open, even if another client edits the pool.
  const [draft, edit] = useState<StockPool>();
  return (
    <Dialog
      open={!!draft}
      onOpenChange={(open) => edit(open ? pool : undefined)}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      {draft && (
        <PoolForm
          {...sources}
          pool={draft}
          saved={(next) => {
            edit(undefined);
            saved(next);
          }}
        />
      )}
    </Dialog>
  );
}

function PoolForm({ pool, pools, portfolios, saved }: EditorProps) {
  const direct = pool.id === 0 && pool.name === "全部标的";
  const [name, setName] = useState(pool.name);
  const [members, setMembers] = useState(pool.members);
  const [tab, setTab] = useState("select");
  const [text, setText] = useState("");
  const [source, setSource] = useState("");
  const [progress, setProgress] = useState(0);
  const [pending, setPending] = useState<"resolve" | "save" | null>(null);
  const [error, setError] = useState("");
  const [attempted, setAttempted] = useState(false);
  const busy = pending !== null;
  const available = uniqueStocks(
    [...pools, ...portfolios].flatMap((p) => p.members),
  );
  const listed = useListedCodes(available);
  const universe = available.filter((s) => listed.has(s.code));
  const sources = [
    ...portfolios.map((p) => ({
      id: "portfolio-" + p.id,
      group: "正式组合",
      item: p,
    })),
    ...pools
      .filter((p) => p.id !== pool.id)
      .map((p) => ({ id: "pool-" + p.id, group: "其他标的池", item: p })),
  ];
  const picked = sources.find((s) => s.id === source)?.item;
  const reserved =
    (!direct && name.trim() === "全部标的") ||
    pools.some((p) => p.name === name.trim() && p.id !== pool.id);
  const problem = reserved
    ? "标的池名称已被使用"
    : attempted && !name.trim()
      ? "请输入标的池名称"
      : "";
  const { codes, invalid, duplicates } = splitCodes(text);
  const included = new Set(members.map((m) => m.code));
  const incoming = codes.filter((code) => !included.has(code));
  const repeated = duplicates + codes.length - incoming.length;
  const toCopy = picked?.members.filter((m) => listed.has(m.code) && !included.has(m.code)) ?? [];
  function merge(stocks: Stock[]) {
    setMembers(uniqueStocks([...members, ...stocks]));
  }
  async function parse() {
    if (busy || invalid.length || !incoming.length) return;
    setPending("resolve");
    setProgress(0);
    setError("");
    const known = new Map([...universe, ...members].map((s) => [s.code, s]));
    const failures = new Map<string, string>();
    const queue = incoming.filter((code) => !known.has(code));
    setProgress(incoming.length - queue.length);
    async function worker() {
      for (let code = queue.shift(); code; code = queue.shift()) {
        try {
          const row = await invoke<Stock>("resolve", { code });
          known.set(code, row);
        } catch (e) {
          failures.set(code, String(e));
        }
        setProgress((n) => n + 1);
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, worker),
    );
    merge(incoming.flatMap((c) => known.get(c) ?? []));
    const failed = incoming.filter((code) => failures.has(code));
    setText(failed.join("\n"));
    setPending(null);
    if (failed.length) {
      setError(
        failed.map((code) => code + " · " + failures.get(code)).join("\n"),
      );
    } else {
      setTab("select");
    }
  }
  async function save() {
    setAttempted(true);
    if (busy || reserved || !name.trim() || text.trim()) return;
    setPending("save");
    setError("");
    try {
      const result = await invoke<StockPool>("save_stock_pool", {
        direct,
        pool: { ...pool, name: name.trim(), members: uniqueStocks(members) },
      });
      saved(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(null);
    }
  }
  return (
    <DialogContent
      className="max-h-[92dvh] overflow-y-auto sm:max-w-xl"
      showCloseButton={!busy}
      onEscapeKeyDown={(event) => {
        if (busy) event.preventDefault();
      }}
      onInteractOutside={(event) => event.preventDefault()}
    >
      <DialogHeader>
        <DialogTitle>{direct ? "添加标的" : pool.id ? "编辑标的池" : "新建标的池"}</DialogTitle>
        <DialogDescription>
          {direct ? "直接添加股票或 ETF，取消勾选可移除直接添加的标的。已有分组不受影响。" : "分组仅用于整理标的，每只标的独立回测。"}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup className="gap-4">
        {!direct && <Field data-invalid={!!problem} data-disabled={busy}>
          <FieldLabel htmlFor="pool-name">标的池名称</FieldLabel>
          <Input
            id="pool-name"
            value={name}
            maxLength={40}
            aria-invalid={!!problem}
            onChange={(e) => setName(e.target.value)}
            disabled={busy}
            placeholder="宽基与红利"
          />
          {problem && <FieldError>{problem}</FieldError>}
        </Field>}
        <Tabs value={tab} onValueChange={setTab} className="gap-4">
          <TabsList className="w-full" aria-label="添加标的方式">
            <TabsTrigger value="select" disabled={busy}>
              选择标的
            </TabsTrigger>
            <TabsTrigger value="codes" disabled={busy}>
              批量代码
            </TabsTrigger>
            {!direct && !!sources.length && (
              <TabsTrigger value="copy" disabled={busy}>
                从组合或池复制
              </TabsTrigger>
            )}
          </TabsList>
          <TabsContent value="select">
            <MemberFields
              label={direct ? "直接添加的标的" : undefined}
              members={members}
              universe={universe}
              change={setMembers}
              pending={pending}
              setResolving={(v) => setPending(v ? "resolve" : null)}
            />
          </TabsContent>
          <TabsContent value="codes">
            <FieldGroup className="gap-3">
              <Field data-disabled={busy} data-invalid={!!invalid.length}>
                <FieldLabel htmlFor="batch-codes">六位证券代码</FieldLabel>
                <Textarea
                  id="batch-codes"
                  className="min-h-28"
                  value={text}
                  placeholder={"510300，510500，159915\n000063  600036"}
                  disabled={busy}
                  aria-invalid={!!invalid.length}
                  onChange={(e) => {
                    setText(e.target.value);
                    setError("");
                  }}
                />
                {!!invalid.length && (
                  <FieldError className="wrap-anywhere">
                    无效代码 {invalid.join("、")}
                  </FieldError>
                )}
              </Field>
              {pending === "resolve" && (
                <Progress
                  aria-label="代码解析进度"
                  value={(progress / incoming.length) * 100}
                />
              )}
              <div className="flex items-center justify-end gap-2">
                {repeated > 0 && (
                  <Badge variant="secondary" className="mr-auto">
                    重复 {repeated} 个
                  </Badge>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy || !text}
                  onClick={() => {
                    setText("");
                    setError("");
                  }}
                >
                  {error && text.trim() ? "忽略失败项" : "清空输入"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !incoming.length || !!invalid.length}
                  onClick={parse}
                >
                  {pending === "resolve" ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <FileInput data-icon="inline-start" />
                  )}
                  {error && text.trim() ? "重试" : "解析并加入"}
                  {incoming.length ? " · " + incoming.length + " 只" : ""}
                </Button>
              </div>
            </FieldGroup>
          </TabsContent>
          <TabsContent value="copy">
            <Field data-disabled={busy || !sources.length}>
              <FieldLabel htmlFor="pool-source">复制来源</FieldLabel>
              <Select
                value={source}
                onValueChange={setSource}
                disabled={busy || !sources.length}
              >
                <SelectTrigger id="pool-source" className="w-full">
                  <SelectValue placeholder="选择组合或标的池" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {["正式组合", "其他标的池"].map((group) => {
                    const options = sources.filter((s) => s.group === group);
                    return (
                      !!options.length && (
                        <SelectGroup key={group}>
                          <SelectLabel>{group}</SelectLabel>
                          {options.map(({ item, id }) => (
                            <SelectItem
                              key={id}
                              value={id}
                              disabled={!item.members.length}
                            >
                              {item.name} · {item.members.length} 只
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      )
                    );
                  })}
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                className="self-end"
                disabled={!toCopy.length || busy}
                onClick={() => {
                  merge(toCopy);
                  setTab("select");
                }}
              >
                <Copy data-icon="inline-start" />
                {picked
                  ? toCopy.length
                    ? "添加 " + toCopy.length + " 只"
                    : "没有可新增的已上市标的"
                  : "添加到本池"}
              </Button>
            </Field>
          </TabsContent>
        </Tabs>
        {error && (!text.trim() || tab === "codes") && (
          <RequestError
            title={
              text.trim() ? codes.length + " 个代码解析失败" : "标的池保存失败"
            }
            error={error}
          />
        )}
      </FieldGroup>
      <DialogFooter className="items-center">
        {tab !== "select" && (
          <Badge variant="secondary" className="sm:mr-auto">
            已选 {members.length} 只
          </Badge>
        )}
        <DialogClose asChild>
          <Button variant="outline" disabled={busy}>
            取消
          </Button>
        </DialogClose>
        {tab !== "codes" && text.trim() ? (
          <Button disabled={busy} onClick={() => setTab("codes")}>
            处理剩余代码
          </Button>
        ) : (
          <Button disabled={busy || !!text.trim() || reserved} onClick={save}>
            {pending === "save" && <Spinner data-icon="inline-start" />}
            {direct ? "保存标的" : "保存标的池"}
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

export function DeletePool({
  pool,
  close,
  deleted,
}: PoolProps & { deleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    setError("");
    try {
      await invoke("delete_stock_pool", {
        id: pool.id,
        revision: pool.revision,
      });
      deleted();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            删除「{pool.name}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pool.members.length
              ? "将移除这个池及其中的 " + pool.members.length + " 只标的。"
              : "这个空标的池将被删除。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <RequestError title="未能删除标的池" error={error} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              void remove();
            }}
          >
            {busy && <Spinner data-icon="inline-start" />}确认删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
