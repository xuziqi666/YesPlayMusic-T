#[cfg(desktop)]
mod discord;
mod download;
mod ipc;
mod local_music;
mod lx_source;
mod native_audio;
mod ncbl;
mod net_guard;
#[cfg(desktop)]
mod osd;
#[cfg(windows)]
mod power;
mod qq_music;
mod server;
mod settings;
#[cfg(desktop)]
mod shortcuts;
#[cfg(desktop)]
mod smtc;
#[cfg(desktop)]
mod taskbar;
#[cfg(desktop)]
mod tray;
mod unm;
mod update;

const APP_NAME: &str = env!("CARGO_PKG_NAME");

#[cfg(desktop)]
use serde_json::Value;
#[cfg(desktop)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::atomic::AtomicU64;
#[cfg(desktop)]
use tauri::{Emitter, Manager};
#[cfg(not(desktop))]
use tauri::Manager;

/// 全部 WebView 共用的浏览器启动参数（仅桌面端）。
#[cfg(desktop)]
pub struct BrowserArgs(pub Option<String>);

#[cfg(desktop)]
const BASE_WEBVIEW_ARGS: &str = "\
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,Translate,OptimizationHints,MediaRouter,AutofillServerCommunication,BackForwardCache,LiveCaption,msEdgeAccountConsistency \
--disable-background-networking \
--disable-component-update \
--disable-domain-reliability \
--disable-sync \
--disable-extensions \
--disable-spell-checking \
--disk-cache-size=33554432 \
--media-cache-size=16777216 \
--js-flags=\"--max-old-space-size=256\"";

#[cfg(desktop)]
static LAST_MAXIMIZED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static FIRST_FRAME_PENDING: AtomicBool = AtomicBool::new(true);
#[cfg(windows)]
static STARTUP_CLOAKED: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static START_HIDDEN: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static HIDDEN_TO_TRAY: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static WEBVIEW_SUSPENDED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static WEBVIEW_SUSPEND_PENDING: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static WEBVIEW_CONTROLLER_HIDDEN: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static MAIN_WEBVIEW_MEMORY_LOW: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static SUSPEND_GENERATION: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "windows")]
static LOW_MEM_GENERATION: AtomicU64 = AtomicU64::new(0);
/// 遮挡、最小化或隐藏到托盘后，避开 DWM 动画和短时切屏再降低内存目标。
#[cfg(target_os = "windows")]
const LOW_MEM_DELAY_SECS: u64 = 8;
#[cfg(target_os = "windows")]
type WakeAction = Box<dyn FnOnce(&tauri::AppHandle) + Send>;
#[cfg(target_os = "windows")]
static PENDING_WAKE_ACTIONS: std::sync::Mutex<Vec<WakeAction>> = std::sync::Mutex::new(Vec::new());

#[cfg(desktop)]
fn emit_maximized(win: &tauri::WebviewWindow, maximized: bool) {
    if LAST_MAXIMIZED.swap(maximized, Ordering::Relaxed) != maximized {
        let _ = win.emit("isMaximized", serde_json::json!([maximized]));
    }
}

#[cfg(desktop)]
fn build_browser_args(proxy: &str) -> String {
    if proxy.is_empty() {
        BASE_WEBVIEW_ARGS.to_string()
    } else {
        format!("{BASE_WEBVIEW_ARGS} --proxy-server={proxy}")
    }
}

/// 允许本地同源页面静默使用系统桌面通知（供「切歌通知」调用 Windows 原生通知中心）
#[cfg(target_os = "windows")]
fn enable_local_notifications(win: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::PermissionRequestedEventHandler;

    let _ = win.with_webview(|wv| unsafe {
        if let Ok(core) = wv.controller().CoreWebView2() {
            let mut token: i64 = 0;
            let handler = PermissionRequestedEventHandler::create(Box::new(|_sender, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    if args.PermissionKind(&mut kind).is_ok()
                        && kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
                    {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                    }
                }
                Ok(())
            }));
            let _ = core.add_PermissionRequested(&handler, &mut token);
        }
    });
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn enable_local_notifications(_win: &tauri::WebviewWindow) {}

/// 调整 WebView2 内存占用目标（LOW 会在不中断音频播放的前提下主动回收 V8/Blink/Skia/GPU 缓存）
#[cfg(target_os = "windows")]
pub fn set_webview_memory_low(win: &tauri::WebviewWindow, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;

    let _ = win.with_webview(move |wv| unsafe {
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                let level = if low {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
                } else {
                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                };
                let _ = core19.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

#[cfg(all(desktop, not(target_os = "windows")))]
pub fn set_webview_memory_low(_win: &tauri::WebviewWindow, _low: bool) {}

/// 幂等切换主窗口 WebView2 内存占用目标：状态未变化时跳过 COM 调用，避免频繁聚焦/还原卡顿
#[cfg(target_os = "windows")]
fn set_main_webview_memory_low(win: &tauri::WebviewWindow, low: bool) {
    if MAIN_WEBVIEW_MEMORY_LOW.swap(low, Ordering::Relaxed) != low {
        set_webview_memory_low(win, low);
    }
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn set_main_webview_memory_low(_win: &tauri::WebviewWindow, _low: bool) {}

/// 取消尚未触发的延迟低内存回收任务（窗口还原、聚焦或从托盘显示时调用）
#[cfg(target_os = "windows")]
fn cancel_main_low_memory() {
    LOW_MEM_GENERATION.fetch_add(1, Ordering::Relaxed);
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn cancel_main_low_memory() {}

/// 复用同一个延时任务。完全遮挡时保留当前页面和最后一帧，由 WebView2 回收闲置缓存。
#[cfg(target_os = "windows")]
fn schedule_main_low_memory(app: &tauri::AppHandle) {
    let generation = LOW_MEM_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(LOW_MEM_DELAY_SECS)).await;
        if LOW_MEM_GENERATION.load(Ordering::Relaxed) != generation {
            return;
        }
        let main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if LOW_MEM_GENERATION.load(Ordering::Relaxed) != generation {
                return;
            }
            let Some(win) = main.get_webview_window("main") else {
                return;
            };
            let still_inactive = HIDDEN_TO_TRAY.load(Ordering::Relaxed)
                || win.is_minimized().unwrap_or(false)
                || !win.is_visible().unwrap_or(true)
                || power::is_covered(&main);
            if !still_inactive || !power::enabled(&main, "smartPower") {
                return;
            }
            set_main_webview_memory_low(&win, true);
        });
    });
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn schedule_main_low_memory(_app: &tauri::AppHandle) {}

/// 从主线程调用，确保在发送播放指令前同步恢复 WebView2。
#[cfg(target_os = "windows")]
fn resume_webview(app: &tauri::AppHandle) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::Interface;

    SUSPEND_GENERATION.fetch_add(1, Ordering::Relaxed);
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let visible = !HIDDEN_TO_TRAY.load(Ordering::Relaxed) || win.is_visible().unwrap_or(false);
    if visible {
        HIDDEN_TO_TRAY.store(false, Ordering::Relaxed);
    }
    // 仅在 WebView2 真正处于挂起或隐藏控制器态时才执行 COM 恢复，常规聚焦/还原走 O(1) 原子快路径
    let resume = WEBVIEW_SUSPENDED.load(Ordering::Relaxed);
    let restore_visible = visible && WEBVIEW_CONTROLLER_HIDDEN.load(Ordering::Relaxed);
    if resume || restore_visible {
        let _ = win.with_webview(move |webview| unsafe {
            let controller = webview.controller();
            if resume {
                if let Ok(core) = controller
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_3>())
                {
                    if core.Resume().is_ok() {
                        WEBVIEW_SUSPENDED.store(false, Ordering::Relaxed);
                    }
                }
            }
            if restore_visible && controller.SetIsVisible(true).is_ok() {
                WEBVIEW_CONTROLLER_HIDDEN.store(false, Ordering::Relaxed);
            }
        });
    }
    // 隐藏时收到控制指令也会使旧的挂起任务失效，即使 WebView 还没进入挂起。
    if !visible {
        schedule_tray_suspend(app);
    }
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn resume_webview(_app: &tauri::AppHandle) {}

#[cfg(desktop)]
fn dispatch_media_control(app: &tauri::AppHandle, payload: Value) {
    let Some(action) = payload["action"].as_str() else { return };
    if native_audio::background_command(action, payload["position"].as_f64()) {
        return;
    }
    dispatch_after_resume(app, move |app| {
        let _ = app.emit_to("main", "media-control", serde_json::json!([payload]));
    });
}

#[cfg(desktop)]
fn dispatch_after_resume(
    app: &tauri::AppHandle,
    action: impl FnOnce(&tauri::AppHandle) + Send + 'static,
) {
    let main = app.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "windows")]
        if WEBVIEW_SUSPEND_PENDING.load(Ordering::Relaxed) {
            PENDING_WAKE_ACTIONS
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(Box::new(action));
            return;
        }
        resume_webview(&main);
        action(&main);
    });
}

#[cfg(target_os = "windows")]
fn drain_pending_wake_actions(app: &tauri::AppHandle) {
    let actions = std::mem::take(
        &mut *PENDING_WAKE_ACTIONS
            .lock()
            .unwrap_or_else(|e| e.into_inner()),
    );
    if !actions.is_empty() {
        for action in actions {
            action(app);
        }
        schedule_tray_suspend(app);
    }
}

#[cfg(target_os = "windows")]
fn can_suspend_webview(app: &tauri::AppHandle) -> bool {
    HIDDEN_TO_TRAY.load(Ordering::Relaxed)
        && power::ready_to_suspend(app)
        && !download::has_active_tasks()
        && (native_audio::background_active() || !ipc::player_is_busy(
            &server::PLAYER_STATE
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
        ))
}

#[cfg(target_os = "windows")]
fn try_suspend_webview(app: &tauri::AppHandle, generation: u64) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    if SUSPEND_GENERATION.load(Ordering::Relaxed) != generation
        || !can_suspend_webview(app)
        || WEBVIEW_SUSPENDED.load(Ordering::Relaxed)
        || WEBVIEW_SUSPEND_PENDING.load(Ordering::Relaxed)
    {
        return;
    }
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if !matches!(win.is_visible(), Ok(false)) {
        return;
    }
    let main = app.clone();
    let window = win.clone();
    let _ = win.with_webview(move |webview| unsafe {
        let controller = webview.controller();
        let Ok(core) = controller
            .CoreWebView2()
            .and_then(|core| core.cast::<ICoreWebView2_3>())
        else {
            return;
        };
        if controller.SetIsVisible(false).is_err() {
            return;
        }
        WEBVIEW_CONTROLLER_HIDDEN.store(true, Ordering::Relaxed);
        let on_complete = TrySuspendCompletedHandler::create(Box::new({
            let core = core.clone();
            let controller = controller.clone();
            let main = main.clone();
            let window = window.clone();
            move |result, suspended| {
                let visible = !HIDDEN_TO_TRAY.load(Ordering::Relaxed)
                    || window.is_visible().unwrap_or(false);
                let needs_wake = visible
                    || SUSPEND_GENERATION.load(Ordering::Relaxed) != generation
                    || !can_suspend_webview(&main)
                    || !PENDING_WAKE_ACTIONS.lock().unwrap().is_empty();
                let mut suspended = result.is_ok() && suspended;
                if needs_wake {
                    if core.Resume().is_ok() {
                        suspended = false;
                    }
                    if visible && controller.SetIsVisible(true).is_ok() {
                        WEBVIEW_CONTROLLER_HIDDEN.store(false, Ordering::Relaxed);
                    }
                }
                WEBVIEW_SUSPENDED.store(suspended, Ordering::Relaxed);
                WEBVIEW_SUSPEND_PENDING.store(false, Ordering::Relaxed);
                drain_pending_wake_actions(&main);
                Ok(())
            }
        }));
        WEBVIEW_SUSPEND_PENDING.store(true, Ordering::Relaxed);
        if core.TrySuspend(&on_complete).is_err() {
            if (!HIDDEN_TO_TRAY.load(Ordering::Relaxed) || window.is_visible().unwrap_or(false))
                && controller.SetIsVisible(true).is_ok()
            {
                WEBVIEW_CONTROLLER_HIDDEN.store(false, Ordering::Relaxed);
            }
            WEBVIEW_SUSPENDED.store(false, Ordering::Relaxed);
            WEBVIEW_SUSPEND_PENDING.store(false, Ordering::Relaxed);
            drain_pending_wake_actions(&main);
        }
    });
}

#[cfg(target_os = "windows")]
fn schedule_tray_suspend(app: &tauri::AppHandle) {
    if !HIDDEN_TO_TRAY.load(Ordering::Relaxed) || !power::suspension_enabled(app) {
        return;
    }
    let generation = SUSPEND_GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        let main = app.clone();
        let _ = app.run_on_main_thread(move || try_suspend_webview(&main, generation));
    });
}

// WebView2 在宿主隐藏时可能不提交首帧。先让它开始合成，绘制完成后再由 DWM 呈现主窗口。
#[cfg(windows)]
fn set_startup_cloak(win: &tauri::WebviewWindow, enabled: bool) -> bool {
    use windows::Win32::Foundation::{BOOL, HWND};
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};

    let Ok(hwnd) = win.hwnd() else { return false };
    let flag = BOOL::from(enabled);
    unsafe {
        DwmSetWindowAttribute(
            HWND(hwnd.0),
            DWMWA_CLOAK,
            (&flag as *const BOOL).cast(),
            std::mem::size_of::<BOOL>() as u32,
        )
        .is_ok()
    }
}

#[cfg(windows)]
fn reveal_first_frame(win: &tauri::WebviewWindow) {
    if STARTUP_CLOAKED.load(Ordering::Relaxed) && set_startup_cloak(win, false) {
        STARTUP_CLOAKED.store(false, Ordering::Relaxed);
    }
}

// 首屏通知与启动超时都在主线程处理。页面刷新和晚到的回调不能唤出托盘中的窗口。
#[cfg(target_os = "windows")]
fn finish_startup(app: &tauri::AppHandle) {
    if FIRST_FRAME_PENDING.swap(false, Ordering::Relaxed) {
        if START_HIDDEN.swap(false, Ordering::Relaxed) {
            hide_main_window(app);
            return;
        }
        if let Some(win) = app.get_webview_window("main").filter(|win| set_startup_cloak(win, true)) {
            STARTUP_CLOAKED.store(true, Ordering::Relaxed);
            // 异常页面或不支持绘制通知的运行时也应能显示错误信息并接受操作。
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(750)).await;
                if STARTUP_CLOAKED.load(Ordering::Relaxed) {
                    let main = win.clone();
                    let _ = win.run_on_main_thread(move || reveal_first_frame(&main));
                }
            });
        }
        show_main_window(app);
    }
}

#[cfg(desktop)]
fn show_main_window(app: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    if FIRST_FRAME_PENDING.load(Ordering::Relaxed) {
        START_HIDDEN.store(false, Ordering::Relaxed);
        return;
    }
    if let Some(win) = app.get_webview_window("main") {
        cancel_main_low_memory();
        #[cfg(target_os = "windows")]
        HIDDEN_TO_TRAY.store(false, Ordering::Relaxed);
        let _ = win.show();
        resume_webview(app);
        set_main_webview_memory_low(&win, false);
        let _ = win.unminimize();
        #[cfg(windows)]
        power::visibility_changed(app, false);
        let _ = win.set_focus();
    }
}

#[cfg(desktop)]
fn hide_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.hide().is_ok() {
            #[cfg(target_os = "windows")]
            {
                FIRST_FRAME_PENDING.store(false, Ordering::Relaxed);
                reveal_first_frame(&win);
                HIDDEN_TO_TRAY.store(true, Ordering::Relaxed);
                power::visibility_changed(app, false);
                // 隐藏宿主窗口时 WebView2 仍可能报告文档可见。立即停绘，播放与下载继续运行。
                let _ = win.with_webview(|webview| unsafe {
                    if HIDDEN_TO_TRAY.load(Ordering::Relaxed)
                        && webview.controller().SetIsVisible(false).is_ok()
                    {
                        WEBVIEW_CONTROLLER_HIDDEN.store(true, Ordering::Relaxed);
                    }
                });
            }
            schedule_main_low_memory(app);
            #[cfg(target_os = "windows")]
            schedule_tray_suspend(app);
        }
    }
}

#[cfg(not(desktop))]
#[tauri::command]
async fn set_taskbar_cover(url: String, data_base64: String) -> bool {
    let _ = (url, data_base64);
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 合理配置 Tokio 线程数：2 个工作线程处理本地异步 I/O，16 个阻塞线程避免下载写标签/封面解码/曲库扫描互锁饥饿
    let _slim_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(16)
        .thread_keep_alive(std::time::Duration::from_secs(15))
        .enable_all()
        .build()
        .ok();
    if let Some(rt) = &_slim_rt {
        tauri::async_runtime::set(rt.handle().clone());
    }

    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        use tauri_plugin_window_state::StateFlags;
        let state_flags = StateFlags::all() & !StateFlags::FULLSCREEN;
        // Windows 由首屏就绪事件显示窗口，避免插件在恢复尺寸时提前显示空白 WebView。
        #[cfg(target_os = "windows")]
        let state_flags = state_flags & !StateFlags::VISIBLE;
        builder = builder
            // 单实例：再次启动时唤起已有窗口
            .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
                #[cfg(windows)]
                if _argv.iter().any(|arg| arg == "--autostart") { return; }
                show_main_window(app);
            }))
            // 窗口大小/位置持久化（排除 FULLSCREEN 标志，避免退出全屏后下次启动还原为全屏状态）
            .plugin(
                tauri_plugin_window_state::Builder::default()
                    .with_state_flags(state_flags)
                    .build(),
            )
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                #[cfg(windows)]
                Some(vec!["--autostart"]),
                #[cfg(not(windows))]
                None,
            ));
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(desktop)]
    use taskbar::set_taskbar_cover;

    builder = builder.invoke_handler(tauri::generate_handler![
        ipc::ipc_send,
        ipc::update_player_state,
        ipc::log_error,
        ipc::pick_custom_background,
        ipc::clear_custom_background,
        unm::unblock_music,
        set_taskbar_cover,
        local_music::pick_local_music_dir,
        local_music::scan_local_music,
        local_music::get_local_music,
        native_audio::native_audio,
        qq_music::qq_search,
        qq_music::qq_track,
        qq_music::qq_audio,
        qq_music::qq_lyrics,
        lx_source::lx_get_state,
        lx_source::lx_import_file,
        lx_source::lx_import_url,
        lx_source::lx_select_script,
        lx_source::lx_set_enabled,
        lx_source::lx_reload_active,
        lx_source::lx_delete_script,
        lx_source::lx_clear_logs,
        lx_source::lx_resolve_music_url,
        lx_source::lx_test_resolve,
        download::download_get_state,
        download::download_update_config,
        download::download_pick_dir,
        download::download_enqueue,
        download::download_pause_task,
        download::download_resume_task,
        download::download_remove_task,
        download::download_pause_all,
        download::download_resume_all,
        download::download_retry_failed,
        download::download_clear_completed,
        download::download_open_folder,
        download::download_confirm_android_publish,
        download::download_replay_android_publishes,
        download::download_set_session_cookie,
    ]);

    let mut context = tauri::generate_context!();
    // 直接运行 cargo build --release 时 Tauri 仍选择 devUrl，沿用内嵌服务地址。
    if cfg!(all(desktop, dev, not(debug_assertions))) {
        let build = &mut context.config_mut().build;
        if let Some(tauri::utils::config::FrontendDist::Url(url)) = &build.frontend_dist {
            build.dev_url = Some(url.clone());
        }
    }

    builder
        .setup(|app| {
            // 全局设置（由前端 'settings' channel 推送，对应 electron-store）
            app.manage(settings::Settings::load(app.handle()));
            #[cfg(windows)]
            START_HIDDEN.store(
                std::env::args_os().any(|arg| arg == "--autostart")
                    && app.state::<settings::Settings>().get_setting("silentAutostart") == Some(Value::Bool(true)),
                Ordering::Relaxed,
            );

            // 本地服务：静态资源 + /api（网易云 API）+ /player + /local + /lastfm/callback + /audio-proxy
            if let Err(e) = server::start(app.handle().clone()) {
                eprintln!("[server] {e}");
                return Err(std::io::Error::new(std::io::ErrorKind::AddrInUse, e).into());
            }

            // 启动 LX 自定义音源 QuickJS 沙箱与多线程批量下载队列调度器
            lx_source::init(app.handle());
            download::init(app.handle());

            #[cfg(desktop)]
            {
                // 两个桌面窗口都使用应用来源，避免为每个 IPC 命令重复编译远程 URL 匹配器。
                let mut win_builder = tauri::WebviewWindowBuilder::new(
                    app,
                    "main",
                    tauri::WebviewUrl::default(),
                )
                .title(APP_NAME)
                .inner_size(1440.0, 840.0)
                .min_inner_size(1080.0, 720.0)
                // Windows 上隐藏系统标题栏，由前端 Win32Titlebar 组件自绘
                .decorations(false);

                #[cfg(target_os = "windows")]
                {
                    win_builder = win_builder
                        .visible(false)
                        .background_color(tauri::window::Color(24, 24, 27, 255));
                }

                #[cfg(all(windows, target_arch = "x86_64"))]
                {
                    win_builder = win_builder.on_page_load(|_, payload| {
                        if matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
                            && !native_audio::background_active() {
                            native_audio::reset();
                        }
                    });
                }

                let proxy = app
                    .state::<settings::Settings>()
                    .get_root("proxy")
                    .and_then(|v| v.as_str().map(String::from))
                    .and_then(|raw| net_guard::sanitize_proxy_url(&raw))
                    .unwrap_or_default();
                let browser_args = Some(build_browser_args(&proxy));
                if let Some(args) = &browser_args {
                    win_builder = win_builder.additional_browser_args(args);
                }
                if let Some(portable_dir) = settings::portable_data_dir() {
                    win_builder = win_builder.data_directory(portable_dir.join("webview2"));
                }
                app.manage(BrowserArgs(browser_args));

                let win = win_builder.build()?;
                #[cfg(windows)]
                power::init(&win);
                enable_local_notifications(&win);

                let w = win.clone();
                let minimized = AtomicBool::new(false);
                win.on_window_event(move |event| match event {
                    tauri::WindowEvent::Resized(_) => {
                        let is_minimized = w.is_minimized().unwrap_or(false);
                        if minimized.swap(is_minimized, Ordering::Relaxed) != is_minimized {
                            #[cfg(windows)]
                            power::visibility_changed(w.app_handle(), is_minimized);
                            if is_minimized {
                                schedule_main_low_memory(w.app_handle());
                            } else {
                                cancel_main_low_memory();
                                set_main_webview_memory_low(&w, false);
                            }
                        }
                        // 最小化态下 IsZoomed 返回 false，跳过 emit_maximized 避免最大化窗口最小化时误发状态翻转 IPC
                        if !is_minimized {
                            if let Ok(maximized) = w.is_maximized() {
                                emit_maximized(&w, maximized);
                            }
                        }
                    }
                    tauri::WindowEvent::Focused(true) => {
                        // WebView 在宿主已经隐藏后仍可能发出焦点事件。
                        #[cfg(windows)]
                        if HIDDEN_TO_TRAY.load(Ordering::Relaxed) || w.is_minimized().unwrap_or(false) {
                            return;
                        }
                        #[cfg(windows)]
                        power::activity(w.app_handle());
                        cancel_main_low_memory();
                        resume_webview(w.app_handle());
                        set_main_webview_memory_low(&w, false);
                        #[cfg(target_os = "windows")]
                        taskbar::refresh_visible_progress(w.app_handle());
                    }
                    #[cfg(windows)]
                    tauri::WindowEvent::Focused(false) | tauri::WindowEvent::Moved(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => power::changed(),
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        let app = w.app_handle();
                        if ipc::handle_close(app) {
                            api.prevent_close();
                        }
                    }
                    _ => {}
                });

                taskbar::init(app.handle());
                let enable_tb_progress = app
                    .state::<settings::Settings>()
                    .get_setting("enableTaskbarProgress")
                    != Some(Value::Bool(false));
                taskbar::set_progress_enabled(app.handle(), enable_tb_progress);
                let backdrop = app
                    .state::<settings::Settings>()
                    .get_setting_str("windowBackdrop")
                    .unwrap_or_else(|| "none".to_string());
                let dark_mode = match app
                    .state::<settings::Settings>()
                    .get_setting_str("appearance")
                    .as_deref()
                {
                    Some("dark") => true,
                    Some("light") => false,
                    _ => win.theme().map(|t| t == tauri::Theme::Dark).unwrap_or(false),
                };
                taskbar::apply_backdrop(app.handle(), &backdrop, dark_mode);

                #[cfg(target_os = "windows")]
                {
                    // 入口脚本加载失败时也允许用户看到错误、关闭或重新加载应用。
                    let handle = app.handle().clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                        let main = handle.clone();
                        let _ = handle.run_on_main_thread(move || finish_startup(&main));
                    });
                }

                smtc::init(app.handle());
                tray::init(app.handle())?;
                osd::init(app.handle());

                let enable_shortcut = app
                    .state::<settings::Settings>()
                    .get_setting("enableGlobalShortcut")
                    != Some(Value::Bool(false));
                if enable_shortcut {
                    shortcuts::register_all(app.handle());
                }
            }

            #[cfg(not(desktop))]
            {
                let url: tauri::Url = if cfg!(debug_assertions) {
                    "http://127.0.0.1:20201".parse().unwrap()
                } else {
                    "http://127.0.0.1:27232".parse().unwrap()
                };
                let _win = tauri::WebviewWindowBuilder::new(
                    app,
                    "main",
                    tauri::WebviewUrl::External(url),
                )
                .build()?;
            }

            update::check(app.handle());

            Ok(())
        })
        .build(context)
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                #[cfg(windows)]
                power::shutdown();
                #[cfg(all(windows, target_arch = "x86_64"))]
                native_audio::shutdown();
                app.state::<settings::Settings>().flush_sync();
            }
        });
}

#[cfg(all(test, desktop))]
mod tests {
    use super::{build_browser_args, BASE_WEBVIEW_ARGS};

    #[test]
    fn browser_args_include_memory_flags_and_optional_proxy() {
        let base = build_browser_args("");
        assert_eq!(base, BASE_WEBVIEW_ARGS);
        assert!(!base.contains("--process-per-site"));
        assert!(!base.contains("--renderer-process-limit=1"));
        assert!(base.contains("--disk-cache-size=33554432"));
        assert!(base.contains("--media-cache-size=16777216"));
        assert!(base.contains("--max-old-space-size=256"));
        assert!(!base.contains("--optimize-for-size"));

        let with_proxy = build_browser_args("http://127.0.0.1:7890");
        assert!(with_proxy.starts_with(BASE_WEBVIEW_ARGS));
        assert!(with_proxy.ends_with("--proxy-server=http://127.0.0.1:7890"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn cancel_main_low_memory_advances_generation_and_delay_is_nonzero() {
        use super::{cancel_main_low_memory, LOW_MEM_DELAY_SECS, LOW_MEM_GENERATION};
        use std::sync::atomic::Ordering;

        assert!(LOW_MEM_DELAY_SECS >= 5);
        let before = LOW_MEM_GENERATION.load(Ordering::Relaxed);
        cancel_main_low_memory();
        let after = LOW_MEM_GENERATION.load(Ordering::Relaxed);
        assert!(after > before);
    }
}
