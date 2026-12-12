use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow,
};

static ALWAYS_ON_TOP: AtomicBool = AtomicBool::new(true);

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

/// 打开本地应用（快捷打开用，不走浏览器）。
/// 依次尝试：
/// 1) 填的路径本身（支持 ~/ 展开）
/// 2) 每个 app 名在 /Applications 与 ~/Applications 里的 .app
///    （酒馆 SillyTavern、记账/记账网页版、VEIL 都走这里）
/// 3) 文件夹里同名/任意 .app（旧行为保留）
/// 4) macOS `open -a <app名>` 按名打开，由 LaunchServices 找已注册应用，
///    app 不在上面两个目录也能开。
#[tauri::command]
fn open_app(path: String, apps: Option<Vec<String>>) -> Result<(), String> {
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

    // app 名列表：前端给的兜底名 + 从路径本身推导的名字（用户改了路径也认）
    let mut app_names: Vec<String> = apps.unwrap_or_default();
    let base = std::path::Path::new(&expanded)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let derived = base.strip_suffix(".app").unwrap_or(&base).to_string();
    if !derived.is_empty() && !app_names.iter().any(|n| n == &derived) {
        app_names.insert(0, derived);
    }
    app_names.retain(|n| !n.trim().is_empty() && !n.contains('/'));

    let mut candidates: Vec<String> = vec![expanded.clone()];
    for name in &app_names {
        candidates.push(format!("/Applications/{name}.app"));
        candidates.push(format!("{home}/Applications/{name}.app"));
    }
    if !base.is_empty() {
        let app_file = if base.ends_with(".app") { base.clone() } else { format!("{base}.app") };
        candidates.push(format!("{expanded}/{app_file}"));
    }
    if std::path::Path::new(&expanded).is_dir() {
        if let Ok(entries) = std::fs::read_dir(&expanded) {
            for e in entries.flatten() {
                if e.file_name().to_string_lossy().ends_with(".app") {
                    candidates.push(e.path().to_string_lossy().to_string());
                }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|c| seen.insert(c.clone()));

    // 先开找到的 .app/文件；open 失败就继续试下一个候选和按名打开
    for target in candidates.iter().filter(|c| std::path::Path::new(c).exists()) {
        if run_open(&[target.as_str()]) {
            return Ok(());
        }
    }
    // 按 app 名打开：open -a SillyTavern / open -a 记账 / open -a 记账网页版 …
    if cfg!(target_os = "macos") {
        for name in &app_names {
            if run_open(&["-a", name.as_str()]) {
                return Ok(());
            }
        }
    }
    Err(format!("找不到应用: {expanded}"))
}

/// 同步跑系统 open 并等结果，成功（退出码 0）才算打开。
fn run_open(args: &[&str]) -> bool {
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.args(args);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]).args(args);
        c
    };
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.args(args);
        c
    };
    matches!(cmd.status(), Ok(status) if status.success())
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
        // 不随关闭释放；全屏 Space 里也要能被拖动
        send_usize(
            ns_window,
            sel_registerName(b"setReleasedWhenClosed:\0".as_ptr() as *const c_char),
            0,
        );
        send_usize(
            ns_window,
            sel_registerName(b"setMovable:\0".as_ptr() as *const c_char),
            1,
        );
        if on {
            // 不激活 app、不切换 Space 地把窗口带到最前（全屏酒馆上也能看见）
            let send_void: MsgSendUsize =
                std::mem::transmute(objc_msgSend as *const ());
            send_void(
                ns_window,
                sel_registerName(b"orderFrontRegardless\0".as_ptr() as *const c_char),
                0,
            );
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn apply_fullscreen_presence(_window: &WebviewWindow, _on: bool) {}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, on: bool) -> Result<(), String> {
    ALWAYS_ON_TOP.store(on, Ordering::Relaxed);
    window.set_always_on_top(on).map_err(|e| e.to_string())?;
    let _ = window.set_visible_on_all_workspaces(on);
    // 必须在 set_always_on_top 之后再抬原生 level，否则会被它降回 floating
    apply_fullscreen_presence(&window, on);
    Ok(())
}

/// 动态窗口尺寸：面板没打开时窗口只包住吉伊（+气泡），透明区域不再挡住
/// 下面 app 的点击（如调节声音）；点开菜单才扩到面板大小。
/// 扩/缩都以窗口底部中心为锚点（吉伊在底部居中），位置不跳；
/// 展开后若超出当前显示器则夹回屏幕内，保证面板完整可见。
#[tauri::command]
fn set_panel_expanded(window: WebviewWindow, expanded: bool, scale: f64) -> Result<(), String> {
    let scale = scale.clamp(0.55, 1.5);
    // 折叠尺寸随桌宠大小缩放：宽度留气泡/蹦跳横移，高度留气泡在头顶
    let (w, h) = if expanded {
        (400.0, 720.0)
    } else {
        ((150.0 * scale + 100.0).max(264.0), (150.0 * scale + 124.0).max(264.0))
    };
    let sf = window.scale_factor().unwrap_or(1.0);
    let cur_pos = window.outer_position().map_err(|e| e.to_string())?;
    let cur_size = window.outer_size().map_err(|e| e.to_string())?;
    let new_w = (w * sf).round() as i32;
    let new_h = (h * sf).round() as i32;
    // 锚点：当前窗口底部中心
    let anchor_cx = cur_pos.x + cur_size.width as i32 / 2;
    let anchor_bottom = cur_pos.y + cur_size.height as i32;
    let mut x = anchor_cx - new_w / 2;
    let mut y = anchor_bottom - new_h;
    // 夹回当前显示器内（吉伊贴边时展开面板也不能跑出屏幕）
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let mp = m.position();
        let ms = m.size();
        let max_x = mp.x + ms.width as i32 - new_w;
        let max_y = mp.y + ms.height as i32 - new_h;
        x = if max_x >= mp.x { x.clamp(mp.x, max_x) } else { mp.x };
        y = if max_y >= mp.y { y.clamp(mp.y, max_y) } else { mp.y };
    }
    window
        .set_size(LogicalSize::new(w, h))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    // 尺寸变化后重申全屏辅助层级，避免被 macOS 重排降级
    if ALWAYS_ON_TOP.load(Ordering::Relaxed) {
        apply_fullscreen_presence(&window, true);
    }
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
            width: 264,
            height: 274,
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
            set_panel_expanded,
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
                            // 不 set_focus：抢焦点会把用户从全屏 Space 切回桌面
                            apply_fullscreen_presence(&win, true);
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

            // 周期重申全屏辅助行为：进入/退出全屏 Space 后 macOS 有时会
            // 重排窗口层级，重申 collection behavior + level + orderFront
            // 保证吉伊在全屏 app（如酒馆）上也一直显示。
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    if !ALWAYS_ON_TOP.load(Ordering::Relaxed) {
                        continue;
                    }
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.set_visible_on_all_workspaces(true);
                        apply_fullscreen_presence(&win, true);
                    }
                });
            }

            spawn_key_listener(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running 吉伊桌宠");
}
