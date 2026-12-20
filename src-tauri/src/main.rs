#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod client;
mod tray;
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
fn signal_notice(
    app: tauri::AppHandle,
    key: String,
    title: String,
    body: String,
) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .extra("signalKey", key)
        .show()
        .map_err(|error| error.to_string())
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(client::Client::new(dir.join("connection.json"))?);
            tray::install(app)?;
            let handle = app.handle().clone();
            app.notification().on_action(move |action| {
                if let Some(key) = action
                    .notification()
                    .and_then(|n| n.extra().get("signalKey"))
                    .and_then(serde_json::Value::as_str)
                {
                    if let Err(error) =
                        tray::show_workspace(handle.clone(), true, Some(key.to_owned()))
                    {
                        eprintln!("无法打开策略信号 {error}");
                    }
                }
            })?;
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
