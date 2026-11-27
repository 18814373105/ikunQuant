import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

if (isTauri() && getCurrentWebviewWindow().label === "tray-panel") {
  void import("./TrayPanel");
} else {
  void import("./main");
}
