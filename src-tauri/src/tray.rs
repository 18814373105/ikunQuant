use anyhow::{Context, Result};
use std::{
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const WIDTH: f64 = 346.;
const HEIGHT: f64 = 300.;
#[derive(Default)]
struct Hover(AtomicU64);

#[derive(Clone, Copy)]
struct Bounds {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
impl Bounds {
    fn contains(self, p: PhysicalPosition<f64>) -> bool {
        p.x >= f64::from(self.x)
            && p.y >= f64::from(self.y)
            && p.x < f64::from(self.x + self.w)
            && p.y < f64::from(self.y + self.h)
    }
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

fn dismiss(app: &AppHandle) {
    app.state::<Hover>().0.fetch_add(1, Ordering::SeqCst);
    if let Some(panel) = app.get_webview_window("tray-panel") {
        let _ = panel.hide();
        let _ = panel.emit("panel-visibility", false);
    }
}
#[tauri::command]
pub fn show_workspace(app: AppHandle) {
    dismiss(&app);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

fn cursor(panel: &WebviewWindow, scale: f64) -> tauri::Result<PhysicalPosition<f64>> {
    let p = panel.cursor_position()?;
    // On macOS the global cursor uses the primary display's scale; tray bounds use the tray display's.
    #[cfg(target_os = "macos")]
    if let Some(primary) = panel.primary_monitor()? {
        return Ok(p
            .to_logical::<f64>(primary.scale_factor())
            .to_physical(scale));
    }
    let _ = scale;
    Ok(p)
}

fn hover(app: AppHandle, rect: Rect, point: PhysicalPosition<f64>) -> Result<()> {
    let panel = app
        .get_webview_window("tray-panel")
        .context("托盘面板未就绪")?;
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
    let generation = app.state::<Hover>().0.fetch_add(1, Ordering::SeqCst) + 1;
    thread::spawn(move || {
        let current = || app.state::<Hover>().0.load(Ordering::SeqCst) == generation;
        thread::sleep(Duration::from_millis(180));
        if !current() {
            return;
        }
        // Re-entering the icon from the panel adopts the already-visible panel.
        if !panel.is_visible().unwrap_or(false)
            && !cursor(&panel, scale).is_ok_and(|p| icon.contains(p))
        {
            return;
        }
        let window = panel.clone();
        let _ = app.run_on_main_thread(move || {
            if window.state::<Hover>().0.load(Ordering::SeqCst) != generation {
                return;
            }
            #[cfg(target_os = "macos")]
            let pos = pos.to_logical::<f64>(scale);
            if window.set_position(pos).is_ok()
                && window
                    .set_size(PhysicalSize::new(size.width, size.height))
                    .is_ok()
                && window.show().is_ok()
            {
                let _ = window.emit("panel-visibility", true);
            }
        });
        let bounds = Bounds {
            x: pos.x,
            y: pos.y,
            w: size.width as i32,
            h: size.height as i32,
        };
        let mut last_inside = Instant::now();
        while current() {
            thread::sleep(Duration::from_millis(90));
            if cursor(&panel, scale).is_ok_and(|p| icon.contains(p) || bounds.contains(p)) {
                last_inside = Instant::now();
            } else if last_inside.elapsed() >= Duration::from_millis(320) {
                let window = panel.clone();
                let _ = app.run_on_main_thread(move || {
                    if window.state::<Hover>().0.load(Ordering::SeqCst) == generation {
                        dismiss(window.app_handle());
                    }
                });
                return;
            }
        }
    });
    Ok(())
}

pub fn install(app: &tauri::App) -> Result<()> {
    app.manage(Hover::default());
    WebviewWindowBuilder::new(app, "tray-panel", WebviewUrl::App("index.html".into()))
        .title("组合监控速览")
        .inner_size(WIDTH, HEIGHT)
        .visible(false)
        .focused(false)
        .focusable(false)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .shadow(true)
        .background_color(tauri::webview::Color(26, 30, 34, 255))
        .build()?;
    let show = MenuItem::with_id(app, "show", "打开研究台", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出研究台", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let builder = TrayIconBuilder::with_id("research-desk");
    #[cfg(target_os = "macos")]
    let builder = builder
        .icon(tauri::include_image!("icons/tray-mac.png"))
        .icon_as_template(true);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.icon(app.default_window_icon().context("缺少应用图标")?.clone());
    let _tray = builder
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            let app = tray.app_handle();
            match event {
                TrayIconEvent::Enter { rect, position, .. } => {
                    if let Err(e) = hover(app.clone(), rect, position) {
                        eprintln!("托盘面板：{e}");
                    }
                }
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } => show_workspace(app.clone()),
                TrayIconEvent::Click {
                    button: MouseButton::Right,
                    ..
                } => dismiss(app),
                _ => (),
            }
        })
        .on_menu_event(|app, e| match e.id.as_ref() {
            "show" => show_workspace(app.clone()),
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
        assert_eq!(
            place(icon, area, 346, 300, 4),
            PhysicalPosition::new(-346, 28)
        );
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
        assert_eq!(
            place(icon, area, 346, 300, 4),
            PhysicalPosition::new(1574, 736)
        );
    }
}
