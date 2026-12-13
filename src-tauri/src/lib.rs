use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, WebviewWindow,
};

static ALWAYS_ON_TOP: AtomicBool = AtomicBool::new(true);
/// 正在打字（日记/聊天/设置输入框聚焦）：窗口 level 临时降到 floating，
/// 否则 screenSaver(1000) 会把 macOS 输入法候选框压到面板后面看不清。
static INPUT_ACTIVE: AtomicBool = AtomicBool::new(false);
/// 透明 backing 只需设置一次：周期重申每 2 秒都重设背景/遍历 WKWebView
/// 会触发整窗重绘，吉伊看起来闪一下。
static BACKING_DONE: AtomicBool = AtomicBool::new(false);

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
///    （用户在设置里填的快捷应用都走这里）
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
    // 按 app 名打开：open -a <app名> …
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
///    且窗口在 Accessory 策略下创建（setup 先设策略再建窗 + LSUIElement）
/// 2) window level 高于全屏窗口（screenSaver 级别，和 Electron
///    setAlwaysOnTop(true, "screen-saver") + visibleOnFullScreen 同一做法）
/// 只靠 Tauri 的 alwaysOnTop（floating 级别）会被全屏 app 盖住。
/// 通过 objc_msgSend 直接调 NSWindow，不新增依赖。
/// ⚠️ NSWindow 的所有方法都必须在主线程调用，AppKit 不是线程安全的。
/// 周期重申线程、命令、菜单事件都会走到这里，所以统一派发到主线程再
/// 碰 objc；之前周期线程直接在后台线程 objc_msgSend 操作 NSWindow，
/// 是启动后几秒就崩（点 Reopen 立刻消失）的主要嫌疑。
#[cfg(target_os = "macos")]
fn apply_fullscreen_presence(window: &WebviewWindow, on: bool) {
    let app = window.app_handle().clone();
    let app_in_closure = app.clone();
    let _ = app.run_on_main_thread(move || {
        // 在主线程里重新取窗口，避免跨线程持有裸 NSWindow 指针；
        // 窗口已销毁时直接跳过，不碰野指针。
        if let Some(win) = app_in_closure.get_webview_window("main") {
            apply_fullscreen_presence_main(&win, on);
        }
    });
}

#[cfg(target_os = "macos")]
fn apply_fullscreen_presence_main(window: &WebviewWindow, on: bool) {
    use std::ffi::{c_char, c_void};
    #[link(name = "objc")]
    extern "C" {
        fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn object_getClass(obj: *mut c_void) -> *mut c_void;
        fn class_getName(cls: *mut c_void) -> *const c_char;
    }
    // 参数类型必须和 ObjC 签名严格一致：NSUInteger=usize、NSInteger=isize、
    // BOOL 是 1 字节的 signed char（arm64 上用 bool 传），无参方法不带参数。
    type MsgSendUsize = unsafe extern "C" fn(*mut c_void, *mut c_void, usize) -> *mut c_void;
    type MsgSendIsize = unsafe extern "C" fn(*mut c_void, *mut c_void, isize) -> *mut c_void;
    type MsgSendBool = unsafe extern "C" fn(*mut c_void, *mut c_void, bool) -> *mut c_void;
    type MsgSendVoid = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
    type MsgSendId = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> *mut c_void;
    type MsgSendIdId =
        unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void, *mut c_void) -> *mut c_void;
    type MsgSendBoolRet =
        unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> bool;
    type MsgSendUsizeRet = unsafe extern "C" fn(*mut c_void, *mut c_void) -> usize;
    type MsgSendIndex = unsafe extern "C" fn(*mut c_void, *mut c_void, usize) -> *mut c_void;
    type MsgSendBoolId = unsafe extern "C" fn(*mut c_void, *mut c_void, bool) -> *mut c_void;
    type MsgSendStr = unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_char) -> *mut c_void;
    let Ok(ns_window) = window.ns_window() else { return };
    if ns_window.is_null() {
        return;
    }
    unsafe {
        let send_usize: MsgSendUsize = std::mem::transmute(objc_msgSend as *const ());
        let send_isize: MsgSendIsize = std::mem::transmute(objc_msgSend as *const ());
        let send_bool: MsgSendBool = std::mem::transmute(objc_msgSend as *const ());
        let send_void: MsgSendVoid = std::mem::transmute(objc_msgSend as *const ());
        let send_id: MsgSendId = std::mem::transmute(objc_msgSend as *const ());
        let send_id_id: MsgSendIdId = std::mem::transmute(objc_msgSend as *const ());
        let send_bool_ret: MsgSendBoolRet = std::mem::transmute(objc_msgSend as *const ());
        let send_usize_ret: MsgSendUsizeRet = std::mem::transmute(objc_msgSend as *const ());
        let send_index: MsgSendIndex = std::mem::transmute(objc_msgSend as *const ());
        let send_bool_id: MsgSendBoolId = std::mem::transmute(objc_msgSend as *const ());
        let send_str: MsgSendStr = std::mem::transmute(objc_msgSend as *const ());
        let sel = |name: &[u8]| sel_registerName(name.as_ptr() as *const c_char);
        // NSWindowCollectionBehavior 位: canJoinAllSpaces=1<<0, managed=1<<2,
        // stationary=1<<4, fullScreenAuxiliary=1<<8。
        // 全屏可见的实测组合是 canJoinAllSpaces|stationary|fullScreenAuxiliary
        // （在已有 behavior 上 OR，不覆盖 Tauri 自己的位）。但光有这组位还不够：
        // 窗口必须在 app 是 Accessory 策略时创建（见 setup 里先设策略再建窗
        // + Info.plist 的 LSUIElement），否则 macOS 不认这组位，全屏就消失。
        let behavior: usize = if on {
            let existing = send_usize_ret(ns_window, sel(b"collectionBehavior\0"));
            existing | (1 << 0) | (1 << 4) | (1 << 8)
        } else {
            1 << 2
        };
        send_usize(ns_window, sel(b"setCollectionBehavior:\0"), behavior);
        // NSWindowLevel: normal=0, floating=3, screenSaver=1000（高于全屏窗口）。
        // 打字时降到 floating：仍在普通 app 之上，但低于输入法候选框，
        // 候选框/拼音输入条不会再被面板盖住；失焦后周期重申会抬回 1000。
        let level = if !on {
            0
        } else if INPUT_ACTIVE.load(Ordering::Relaxed) {
            3
        } else {
            1000
        };
        send_isize(ns_window, sel(b"setLevel:\0"), level);
        send_bool(ns_window, sel(b"setHidesOnDeactivate:\0"), false);
        send_bool(ns_window, sel(b"setCanHide:\0"), !on);
        // 透明 backing 只做一次（见 BACKING_DONE），周期重申只重申
        // behavior/level/orderFront，不再触发整窗重绘闪烁。
        if !BACKING_DONE.swap(true, Ordering::Relaxed) {
        // 关掉窗口尺寸动画：扩/缩窗瞬间完成，不拉伸内容出重影。
        send_isize(ns_window, sel(b"setAnimationBehavior:\0"), 2);
        // 透明 backing：扩窗瞬间新露出的区域不先画一层白底。
        // NSWindow 不透明/白背景 + WKWebView 默认 drawsBackground，
        // 是点开面板整窗闪白的原生侧原因，全部设成透明。
        send_bool(ns_window, sel(b"setOpaque:\0"), false);
        send_bool(ns_window, sel(b"setHasShadow:\0"), false);
        let ns_color = objc_getClass(b"NSColor\0".as_ptr() as *const c_char);
        let clear_color = if ns_color.is_null() {
            std::ptr::null_mut()
        } else {
            send_void(ns_color, sel(b"clearColor\0"))
        };
        if !clear_color.is_null() {
            send_id(ns_window, sel(b"setBackgroundColor:\0"), clear_color);
        }
        // 遍历 contentView 子树找到 WKWebView，关掉它的背景绘制
        // （wry 透明窗口同款 KVC drawsBackground=NO，只对 WKWebView 做，
        // 对普通 NSView 用未知 key 会抛异常）。
        let content = send_void(ns_window, sel(b"contentView\0"));
        let mut stack: Vec<*mut c_void> = vec![content];
        let mut visited = 0usize;
        while let Some(view) = stack.pop() {
            if view.is_null() || visited >= 128 {
                continue;
            }
            visited += 1;
            let cls_name = class_getName(object_getClass(view));
            let is_webview = !cls_name.is_null()
                && std::ffi::CStr::from_ptr(cls_name)
                    .to_string_lossy()
                    .contains("WKWebView");
            if is_webview {
                let ns_number = objc_getClass(b"NSNumber\0".as_ptr() as *const c_char);
                let ns_string = objc_getClass(b"NSString\0".as_ptr() as *const c_char);
                if !ns_number.is_null() && !ns_string.is_null() {
                    let no = send_bool_id(ns_number, sel(b"numberWithBool:\0"), false);
                    let key = send_str(
                        ns_string,
                        sel(b"stringWithUTF8String:\0"),
                        b"drawsBackground\0".as_ptr() as *const c_char,
                    );
                    if !no.is_null() && !key.is_null() {
                        send_id_id(view, sel(b"setValue:forKey:\0"), no, key);
                    }
                }
                if !clear_color.is_null()
                    && send_bool_ret(view, sel(b"respondsToSelector:\0"), sel(b"setUnderPageBackgroundColor:\0"))
                {
                    send_id(view, sel(b"setUnderPageBackgroundColor:\0"), clear_color);
                }
            }
            let subviews = send_void(view, sel(b"subviews\0"));
            if !subviews.is_null() {
                let count = send_usize_ret(subviews, sel(b"count\0")).min(64);
                for i in 0..count {
                    stack.push(send_index(subviews, sel(b"objectAtIndex:\0"), i));
                }
            }
        }
        }
        if on {
            // 不激活 app、不切换 Space 地把窗口带到最前（全屏 app 上也能看见）
            send_void(ns_window, sel(b"orderFrontRegardless\0"));
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn apply_fullscreen_presence(_window: &WebviewWindow, _on: bool) {}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, on: bool) -> Result<(), String> {
    ALWAYS_ON_TOP.store(on, Ordering::Relaxed);
    window.set_always_on_top(on).map_err(|e| e.to_string())?;
    // 不再调 set_visible_on_all_workspaces：它会异步改 collectionBehavior，
    // 可能在 apply 之后覆盖掉 fullScreenAuxiliary；behavior 统一由 apply 管。
    // 必须在 set_always_on_top 之后再抬原生 level，否则会被它降回 floating
    apply_fullscreen_presence(&window, on);
    Ok(())
}

/// 输入框聚焦状态：打字时降窗口 level 让输入法候选框露出来，失焦抬回。
#[tauri::command]
fn set_input_active(window: WebviewWindow, active: bool) {
    INPUT_ACTIVE.store(active, Ordering::Relaxed);
    if ALWAYS_ON_TOP.load(Ordering::Relaxed) {
        apply_fullscreen_presence(&window, true);
    }
}

/// 一次性改窗口位置+尺寸（Cocoa 坐标：左下原点、单位 pt），主线程执行。
/// display:NO 表示先不强制重绘，等 webview 按新尺寸画好再一起呈现，
/// 避免扩/缩窗中间帧把吉伊拉伸/移位出重影。
#[cfg(target_os = "macos")]
fn set_frame_atomic(window: &WebviewWindow, x: f64, y: f64, w: f64, h: f64) {
    let app = window.app_handle().clone();
    let _ = app.clone().run_on_main_thread(move || {
        use std::ffi::{c_char, c_void};
        #[repr(C)]
        #[derive(Clone, Copy)]
        struct NSRect {
            x: f64,
            y: f64,
            w: f64,
            h: f64,
        }
        #[link(name = "objc")]
        extern "C" {
            fn objc_msgSend(receiver: *mut c_void, sel: *mut c_void, ...) -> *mut c_void;
            fn sel_registerName(name: *const c_char) -> *mut c_void;
        }
        type MsgSendFrame = unsafe extern "C" fn(*mut c_void, *mut c_void, NSRect, bool) -> *mut c_void;
        if let Some(win) = app.get_webview_window("main") {
            if let Ok(ns_window) = win.ns_window() {
                if !ns_window.is_null() {
                    let send_frame: MsgSendFrame =
                        unsafe { std::mem::transmute(objc_msgSend as *const ()) };
                    let sel = unsafe {
                        sel_registerName(b"setFrame:display:\0".as_ptr() as *const c_char)
                    };
                    unsafe {
                        send_frame(ns_window, sel, NSRect { x, y, w, h }, false);
                    }
                }
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn set_frame_atomic(_window: &WebviewWindow, _x: f64, _y: f64, _w: f64, _h: f64) {}

/// 动态窗口尺寸：面板没打开时窗口只包住吉伊（+气泡），透明区域不再挡住
/// 下面 app 的点击（如调节声音）；点开菜单才扩到面板大小。
/// 扩/缩都以窗口底部中心为锚点（吉伊在底部居中），位置不跳；
/// 展开后若超出当前显示器则夹回屏幕内，保证面板完整可见。
#[tauri::command]
fn set_panel_expanded(window: WebviewWindow, expanded: bool, scale: f64) -> Result<(), String> {
    // 前端存档异常时 scale 可能是 NaN/无穷，先消毒再 clamp，
    // 避免把 NaN 尺寸喂给原生窗口。
    let scale = if scale.is_finite() { scale } else { 1.0 }.clamp(0.55, 1.5);
    // 折叠尺寸随桌宠大小缩放：宽度留气泡/蹦跳横移，高度留气泡在头顶
    let (w, h) = if expanded {
        (400.0, 720.0)
    } else {
        ((150.0 * scale + 100.0).max(264.0), (150.0 * scale + 124.0).max(264.0))
    };
    let sf = window.scale_factor().unwrap_or(1.0);
    let sf = if sf.is_finite() && sf > 0.0 { sf } else { 1.0 };
    let cur_pos = window.outer_position().map_err(|e| e.to_string())?;
    let cur_size = window.outer_size().map_err(|e| e.to_string())?;
    let new_w = ((w * sf).round() as i32).max(1);
    let new_h = ((h * sf).round() as i32).max(1);
    // 锚点：当前窗口底部中心（饱和运算，极端坐标也不溢出 panic）
    let anchor_cx = cur_pos.x.saturating_add(cur_size.width as i32 / 2);
    let anchor_bottom = cur_pos.y.saturating_add(cur_size.height as i32);
    let mut x = anchor_cx.saturating_sub(new_w / 2);
    let mut y = anchor_bottom.saturating_sub(new_h);
    // 夹回当前显示器内（吉伊贴边时展开面板也不能跑出屏幕）
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(m) = monitor {
        let mp = m.position();
        let ms = m.size();
        let max_x = mp.x.saturating_add(ms.width as i32).saturating_sub(new_w);
        let max_y = mp.y.saturating_add(ms.height as i32).saturating_sub(new_h);
        x = if max_x >= mp.x { x.clamp(mp.x, max_x) } else { mp.x };
        y = if max_y >= mp.y { y.clamp(mp.y, max_y) } else { mp.y };
    }
    // 原子改 frame：set_size + set_position 分两步时，中间有一帧窗口
    // 已经变大但位置还没挪，吉伊会跳一下叠出重影——这就是面板开合时
    // 吉伊闪一下的原因。改成一次 setFrame:display: 同时改位置和尺寸。
    let primary_h = window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.size().height as f64);
    match primary_h {
        Some(ph) => set_frame_atomic(&window, x as f64 / sf, (ph - y as f64 - new_h as f64) / sf, w, h),
        None => {
            window
                .set_size(LogicalSize::new(w, h))
                .map_err(|e| e.to_string())?;
            window
                .set_position(PhysicalPosition::new(x, y))
                .map_err(|e| e.to_string())?;
        }
    }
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
        // 没开辅助功能权限时 rdev 在 macOS 上可能直接 panic/abort，
        // 兜住 panic 让它只损失全局按键同步，绝不拖垮整个桌宠。
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
            let _ = rdev::listen(move |event| {
                if let rdev::EventType::KeyPress(_) = event.event_type {
                    let _ = app.emit("global-key", ());
                }
            });
        }));
    });
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            open_url,
            open_app,
            set_always_on_top,
            set_input_active,
            set_panel_expanded,
            set_click_through,
            reset_position,
            quit_app
        ])
        .setup(|app| {
            // 辅助型 app：不占 Dock、不抢焦点。顺序是关键：必须先设
            // Accessory 策略、再创建窗口，macOS 才认 canJoinAllSpaces /
            // fullScreenAuxiliary，全屏 app 上才看得见吉伊。窗口写在
            // tauri.conf.json 里会在 setup 之前就创建好，策略就晚了——
            // 这正是之前全屏一直不显示的原因。所以窗口改在这里手动建，
            // 配置与原 tauri.conf.json 的 windows 一致；Info.plist 里
            // LSUIElement=true 再兜底一层。
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            // 启动路径绝不 expect/panic：建窗失败只打日志降级，
            // 避免陷入「点 Reopen 立刻消失」的崩溃循环。
            let built = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("吉伊桌宠")
            .inner_size(264.0, 274.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .visible(true)
            .visible_on_all_workspaces(true)
            .focused(false)
            .accept_first_mouse(true)
            .build();
            if let Err(e) = &built {
                eprintln!("吉伊桌宠建窗失败: {e}");
            }
            if let Some(window) = app.get_webview_window("main") {
                move_to_bottom_right(&window);
                let _ = window.set_always_on_top(true);
                let _ = window.show();
                apply_fullscreen_presence(&window, true);
            }

            // 菜单栏图标：显示/恢复穿透/归位/退出（建不出来也不影响桌宠本体）
            let tray_result = (|| -> Result<(), Box<dyn std::error::Error>> {
                let show = MenuItem::with_id(app, "show", "叫吉伊出来", true, None::<&str>)?;
                let reset = MenuItem::with_id(app, "reset", "回到右下角", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "退出桌宠", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show, &reset, &quit])?;
                let mut builder = TrayIconBuilder::with_id("chiikawa-tray")
                    .menu(&menu)
                    .tooltip("吉伊桌宠");
                if let Some(icon) = app.default_window_icon().cloned() {
                    builder = builder.icon(icon);
                }
                builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.set_ignore_cursor_events(false);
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
                Ok(())
            })();
            let _ = tray_result;

            // 周期重申全屏辅助行为：进入/退出全屏 Space 后 macOS 有时会
            // 重排窗口层级，重申 collection behavior + level + orderFront
            // 保证吉伊在全屏 app 上也一直显示。
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    if !ALWAYS_ON_TOP.load(Ordering::Relaxed) {
                        continue;
                    }
                    if let Some(win) = handle.get_webview_window("main") {
                        // 只派发到主线程重申（apply 内部 run_on_main_thread），
                        // 后台线程绝不直接碰 NSWindow / 窗口原生方法。
                        apply_fullscreen_presence(&win, true);
                    }
                });
            }

            spawn_key_listener(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| eprintln!("吉伊桌宠运行出错: {e}"));
}
