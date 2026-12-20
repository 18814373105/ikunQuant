use anyhow::{Context, Result};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, WebviewUrl,
    WebviewWindowBuilder,
};

const WIDTH: f64 = 380.;
const HEIGHT: f64 = 360.;

#[derive(Clone, Copy)]
struct Bounds {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
fn place(icon: Bounds, area: Bounds, w: i32, h: i32, gap: i32) -> PhysicalPosition<i32> {
    let x = icon.x + (icon.w - w) / 2;
    let below = icon.y + icon.h + gap;
    let y = if below + h <= area.y + area.h {
        below
    } else {
        icon.y - h - gap
    };
    PhysicalPosition::new(
        x.clamp(area.x, (area.x + area.w - w).max(area.x)),
        y.clamp(area.y, (area.y + area.h - h).max(area.y)),
    )
}

// Clicking the icon can blur the panel before the tray receives the button-up event.
fn cursor_over_tray(app: &AppHandle) -> bool {
    let Some(tray) = app.tray_by_id("research-desk") else {
        return false;
    };
    let (Ok(Some(rect)), Ok(cursor)) = (tray.rect(), app.cursor_position()) else {
        return false;
    };
    #[cfg(target_os = "macos")]
    let cursor = {
        let Ok(Some(primary)) = app.primary_monitor() else {
            return false;
        };
        let point = cursor.to_logical::<f64>(primary.scale_factor());
        let Ok(Some(screen)) = app.monitor_from_point(point.x, point.y) else {
            return false;
        };
        point.to_physical::<f64>(screen.scale_factor())
    };
    let pos = rect.position.to_physical::<f64>(1.);
    let size = rect.size.to_physical::<f64>(1.);
    cursor.x >= pos.x
        && cursor.x < pos.x + size.width
        && cursor.y >= pos.y
        && cursor.y < pos.y + size.height
}

fn dismiss(app: &AppHandle) {
    if let Some(panel) = app.get_webview_window("tray-panel") {
        let _ = panel.hide();
        let _ = panel.emit("panel-visibility", false);
    }
}
#[tauri::command]
pub fn show_workspace(
    app: AppHandle,
    show_signals: bool,
    signal_key: Option<String>,
) -> tauri::Result<()> {
    let main = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WindowNotFound)?;
    main.unminimize()?;
    main.show()?;
    main.set_focus()?;
    if show_signals {
        app.emit_to("main", "show-today-signals", signal_key)?;
    }
    dismiss(&app);
    Ok(())
}

fn toggle_panel(app: &AppHandle, rect: Rect, point: PhysicalPosition<f64>) -> Result<()> {
    let panel = app
        .get_webview_window("tray-panel")
        .context("托盘面板未就绪")?;
    if panel.is_visible()? {
        dismiss(app);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    let screen_point = app.cursor_position()?.to_logical::<f64>(
        app.primary_monitor()?
            .context("主显示器不可用")?
            .scale_factor(),
    );
    #[cfg(not(target_os = "macos"))]
    let screen_point = point;
    #[cfg(target_os = "macos")]
    let _ = point;
    let monitor = app
        .monitor_from_point(screen_point.x, screen_point.y)?
        .context("未找到托盘所在显示器")?;
    let scale = monitor.scale_factor();
    let pos = rect.position.to_physical::<i32>(scale);
    let size = rect.size.to_physical::<u32>(scale);
    let icon = Bounds {
        x: pos.x,
        y: pos.y,
        w: size.width as i32,
        h: size.height as i32,
    };
    let work = monitor.work_area();
    let area = Bounds {
        x: work.position.x,
        y: work.position.y,
        w: work.size.width as i32,
        h: work.size.height as i32,
    };
    let size = tauri::LogicalSize::new(WIDTH, HEIGHT).to_physical::<u32>(scale);
    let pos = place(
        icon,
        area,
        size.width as i32,
        size.height as i32,
        (4. * scale).round() as i32,
    );
    #[cfg(target_os = "macos")]
    let pos = pos.to_logical::<f64>(scale);
    panel.set_position(pos)?;
    panel.set_size(PhysicalSize::new(size.width, size.height))?;
    panel.show()?;
    panel.set_focus()?;
    panel.emit("panel-visibility", true)?;
    Ok(())
}

// The macOS menu bar tracks clicks without taking focus from the key window.
#[cfg(target_os = "macos")]
fn dismiss_on_menu_tracking(app: AppHandle) {
    use block2::RcBlock;
    use objc2_app_kit::NSMenuDidBeginTrackingNotification;
    use objc2_foundation::{NSNotificationCenter, NSOperationQueue};
    let close = RcBlock::new(move |_| {
        if let Some(panel) = app.get_webview_window("tray-panel") {
            if panel.is_visible().unwrap_or(false) && !cursor_over_tray(&app) {
                dismiss(&app);
            }
        }
    });
    // AppKit posts this on the main queue. The center owns the observer for the app's lifetime.
    unsafe {
        let _observer = NSNotificationCenter::defaultCenter()
            .addObserverForName_object_queue_usingBlock(
                Some(NSMenuDidBeginTrackingNotification),
                None,
                Some(&NSOperationQueue::mainQueue()),
                &close,
            );
    }
}

pub fn install(app: &tauri::App) -> Result<()> {
    let panel = WebviewWindowBuilder::new(app, "tray-panel", WebviewUrl::App("index.html".into()))
        .title("组合监控速览")
        .inner_size(WIDTH, HEIGHT)
        .visible(false)
        .focused(false)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .shadow(false)
        .transparent(true)
        .background_color(tauri::webview::Color(0, 0, 0, 0))
        .build()?;
    let handle = app.handle().clone();
    panel.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Focused(false)) && !cursor_over_tray(&handle) {
            dismiss(&handle);
        }
    });
    #[cfg(target_os = "macos")]
    dismiss_on_menu_tracking(app.handle().clone());
    let show = MenuItem::with_id(app, "show", "打开爱坤量化", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出爱坤量化", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let _tray = TrayIconBuilder::with_id("research-desk")
        .icon(tauri::include_image!("icons/64x64.png"))
        .tooltip("爱坤量化")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    rect,
                    position,
                    ..
                } => {
                    if let Err(e) = toggle_panel(app, rect, position) {
                        eprintln!("托盘面板：{e}");
                    }
                }
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    ..
                } => dismiss(app),
                _ => (),
            }
        })
        .on_menu_event(|app, e| match e.id.as_ref() {
            "show" => {
                if let Err(e) = show_workspace(app.clone(), false, None) {
                    eprintln!("打开工作台：{e}");
                }
            }
            "quit" => app.exit(0),
            _ => (),
        })
        .build(app)?;

    #[cfg(target_os = "macos")]
    _tray.with_inner_tray_icon(|tray| {
        if let Some(item) = tray.ns_status_item() {
            item.setAutosaveName(Some(&objc2_foundation::NSString::from_str("ResearchDesk")));
        }
    })?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn menu_bar_and_taskbar_placement() {
        let icon = Bounds {
            x: -22,
            y: 0,
            w: 20,
            h: 24,
        };
        let area = Bounds {
            x: -1440,
            y: 24,
            w: 1440,
            h: 876,
        };
        let panel = place(icon, area, WIDTH as i32, HEIGHT as i32, 4);
        assert_eq!(panel.x + WIDTH as i32, area.x + area.w);
        assert_eq!(panel.y - (icon.y + icon.h), 4);
        let area = Bounds {
            x: 0,
            y: 0,
            w: 1920,
            h: 1040,
        };
        let icon = Bounds {
            x: 1800,
            y: 1040,
            w: 32,
            h: 32,
        };
        let panel = place(icon, area, WIDTH as i32, HEIGHT as i32, 4);
        assert_eq!(panel.x + WIDTH as i32, area.x + area.w);
        assert_eq!(icon.y - (panel.y + HEIGHT as i32), 4);
    }
}
