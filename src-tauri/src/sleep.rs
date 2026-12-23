// R-633: while the window is minimized, WebView2 sleeps: the page's scripts stop and its memory goes back to Windows.
// The page keeps everything it has and goes on at once when the window is restored. It stays awake while it plays
// sound or video. Node does not sleep: a scan goes on.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::{Manager, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Controller, ICoreWebView2_19, ICoreWebView2_3,
    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
};
use webview2_com::{ExecuteScriptCompletedHandler, TrySuspendCompletedHandler};
use windows::core::{w, Interface};

const CHECK: Duration = Duration::from_secs(5);
// Half a minute without sound or video: the next episode starts after a countdown of five seconds and its loading.
const QUIET_CHECKS: u32 = 6;

// Anything but "false" keeps the page awake.
const PLAYING: windows::core::PCWSTR =
    w!("[...document.querySelectorAll('audio,video')].some((media) => !media.paused && !media.ended)");

// Counts every minimizing, restoring and waking, so a check begun before it does nothing any more.
static TURN: AtomicU64 = AtomicU64::new(0);
static MINIMIZED: std::sync::Mutex<bool> = std::sync::Mutex::new(false);
// R-634: tracks whether WebView2 is currently at LOW memory target level so a fresh trim can re-trigger reclamation.
static LOW_LEVEL: AtomicBool = AtomicBool::new(false);

/// Minimizing and restoring both arrive as a change of size.
pub fn window_resized(window: &tauri::Window) {
    let minimized = window.is_minimized().unwrap_or(false);
    {
        let mut known = MINIMIZED.lock().unwrap();
        if *known == minimized {
            return;
        }
        *known = minimized;
    }
    let Some(webview) = window.app_handle().get_webview_window(window.label()) else { return };
    if minimized {
        sleep_when_quiet(webview);
    } else {
        wake(&webview);
    }
}

/// R-707: a media key is for the page, which may be asleep in a minimized window. It sleeps again once it is quiet.
pub fn wake_for_key(webview: &WebviewWindow) {
    if is_minimized() {
        wake(webview);
        sleep_when_quiet(webview.clone());
    }
}

fn is_minimized() -> bool {
    *MINIMIZED.lock().unwrap_or_else(|e| e.into_inner())
}

fn sleep_when_quiet(webview: WebviewWindow) {
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let quiet = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
        while quiet.load(Ordering::SeqCst) < QUIET_CHECKS {
            std::thread::sleep(CHECK);
            if TURN.load(Ordering::SeqCst) != turn || !is_minimized() {
                return;
            }
            let quiet = quiet.clone();
            let checked = webview.with_webview(move |webview| unsafe {
                let controller = webview.controller();
                let Ok(core) = controller.CoreWebView2() else { return };
                let page = core.clone();
                let answer = ExecuteScriptCompletedHandler::create(Box::new(move |result, playing| {
                    // A key pressed just as the window comes back can begin a check that nothing ends any more. Restoring
                    // and this both run on the main thread, so a window in use is never put to sleep.
                    if result.is_err() || playing != "false" || TURN.load(Ordering::SeqCst) != turn || !is_minimized() {
                        quiet.store(0, Ordering::SeqCst);
                    } else if quiet.fetch_add(1, Ordering::SeqCst) + 1 == QUIET_CHECKS {
                        suspend(&controller, &page);
                    }
                    Ok(())
                }));
                let _ = core.ExecuteScript(PLAYING, &answer);
            });
            if checked.is_err() {
                return;
            }
        }
    });
}

unsafe fn suspend(controller: &ICoreWebView2Controller, core: &ICoreWebView2) {
    let Ok(sleeper) = core.cast::<ICoreWebView2_3>() else { return };
    // Only a hidden WebView2 can sleep. If it does not, it stays hidden until the window is back, which is harmless.
    let _ = controller.SetIsVisible(false);
    let _ = sleeper.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(()))));
    if let Ok(core) = core.cast::<ICoreWebView2_19>() {
        if LOW_LEVEL.swap(true, Ordering::SeqCst) {
            let _ = core.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
        }
        let _ = core.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
    }
}

/// R-634: adjusts WebView2's memory usage target level while visible.
/// Switching to `low` after leaving heavy photo/video viewers triggers Chromium's built-in cache, GPU and
/// PartitionAlloc reclamation without suspending or hiding the page. When already `low`, toggling through `normal`
/// ensures WebView2 runs a fresh purge rather than ignoring a duplicate level.
pub fn set_memory_level(window: &WebviewWindow, low: bool) {
    if is_minimized() {
        return;
    }
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let Ok(core) = core.cast::<ICoreWebView2_19>() else { return };
        if low {
            if LOW_LEVEL.swap(true, Ordering::SeqCst) {
                let _ = core.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
            }
            let _ = core.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
        } else if LOW_LEVEL.swap(false, Ordering::SeqCst) {
            let _ = core.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
        }
    });
}

/// The page runs again; safe to call when it never slept.
pub fn wake(window: &WebviewWindow) {
    TURN.fetch_add(1, Ordering::SeqCst);
    LOW_LEVEL.store(false, Ordering::SeqCst);
    let _ = window.with_webview(|webview| unsafe {
        let controller = webview.controller();
        let Ok(core) = controller.CoreWebView2() else { return };
        if let Ok(core) = core.cast::<ICoreWebView2_19>() {
            let _ = core.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL);
        }
        if let Ok(sleeper) = core.cast::<ICoreWebView2_3>() {
            let _ = sleeper.Resume();
        }
        let _ = controller.SetIsVisible(true);
    });
}
