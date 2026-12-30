// R-628 / R-660..R-663: native host operations (dialogs, clipboard, opener, video thumbnails, page decode)
// and shared in-process AppBackend state for the Tauri shell.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use morph_core::app_data::LockFile;
use morph_core::error_log;
use morph_core::explorer_dispatch::{ExplorerDispatcher, ExplorerHost};
use morph_core::host::Failure;
use morph_core::library_dispatch::{ActivityTracker, LibraryDispatcher, LibraryHost};
use morph_core::media_server::{MediaHost, MediaWarmHandle};
use morph_core::native_text::text as native_text;
use morph_core::requests::{self, WorkspaceCommand};
use morph_core::sources::net;
use morph_core::thumbnail;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

/// R-660..R-663: shared backend state in the Tauri shell, initialized directly by Rust at startup.
#[derive(Default)]
pub struct AppBackend {
    lock: Mutex<Option<LockFile>>,
    user_data: Mutex<Option<PathBuf>>,
    library_store: Mutex<Option<String>>,
    settings_store: Mutex<Option<String>>,
    media_base: Mutex<String>,
    startup_error: Mutex<Option<String>>,
    recovered: Mutex<Vec<String>>,
    activity: Arc<ActivityTracker>,
    dispatcher: Mutex<Option<Arc<LibraryDispatcher>>>,
    explorer: Mutex<Option<Arc<ExplorerDispatcher>>>,
}

impl AppBackend {
    pub fn set_lock(&self, lock: LockFile) {
        *self.lock.lock().unwrap_or_else(|e| e.into_inner()) = Some(lock);
    }

    pub fn release_lock(&self) {
        self.lock.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    pub fn set_library_store(&self, store: String, user_data: Option<PathBuf>) {
        *self.library_store.lock().unwrap_or_else(|e| e.into_inner()) = Some(store);
        if let Some(dir) = user_data {
            *self.user_data.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir);
        }
    }

    pub fn set_settings_store(&self, store: String) {
        *self.settings_store.lock().unwrap_or_else(|e| e.into_inner()) = Some(store);
    }

    pub fn set_media_base(&self, base: String) {
        *self.media_base.lock().unwrap_or_else(|e| e.into_inner()) = base;
    }

    pub fn media_base(&self) -> String {
        self.media_base.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn locale(&self) -> String {
        self.settings_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_deref()
            .map(morph_core::settings::locale)
            .unwrap_or_else(|| "zh-TW".to_string())
    }

    pub fn store_pair(&self) -> Option<(String, PathBuf)> {
        let store = self.library_store.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
        let dir = self.user_data.lock().unwrap_or_else(|e| e.into_inner()).clone()?;
        Some((store, dir))
    }

    pub fn set_startup_error(&self, error: String) {
        *self.startup_error.lock().unwrap_or_else(|e| e.into_inner()) =
            if error.is_empty() { None } else { Some(error.clone()) };
        if let Some(dispatcher) = self.dispatcher.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            dispatcher.set_startup_error(error);
        }
    }

    pub fn set_recovered(&self, messages: Vec<String>) {
        *self.recovered.lock().unwrap_or_else(|e| e.into_inner()) = messages.clone();
        if let Some(dispatcher) = self.dispatcher.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            dispatcher.set_recovered(messages);
        }
    }

    pub fn workspace_read(&self, on_idle: &dyn Fn()) -> Result<Value, String> {
        let _guard = self.activity.enter(false, on_idle);
        let lib_store = self
            .library_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let settings_store = self
            .settings_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let lib = morph_core::library::get(&lib_store).map_err(|e| e.message)?;
        let ids_owned = lib.project_ids();
        let ids: Vec<&str> = ids_owned.iter().map(String::as_str).collect();
        morph_core::settings::read(&settings_store, &ids).map_err(|e| e.message)
    }

    pub fn workspace_update(&self, command: &Value, on_idle: &dyn Fn()) -> Result<Value, String> {
        requests::read::<WorkspaceCommand>(command).map_err(|e| e.message)?;
        let _guard = self.activity.enter(false, on_idle);
        let lib_store = self
            .library_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let settings_store = self
            .settings_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let lib = morph_core::library::get(&lib_store).map_err(|e| e.message)?;
        let ids_owned = lib.project_ids();
        let ids: Vec<&str> = ids_owned.iter().map(String::as_str).collect();
        morph_core::settings::update(&settings_store, command, &ids).map_err(|e| e.message)
    }

    pub fn dispatcher(&self) -> Result<Arc<LibraryDispatcher>, String> {
        let mut slot = self.dispatcher.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = slot.as_ref() {
            return Ok(existing.clone());
        }
        let lib = self
            .library_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let settings = self
            .settings_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let dispatcher = Arc::new(LibraryDispatcher::with_activity(lib, settings, self.activity.clone()));
        if let Some(err) = self.startup_error.lock().unwrap_or_else(|e| e.into_inner()).clone() {
            dispatcher.set_startup_error(err);
        }
        let rec = std::mem::take(&mut *self.recovered.lock().unwrap_or_else(|e| e.into_inner()));
        if !rec.is_empty() {
            dispatcher.set_recovered(rec);
        }
        *slot = Some(dispatcher.clone());
        Ok(dispatcher)
    }

    pub fn explorer(&self) -> Result<(Arc<ExplorerDispatcher>, String, String), String> {
        let settings = self
            .settings_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let media_base = self.media_base();
        let mut slot = self.explorer.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = slot.as_ref() {
            return Ok((existing.clone(), settings, media_base));
        }
        let lib = self
            .library_store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let user_data = self
            .user_data
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or_else(|| "後端尚未就緒".to_string())?;
        let explorer = ExplorerDispatcher::new(lib, settings.clone(), user_data, self.activity.clone());
        *slot = Some(explorer.clone());
        Ok((explorer, settings, media_base))
    }

    pub fn close_request(&self) -> &'static str {
        let lib = self.library_store.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
        self.activity.close_request(&lib)
    }

    pub fn close(&self) {
        if let Some(explorer) = self.explorer.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            explorer.close();
        }
    }
}

/// Dropped files from WebView2 (window.rs listen_for_drops): path never goes to the renderer.
struct DropStore {
    entries: Mutex<HashMap<String, (String, Instant)>>,
    cond: Condvar,
}

static DROPS: LazyLock<DropStore> =
    LazyLock::new(|| DropStore { entries: Mutex::new(HashMap::new()), cond: Condvar::new() });

pub fn remember_drop(id: String, path: String) {
    let now = Instant::now();
    let mut map = DROPS.entries.lock().unwrap();
    map.retain(|_, (_, at)| now.duration_since(*at) < Duration::from_secs(10));
    while map.len() >= 64 {
        let Some(oldest) = map.iter().min_by_key(|(_, (_, at))| *at).map(|(k, _)| k.clone()) else {
            break;
        };
        map.remove(&oldest);
    }
    map.insert(id, (path, now));
    DROPS.cond.notify_all();
}

pub fn take_drop(id: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut map = DROPS.entries.lock().unwrap();
    loop {
        if let Some((path, _)) = map.remove(id) {
            return path;
        }
        let Some(left) = deadline.checked_duration_since(Instant::now()) else {
            return String::new();
        };
        let (next, waited) = DROPS.cond.wait_timeout(map, left).unwrap();
        map = next;
        if waited.timed_out() {
            return map.remove(id).map(|(p, _)| p).unwrap_or_default();
        }
    }
}

static PROTOCOLS: LazyLock<Mutex<HashMap<String, (bool, Instant)>>> = LazyLock::new(Mutex::default);

fn protocol_ready(scheme: &str) -> bool {
    let valid = !scheme.is_empty()
        && scheme.as_bytes()[0].is_ascii_alphabetic()
        && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'));
    if !valid {
        return false;
    }
    let now = Instant::now();
    if let Some(&(ready, checked)) = PROTOCOLS.lock().unwrap().get(scheme) {
        if now.duration_since(checked) < Duration::from_secs(10) {
            return ready;
        }
    }
    let reg_exe = std::env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32").join("reg.exe"))
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows\System32\reg.exe"));
    let mut cmd = Command::new(reg_exe);
    cmd.args(["query", &format!("HKCR\\{scheme}"), "/v", "URL Protocol"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let ready = match cmd.spawn() {
        Ok(mut child) => {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => break status.success(),
                    Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break false;
                    }
                }
            }
        }
        Err(_) => false,
    };
    PROTOCOLS.lock().unwrap().insert(scheme.to_string(), (ready, now));
    ready
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as f64
}

pub struct TauriExplorerHost {
    pub app: AppHandle,
    pub settings_store: String,
    pub media_base: String,
    pub warm: MediaWarmHandle,
}

impl ExplorerHost for TauriExplorerHost {
    fn version(&self) -> String {
        self.app.package_info().version.to_string()
    }

    fn locale(&self) -> String {
        morph_core::settings::locale(&self.settings_store)
    }

    fn media_base(&self) -> String {
        self.media_base.clone()
    }

    fn home_dir(&self) -> PathBuf {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_default()
    }

    fn choose(&self, kind: &str, initial_path: Option<&str>) -> Result<Option<String>, Failure> {
        let mut args = serde_json::Map::new();
        if let Some(p) = initial_path.filter(|s| !s.is_empty()) {
            args.insert("defaultPath".into(), json!(p));
        }
        if kind == "folder" {
            let val = run(&self.app, "chooseFolder", &Value::Object(args))?;
            return Ok(val.as_str().map(String::from));
        }
        if kind != "file" {
            let loc = self.locale();
            let name = native_text(if kind == "subtitle" { "字幕" } else { "程式" }, &loc);
            let exts: &[&str] = match kind {
                "game" => &["exe", "swf"],
                "exe" => &["exe"],
                _ => &["srt", "vtt", "ass", "ssa"],
            };
            args.insert("filters".into(), json!([{ "name": name, "extensions": exts }]));
        }
        let val = run(&self.app, "chooseFile", &Value::Object(args))?;
        Ok(val.as_str().map(String::from))
    }

    fn open_path(&self, file: &str) -> Result<String, Failure> {
        let val = run(&self.app, "openPath", &json!({ "path": file }))?;
        Ok(val.as_str().unwrap_or("").to_string())
    }

    fn reveal(&self, file: &str) -> Result<(), Failure> {
        if let Err(err) = run(&self.app, "reveal", &json!({ "path": file })) {
            error_log::note("reveal", &err);
        }
        Ok(())
    }

    fn open_external(&self, url: &str) -> Result<(), Failure> {
        run(&self.app, "openUrl", &json!({ "url": url }))?;
        Ok(())
    }

    fn launch(
        &self,
        file: &str,
        args: &[String],
        played_folder: Option<String>,
        settings_store: String,
    ) -> Result<(), Failure> {
        let mut cmd = Command::new(file);
        cmd.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        if let Some(parent) = Path::new(file).parent() {
            cmd.current_dir(parent);
        }
        let mut child = cmd.spawn().map_err(|e| Failure::from(e.to_string()))?;
        if let Some(folder_id) = played_folder {
            let started = now_ms();
            std::thread::spawn(move || {
                if child.wait().is_ok() {
                    morph_core::settings::record_play(&settings_store, &folder_id, started, now_ms());
                }
            });
        }
        Ok(())
    }

    fn protocol_ready(&self, scheme: &str) -> bool {
        protocol_ready(scheme)
    }

    fn on_subtitle_progress(&self, progress: Value) {
        let _ = self.app.emit_to("main", "explorer:subtitleProgress", progress);
    }

    fn warm_thumbnails(&self, row_ids: Vec<String>) -> Result<(), Failure> {
        self.warm.warm_thumbnails(row_ids)
    }
}

/// R-662: page-side image decoding fallback (AVIF/BMP/ICO) over Tauri events.
const MAX_PAGE_DECODE: usize = 64;
static PAGE_DECODE: LazyLock<Mutex<HashMap<String, mpsc::Sender<Result<Vec<u8>, Failure>>>>> =
    LazyLock::new(Mutex::default);

pub fn clear_page_decode() {
    let mut map = PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner());
    for (_, tx) in map.drain() {
        let _ = tx.send(Err("視窗已關閉".into()));
    }
}

pub fn page_decode_reply(id: &str, value: Option<&str>, error: Option<&str>) {
    let sender = PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    if let Some(tx) = sender {
        let result = if let Some(err) = error.filter(|e| !e.is_empty()) {
            Err(Failure::from(err))
        } else if let Some(b64) = value {
            morph_core::thumb_cache::decode_base64_jpeg(b64)
        } else {
            Err("縮圖解碼失敗".into())
        };
        let _ = tx.send(result);
    }
}

pub struct TauriMediaHost {
    pub app: AppHandle,
}

impl MediaHost for TauriMediaHost {
    fn video_thumbnail(&self, file: &Path) -> Result<Vec<u8>, Failure> {
        let (width, height, bgra) = windows_native::shell_thumbnail(file, 480)?;
        Ok(thumbnail::jpeg_from_bgra(&bgra, width as u32, height as u32)?)
    }

    fn decode_image(&self, url: &str, edge: u32) -> Result<Vec<u8>, Failure> {
        self.decode_image_cancelable(url, edge, &|| false)
    }

    fn decode_image_cancelable(
        &self,
        url: &str,
        edge: u32,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Vec<u8>, Failure> {
        if cancelled() {
            return Err("縮圖解碼失敗".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::channel();
        {
            let mut map = PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner());
            if map.len() >= MAX_PAGE_DECODE {
                return Err("圖片解碼器尚未就緒".into());
            }
            map.insert(id.clone(), tx);
        }
        if self.app.emit_to("main", "page:decodeImage", json!({ "id": id, "url": url, "edge": edge })).is_err() {
            PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            return Err("圖片解碼器尚未就緒".into());
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if cancelled() {
                PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                return Err("縮圖解碼失敗".into());
            }
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                return Err("縮圖解碼失敗".into());
            };
            match rx.recv_timeout(rem.min(Duration::from_millis(200))) {
                Ok(result) => return result,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    PAGE_DECODE.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                    return Err("縮圖解碼失敗".into());
                }
            }
        }
    }
}

/// UI test host overrides & call log (MEDIA_VIEWER_TEST_DATA only).
#[derive(Default)]
struct TestHost {
    answers: HashMap<String, Value>,
    log: Vec<Value>,
    pages: Vec<(String, Value)>,
}

static TEST_HOST: LazyLock<Mutex<TestHost>> = LazyLock::new(Mutex::default);

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3f) as usize] as char } else { '=' });
    }
    out
}

fn answer_test_net(question: &Value) {
    let net_msg = &question["net"];
    let id = net_msg["id"].as_str().unwrap_or("");
    if let Some(url) = net_msg["url"].as_str() {
        let matched = TEST_HOST
            .lock()
            .unwrap()
            .pages
            .iter()
            .find(|(start, _)| url.starts_with(start.as_str()))
            .map(|(_, body)| body.clone());
        let (status, body) = match matched {
            // { "base64": … } is a file (a cover); anything else is sent as JSON.
            Some(body) => match body["base64"].as_str() {
                Some(file) => (200, file.to_string()),
                None => (200, encode_base64(body.to_string().as_bytes())),
            },
            None => (404, String::new()),
        };
        let _ = net::reply(&json!({ "id": id, "status": status, "body": body }));
    } else {
        let _ = net::reply(&json!({ "id": id, "addresses": ["93.184.216.34"] }));
    }
}

pub fn test_host(answers: Option<Value>) -> Result<Value, String> {
    if crate::window::test_data().is_none() {
        return Err("forbidden".into());
    }
    let mut install_net = false;
    let log = {
        let mut state = TEST_HOST.lock().unwrap();
        if let Some(map) = answers.as_ref().and_then(Value::as_object) {
            for (op, value) in map {
                if op == "fetch" {
                    let pages = value
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|pair| {
                            let arr = pair.as_array()?;
                            Some((arr.first()?.as_str()?.to_string(), arr.get(1)?.clone()))
                        })
                        .collect();
                    state.pages = pages;
                    install_net = true;
                } else {
                    state.answers.insert(op.clone(), value.clone());
                }
            }
        }
        json!(state.log)
    };
    if install_net {
        net::ask_instead(&json!({}), Box::new(answer_test_net));
    }
    Ok(log)
}

pub struct TauriLibraryHost {
    pub app: AppHandle,
    pub settings_store: String,
}

impl LibraryHost for TauriLibraryHost {
    fn version(&self) -> String {
        self.app.package_info().version.to_string()
    }

    fn locale(&self) -> String {
        morph_core::settings::locale(&self.settings_store)
    }

    fn choose_folder(&self, title: Option<&str>, create: bool) -> Result<Option<String>, Failure> {
        let mut args = serde_json::Map::new();
        if let Some(title) = title {
            args.insert("title".into(), json!(title));
        }
        if create {
            args.insert("create".into(), json!(true));
        }
        let val = run(&self.app, "chooseFolder", &Value::Object(args))?;
        Ok(val.as_str().map(String::from))
    }

    fn choose_file(&self, filter_name: &str, extensions: &[&str]) -> Result<Option<String>, Failure> {
        let args = json!({ "filters": [{ "name": filter_name, "extensions": extensions }] });
        let val = run(&self.app, "chooseFile", &args)?;
        Ok(val.as_str().map(String::from))
    }

    fn write_clipboard(&self, text: &str) -> Result<(), Failure> {
        if let Err(err) = run(&self.app, "clipboard", &json!({ "text": text })) {
            error_log::note("clipboard", &err);
        }
        Ok(())
    }

    fn open_path(&self, path: &str) -> Result<String, Failure> {
        let val = run(&self.app, "openPath", &json!({ "path": path }))?;
        Ok(val.as_str().unwrap_or("").to_string())
    }
}

fn text(args: &Value, key: &str) -> String {
    args[key].as_str().unwrap_or("").to_string()
}

fn path_arg(args: &Value, key: &str) -> Result<PathBuf, String> {
    let value = text(args, key);
    let path = PathBuf::from(&value);
    if value.is_empty() || !path.is_absolute() {
        return Err("無效的路徑".into());
    }
    Ok(path)
}

fn file_dialog(app: &AppHandle, args: &Value) -> FileDialogBuilder<tauri::Wry> {
    let mut dialog = app.dialog().file();
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let title = text(args, "title");
    if !title.is_empty() {
        dialog = dialog.set_title(title);
    }
    let start = text(args, "defaultPath");
    if !start.is_empty() {
        let start = Path::new(&start);
        if start.is_dir() {
            dialog = dialog.set_directory(start);
        } else if let Some(parent) = start.parent().filter(|parent| parent.is_dir()) {
            dialog = dialog.set_directory(parent);
        }
    }
    if let Some(filters) = args["filters"].as_array() {
        for filter in filters {
            let extensions: Vec<&str> = filter["extensions"]
                .as_array()
                .map(|list| list.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            dialog = dialog.add_filter(filter["name"].as_str().unwrap_or(""), &extensions);
        }
    }
    dialog
}

fn chosen(path: Option<tauri_plugin_dialog::FilePath>) -> Value {
    path.and_then(|path| path.into_path().ok()).map(|path| json!(path.to_string_lossy())).unwrap_or(Value::Null)
}

fn message(app: &AppHandle, args: &Value, buttons: MessageDialogButtons) -> bool {
    let body = [text(args, "message"), text(args, "detail")]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut dialog = app.dialog().message(body).title("M:orph").buttons(buttons);
    dialog = dialog.kind(if args["question"].as_bool() == Some(true) {
        MessageDialogKind::Warning
    } else {
        MessageDialogKind::Info
    });
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show()
}

pub fn run(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    if crate::window::test_data().is_some() {
        let mut state = TEST_HOST.lock().unwrap();
        state.log.push(json!({ "op": op, "args": args }));
        if let Some(answer) = state.answers.get(op).cloned() {
            drop(state);
            if let Some(err) = answer.get("testError").and_then(Value::as_str) {
                return Err(err.to_string());
            }
            return Ok(answer);
        }
    }
    if crate::window::quiet_test() {
        // Nobody can answer a dialog in a UI test: choosing is cancelled, "discard changes?" is accepted.
        match op {
            "chooseFolder" | "chooseFile" | "notice" | "reveal" | "openUrl" | "clipboard" => return Ok(Value::Null),
            "openPath" => return Ok(json!("")),
            "confirm" => return Ok(json!(true)),
            _ => {}
        }
    }
    match op {
        "chooseFolder" => Ok(chosen(file_dialog(app, args).blocking_pick_folder())),
        "chooseFile" => Ok(chosen(file_dialog(app, args).blocking_pick_file())),
        "clipboard" => app.clipboard().write_text(text(args, "text")).map(|_| Value::Null).map_err(|e| e.to_string()),
        // Electron's shell.openPath answers with an error message instead of failing.
        "openPath" => {
            Ok(json!(match app.opener().open_path(path_arg(args, "path")?.to_string_lossy(), None::<&str>) {
                Ok(()) => String::new(),
                Err(error) => error.to_string(),
            }))
        }
        "reveal" => {
            app.opener().reveal_item_in_dir(path_arg(args, "path")?).map(|_| Value::Null).map_err(|e| e.to_string())
        }
        "openUrl" => {
            let url = text(args, "url");
            let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
            // The app only opens web pages and Steam (R-307); nothing else reaches the shell from here.
            if !["http", "https", "steam"].contains(&scheme.as_str()) {
                return Err("網址無法開啟".into());
            }
            app.opener().open_url(url, None::<&str>).map(|_| Value::Null).map_err(|e| e.to_string())
        }
        // The page has to act, though its window may be minimized and asleep.
        "wake" => {
            if let Some(window) = app.get_webview_window("main") {
                crate::sleep::wake(&window);
            }
            Ok(Value::Null)
        }
        "notice" => {
            message(app, args, MessageDialogButtons::OkCustom(text(args, "button")));
            Ok(Value::Null)
        }
        // true when the first (accepting) button was chosen.
        "confirm" => Ok(json!(message(
            app,
            args,
            MessageDialogButtons::OkCancelCustom(text(args, "accept"), text(args, "cancel"))
        ))),
        _ => Err(format!("unknown host operation {op}")),
    }
}

#[cfg(windows)]
pub mod windows_native {
    use std::path::Path;

    use windows::core::HSTRING;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY};

    const MAX_THUMB_SIDE: i32 = 4096;

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(self.0 .0));
            }
        }
    }

    struct DcGuard(HDC);
    impl Drop for DcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = ReleaseDC(None, self.0);
                }
            }
        }
    }

    // The shell's thumbnail (what Explorer shows), fitted in edge x edge; never the file type's icon.
    pub fn shell_thumbnail(file: &Path, edge: i32) -> Result<(i32, i32, Vec<u8>), String> {
        // Re-verify the target is a regular non-reparse-point file before handing it to the Windows shell.
        morph_core::stream::open_safe(file).map_err(|_| "無影片縮圖".to_string())?;
        unsafe {
            let com_hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let _com = ComGuard(com_hr.is_ok());
            let factory: IShellItemImageFactory =
                SHCreateItemFromParsingName(&HSTRING::from(file.as_os_str()), None).map_err(|e| e.to_string())?;
            let bitmap = BitmapGuard(
                factory
                    .GetImage(SIZE { cx: edge, cy: edge }, SIIGBF_THUMBNAILONLY)
                    .map_err(|_| "無影片縮圖".to_string())?,
            );
            let mut info = BITMAP::default();
            let got = GetObjectW(
                HGDIOBJ(bitmap.0 .0),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut info as *mut _ as *mut _),
            );
            if got == 0 {
                return Err("無影片縮圖".to_string());
            }
            let (width, height) = (info.bmWidth, info.bmHeight);
            if width <= 0 || height <= 0 || width > MAX_THUMB_SIDE || height > MAX_THUMB_SIDE {
                return Err("無影片縮圖".to_string());
            }
            let byte_len = (width as usize)
                .checked_mul(height as usize)
                .and_then(|n| n.checked_mul(4))
                .ok_or_else(|| "無影片縮圖".to_string())?;
            let mut header = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut pixels = vec![0u8; byte_len];
            let dc = DcGuard(GetDC(None));
            if dc.0.is_invalid() {
                return Err("無影片縮圖".to_string());
            }
            let lines = GetDIBits(
                dc.0,
                bitmap.0,
                0,
                height as u32,
                Some(pixels.as_mut_ptr() as *mut _),
                &mut header,
                DIB_RGB_COLORS,
            );
            if lines == 0 {
                return Err("無影片縮圖".to_string());
            }
            Ok((width, height, pixels))
        }
    }
}
