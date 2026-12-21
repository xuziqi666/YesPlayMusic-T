//! Windows 主窗口策略。音频、下载和歌词各自保留生命周期，只有主 WebView 可以被挂起。
mod visibility;

use crate::settings::Settings;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::Notify;

const IDLE: Duration = Duration::from_secs(45);
const DEBOUNCE: Duration = Duration::from_millis(300);
const RECHECK: Duration = Duration::from_secs(2);
const RELEASE: Duration = Duration::from_secs(4);
static CHANGED: Notify = Notify::const_new();
static MINIMIZED: AtomicBool = AtomicBool::new(false);
static PREPARED: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    revision: u64,
    level: u8,
    tray: bool,
    trim_pages: bool,
    release_images: bool,
    allow_native: bool,
}

struct State {
    last_activity: Instant,
    covered_since: Option<Instant>,
    hidden_since: Option<Instant>,
    current: Snapshot,
}

fn hidden() -> bool {
    crate::HIDDEN_TO_TRAY.load(Ordering::Relaxed) || MINIMIZED.load(Ordering::Relaxed)
}

pub(crate) fn enabled(app: &AppHandle, key: &str) -> bool {
    app.state::<Settings>().get_setting(key).and_then(|value| value.as_bool()).unwrap_or(true)
}

fn state(app: &AppHandle) -> std::sync::MutexGuard<'_, State> {
    app.state::<Mutex<State>>().inner().lock().unwrap_or_else(|err| err.into_inner())
}

pub(crate) fn snapshot(app: &AppHandle) -> Snapshot {
    let mut current = state(app).current;
    if current.tray && crate::WEBVIEW_SUSPENDED.load(Ordering::Relaxed) && !crate::native_audio::background_active() {
        current.level = 4;
    }
    current
}

pub(super) fn is_covered(app: &AppHandle) -> bool {
    state(app).current.level == 2
}

pub(crate) fn activity(app: &AppHandle) {
    state(app).last_activity = Instant::now();
    CHANGED.notify_one();
}

pub(crate) fn changed() {
    CHANGED.notify_one();
}

pub(crate) fn visibility_changed(app: &AppHandle, minimized: bool) {
    MINIMIZED.store(minimized, Ordering::Relaxed);
    PREPARED.store(0, Ordering::Release);
    let mut state = state(app);
    state.hidden_since = hidden().then(Instant::now);
    state.covered_since = None;
    state.last_activity = Instant::now();
    CHANGED.notify_one();
}

pub(crate) fn prepared(app: &AppHandle, revision: u64) {
    let current = state(app).current;
    if current.tray && current.trim_pages && revision == current.revision {
        PREPARED.store(revision, Ordering::Release);
    }
}

pub(crate) fn suspension_enabled(app: &AppHandle) -> bool {
    enabled(app, "smartPower") && enabled(app, "traySuspend")
}

pub(crate) fn ready_to_suspend(app: &AppHandle) -> bool {
    let current = state(app).current;
    current.tray && current.trim_pages && suspension_enabled(app)
        && current.revision == PREPARED.load(Ordering::Acquire)
}

impl State {
    fn update(&mut self, now: Instant, tray: bool, covered: bool, smart: bool, release_images: bool) -> (Option<Snapshot>, Option<Duration>) {
        let mut next = Snapshot { revision: self.current.revision, tray, allow_native: smart && tray, ..Default::default() };
        let mut delay = None;
        if let Some(since) = self.hidden_since {
            next.level = 3;
            if smart {
                let elapsed = now.saturating_duration_since(since);
                if elapsed >= RELEASE {
                    next.trim_pages = true;
                    next.release_images = release_images;
                } else {
                    delay = Some(RELEASE - elapsed);
                }
            }
        } else if smart {
            if !covered {
                if self.current.level == 2 { self.last_activity = now; }
                self.covered_since = None;
            }
            let idle = now.saturating_duration_since(self.last_activity);
            next.level = u8::from(idle >= IDLE);
            if covered {
                let elapsed = now.saturating_duration_since(*self.covered_since.get_or_insert(now));
                if elapsed >= DEBOUNCE { next.level = 2; } else { delay = Some(DEBOUNCE - elapsed); }
            } else if idle < IDLE {
                delay = Some(IDLE - idle);
            }
        } else {
            self.covered_since = None;
        }
        if next == self.current { return (None, delay); }
        next.revision += 1;
        self.current = next;
        (Some(next), delay)
    }
}

pub(crate) fn init(win: &WebviewWindow) {
    let app = win.app_handle().clone();
    app.manage(Mutex::new(State {
        last_activity: Instant::now(),
        covered_since: None,
        hidden_since: None,
        current: Snapshot { revision: 1, ..Default::default() },
    }));
    let hwnd = win.hwnd().ok().map(|handle| handle.0 as isize);
    visibility::install();
    tauri::async_runtime::spawn(async move {
        loop {
            let smart = enabled(&app, "smartPower");
            let fullscreen = enabled(&app, "fullscreenPower");
            let other = enabled(&app, "occlusionPower");
            let monitor = smart && !hidden() && (fullscreen || other);
            let covered = visibility::covered(&app, hwnd.filter(|_| monitor), fullscreen, other);
            let release = enabled(&app, "releaseBackgroundImages");
            let (update, mut delay) = {
                let mut state = state(&app);
                state.update(Instant::now(), crate::HIDDEN_TO_TRAY.load(Ordering::Relaxed), covered, smart, release)
            };
            if let Some(current) = update {
                if current.level <= 2 {
                    let expected = current;
                    let main = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if hidden() || state(&main).current != expected {
                            return;
                        }
                        if expected.level == 2 {
                            crate::schedule_main_low_memory(&main);
                        } else {
                            // 上层窗口被移走时主窗口不一定获得焦点。
                            crate::cancel_main_low_memory();
                            if let Some(win) = main.get_webview_window("main") {
                                crate::set_main_webview_memory_low(&win, false);
                            }
                        }
                    });
                }
                let _ = app.emit_to("main", "powerState", current);
            }
            if monitor {
                delay = Some(delay.unwrap_or(RECHECK).min(RECHECK));
            }
            match delay {
                Some(wait) => { let _ = tokio::time::timeout(wait, CHANGED.notified()).await; }
                None => CHANGED.notified().await,
            }
        }
    });
}

pub(crate) fn shutdown() {
    visibility::uninstall();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debounce_freezes_without_trimming_and_restore_is_immediate() {
        let now = Instant::now();
        let mut state = State { last_activity: now, covered_since: None, hidden_since: None, current: Snapshot::default() };
        state.update(now + IDLE, false, true, true, true);
        assert_eq!(state.current.level, 1);
        state.update(now + IDLE + DEBOUNCE, false, true, true, true);
        assert_eq!(state.current.level, 2);
        assert!(!state.current.release_images && !state.current.trim_pages);
        state.update(now + IDLE + DEBOUNCE, false, false, true, true);
        assert_eq!(state.current.level, 0);
        state.hidden_since = Some(now);
        state.update(now, true, false, true, true);
        assert_eq!(state.current.level, 3);
        assert!(!state.current.trim_pages);
        state.update(now + RELEASE, true, false, true, false);
        assert!(state.current.trim_pages && !state.current.release_images);
        state.update(now + RELEASE, true, false, false, true);
        assert!(!state.current.allow_native && !state.current.trim_pages);
    }
}
