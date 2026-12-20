// R-628: the Tauri host. The app's main-process code runs in Node (src/backend/sidecar, through src/backend/backend.ts),
// started here; the page reaches it over HTTP through adapter.js, and native work comes back here (native.rs).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native;
#[cfg(windows)]
mod sleep;

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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

struct Sidecar {
    child: Mutex<Option<Child>>,
    stdin: native::Replies,
    // Set when the app ends, so the end of the sidecar is expected.
    ending: Arc<AtomicBool>,
    // Media, channels, control; none until it listens.
    ports: watch::Receiver<Option<Vec<u16>>>,
}

// A close the page has not answered within this time closes anyway (a page that hangs must not keep the window).
const CLOSE_ANSWER: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Closing {
    allowed: bool,
    asked: Option<Instant>,
}

/// Tauri may hand out \\?\D:\... paths; Node cannot start a script from one.
fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => path,
    }
}

/// node.exe and sidecar.mjs next to the program. For `pnpm dev` the build copies them to rust/target/debug, so an open
/// development window does not keep scripts/prepare-tauri.mjs from writing new ones.
fn sidecar_command(app: &tauri::App) -> (PathBuf, PathBuf) {
    let node = std::env::current_exe().unwrap().parent().unwrap().join("node.exe");
    let script = app.path().resource_dir().unwrap().join("sidecar").join("sidecar.mjs");
    (plain_path(node), plain_path(script))
}

#[cfg(windows)]
fn system_languages() -> String {
    use windows::core::PWSTR;
    use windows::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    unsafe {
        let (mut count, mut size) = (0u32, 0u32);
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, None, &mut size).is_err() {
            return String::new();
        }
        let mut buffer = vec![0u16; size as usize];
        if GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, Some(PWSTR(buffer.as_mut_ptr())), &mut size)
            .is_err()
        {
            return String::new();
        }
        String::from_utf16_lossy(&buffer)
            .split('\0')
            .filter(|name| !name.is_empty())
            .collect::<Vec<_>>()
            .join(",")
    }
}

/// Starts Node; the window opens meanwhile (R-633), and the page waits for the ports (sidecar_ports).
fn start_sidecar(app: &tauri::App, token: &str, media_token: &str, media_base: &str) -> Result<Sidecar, String> {
    let (node, script) = sidecar_command(app);
    let mut command = Command::new(node);
    command
        .arg("--no-warnings")
        .arg(script)
        // Options meant for the user's own Node must not change ours.
        .env_remove("NODE_OPTIONS")
        .env_remove("MORPH_DEV_URL")
        .env("MORPH_TOKEN", token)
        .env("MORPH_MEDIA_TOKEN", media_token)
        .env("MORPH_MEDIA_BASE", media_base)
        .env("MORPH_VERSION", app.package_info().version.to_string())
        .env("MORPH_LANGUAGES", system_languages())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    if let Some(url) = app.config().build.dev_url.as_ref().filter(|_| cfg!(debug_assertions)) {
        command.env("MORPH_DEV_URL", url.to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|e| format!("無法啟動 Node：{e}"))?;
    let stdin: native::Replies = Arc::new(Mutex::new(child.stdin.take()));
    let lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let ending = Arc::new(AtomicBool::new(false));
    let (ready, ports) = watch::channel(None);
    let (handle, replies, expected) = (app.handle().clone(), stdin.clone(), ending.clone());
    std::thread::spawn(move || {
        let mut problem = "背景程序啟動失敗，M:orph 會關閉。";
        for line in lines.map_while(Result::ok) {
            if let Some(list) = line.strip_prefix("MORPH_SIDECAR_PORTS ") {
                let ports: Vec<u16> = list.split_whitespace().filter_map(|port| port.parse().ok()).collect();
                if ports.len() == 3 {
                    problem = "背景程序意外停止，M:orph 會關閉。請重新開啟。";
                    ready.send_replace(Some(ports));
                }
            } else if line.starts_with("MORPH_SIDECAR_ERROR in-use") {
                problem = "另一個 M:orph 正在使用同一份資料，請先關閉它。";
            } else {
                // The sidecar asks for DPAPI and hidden folders before it can listen.
                native::handle_line(&handle, &replies, &line);
            }
        }
        // Without the sidecar nothing in the window works; say so instead of leaving it open.
        if !expected.load(Ordering::SeqCst) {
            if !quiet_test() {
                handle.dialog().message(problem).title("M:orph").kind(MessageDialogKind::Error).blocking_show();
            }
            handle.exit(1);
        }
    });
    Ok(Sidecar { child: Mutex::new(Some(child)), stdin, ending, ports })
}

/// The sidecar's ports - media, channels, control - as soon as it listens. The page asks once at its start; it has the
/// tokens already, and a port alone opens nothing.
#[tauri::command]
async fn sidecar_ports(sidecar: tauri::State<'_, Sidecar>) -> Result<Vec<u16>, String> {
    let mut ports = sidecar.ports.clone();
    let ready = ports.wait_for(Option::is_some).await.map_err(|e| e.to_string())?;
    Ok(ready.clone().unwrap_or_default())
}

// The page received the close request: from here it may take as long as its dialogs do.
#[tauri::command]
fn close_seen(closing: tauri::State<Mutex<Closing>>) {
    closing.lock().unwrap().asked = None;
}

// The page's answer to a close request (adapter.js __MORPH_CLOSE_REQUESTED__): close, or keep the window.
#[tauri::command]
fn close_window(window: tauri::WebviewWindow, closing: tauri::State<Mutex<Closing>>, allow: bool) {
    let mut closing = closing.lock().unwrap();
    closing.asked = None;
    if allow {
        closing.allowed = true;
        drop(closing);
        let _ = window.close();
    }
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

/// R-660: answers `library:request` directly from the Rust shell without going through the Node sidecar.
#[tauri::command]
async fn library_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    verify_main_window(&window)?;
    let dispatcher = backend.dispatcher()?;
    let host = native::TauriLibraryHost {
        app: app.clone(),
        settings_store: dispatcher.settings_store().to_string(),
    };
    tokio::task::spawn_blocking(move || {
        let on_progress = |progress: serde_json::Value| {
            let _ = app.emit_to("main", "library:progress", progress);
        };
        let on_idle = || {
            #[cfg(windows)]
            if let Some(win) = app.get_webview_window("main") {
                sleep::wake(&win);
            }
            let _ = app.emit_to("main", "window:closeWhenIdle", serde_json::Value::Null);
        };
        dispatcher
            .dispatch(&request, &host, &on_progress, &on_idle)
            .map_err(|failure| failure.message)
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-661: answers `explorer:request` directly from the Rust shell without going through the Node sidecar.
#[tauri::command]
async fn explorer_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    verify_main_window(&window)?;
    let (explorer, settings_store, media_base) = backend.explorer()?;
    let host = Arc::new(native::TauriExplorerHost {
        app: app.clone(),
        settings_store,
        media_base,
    });
    tokio::task::spawn_blocking(move || {
        let on_idle = || {
            #[cfg(windows)]
            if let Some(win) = app.get_webview_window("main") {
                sleep::wake(&win);
            }
            let _ = app.emit_to("main", "window:closeWhenIdle", serde_json::Value::Null);
        };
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
    row_id: String,
    drop_id: String,
) -> Result<serde_json::Value, String> {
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
    };
    tokio::task::spawn_blocking(move || {
        let file = native::take_drop(&drop_id);
        if file.is_empty() {
            return Err("需由檔案總管拖入實際字幕檔".to_string());
        }
        let on_idle = || {
            #[cfg(windows)]
            if let Some(win) = app.get_webview_window("main") {
                sleep::wake(&win);
            }
            let _ = app.emit_to("main", "window:closeWhenIdle", serde_json::Value::Null);
        };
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

/// UI test helper: sets host dialog/fetch overrides and returns the recorded host calls (MEDIA_VIEWER_TEST_DATA only).
#[tauri::command]
fn test_host(
    window: tauri::WebviewWindow,
    answers: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    verify_main_window(&window)?;
    native::test_host(answers)
}

fn trusted_page(url: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    match dev {
        Some(dev) => url.origin() == dev.origin(),
        None => url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none(),
    }
}

/// Dropped files: the page posts `morph-drop:<id>` with the File; WebView2 gives it here with its path, which goes
/// to the sidecar only. The page never sees or names a path.
#[cfg(windows)]
fn listen_for_drops(window: &tauri::WebviewWindow, replies: native::Replies, dev: Option<tauri::Url>) {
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
            native::remember_drop(id.to_string(), path.clone());
            native::send(&replies, &serde_json::json!({ "drop": id, "path": path }));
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
    use windows::Win32::UI::WindowsAndMessaging::{
        SetLayeredWindowAttributes, LWA_ALPHA,
    };

    window.with_webview(|webview| unsafe {
        if let Ok(core) = webview.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_8>()) {
            let _ = core.SetIsMuted(true);
        }
    })?;
    // Through tao, so the window keeps these when it is maximized; this also makes it a layered window.
    window.set_ignore_cursor_events(true)?;
    unsafe {
        // Only a window that is certainly transparent is shown.
        SetLayeredWindowAttributes(window.hwnd()?, COLORREF(0), 0, LWA_ALPHA).map_err(|e| tauri::Error::Anyhow(e.into()))?;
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

    let _ = window.with_webview(|webview| unsafe {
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
            tauri::plugin::Builder::<tauri::Wry>::new("native-dialogs").js_init_script(KEEP_NATIVE_DIALOGS).build(),
        )
        .plugin(tauri_plugin_dialog::init())
        // Links are the app's business; the plugin would otherwise catch clicks on them in the page.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Mutex::new(Closing::default()))
        .manage(native::AppBackend::default())
        .invoke_handler(tauri::generate_handler![
            close_seen,
            close_window,
            sidecar_ports,
            library_request,
            explorer_request,
            explorer_subtitle_drop,
            page_decode_reply,
            test_host
        ])
        .setup(move |app| {
            let token = uuid::Uuid::new_v4().simple().to_string();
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
            let media_base = media_server.media_base();
            app.state::<native::AppBackend>().set_media_base(media_base.clone());
            app.manage(media_server);

            let sidecar = match start_sidecar(app, &token, &media_token, &media_base) {
                Ok(started) => started,
                Err(error) => {
                    app.dialog()
                        .message(error)
                        .title("M:orph")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    std::process::exit(1);
                }
            };
            let replies = sidecar.stdin.clone();
            app.manage(sidecar);

            // WebView2 runs this in frames too; a frame must not see the tokens.
            let script = format!(
                "if(window.top===window)window.__MORPH_SIDECAR__={{token:'{token}',mediaToken:'{media_token}',mediaPort:{media_port},decodePort:{decode_port},test:{test}}};\n{ADAPTER}",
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
                if let Some(port) = std::env::var("MEDIA_VIEWER_TEST_DEBUG_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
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
                listen_for_drops(&window, replies, dev_for_drops);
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
                let mut closing = closing.lock().unwrap();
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
                let sidecar = app.state::<Sidecar>();
                sidecar.ending.store(true, Ordering::SeqCst);
                // A second start from here on is told that the data is in use, instead of waiting for this window.
                #[cfg(desktop)]
                tauri_plugin_single_instance::destroy(app);
                // The records are written in this very program. The sidecar lives until that is done: it keeps the data
                // locked, so that no other M:orph starts in between.
                morph_core::library::finish(Duration::from_secs(60));
                native::clear_page_decode();
                app.state::<native::AppBackend>().close();
                app.state::<morph_core::media_server::MediaServer>().stop();
                let child = sidecar.child.lock().unwrap().take();
                if let Some(mut child) = child {
                    // Closing stdin ends the sidecar once its writes are done. One that needs longer is left to finish
                    // on its own (it gives up after a minute) and keeps the data locked until then.
                    // A thread still writing to a sidecar that hangs holds the lock, and must not hold up the end.
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while Instant::now() < deadline {
                        if let Ok(mut stdin) = sidecar.stdin.try_lock() {
                            stdin.take();
                        }
                        if let Ok(Some(_)) = child.try_wait() {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(50));
                    }
                }
            }
        });
}
