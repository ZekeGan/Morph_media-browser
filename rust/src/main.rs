// R-628 / R-660..R-663: the Tauri host. All backend logic (collection, explorer, settings, backups, HTTP media
// server, thumbnail queue, and idle warming) runs directly in Rust (`morph_core`), with native dialogs, shell
// operations, and video thumbnails in `native.rs`. The page talks to Rust over Tauri commands and loopback HTTP.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native;
#[cfg(windows)]
mod sleep;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tokio::sync::watch;

const ADAPTER: &str = include_str!("../adapter.js");

// The dialog plugin replaces the page's alert() and confirm() with ones that answer later, so every
// `if (confirm(...))` in the app would count as accepted at once. Registered before it, this keeps the browser's own
// while the page's first scripts run; the app itself never replaces them, only UI tests do.
const KEEP_NATIVE_DIALOGS: &str = "for (const name of ['alert', 'confirm']) {
  let current = window[name].bind(window)
  Object.defineProperty(window, name, {
    get: () => current,
    set(value) { if (document.readyState !== 'loading') current = value },
  })
}";

struct BackendReady {
    ending: Arc<AtomicBool>,
    ready: watch::Receiver<Option<Result<(), String>>>,
    done: Arc<(Mutex<bool>, Condvar)>,
}

impl BackendReady {
    fn wait_done(&self, limit: Duration) {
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

// A close the page has not answered within this time closes anyway (a page that hangs must not keep the window).
const CLOSE_ANSWER: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Closing {
    allowed: bool,
    asked: Option<Instant>,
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
        String::from_utf16_lossy(&buffer)
            .split('\0')
            .filter(|name| !name.is_empty())
            .map(String::from)
            .collect()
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
    let appdata = std::env::var_os("APPDATA")
        .filter(|v| !v.is_empty())
        .ok_or_else(|| "APPDATA is not set".to_string())?;
    let appdata = std::path::absolute(Path::new(&appdata)).map_err(|e| e.to_string())?;
    let resolved = morph_core::app_data::find(&appdata);
    if resolved["conflict"] == true {
        eprintln!("Both morph and legacy media-viewer userData folders exist; using morph.");
    }
    resolved["dir"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| "failed to resolve appData".to_string())
}

/// Starts the Rust backend on a background thread so the window opens immediately and shows StartScreen (R-633).
fn start_backend(app: &tauri::App, test_dir: Option<String>) -> BackendReady {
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
                    handle
                        .dialog()
                        .message(problem)
                        .title("M:orph")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                }
                handle.exit(1);
            }
        };

        let user_data = match resolve_user_data(test_dir.as_deref()) {
            Ok(dir) => dir,
            Err(err) => {
                eprintln!("resolve_user_data failed: {err}");
                fail("背景程序啟動失敗，M:orph 會關閉。", err);
                return;
            }
        };

        let lock = match morph_core::app_data::lock_user_data(&user_data, &stopping) {
            Ok(lock) => lock,
            Err(err) => {
                if !stopping.load(Ordering::SeqCst) {
                    eprintln!("lock_user_data failed: {}", err.message);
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

        let lib_store = morph_core::library::open(&user_data, &json!({ "hide": true }))
            .as_str()
            .unwrap_or("")
            .to_string();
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
                        let msgs: Vec<String> = list
                            .iter()
                            .filter_map(|v| v.as_str().map(String::from))
                            .collect();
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
                eprintln!("settings::open failed: {}", failure.message);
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
        let scan_turn = if needs_scan {
            morph_core::library::get(&lib_store).ok().map(|lib| lib.reserve_turn())
        } else {
            None
        };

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

fn on_idle_notify(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(win) = app.get_webview_window("main") {
        sleep::wake(&win);
    }
    let _ = app.emit_to("main", "window:closeWhenIdle", Value::Null);
}

fn verify_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("forbidden".into());
    }
    let dev = window
        .app_handle()
        .config()
        .build
        .dev_url
        .clone()
        .filter(|_| cfg!(debug_assertions));
    let url = window.url().map_err(|_| "forbidden".to_string())?;
    if !trusted_page(&url, dev.as_ref()) {
        return Err("forbidden".into());
    }
    Ok(())
}

/// Resolves once the Rust backend has acquired the data lock and opened the collection & settings stores.
#[tauri::command]
async fn backend_ready(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, BackendReady>,
) -> Result<(), String> {
    verify_main_window(&window)?;
    let mut rx = state.ready.clone();
    let ready = rx.wait_for(Option::is_some).await.map_err(|e| e.to_string())?;
    match ready.as_ref() {
        Some(Ok(())) => Ok(()),
        Some(Err(err)) => Err(err.clone()),
        None => Err("後端尚未就緒".into()),
    }
}

// The page received the close request: from here it may take as long as its dialogs do.
#[tauri::command]
fn close_seen(window: tauri::WebviewWindow, closing: tauri::State<Mutex<Closing>>) -> Result<(), String> {
    verify_main_window(&window)?;
    closing.lock().unwrap_or_else(|e| e.into_inner()).asked = None;
    Ok(())
}

// The page's answer to a close request (adapter.js __MORPH_CLOSE_REQUESTED__): close, or keep the window.
#[tauri::command]
fn close_window(
    window: tauri::WebviewWindow,
    closing: tauri::State<Mutex<Closing>>,
    allow: bool,
) -> Result<(), String> {
    verify_main_window(&window)?;
    let mut closing = closing.lock().unwrap_or_else(|e| e.into_inner());
    closing.asked = None;
    if allow {
        closing.allowed = true;
        drop(closing);
        let _ = window.close();
    }
    Ok(())
}

/// R-663: decides whether the window may close now, wait for a cancelled scan, or prompt the user.
#[tauri::command]
async fn window_close(
    window: tauri::WebviewWindow,
    app: AppHandle,
    unsaved: bool,
) -> Result<bool, String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let backend = app.state::<native::AppBackend>();
        let decision = backend.close_request();
        if decision == "wait" {
            return Ok(false);
        }
        let loc = backend.locale();
        if decision == "busy" {
            let _ = native::run(
                &app,
                "notice",
                &json!({
                    "message": morph_core::native_text::text("操作仍在進行", &loc),
                    "detail": morph_core::native_text::text("請等候目前的操作完成，再關閉程式。", &loc),
                    "button": morph_core::native_text::text("繼續等待", &loc),
                }),
            );
            return Ok(false);
        }
        if !unsaved {
            return Ok(true);
        }
        let val = native::run(
            &app,
            "confirm",
            &json!({
                "question": true,
                "message": morph_core::native_text::text("要放棄尚未保存的變更嗎？", &loc),
                "detail": morph_core::native_text::text("返回可繼續編輯；放棄後會關閉或重新載入畫面。", &loc),
                "accept": morph_core::native_text::text("放棄變更", &loc),
                "cancel": morph_core::native_text::text("返回編輯", &loc),
            }),
        )?;
        Ok(val.as_bool() == Some(true))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-663: answers `workspace:read` directly from Rust settings.
#[tauri::command]
async fn workspace_read(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let backend = app.state::<native::AppBackend>();
        let on_idle = || on_idle_notify(&app);
        backend.workspace_read(&on_idle)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-663: answers `workspace:update` directly from Rust settings after ipc_shape validation.
#[tauri::command]
async fn workspace_update(
    window: tauri::WebviewWindow,
    app: AppHandle,
    command: Value,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let backend = app.state::<native::AppBackend>();
        let on_idle = || on_idle_notify(&app);
        backend.workspace_update(&command, &on_idle)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-660: answers `library:request` directly from the Rust shell.
#[tauri::command]
async fn library_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    request: Value,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    let dispatcher = backend.dispatcher()?;
    let host = native::TauriLibraryHost {
        app: app.clone(),
        settings_store: dispatcher.settings_store().to_string(),
    };
    tokio::task::spawn_blocking(move || {
        let on_progress = |progress: Value| {
            let _ = app.emit_to("main", "library:progress", progress);
        };
        let on_idle = || on_idle_notify(&app);
        dispatcher
            .dispatch(&request, &host, &on_progress, &on_idle)
            .map_err(|failure| failure.message)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-661 / R-663: answers `explorer:request` (including `warmThumbnails`) directly from the Rust shell.
#[tauri::command]
async fn explorer_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    media: tauri::State<'_, morph_core::media_server::MediaServer>,
    request: Value,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    let (explorer, settings_store, media_base) = backend.explorer()?;
    let host = Arc::new(native::TauriExplorerHost {
        app: app.clone(),
        settings_store,
        media_base,
        warm: media.warm_handle(),
    });
    tokio::task::spawn_blocking(move || {
        let on_idle = || on_idle_notify(&app);
        explorer
            .dispatch(&request, host, &on_idle)
            .map_err(|failure| failure.message)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-661: answers `explorer:subtitleDrop` using the OS path handed directly to Rust by WebView2.
#[tauri::command]
async fn explorer_subtitle_drop(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    media: tauri::State<'_, morph_core::media_server::MediaServer>,
    row_id: String,
    drop_id: String,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    if drop_id.is_empty()
        || drop_id.len() > 64
        || !drop_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("需由檔案總管拖入實際字幕檔".to_string());
    }
    let (explorer, settings_store, media_base) = backend.explorer()?;
    let host = native::TauriExplorerHost {
        app: app.clone(),
        settings_store,
        media_base,
        warm: media.warm_handle(),
    };
    tokio::task::spawn_blocking(move || {
        let file = native::take_drop(&drop_id);
        if file.is_empty() {
            return Err("需由檔案總管拖入實際字幕檔".to_string());
        }
        let on_idle = || on_idle_notify(&app);
        explorer
            .dropped_subtitle(&row_id, &file, &host, &on_idle)
            .map_err(|failure| failure.message)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-662: receives the page's decoded thumbnail JPEG for AVIF/BMP/ICO fallback.
#[tauri::command]
fn page_decode_reply(
    window: tauri::WebviewWindow,
    id: String,
    value: Option<String>,
    error: Option<String>,
) -> Result<(), String> {
    verify_main_window(&window)?;
    native::page_decode_reply(&id, value.as_deref(), error.as_deref());
    Ok(())
}

/// R-634 / R-669: lets the page raise or lower WebView2's memory target around heavy media viewers.
#[tauri::command]
fn memory_level(
    window: tauri::WebviewWindow,
    media: tauri::State<'_, morph_core::media_server::MediaServer>,
    low: bool,
) -> Result<(), String> {
    verify_main_window(&window)?;
    if low {
        media.clear_view_cache();
    }
    #[cfg(windows)]
    sleep::set_memory_level(&window, low);
    Ok(())
}

/// UI test helper: sets host dialog/fetch overrides and returns the recorded host calls (MEDIA_VIEWER_TEST_DATA only).
#[tauri::command]
fn test_host(
    window: tauri::WebviewWindow,
    answers: Option<Value>,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    native::test_host(answers)
}

fn trusted_page(url: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    match dev {
        Some(dev) => url.origin() == dev.origin(),
        None => url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none(),
    }
}

/// Dropped files: the page posts `morph-drop:<id>` with the File; WebView2 hands its path directly to Rust.
/// The page never sees or names a path.
#[cfg(windows)]
fn listen_for_drops(window: &tauri::WebviewWindow, dev: Option<tauri::Url>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut source = PWSTR::null();
            if args.Source(&mut source).is_err() {
                return Ok(());
            }
            let source = take_pwstr(source);
            let Ok(source_url) = tauri::Url::parse(&source) else { return Ok(()) };
            if !trusted_page(&source_url, dev.as_ref()) {
                return Ok(());
            }
            let mut message = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut message).is_err() {
                return Ok(());
            }
            let message = take_pwstr(message);
            let Some(id) = message.strip_prefix("morph-drop:") else { return Ok(()) };
            if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
                return Ok(());
            }
            let mut path = String::new();
            if let Ok(args) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
                if let Ok(objects) = args.AdditionalObjects() {
                    let mut count = 0u32;
                    let _ = objects.Count(&mut count);
                    if count > 0 {
                        if let Ok(file) = objects.GetValueAtIndex(0).and_then(|o| o.cast::<ICoreWebView2File>()) {
                            let mut value = PWSTR::null();
                            if file.Path(&mut value).is_ok() {
                                path = take_pwstr(value);
                            }
                        }
                    }
                }
            }
            native::remember_drop(id.to_string(), path);
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

/// A frame (the PDF viewer) may show the app's own media and nothing else from the web, this computer or a file.
#[cfg(windows)]
fn keep_frames_local(window: &tauri::WebviewWindow, media_port: u16, media_token: String) {
    use webview2_com::{take_pwstr, NavigationStartingEventHandler};
    use windows::core::PWSTR;

    let media = format!("http://127.0.0.1:{media_port}/m/{media_token}/");
    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            let scheme = uri.split(':').next().unwrap_or("").to_ascii_lowercase();
            let own = uri.starts_with(&media);
            if ["http", "https", "file", "ftp"].contains(&scheme.as_str()) && !own {
                args.SetCancel(true)?;
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_FrameNavigationStarting(&handler, &mut token);
    });
}

/// Where a UI test keeps the data of the window it opened.
pub fn test_data() -> Option<String> {
    std::env::var("MEDIA_VIEWER_TEST_DATA").ok().filter(|dir| !dir.is_empty())
}

/// UI tests run the real app next to whatever the person is doing : the window is
/// fully transparent, click-through, never activated, silent and not in the taskbar, and native.rs opens no dialog
/// or program. It is still a visible window to WebView2, so the page renders at its normal speed.
/// MEDIA_VIEWER_TEST_VISIBLE=1 or MEDIA_VIEWER_TEST_INTERACTIVE=1 shows a normal window.
pub fn quiet_test() -> bool {
    let set = |name: &str| std::env::var(name).is_ok_and(|value| value == "1");
    test_data().is_some()
        && !set("MEDIA_VIEWER_TEST_VISIBLE")
        && !set("MEDIA_VIEWER_TEST_INTERACTIVE")
}

#[cfg(windows)]
fn show_quietly(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows::core::Interface;
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::UI::WindowsAndMessaging::{SetLayeredWindowAttributes, LWA_ALPHA};

    window.with_webview(|webview| unsafe {
        if let Ok(core) = webview.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_8>()) {
            let _ = core.SetIsMuted(true);
        }
    })?;
    // Through tao, so the window keeps these when it is maximized; this also makes it a layered window.
    window.set_ignore_cursor_events(true)?;
    unsafe {
        // Only a window that is certainly transparent is shown.
        SetLayeredWindowAttributes(window.hwnd()?, COLORREF(0), 0, LWA_ALPHA)
            .map_err(|e| tauri::Error::Anyhow(e.into()))?;
    }
    window.show()
}

/// A crashed page process would leave a blank window; reload it (the data on disk is untouched).
#[cfg(windows)]
fn reload_after_crash(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;

    let _ = window.with_webview(move |webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(|sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            args.ProcessFailedKind(&mut kind)?;
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                sender.Reload()?;
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

/// WebView2 comes with Windows 11 and, through updates, with nearly every Windows 10; the installer fetches it when it
/// is missing, the portable version cannot.
#[cfg(windows)]
fn require_webview2() {
    use windows::core::{w, HSTRING};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};

    if tauri::webview_version().is_ok() {
        return;
    }
    if !quiet_test() {
        let text = HSTRING::from(
            "M:orph 需要 Microsoft Edge WebView2，這台電腦沒有安裝。\n\
             M:orph needs Microsoft Edge WebView2, which is not installed.\n\n\
             https://developer.microsoft.com/microsoft-edge/webview2/",
        );
        unsafe { MessageBoxW(None, &text, w!("M:orph"), MB_ICONERROR) };
    }
    std::process::exit(1);
}

fn main() {
    // R-640: this copy was started only to read an archive, apart from the window.
    if morph_core::run_as_reader() {
        return;
    }
    #[cfg(windows)]
    require_webview2();
    let test_data = test_data();
    let mut builder = tauri::Builder::default();
    // One copy for the person; UI tests run several copies, each with its own data.
    if test_data.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }
    builder
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("native-dialogs")
                .js_init_script(KEEP_NATIVE_DIALOGS)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        // Links are the app's business; the plugin would otherwise catch clicks on them in the page.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Mutex::new(Closing::default()))
        .manage(native::AppBackend::default())
        .invoke_handler(tauri::generate_handler![
            backend_ready,
            close_seen,
            close_window,
            window_close,
            workspace_read,
            workspace_update,
            library_request,
            explorer_request,
            explorer_subtitle_drop,
            page_decode_reply,
            memory_level,
            test_host
        ])
        .setup(move |app| {
            let media_token = uuid::Uuid::new_v4().simple().to_string();
            let dev = app.config().build.dev_url.clone().filter(|_| cfg!(debug_assertions));
            let mut allowed_origins = vec!["http://tauri.localhost".to_string()];
            if let Some(dev_url) = &dev {
                allowed_origins.push(dev_url.origin().ascii_serialization());
            }
            let app_for_media = app.handle().clone();
            let store_provider = Arc::new(move || app_for_media.state::<native::AppBackend>().store_pair());
            let media_host = Arc::new(native::TauriMediaHost { app: app.handle().clone() });
            let media_server = morph_core::media_server::MediaServer::start(
                media_token.clone(),
                allowed_origins,
                store_provider,
                media_host,
            )
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.message))?;
            let media_port = media_server.media_port();
            let decode_port = media_server.decode_port();
            let view_port = media_server.view_port();
            let media_base = media_server.media_base();
            app.state::<native::AppBackend>().set_media_base(media_base);
            app.manage(media_server);

            let backend_ready = start_backend(app, test_data.clone());
            app.manage(backend_ready);

            // WebView2 runs this in frames too; a frame must not see the media token.
            let script = format!(
                "if(window.top===window)window.__MORPH_SIDECAR__={{mediaToken:'{media_token}',mediaPort:{media_port},decodePort:{decode_port},viewPort:{view_port},test:{test}}};\n{ADAPTER}",
                test = test_data.is_some()
            );
            let dev_for_drops = dev.clone();
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("M:orph")
                .inner_size(1280.0, 850.0)
                .min_inner_size(760.0, 580.0)
                .decorations(false)
                .background_color(tauri::window::Color(0x20, 0x21, 0x24, 0xff))
                // HTML drag and drop stays the page's (cards, subtitles); Tauri's own file drop would take it over.
                .disable_drag_drop_handler()
                // No reload, print or find keys, no form autofill, no permissions.
                .browser_accelerator_keys(false)
                .general_autofill_enabled(false)
                .on_permission_request(|_, _| PermissionResponse::Deny)
                .initialization_script(&script)
                .on_navigation(move |url| trusted_page(url, dev.as_ref()))
                .on_new_window(|_, _| NewWindowResponse::Deny);
            if let Some(dir) = &test_data {
                // UI tests: the WebView2 profile stays inside the test's folder, or where the test says.
                let profile = std::env::var_os("MEDIA_VIEWER_TEST_WEBVIEW").map(PathBuf::from);
                window = window.data_directory(profile.unwrap_or_else(|| PathBuf::from(dir).join("webview")));
            }
            let quiet = quiet_test();
            if quiet {
                window = window
                    .visible(false)
                    .focused(false)
                    .focusable(false)
                    .skip_taskbar(true);
            }
            if test_data.is_some() {
                // wry's own defaults.
                let mut args = String::from(
                    "--autoplay-policy=no-user-gesture-required \
                     --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection",
                );
                if quiet {
                    // No pausing of a window nobody can see.
                    args += ",CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows \
                             --disable-renderer-backgrounding";
                }
                // For Playwright. WebView2's own environment variable does nothing on GitHub's runners.
                if let Some(port) = std::env::var("MEDIA_VIEWER_TEST_DEBUG_PORT")
                    .ok()
                    .and_then(|p| p.parse::<u16>().ok())
                {
                    args += &format!(" --remote-debugging-port={port}");
                }
                window = window.additional_browser_args(&args);
            }
            let window = window.build()?;
            #[cfg(windows)]
            if quiet {
                show_quietly(&window)?;
            }
            #[cfg(windows)]
            {
                listen_for_drops(&window, dev_for_drops);
                keep_frames_local(&window, media_port, media_token);
                reload_after_crash(&window);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if let WindowEvent::Resized(_) = event {
                sleep::window_resized(window);
            }
            if let WindowEvent::Destroyed = event {
                native::clear_page_decode();
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let closing = window.state::<Mutex<Closing>>();
                let mut closing = closing.lock().unwrap_or_else(|e| e.into_inner());
                if closing.allowed {
                    closing.allowed = false;
                    return;
                }
                if closing.asked.is_some_and(|asked| asked.elapsed() > CLOSE_ANSWER) {
                    return;
                }
                api.prevent_close();
                closing.asked.get_or_insert_with(Instant::now);
                if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                    // A minimized window may be asleep, and its page has to answer.
                    #[cfg(windows)]
                    sleep::wake(&webview);
                    let _ = webview.eval("window.__MORPH_CLOSE_REQUESTED__?.()");
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app: &AppHandle, event| {
            if let tauri::RunEvent::Exit = event {
                let ready = app.state::<BackendReady>();
                ready.ending.store(true, Ordering::SeqCst);
                // A second start from here on is told that the data is in use until shutdown writes finish.
                #[cfg(desktop)]
                tauri_plugin_single_instance::destroy(app);
                // Stop active scans and wait for in-flight record/settings/key writes + startup thread before releasing lockfile.
                morph_core::library::finish(Duration::from_secs(60));
                ready.wait_done(Duration::from_secs(10));
                native::clear_page_decode();
                let backend = app.state::<native::AppBackend>();
                backend.close();
                app.state::<morph_core::media_server::MediaServer>().stop();
                backend.release_lock();
            }
        });
}
