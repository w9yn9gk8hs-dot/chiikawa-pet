use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow,
};

/// 打开链接（系统默认浏览器）。只允许 http/https，避免任意命令。
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("只支持 http/https 链接".into());
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", &url]);
        c
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// 打开本地应用/文件夹/文件（快捷打开用，不走浏览器）。
/// 路径支持 ~/ 展开；macOS 用系统 open，.app、文件夹、文件都可。
#[tauri::command]
fn open_app(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径为空".into());
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        format!("{home}/{rest}")
    } else {
        trimmed.to_string()
    };
    // 依次尝试：填的路径本身、/Applications 与 ~/Applications 里的同名 .app、
    // 文件夹里唯一/同名的 .app（酒馆/VEIL 这类本地应用）
    let mut candidates: Vec<String> = vec![expanded.clone()];
    let base = std::path::Path::new(&expanded)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if !base.is_empty() {
        let app_name = if base.ends_with(".app") { base.clone() } else { format!("{base}.app") };
        candidates.push(format!("/Applications/{app_name}"));
        candidates.push(format!("{home}/Applications/{app_name}"));
        candidates.push(format!("{expanded}/{app_name}"));
    }
    if std::path::Path::new(&expanded).is_dir() {
        if let Ok(entries) = std::fs::read_dir(&expanded) {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.ends_with(".app") {
                    candidates.push(e.path().to_string_lossy().to_string());
                }
            }
        }
    }
    let target = candidates
        .into_iter()
        .find(|c| std::path::Path::new(c).exists())
        .ok_or_else(|| format!("找不到应用: {expanded}"))?;
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&target);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", &target]);
        c
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&target);
        c
    };
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    std::thread::sleep(std::time::Duration::from_millis(350));
    match child.try_wait() {
        Ok(Some(status)) if !status.success() => Err("打开失败，请检查应用路径".into()),
        _ => Ok(()),
    }
}

/// 全屏 app 上也能看见吉伊：macOS 需要同时满足
/// 1) collection behavior: canJoinAllSpaces | stationary | fullScreenAuxiliary
/// 2) window level 高于全屏窗口（screenSaver 级别，和 Electron
///    setAlwaysOnTop(true, "screen-saver") + visibleOnFullScreen 同一做法）
/// 只靠 Tauri 的 alwaysOnTop（floating 级别）会被全屏 app 盖住。
/// 通过 objc_msgSend 直接调 NSWindow，不新增依赖。
#[cfg(target_os = "macos")]
fn apply_fullscreen_presence(window: &WebviewWindow, on: bool) {
    use std::ffi::{c_char, c_void};
    #[link(name = "objc")]
    extern "C" {
        fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
    }
    type MsgSendUsize = unsafe extern "C" fn(*mut c_void, *mut c_void, usize) -> *mut c_void;
    type MsgSendIsize = unsafe extern "C" fn(*mut c_void, *mut c_void, isize) -> *mut c_void;
    let Ok(ns_window) = window.ns_window() else { return };
    if ns_window.is_null() {
        return;
    }
    unsafe {
        let send_usize: MsgSendUsize = std::mem::transmute(objc_msgSend as *const ());
        let send_isize: MsgSendIsize = std::mem::transmute(objc_msgSend as *const ());
        // NSWindowCollectionBehavior 位: canJoinAllSpaces=1<<0, managed=1<<2,
        // stationary=1<<4, ignoresCycle=1<<6, fullScreenAuxiliary=1<<8
        let behavior: usize = if on {
            (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8)
        } else {
            1 << 2
        };
        send_usize(
            ns_window,
            sel_registerName(b"setCollectionBehavior:\0".as_ptr() as *const c_char),
            behavior,
        );
        // NSWindowLevel: normal=0, screenSaver=1000
        send_isize(
            ns_window,
            sel_registerName(b"setLevel:\0".as_ptr() as *const c_char),
            if on { 1000 } else { 0 },
        );
        send_usize(
            ns_window,
            sel_registerName(b"setHidesOnDeactivate:\0".as_ptr() as *const c_char),
            0,
        );
        send_usize(
            ns_window,
            sel_registerName(b"setCanHide:\0".as_ptr() as *const c_char),
            if on { 0 } else { 1 },
        );
    }
}

#[cfg(not(target_os = "macos"))]
fn apply_fullscreen_presence(_window: &WebviewWindow, _on: bool) {}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, on: bool) -> Result<(), String> {
    window.set_always_on_top(on).map_err(|e| e.to_string())?;
    let _ = window.set_visible_on_all_workspaces(on);
    // 必须在 set_always_on_top 之后再抬原生 level，否则会被它降回 floating
    apply_fullscreen_presence(&window, on);
    Ok(())
}

/// 鼠标穿透：开启后点击会落到下面的窗口，靠菜单栏图标恢复。
#[tauri::command]
fn set_click_through(window: WebviewWindow, on: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(on)
        .map_err(|e| e.to_string())
}

fn move_to_bottom_right(window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let size = monitor.size();
        let win = window.outer_size().unwrap_or(tauri::PhysicalSize {
            width: 440,
            height: 860,
        });
        let x = size.width.saturating_sub(win.width + 12) as i32;
        let y = size.height.saturating_sub(win.height + 12) as i32;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

#[tauri::command]
fn reset_position(window: WebviewWindow) {
    move_to_bottom_right(&window);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

/// 全局按键监听线程：只把「按了一下键」这个事件发给前端驱动敲键盘动画，
/// 不记录、不上传按了什么键。macOS 需要在「系统设置 → 隐私与安全性 →
/// 辅助功能」里给本 app 开权限；没开权限时监听静默失败，
/// 前端仍可用窗口内按键和菜单点播演示动画。
fn spawn_key_listener(app: AppHandle) {
    std::thread::spawn(move || {
        let _ = rdev::listen(move |event| {
            if let rdev::EventType::KeyPress(_) = event.event_type {
                let _ = app.emit("global-key", ());
            }
        });
    });
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            open_url,
            open_app,
            set_always_on_top,
            set_click_through,
            reset_position,
            quit_app
        ])
        .setup(|app| {
            // 辅助型 app：不占 Dock、不抢焦点，配合全屏辅助窗口行为
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let window = app
                .get_webview_window("main")
                .expect("main window missing");
            move_to_bottom_right(&window);
            let _ = window.set_always_on_top(true);
            let _ = window.set_visible_on_all_workspaces(true);
            apply_fullscreen_presence(&window, true);

            // 菜单栏图标：显示/恢复穿透/归位/退出
            let show = MenuItem::with_id(app, "show", "叫吉伊出来", true, None::<&str>)?;
            let reset = MenuItem::with_id(app, "reset", "回到右下角", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出桌宠", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &reset, &quit])?;
            let icon = app
                .default_window_icon()
                .cloned()
                .expect("app icon missing");
            TrayIconBuilder::with_id("chiikawa-tray")
                .icon(icon)
                .menu(&menu)
                .tooltip("吉伊桌宠")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.set_ignore_cursor_events(false);
                            let _ = win.set_visible_on_all_workspaces(true);
                            apply_fullscreen_presence(&win, true);
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = app.emit("click-through-off", ());
                        }
                    }
                    "reset" => {
                        if let Some(win) = app.get_webview_window("main") {
                            move_to_bottom_right(&win);
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            spawn_key_listener(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running 吉伊桌宠");
}
