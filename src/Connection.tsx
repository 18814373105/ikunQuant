import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Modal } from "./Modal";

export function Connection({ close }: { close: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void invoke<string | null>("server_address").then((saved) => {
      if (saved) setUrl((current) => current || saved);
    }).catch((e) => setError(String(e)));
  }, []);
  async function connect() {
    setBusy(true);
    try {
      await invoke("connect_server", { url, token });
      window.location.reload();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return <Modal title="连接研究台服务" close={close} busy={busy}>
    <form onSubmit={(e) => { e.preventDefault(); void connect(); }}>
      <div className="spread"><h2>连接研究台服务</h2><button type="button" onClick={close} disabled={busy}>关闭</button></div>
      <label>服务地址<input autoFocus required type="url" placeholder="http://192.168.1.10:17860" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      <label>访问令牌<input required type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <button disabled={busy}>{busy ? "正在连接…" : "验证并连接"}</button>
    </form>
  </Modal>;
}
