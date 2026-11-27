#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod client;
mod tray;
use tauri::Manager;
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
            tray::install(app)?;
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
            tray::show_workspace,
            signal_notice
        ])
        .run(tauri::generate_context!())
        .expect("桌面应用启动失败")
}
