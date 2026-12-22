// Opens the backend while the window already shows its start screen (R-633), and says when it is ready.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use morph_core::error_log;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tokio::sync::watch;

use crate::native;
use crate::window::quiet_test;

pub(crate) struct BackendReady {
    pub(crate) ending: Arc<AtomicBool>,
    pub(crate) ready: watch::Receiver<Option<Result<(), String>>>,
    done: Arc<(Mutex<bool>, Condvar)>,
}

impl BackendReady {
    pub(crate) fn wait_done(&self, limit: Duration) {
        let deadline = Instant::now() + limit;
        let (lock, cond) = &*self.done;
        let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
        while !*finished {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let (next, _) = cond.wait_timeout(finished, rem).unwrap_or_else(|e| e.into_inner());
            finished = next;
        }
    }
}

struct StartupDoneGuard(Arc<(Mutex<bool>, Condvar)>);
impl Drop for StartupDoneGuard {
    fn drop(&mut self) {
        let (lock, cond) = &*self.0;
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
        cond.notify_all();
    }
}

#[cfg(windows)]
fn system_languages() -> Vec<String> {
    use windows::core::PWSTR;
    use windows::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    unsafe {
        let (mut count, mut size) = (0u32, 0u32);
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut size).is_err() {
            return Vec::new();
        }
        let mut buffer = vec![0u16; size as usize];
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, Some(PWSTR(buffer.as_mut_ptr())), &mut size)
            .is_err()
        {
            return Vec::new();
        }
        String::from_utf16_lossy(&buffer).split('\0').filter(|name| !name.is_empty()).map(String::from).collect()
    }
}

#[cfg(not(windows))]
fn system_languages() -> Vec<String> {
    Vec::new()
}

fn resolve_user_data(test_dir: Option<&str>) -> Result<PathBuf, String> {
    if let Some(dir) = test_dir {
        return std::path::absolute(Path::new(dir)).map_err(|e| e.to_string());
    }
    let appdata =
        std::env::var_os("APPDATA").filter(|v| !v.is_empty()).ok_or_else(|| "APPDATA is not set".to_string())?;
    let appdata = std::path::absolute(Path::new(&appdata)).map_err(|e| e.to_string())?;
    let resolved = morph_core::app_data::find(&appdata);
    if resolved["conflict"] == true {
        error_log::note("start", "both morph and legacy media-viewer userData folders exist; using morph");
    }
    resolved["dir"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| "failed to resolve appData".to_string())
}

/// Starts the Rust backend on a background thread so the window opens immediately and shows StartScreen (R-633).
pub(crate) fn start_backend(app: &tauri::App, test_dir: Option<String>) -> BackendReady {
    let ending = Arc::new(AtomicBool::new(false));
    let (tx, rx) = watch::channel(None);
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let handle = app.handle().clone();
    let stopping = Arc::clone(&ending);
    let done_bg = Arc::clone(&done);

    let spawned = std::thread::Builder::new().name("morph-startup".into()).spawn(move || {
        let _done_guard = StartupDoneGuard(done_bg);
        let fail = |problem: &str, detail: String| {
            // Notify backend_ready before blocking on any modal error dialog so close never stalls.
            tx.send_replace(Some(Err(detail)));
            if !stopping.load(Ordering::SeqCst) {
                if !quiet_test() {
                    handle.dialog().message(problem).title("M:orph").kind(MessageDialogKind::Error).blocking_show();
                }
                handle.exit(1);
            }
        };

        let user_data = match resolve_user_data(test_dir.as_deref()) {
            Ok(dir) => dir,
            Err(err) => {
                error_log::note("start", &err);
                fail("背景程序啟動失敗，M:orph 會關閉。", err);
                return;
            }
        };

        let lock = match morph_core::app_data::lock_user_data(&user_data, &stopping) {
            Ok(lock) => lock,
            Err(err) => {
                // Another copy that uses the data writes the log itself.
                if !stopping.load(Ordering::SeqCst) && !err.in_use {
                    error_log::open(&user_data);
                    error_log::note("start", &err.message);
                }
                let msg = if err.in_use {
                    "另一個 M:orph 正在使用同一份資料，請先關閉它。"
                } else {
                    "背景程序啟動失敗，M:orph 會關閉。"
                };
                fail(msg, err.message);
                return;
            }
        };

        if stopping.load(Ordering::SeqCst) {
            drop(lock);
            tx.send_replace(Some(Err("視窗已關閉".into())));
            return;
        }
        let backend = handle.state::<native::AppBackend>();
        backend.set_lock(lock);
        error_log::open(&user_data);

        let lib_store =
            morph_core::library::open(&user_data, &json!({ "hide": true })).as_str().unwrap_or("").to_string();
        backend.set_library_store(lib_store.clone(), Some(user_data.clone()));

        // R-666: Phase 1 reads poc-projects.json, recovers any interrupted batch, and loads linked project
        // definitions without recursively scanning subfolders, so the home screen and settings open at once.
        let mut needs_scan = false;
        let noop_progress = |_: Value| {};
        match morph_core::library::request(&json!({ "store": lib_store, "do": "prepare" }), &noop_progress) {
            Ok(answer) => {
                if let Some(err) = answer["failed"]["error"].as_str() {
                    backend.set_startup_error(format!("Error: {err}"));
                } else {
                    if let Some(list) = answer["value"]["recovered"].as_array() {
                        let msgs: Vec<String> = list.iter().filter_map(|v| v.as_str().map(String::from)).collect();
                        if !msgs.is_empty() {
                            backend.set_recovered(msgs);
                        }
                    }
                    needs_scan = answer["value"]["needsScan"] == true;
                }
            }
            Err(failure) => {
                backend.set_startup_error(format!("Error: {}", failure.message));
            }
        }

        if stopping.load(Ordering::SeqCst) {
            tx.send_replace(Some(Err("視窗已關閉".into())));
            return;
        }

        let langs = if test_dir.is_some() {
            vec!["zh-TW".to_string()]
        } else {
            let sys = system_languages();
            if sys.is_empty() {
                vec!["en".to_string()]
            } else {
                sys
            }
        };
        match morph_core::settings::open(&user_data, &json!({ "languages": langs })) {
            Ok(val) => {
                if let Some(store) = val["store"].as_str() {
                    backend.set_settings_store(store.to_string());
                } else {
                    fail("背景程序啟動失敗，M:orph 會關閉。", "missing settings store".into());
                    return;
                }
            }
            Err(failure) => {
                error_log::note("settings", &failure.message);
                fail("背景程序啟動失敗，M:orph 會關閉。", failure.message);
                return;
            }
        }

        // UI tests keep the start screen on view by putting this file in userData.
        if test_dir.is_some() {
            let hold = user_data.join("hold-start");
            while !stopping.load(Ordering::SeqCst) && hold.exists() {
                std::thread::sleep(Duration::from_millis(50));
            }
        }

        // Reserve the startup scan's turn before backend_ready resolves so cancelScan works even if clicked immediately.
        let scan_turn =
            if needs_scan { morph_core::library::get(&lib_store).ok().map(|lib| lib.reserve_turn()) } else { None };

        tx.send_replace(Some(Ok(())));

        // R-666: Phase 2 runs the full subfolder scan asynchronously on this same startup thread
        // (keeping StartupDoneGuard alive until completion/cancellation so shutdown never races lockfile).
        if let Some(turn) = scan_turn.filter(|_| !stopping.load(Ordering::SeqCst)) {
            if let Ok(dispatcher) = backend.dispatcher() {
                let progress_handle = handle.clone();
                let idle_handle = handle.clone();
                dispatcher.run_startup_scan(
                    turn,
                    &|progress| {
                        let _ = progress_handle.emit_to("main", "library:progress", progress);
                    },
                    &|| on_idle_notify(&idle_handle),
                );
            }
        }
    });
    if spawned.is_err() {
        *done.0.lock().unwrap_or_else(|e| e.into_inner()) = true;
    }

    BackendReady { ending, ready: rx, done }
}

pub(crate) fn on_idle_notify(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(win) = app.get_webview_window("main") {
        crate::sleep::wake(&win);
    }
    let _ = app.emit_to("main", "window:closeWhenIdle", Value::Null);
}
