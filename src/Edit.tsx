import { useState } from "react";
import { Modal } from "./Modal";
import { invoke } from "./api";
import { filterNames, type Member, type Portfolio } from "./types";
export const blank = (): Portfolio => ({
  id: 0,
  revision: 0,
  name: "",
  members: [],
  capital: 200000,
  cap: 50000,
  filters: [true, true, true],
  giveback: 0,
  years: 1,
  started: null,
});
export function Edit({
  initial,
  strategyOnly,
  universe,
  close,
  done,
}: {
  initial: Portfolio;
  strategyOnly: boolean;
  universe: Member[];
  close: () => void;
  done: (p: Portfolio) => void;
}) {
  const [p, S] = useState<Portfolio>(structuredClone(initial)),
    [query, Q] = useState(""),
    [message, M] = useState(""),
    [busy, B] = useState(false);
  const patch = (updates: Partial<Portfolio>) =>
    S((old) => ({ ...old, ...updates }));
  const all = [
    ...new Map([...universe, ...p.members].map((m) => [m.code, m])).values(),
  ]
    .filter((m) => (m.code + m.name).includes(query.trim()))
    .sort((a, b) => a.code.localeCompare(b.code));
  const selected = new Set(p.members.map((m) => m.code));
  async function resolve() {
    B(true);
    M("");
    try {
      const m = await invoke<Member>("resolve", { code: query.trim() });
      if (!selected.has(m.code)) patch({ members: [...p.members, m] });
    } catch (e) {
      M(String(e));
    } finally {
      B(false);
    }
  }
  async function save() {
    B(true);
    M("");
    try {
      const saved = await invoke<Portfolio>("save_portfolio", {
        portfolio: p,
        track: !!p.started,
      });
      done(saved);
    } catch (e) {
      M(String(e));
    } finally {
      B(false);
    }
  }
  return (
    <Modal
      title={strategyOnly ? "策略设置" : "组合编辑"}
      close={close}
      busy={busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="spread">
          <h2>
            {strategyOnly
              ? "策略设置 · " + p.name
              : p.id
                ? "编辑组合"
                : "新建组合"}
          </h2>
          <button type="button" onClick={close} disabled={busy}>
            关闭
          </button>
        </div>
        {!strategyOnly && (
          <label>
            组合名称
            <input
              autoFocus
              required
              maxLength={40}
              value={p.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
        )}
        {strategyOnly && (
          <>
            <div className="cols">
              <label>
                组合资金 / 元
                <input
                  type="number"
                  min="1"
                  step=".01"
                  required
                  value={p.capital || ""}
                  onChange={(e) => patch({ capital: +e.target.value })}
                />
              </label>
              <label>
                单只目标上限 / 元
                <input
                  type="number"
                  min="1"
                  step=".01"
                  required
                  value={p.cap || ""}
                  onChange={(e) => patch({ cap: +e.target.value })}
                />
              </label>
            </div>
            <div className="actions">
              {filterNames.map((name, i) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={p.filters[i]}
                    onChange={() =>
                      patch({
                        filters: p.filters.map((f, j) => (j === i ? !f : f)),
                      })
                    }
                  />
                  {name}
                </label>
              ))}
              <label>
                回吐保护{" "}
                <select
                  value={p.giveback}
                  onChange={(e) => patch({ giveback: +e.target.value })}
                >
                  {[0, 2, 3, 5].map((n) => (
                    <option key={n} value={n}>
                      {n ? n + "%" : "关闭"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}
        {!strategyOnly && (
          <>
            <label>
              成分标的 · 已选 {p.members.length} 只
              <input
                type="search"
                value={query}
                onChange={(e) => Q(e.target.value)}
                placeholder="按名称或六位代码搜索"
              />
            </label>
            <div className="choices">
              {all.map((m) => (
                <label key={m.code}>
                  <input
                    type="checkbox"
                    checked={selected.has(m.code)}
                    onChange={() =>
                      patch({
                        members: selected.has(m.code)
                          ? p.members.filter((x) => x.code !== m.code)
                          : [...p.members, m],
                      })
                    }
                  />
                  {m.name} <small>{m.code}</small>
                </label>
              ))}
              {!all.length && (
                <p>
                  没有匹配的本地标的。
                  {/^\d{6}$/.test(query.trim()) && (
                    <button type="button" disabled={busy} onClick={resolve}>
                      联网解析并添加
                    </button>
                  )}
                </p>
              )}
            </div>
          </>
        )}
        {message && (
          <p role="alert" className="note">
            {message}
          </p>
        )}
        <div className="actions end">
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button className="primary" disabled={busy}>
            {busy ? "处理中…" : "保存组合"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
