use std::cell::RefCell;
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::AppHandle;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, GetWindowRgnBox, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::*;

// WinEvent 由安装钩子的消息线程接收。回调仅合并通知，窗口查询留给调度任务。
thread_local! {
    static HOOKS: RefCell<Vec<HWINEVENTHOOK>> = const { RefCell::new(Vec::new()) };
    static COVER_HOOKS: RefCell<Vec<HWINEVENTHOOK>> = const { RefCell::new(Vec::new()) };
}
static COVERS: Mutex<Vec<isize>> = Mutex::new(Vec::new());
static MOVE_PENDING: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn window_event(
    _: HWINEVENTHOOK, event: u32, hwnd: HWND, object: i32, child: i32, _: u32, _: u32,
) {
    if super::hidden() { return; }
    if event >= EVENT_OBJECT_CREATE {
        if object != OBJID_WINDOW.0 || child != CHILDID_SELF as i32 || event == EVENT_OBJECT_SHOW {
            return;
        }
        if !COVERS.lock().unwrap_or_else(|err| err.into_inner()).contains(&(hwnd.0 as isize)) {
            return;
        }
        // 拖动可能逐像素触发。合并通知并检查最后的位置，隐藏、销毁事件则立即处理。
        if event == EVENT_OBJECT_LOCATIONCHANGE {
            if !MOVE_PENDING.swap(true, Ordering::Relaxed) {
                tauri::async_runtime::spawn(async {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    MOVE_PENDING.store(false, Ordering::Relaxed);
                    if !super::hidden() { super::CHANGED.notify_one(); }
                });
            }
            return;
        }
    }
    super::CHANGED.notify_one();
}

pub(super) fn install() {
    HOOKS.with(|hooks| {
        for event in [EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MINIMIZEEND] {
            let hook = unsafe {
                SetWinEventHook(event, event, None, Some(window_event), 0, 0, WINEVENT_OUTOFCONTEXT)
            };
            if !hook.is_invalid() {
                hooks.borrow_mut().push(hook);
            }
        }
    });
}

fn remove_hooks(hooks: &RefCell<Vec<HWINEVENTHOOK>>) {
    for hook in hooks.take() {
        let _ = unsafe { UnhookWinEvent(hook) };
    }
}

pub(super) fn uninstall() {
    COVERS.lock().unwrap_or_else(|err| err.into_inner()).clear();
    COVER_HOOKS.with(remove_hooks);
    HOOKS.with(remove_hooks);
}

// 非激活窗口隐藏、销毁或由程序移开时，系统可能没有前台切换或拖动结束事件。
// 只在完全遮挡期间订阅相关线程，避免接收整个桌面的高频位置变化。
fn watch_covers(app: &AppHandle, mut windows: Vec<isize>) {
    windows.sort_unstable();
    {
        let mut current = COVERS.lock().unwrap_or_else(|err| err.into_inner());
        if *current == windows { return; }
        *current = windows;
    }
    let _ = app.run_on_main_thread(|| {
        COVER_HOOKS.with(remove_hooks);
        let windows = COVERS.lock().unwrap_or_else(|err| err.into_inner()).clone();
        if windows.is_empty() { return; }
        let mut threads = Vec::new();
        for window in windows {
            let thread = unsafe { GetWindowThreadProcessId(HWND(window as *mut _), None) };
            if thread == 0 || threads.contains(&thread) { continue; }
            threads.push(thread);
            for (first, last) in [
                (EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE),
                (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE),
                (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_CLOAKED),
            ] {
                let hook = unsafe {
                    SetWinEventHook(first, last, None, Some(window_event), 0, thread, WINEVENT_OUTOFCONTEXT)
                };
                if !hook.is_invalid() {
                    COVER_HOOKS.with(|hooks| hooks.borrow_mut().push(hook));
                }
            }
        }
        // 补查从扫描到主线程挂钩之间的变化。相同遮挡集合不会重复挂钩。
        super::CHANGED.notify_one();
    });
}

// DWM 返回实际物理像素边界，排除窗口拉伸边框。跨屏时仍在同一坐标系内运算。
unsafe fn bounds(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    DwmGetWindowAttribute(
        hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut rect as *mut RECT).cast(), size_of::<RECT>() as u32,
    ).or_else(|_| GetWindowRect(hwnd, &mut rect)).ok()?;
    (rect.left < rect.right && rect.top < rect.bottom).then_some(rect)
}

fn can_occlude(class: &str, style: u32) -> bool {
    if style & (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW).0 != 0 {
        return false;
    }
    if style & WS_EX_NOREDIRECTIONBITMAP.0 != 0 {
        // Edge 等 Chromium 浏览器用直接合成绘制普通窗口和全屏视频。
        // 其余此类窗口可能是透明叠层，仍按可见处理。
        return class == "Chrome_WidgetWin_1" && style & WS_EX_NOACTIVATE.0 == 0;
    }
    !matches!(class, "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "#32768" | "#32770")
}

unsafe fn opaque_window(hwnd: HWND) -> bool {
    if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
        return false;
    }
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 || pid == std::process::id() || GetWindow(hwnd, GW_OWNER).is_ok() {
        return false;
    }
    let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
    let mut class = [0u16; 96];
    let len = GetClassNameW(hwnd, &mut class) as usize;
    if !can_occlude(&String::from_utf16_lossy(&class[..len]), style) {
        return false;
    }
    let mut cloaked = 0u32;
    let visible = DwmGetWindowAttribute(
        hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size_of::<u32>() as u32,
    ).is_ok() && cloaked == 0;
    // 窗口自定义区域可能有缺口，矩形覆盖不足以证明遮挡。
    visible && GetWindowRgnBox(hwnd, &mut RECT::default()).0 == 0
}

fn contains(outer: RECT, inner: RECT) -> bool {
    outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom
}

fn subtract(exposed: &mut Vec<RECT>, cover: RECT) -> bool {
    let mut changed = false;
    for index in (0..exposed.len()).rev() {
        let rect = exposed[index];
        let left = rect.left.max(cover.left);
        let top = rect.top.max(cover.top);
        let right = rect.right.min(cover.right);
        let bottom = rect.bottom.min(cover.bottom);
        if left >= right || top >= bottom { continue; }
        changed = true;
        exposed.swap_remove(index);
        if top > rect.top { exposed.push(RECT { bottom: top, ..rect }); }
        if bottom < rect.bottom { exposed.push(RECT { top: bottom, ..rect }); }
        if left > rect.left { exposed.push(RECT { top, bottom, right: left, ..rect }); }
        if right < rect.right { exposed.push(RECT { top, bottom, left: right, ..rect }); }
    }
    changed
}

pub(super) fn covered(app: &AppHandle, handle: Option<isize>, fullscreen: bool, other: bool) -> bool {
    let windows = handle.map(|h| covering_windows(h, fullscreen, other)).unwrap_or_default();
    let covered = !windows.is_empty();
    watch_covers(app, windows);
    covered
}

fn covering_windows(handle: isize, fullscreen: bool, other: bool) -> Vec<isize> {
    unsafe {
        let main = HWND(handle as *mut _);
        if GetForegroundWindow() == main { return Vec::new(); }
        let Some(target) = bounds(main) else { return Vec::new() };
        let mut exposed = vec![target];
        let mut windows = Vec::new();
        let mut window = main;
        // 只考虑主窗口上方实际不透明的窗口。限制迭代次数以防 Z 序在扫描时改变。
        for _ in 0..128 {
            let Ok(prev) = GetWindow(window, GW_HWNDPREV) else { break };
            window = prev;
            if !opaque_window(window) { continue; }
            let Some(rect) = bounds(window) else { continue };
            let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
            if !GetMonitorInfoW(monitor, &mut info).as_bool() { continue; }
            let full = contains(rect, info.rcMonitor);
            if (full && fullscreen) || (!full && other) {
                if subtract(&mut exposed, rect) { windows.push(window.0 as isize); }
                if exposed.is_empty() { return windows; }
                if exposed.len() > 128 { break; }
            }
        }
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chromium_video_can_cover_the_player_but_overlays_cannot() {
        let browser = "Chrome_WidgetWin_1";
        let direct = WS_EX_NOREDIRECTIONBITMAP;
        assert!(can_occlude(browser, direct.0));
        assert!(can_occlude(browser, (direct | WS_EX_WINDOWEDGE).0));
        for overlay in [WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE] {
            assert!(!can_occlude(browser, (direct | overlay).0));
        }
        assert!(!can_occlude("Overlay", direct.0));
        assert!(!can_occlude("Shell_TrayWnd", 0));
        assert!(can_occlude("Static", 0));
    }

    #[test]
    fn both_screens_must_be_covered_without_any_gap() {
        let window = RECT {left: -1280, top: 30, right: 960, bottom: 780};
        let mut visible = vec![window];
        subtract(&mut visible, RECT {right: 0, ..window});
        subtract(&mut visible, RECT {left: 1, ..window});
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].right - visible[0].left, 1);
        subtract(&mut visible, RECT {left: 0, right: 1, ..window});
        assert!(visible.is_empty());
    }
}
