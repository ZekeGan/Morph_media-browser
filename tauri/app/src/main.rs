// R-628: the Tauri host. The app's main-process code runs in Node (tauri/sidecar, through electron/backend.ts),
// started here; the page reaches it over HTTP through adapter.js, and native work comes back here (native.rs).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native;

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const ADAPTER: &str = include_str!("../adapter.js");

struct Sidecar {
    child: Mutex<Option<Child>>,
    stdin: native::Replies,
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

/// node.exe and sidecar.mjs: bundled next to the app, or from the repository (tauri/prepare.mjs) during development.
fn sidecar_command(app: &tauri::App) -> (PathBuf, PathBuf) {
    let exe_dir = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let bundled_node = exe_dir.join("node.exe");
    if bundled_node.exists() {
        let script = app.path().resource_dir().unwrap().join("sidecar").join("sidecar.mjs");
        return (plain_path(bundled_node), plain_path(script));
    }
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    (dir.join("binaries/node-x86_64-pc-windows-msvc.exe"), dir.join("sidecar-dist/sidecar.mjs"))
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

fn start_sidecar(app: &tauri::App, token: &str) -> Result<(Child, native::Replies, u16), String> {
    let (node, script) = sidecar_command(app);
    let mut command = Command::new(node);
    command
        .arg("--no-warnings")
        .arg(script)
        .env("MORPH_TOKEN", token)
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
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let port = loop {
        let Some(Ok(line)) = lines.next() else {
            return Err("背景程序啟動失敗".into());
        };
        if let Some(port) = line.strip_prefix("MORPH_SIDECAR_PORT ") {
            break port.trim().parse::<u16>().map_err(|e| e.to_string())?;
        }
        if line.starts_with("MORPH_SIDECAR_ERROR electron") {
            return Err("M:orph 的 Electron 版正在使用同一份資料，請先關閉它。".into());
        }
    };
    let handle = app.handle().clone();
    let replies = stdin.clone();
    std::thread::spawn(move || {
        for line in lines.map_while(Result::ok) {
            native::handle_line(&handle, &replies, &line);
        }
    });
    Ok((child, stdin, port))
}

#[tauri::command]
fn toggle_devtools(window: tauri::WebviewWindow) {
    if window.is_devtools_open() {
        window.close_devtools();
    } else {
        window.open_devtools();
    }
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

fn trusted_page(url: &tauri::Url, dev: Option<&tauri::Url>) -> bool {
    match dev {
        Some(dev) => url.origin() == dev.origin(),
        None => url.scheme() == "http" && url.host_str() == Some("tauri.localhost"),
    }
}

/// Dropped files: the page posts `morph-drop:<id>` with the File; WebView2 gives it here with its path.
#[cfg(windows)]
fn listen_for_drops(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    let _ = window.with_webview(|webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = WebMessageReceivedEventHandler::create(Box::new(|sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
            let mut message = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut message).is_err() {
                return Ok(());
            }
            let message = take_pwstr(message);
            let Some(id) = message.strip_prefix("morph-drop:") else { return Ok(()) };
            if id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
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
            let reply = serde_json::json!({ "morphDrop": id, "path": path }).to_string();
            let _ = sender.PostWebMessageAsJson(&windows::core::HSTRING::from(reply));
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

fn main() {
    let test_data = std::env::var("MEDIA_VIEWER_TEST_DATA").ok().filter(|dir| !dir.is_empty());
    let mut builder = tauri::Builder::default();
    // Like Electron's single-instance lock; UI tests run several copies, each with its own data.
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
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Mutex::new(Closing::default()))
        .invoke_handler(tauri::generate_handler![toggle_devtools, close_window])
        .setup(move |app| {
            let token = uuid::Uuid::new_v4().simple().to_string();
            let (child, stdin, port) = match start_sidecar(app, &token) {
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
            app.manage(Sidecar { child: Mutex::new(Some(child)), stdin });

            let script = format!("window.__MORPH_SIDECAR__={{port:{port},token:'{token}'}};\n{ADAPTER}");
            let dev = app.config().build.dev_url.clone().filter(|_| cfg!(debug_assertions));
            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("M:orph")
                .inner_size(1280.0, 850.0)
                .min_inner_size(760.0, 580.0)
                .decorations(false)
                .background_color(tauri::window::Color(0x20, 0x21, 0x24, 0xff))
                // HTML drag and drop stays the page's (cards, subtitles); Tauri's own file drop would take it over.
                .disable_drag_drop_handler()
                .initialization_script(&script)
                .on_navigation(move |url| trusted_page(url, dev.as_ref()))
                .on_new_window(|_, _| NewWindowResponse::Deny);
            if let Some(dir) = &test_data {
                // UI tests: the WebView2 profile stays inside the test's folder.
                window = window.data_directory(PathBuf::from(dir).join("webview"));
            }
            let window = window.build()?;
            #[cfg(windows)]
            listen_for_drops(&window);
            Ok(())
        })
        .on_window_event(|window, event| {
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
                    let _ = webview.eval("window.__MORPH_CLOSE_REQUESTED__?.()");
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app: &AppHandle, event| {
            if let tauri::RunEvent::Exit = event {
                let sidecar = app.state::<Sidecar>();
                let child = sidecar.child.lock().unwrap().take();
                if let Some(mut child) = child {
                    // Closing stdin lets the sidecar end on its own; one that does not is stopped.
                    sidecar.stdin.lock().unwrap().take();
                    let deadline = Instant::now() + Duration::from_secs(3);
                    while Instant::now() < deadline {
                        if let Ok(Some(_)) = child.try_wait() {
                            return;
                        }
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    let _ = child.kill();
                }
            }
        });
}
