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
    let mut context = tauri::generate_context!();
    if cfg!(windows) {
        let main = &mut context.config_mut().app.windows[0];
        main.decorations = false;
        main.title = "爱坤量化".into();
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            #[cfg(windows)]
            app.get_webview_window("main")
                .ok_or(tauri::Error::WindowNotFound)?
                .with_webview(|webview| {
                    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9;
                    use windows_core::Interface;

                    // The controller belongs to this WebView2 UI thread.
                    let result = unsafe {
                        webview
                            .controller()
                            .CoreWebView2()
                            .and_then(|view| view.Settings())
                            .and_then(|settings| settings.cast::<ICoreWebView2Settings9>())
                            .and_then(|settings| settings.SetIsNonClientRegionSupportEnabled(true))
                    };
                    if let Err(error) = result {
                        eprintln!("无法启用原生标题栏拖动，使用 Tauri 拖动区域 {error}");
                    }
                })?;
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
        .run(context)
        .expect("桌面应用启动失败")
}
