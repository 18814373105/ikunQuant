import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { marketColors } from "./marketColors";
import "./market.css";

for (const [direction, value] of Object.entries(marketColors)) {
  document.documentElement.style.setProperty("--market-" + direction, value);
}

if (isTauri() && getCurrentWebviewWindow().label === "tray-panel") {
  void import("./TrayPanel");
} else {
  void import("./main");
}
