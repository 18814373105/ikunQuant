#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod client;
use anyhow::Context;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager,
};
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
fn signal_notice(app: tauri::AppHandle, title: String, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(client::Client::new(dir.join("connection.json"))?);
            let show = MenuItem::with_id(app, "show", "打开研究台", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出研究台", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            TrayIconBuilder::new()
                .icon(app.default_window_icon().context("缺少应用图标")?.clone())
                .menu(&menu)
                .tooltip("策略组合研究台")
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|w, e| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            client::server_request,
            client::connect_server,
            client::server_address,
            signal_notice
        ])
        .run(tauri::generate_context!())
        .expect("桌面应用启动失败")
}
