import { invoke as native } from "@tauri-apps/api/core";

export function invoke<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  return native<T>("server_request", { method, args });
}
