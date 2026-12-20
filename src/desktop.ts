import "./theme.css";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

function applyTheme() {
  document.documentElement.classList.toggle(
    "dark",
    localStorage.getItem("theme") === "dark",
  );
}
applyTheme();
window.addEventListener("storage", (event) => {
  if (event.key === "theme") applyTheme();
});

if (isTauri() && getCurrentWebviewWindow().label === "tray-panel") {
  void import("./TrayPanel");
} else {
  void import("./main");
}
