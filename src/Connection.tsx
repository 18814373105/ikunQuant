import { RequestError } from "./RequestError";
import { Spinner } from "@/components/ui/spinner";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldGroup,
} from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { DialogFooter } from "@/components/ui/dialog";
import { Eye, EyeOff, KeyRound, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./Modal";

function isServerRoot(address: string) {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password
  );
}

export function Connection({ close }: { close: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [visible, setVisible] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void invoke<string | null>("server_address")
      .then((saved) => {
        if (saved) setUrl((current) => current || saved);
      })
      .catch((e) => setError(String(e)));
  }, []);
  const addressInvalid = !isServerRoot(url);
  const tokenInvalid = !token.trim();
  async function connect() {
    setSubmitted(true);
    setError("");
    if (addressInvalid || tokenInvalid || busy) return;
    setBusy(true);
    try {
      await invoke("connect_server", { url, token });
      window.location.reload();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      title="连接共享服务"
      description="连接成功后将重新加载工作区。"
      close={close}
      busy={busy}
    >
      <form
        className="flex flex-col gap-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void connect();
          if (addressInvalid || tokenInvalid)
            e.currentTarget
              .querySelector<HTMLInputElement>(
                addressInvalid ? "#server-url" : "#server-token",
              )
              ?.focus();
        }}
      >
        <FieldGroup>
          <Field
            data-invalid={submitted && addressInvalid}
            data-disabled={busy}
          >
            <FieldLabel htmlFor="server-url">服务地址</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="server-url"
                required
                type="url"
                aria-invalid={submitted && addressInvalid}
                aria-describedby={
                  submitted && addressInvalid ? "server-url-error" : undefined
                }
                placeholder="http://192.168.1.10:17860"
                disabled={busy}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
              <InputGroupAddon>
                <Server />
              </InputGroupAddon>
            </InputGroup>
            {submitted && addressInvalid && (
              <FieldError id="server-url-error">
                请输入 http:// 或 https:// 开头的地址，不含路径、参数或账号。
              </FieldError>
            )}
          </Field>
          <Field data-invalid={submitted && tokenInvalid} data-disabled={busy}>
            <FieldLabel htmlFor="server-token">访问令牌</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="server-token"
                required
                type={visible ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={submitted && tokenInvalid}
                aria-describedby={
                  submitted && tokenInvalid ? "server-token-error" : undefined
                }
                disabled={busy}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <InputGroupAddon>
                <KeyRound />
              </InputGroupAddon>
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  type="button"
                  size="icon-xs"
                  disabled={busy}
                  aria-label={visible ? "隐藏令牌" : "显示令牌"}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff /> : <Eye />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            {submitted && tokenInvalid && (
              <FieldError id="server-token-error">请输入访问令牌</FieldError>
            )}
          </Field>
          {error && <RequestError title="无法连接共享服务" error={error} />}
        </FieldGroup>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={close}
            disabled={busy}
          >
            取消
          </Button>
          <Button disabled={busy}>
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? "正在连接…" : "连接"}
          </Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
