// R-626 spike: a Tauri window around the existing renderer. The main-process code still runs in Node
// (spike/sidecar), started here; the page reaches it through spike/tauri/adapter.js.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

const ADAPTER: &str = include_str!("../adapter.js");

struct Sidecar(Mutex<Option<Child>>);

/// Tauri may hand out \\?\D:\... paths; Node cannot start a script from one.
fn plain_path(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) => PathBuf::from(rest),
        None => path,
    }
}

/// node.exe and sidecar.mjs: bundled next to the app, or from the repository during development.
fn sidecar_command(app: &tauri::App) -> (PathBuf, PathBuf) {
    let exe_dir = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let bundled_node = exe_dir.join("node.exe");
    if bundled_node.exists() {
        let script = app.path().resource_dir().unwrap().join("sidecar").join("sidecar.mjs");
        return (plain_path(bundled_node), plain_path(script));
    }
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
    (PathBuf::from("node"), repo.join("spike/sidecar/dist/sidecar.mjs"))
}

fn start_sidecar(app: &tauri::App, data: &PathBuf, token: &str) -> (Child, u16) {
    let (node, script) = sidecar_command(app);
    let mut command = Command::new(node);
    command
        .arg("--no-warnings")
        .arg(script)
        .env("MORPH_SPIKE_TOKEN", token)
        .env("MORPH_SPIKE_DATA", data)
        .env("MORPH_VERSION", app.package_info().version.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().expect("cannot start the Node sidecar");
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let port = loop {
        let line = lines.next().expect("sidecar exited before it was ready").unwrap();
        if let Some(port) = line.strip_prefix("MORPH_SIDECAR_PORT ") {
            break port.trim().parse::<u16>().expect("bad sidecar port");
        }
    };
    // Keep draining stdout so the sidecar never blocks on a full pipe.
    std::thread::spawn(move || for _ in lines {});
    (child, port)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            // Spike data is kept apart from the real %APPDATA%\morph.
            let data = match std::env::var("MORPH_SPIKE_DATA") {
                Ok(dir) => PathBuf::from(dir),
                Err(_) => app.path().app_local_data_dir()?.join("spike-data"),
            };
            std::fs::create_dir_all(&data)?;
            let token = uuid::Uuid::new_v4().simple().to_string();
            let (child, port) = start_sidecar(app, &data, &token);
            app.manage(Sidecar(Mutex::new(Some(child))));

            let script = format!(
                "window.__MORPH_SIDECAR__={{port:{port},token:'{token}'}};\n{ADAPTER}"
            );
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("M:orph")
                .inner_size(1280.0, 850.0)
                .min_inner_size(760.0, 580.0)
                .decorations(false)
                .initialization_script(&script)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(mut child) = app.state::<Sidecar>().0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}
