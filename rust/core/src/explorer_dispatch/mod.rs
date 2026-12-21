// R-661 / R-667: dispatches `explorer:request` (all 57 actions) and `explorer:subtitleDrop` directly in Rust.
// Domain handlers live in sibling modules: archive, subtitles, metadata, game, and host_bridge.
mod archive;
mod game;
mod host_bridge;
mod metadata;
mod subtitles;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{json, Map, Value};
use url::Url;

use crate::content;
use crate::embedded_subtitles::EmbeddedManager;
use crate::facts;
use crate::foreign;
use crate::host::Failure;
use crate::ipc_shape::is_explorer_request;
use crate::library;
use crate::library_dispatch::ActivityTracker;
use crate::native_text::{completion_notice, fmt};
use crate::search::{self, locked};

pub use archive::host_archive_read;
pub use host_bridge::host_dispatch;

use archive::CachedArchive;
use subtitles::ExternalSubtitle;

const THUMB_EDGE: u64 = 640;

pub trait ExplorerHost: Send + Sync {
    fn version(&self) -> String;
    fn locale(&self) -> String;
    fn media_base(&self) -> String;
    fn home_dir(&self) -> PathBuf;
    fn choose(&self, kind: &str, initial_path: Option<&str>) -> Result<Option<String>, Failure>;
    fn open_path(&self, file: &str) -> Result<String, Failure>;
    fn reveal(&self, file: &str) -> Result<(), Failure>;
    fn open_external(&self, url: &str) -> Result<(), Failure>;
    fn launch(
        &self,
        file: &str,
        args: &[String],
        played_folder: Option<String>,
        settings_store: String,
    ) -> Result<(), Failure>;
    fn protocol_ready(&self, scheme: &str) -> bool;
    fn on_subtitle_progress(&self, progress: Value);
    fn warm_thumbnails(&self, _row_ids: Vec<String>) -> Result<(), Failure> {
        Ok(())
    }
}

pub struct ExplorerDispatcher {
    library_store: String,
    settings_store: String,
    user_data: PathBuf,
    search_index: PathBuf,
    facts_index: PathBuf,
    activity: Arc<ActivityTracker>,
    archives: Mutex<VecDeque<CachedArchive>>,
    externals: Mutex<HashMap<String, ExternalSubtitle>>,
    embedded: Arc<EmbeddedManager>,
    audio_lock: Mutex<()>,
    index_lock: Mutex<()>,
    index_opened: Mutex<bool>,
    facts_opened: Mutex<bool>,
}

// Registry of active ExplorerDispatchers by library_store so media_server can read Rust-opened archives.
static EXPLORERS: LazyLock<Mutex<HashMap<String, Arc<ExplorerDispatcher>>>> =
    LazyLock::new(Mutex::default);

pub fn get_for_library(library_store: &str) -> Option<Arc<ExplorerDispatcher>> {
    locked(&EXPLORERS).get(library_store).cloned()
}

fn str_arg<'a>(req: &'a Value, key: &str) -> &'a str {
    req[key].as_str().unwrap_or("")
}

fn opt_str<'a>(req: &'a Value, key: &str) -> Option<&'a str> {
    req.get(key).and_then(Value::as_str)
}

fn js_number(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn thumb_version(size: u64, modified: f64) -> String {
    format!("{size}-{}-{THUMB_EDGE}", js_number(modified))
}

/// Gives one listed entry its `url` and optional `thumb`, stripping internal `file`/`portable`.
fn serve_entry(media_base: &str, row_id: &str, mut entry: Value) -> Value {
    if let Some(obj) = entry.as_object_mut() {
        obj.remove("file");
        obj.remove("portable");
        let id = obj.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let kind = obj.get("kind").and_then(Value::as_str).unwrap_or("").to_string();
        let size = obj.get("size").and_then(Value::as_u64).unwrap_or(0);
        let modified = obj.get("modified").and_then(Value::as_f64).unwrap_or(0.0);
        obj.insert("url".into(), json!(format!("{media_base}file/{row_id}/{id}")));
        if kind == "image" || kind == "video" {
            let ver = thumb_version(size, modified);
            obj.insert("thumb".into(), json!(format!("{media_base}thumb/{row_id}/{id}?v={ver}")));
        }
    }
    entry
}

fn parse_http_url(value: &str) -> Option<String> {
    if value.len() > 10_000 || value.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }
    let url = Url::parse(value).ok()?;
    if matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|h| !h.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
    {
        Some(url.to_string())
    } else {
        None
    }
}

fn as_int_i64(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| {
        v.as_f64()
            .filter(|n| n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
            .map(|n| n as i64)
    })
}

fn as_int_u64(v: &Value) -> Option<u64> {
    as_int_i64(v).and_then(|n| u64::try_from(n).ok())
}

fn has_ext(path: &Path, exts: &[&str]) -> bool {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    exts.iter().any(|ext| lower.ends_with(ext))
}

impl ExplorerDispatcher {
    pub fn new(
        library_store: String,
        settings_store: String,
        user_data: PathBuf,
        activity: Arc<ActivityTracker>,
    ) -> Arc<Self> {
        let search_index = user_data.join("search.sqlite");
        let facts_index = user_data.join("media-facts.sqlite");
        let embedded = EmbeddedManager::new(user_data.clone());
        let dispatcher = Arc::new(Self {
            library_store: library_store.clone(),
            settings_store,
            user_data,
            search_index,
            facts_index,
            activity,
            archives: Mutex::new(VecDeque::new()),
            externals: Mutex::new(HashMap::new()),
            embedded,
            audio_lock: Mutex::new(()),
            index_lock: Mutex::new(()),
            index_opened: Mutex::new(false),
            facts_opened: Mutex::new(false),
        });
        locked(&EXPLORERS).insert(library_store, dispatcher.clone());
        dispatcher
    }

    pub fn close(&self) {
        self.embedded.abort_all();
        let _ = search::close(&self.search_index);
        let _ = facts::close(&self.facts_index);
        let mut archives = locked(&self.archives);
        while let Some(item) = archives.pop_front() {
            if let Some(mem) = item.index["memory"].as_str() {
                foreign::close(mem);
            }
        }
        locked(&EXPLORERS).remove(&self.library_store);
    }

    pub fn clear_embedded(&self) {
        self.embedded.clear();
    }

    fn ensure_search_open(&self) -> Result<(), Failure> {
        let mut opened = locked(&self.index_opened);
        if !*opened {
            search::open(&self.search_index)?;
            *opened = true;
        }
        Ok(())
    }

    fn ensure_facts_open(&self) -> Result<(), Failure> {
        let mut opened = locked(&self.facts_opened);
        if !*opened {
            facts::open(&self.facts_index, &json!({ "pause": 0 }))?;
            *opened = true;
        }
        Ok(())
    }

    fn sync_index(&self, force: bool) -> Result<(), Failure> {
        let _lock = locked(&self.index_lock);
        self.ensure_search_open()?;
        library::sync_index(
            &self.search_index,
            &json!({ "store": self.library_store, "force": force }),
        )?;
        Ok(())
    }

    fn keep_indexed(self: &Arc<Self>) {
        let this = Arc::clone(self);
        std::thread::spawn(move || {
            let _ = this.sync_index(false);
        });
    }

    fn after(self: &Arc<Self>, snapshot: Value) -> Value {
        self.keep_indexed();
        json!({ "snapshot": snapshot })
    }

    fn served_file(&self, row_id: &str, file_id: &str) -> Result<Value, Failure> {
        library::served_file(&json!({
            "store": self.library_store,
            "rowId": row_id,
            "fileId": file_id,
        }))
    }

    /// Runs one `explorer:request` from the renderer (or test harness).
    pub fn dispatch(
        self: &Arc<Self>,
        req: &Value,
        host: Arc<dyn ExplorerHost>,
        on_idle: &dyn Fn(),
    ) -> Result<Value, Failure> {
        if !is_explorer_request(req) {
            return Err("無效的操作".into());
        }
        let _guard = self.activity.enter(false, on_idle);
        let action = str_arg(req, "action");
        let noop = |_: Value| {};

        // R-418: metadataSearch only asks websites; needs neither library nor explorer.
        if action == "metadataSearch" {
            return self.dispatch_metadata_search(req, host.as_ref());
        }

        let lib = library::get(&self.library_store)?;
        let media_base = host.media_base();

        match action {
            "visit" => {
                lib.run_op("visit", &json!({ "rowId": str_arg(req, "rowId") }), &noop)?;
                Ok(self.after(lib.snapshot()))
            }
            "warmThumbnails" => {
                let Some(arr) = req.get("rowIds").and_then(Value::as_array) else {
                    return Err("縮圖預備範圍不合法".into());
                };
                if arr.len() > 100 || arr.iter().any(|v| !v.is_string()) {
                    return Err("縮圖預備範圍不合法".into());
                }
                let ids: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(String::from)).collect();
                host.warm_thumbnails(ids)?;
                Ok(Value::Null)
            }
            "archive" => self.dispatch_archive(req, &media_base),
            "novel" => self.dispatch_novel(req, &media_base),
            "overview" => {
                let mut asked = req.as_object().cloned().unwrap_or_default();
                asked.remove("action");
                asked.insert("store".into(), json!(self.library_store));
                let mut result = content::overview(&Value::Object(asked))?;
                if let Some(entries) = result["entries"].as_array_mut() {
                    for entry in entries.iter_mut() {
                        let entry_row = entry["rowId"].as_str().unwrap_or("").to_string();
                        let updated = serve_entry(&media_base, &entry_row, entry.take());
                        *entry = updated;
                    }
                }
                Ok(json!({ "overview": result }))
            }
            "content" => {
                let row_id = str_arg(req, "rowId");
                let mut args = json!({ "store": self.library_store, "rowId": row_id });
                if let Some(lim) = req.get("limit") {
                    args["limit"] = lim.clone();
                }
                if let Some(cur) = req.get("cursor") {
                    args["cursor"] = cur.clone();
                }
                if let Some(sort) = req.get("sort") {
                    args["sort"] = sort.clone();
                }
                let mut result = content::request(&args)?;
                if let Some(entries) = result["entries"].as_array_mut() {
                    for entry in entries.iter_mut() {
                        let updated = serve_entry(&media_base, row_id, entry.take());
                        *entry = updated;
                    }
                }
                Ok(json!({ "content": result }))
            }
            "fileProbe" | "openFile" | "revealFile" | "openExternalPlayer" | "openExternal" => {
                self.dispatch_file_open(action, req, host.as_ref())
            }
            "subtitleTrack" | "attributes" | "restoreAttribute" | "removeSource" | "boundary"
            | "banner" | "actionVisible" | "targetLocale" | "targetArgs" | "unbindTarget"
            | "cellImage" => {
                lib.run_op(
                    "edit",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "request": req.to_string(),
                        "file": "",
                    }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "search" => {
                self.sync_index(false)?;
                let _lock = locked(&self.index_lock);
                let mut args = json!({
                    "query": req["query"],
                    "offset": req.get("offset").and_then(as_int_i64).unwrap_or(0),
                    "limit": req.get("limit").and_then(as_int_i64).unwrap_or(100),
                });
                if let Some(pid) = req.get("projectId") {
                    args["projectId"] = pid.clone();
                }
                if let Some(ast) = req.get("queryAst") {
                    args["saved"] = ast.clone();
                }
                let result = search::search(&self.search_index, &args)?;
                Ok(json!({ "search": result }))
            }
            "rebuildIndex" => {
                self.sync_index(true)?;
                Ok(json!({ "notice": { "level": "success", "message": "索引已依資料夾資訊重建" } }))
            }
            "batch" | "folderKinds" => {
                let res = lib.run_op("editMany", &json!({ "request": req.to_string() }), &noop)?;
                let saved = res["saved"].as_u64().unwrap_or(0) as usize;
                let failures: Vec<String> = res["failed"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|pair| {
                        let arr = pair.as_array()?;
                        Some(format!("{}: Error: {}", arr.first()?.as_str()?, arr.get(1)?.as_str()?))
                    })
                    .collect();
                let more = if failures.is_empty() {
                    String::new()
                } else {
                    format!("\n{}\n{}", fmt("失敗（已成功項目保留）：", &[]), failures.join("\n"))
                };
                let saved_str = saved.to_string();
                let msg = if action == "batch" {
                    fmt("批次保存 {0} 筆{1}", &[&saved_str, &more])
                } else {
                    fmt("已指定 {0} 個資料夾的類型{1}", &[&saved_str, &more])
                };
                let snapshot = lib.snapshot();
                self.keep_indexed();
                Ok(json!({
                    "snapshot": snapshot,
                    "notice": completion_notice(saved, failures.len(), msg),
                }))
            }
            "reading" => {
                lib.run_op(
                    "editNow",
                    &json!({ "rowId": str_arg(req, "rowId"), "request": req.to_string(), "file": "" }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "folderKind" => {
                lib.run_op(
                    "edit",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "request": req.to_string(),
                        "file": "",
                    }),
                    &noop,
                )?;
                let mut out = self.after(lib.snapshot());
                out["notice"] = json!({ "level": "success", "message": "已更新資料夾類型" });
                Ok(out)
            }
            "playback" => {
                let served = self.served_file(str_arg(req, "rowId"), str_arg(req, "fileId"))?;
                if !served["mime"].as_str().unwrap_or("").starts_with("video/") {
                    return Err("不是影片".into());
                }
                lib.run_op(
                    "edit",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "request": req.to_string(),
                        "file": "",
                    }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "novelProgress" | "volumeProgress" => {
                let row_id = str_arg(req, "rowId");
                let served = self.served_file(row_id, str_arg(req, "fileId"))?;
                let file_name = Path::new(served["file"].as_str().unwrap_or(""))
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                lib.run_op(
                    "editNow",
                    &json!({ "rowId": row_id, "request": req.to_string(), "file": file_name }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "bindTarget" | "chooseSaveFolder" | "runTarget" | "gameExtras" | "gameAvailability"
            | "runExtra" | "addSuggestion" | "listShortcuts" | "chooseLocaleEmulator"
            | "chooseFlashPlayer" | "chooseVideoPlayer" => {
                self.dispatch_game(action, req, &lib, host.as_ref())
            }
            "keyStatus" | "setKey" | "clearKey" | "testKey" => {
                self.dispatch_keys(action, req, host.as_ref())
            }
            "folderFacts" => {
                self.ensure_facts_open()?;
                let mut out = Map::new();
                let mut seen = HashSet::new();
                for row_id in req["rowIds"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    if !seen.insert(row_id) {
                        continue;
                    }
                    if let Ok(row) = lib.readable_row(row_id) {
                        if let Ok(fact) = facts::read(&self.facts_index, &row.path) {
                            out.insert(row_id.to_string(), fact);
                        }
                    }
                }
                Ok(json!({ "folderFacts": Value::Object(out) }))
            }
            "audioTags" => {
                let _ = self.ensure_facts_open();
                let row_id = str_arg(req, "rowId");
                let mut out = Map::new();
                let mut seen = HashSet::new();
                for file_id in req["fileIds"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    if !seen.insert(file_id) {
                        continue;
                    }
                    let _audio_guard = locked(&self.audio_lock);
                    let tags = match self.served_file(row_id, file_id) {
                        Ok(served) if served["mime"].as_str().unwrap_or("").starts_with("audio/") => {
                            facts::track_tags(&self.facts_index, Path::new(served["file"].as_str().unwrap_or("")))
                        }
                        _ => json!({}),
                    };
                    out.insert(file_id.to_string(), tags);
                }
                Ok(json!({ "audioTags": Value::Object(out) }))
            }
            "chooseSubtitle" => self.choose_subtitle(str_arg(req, "rowId"), None, host.as_ref()),
            "embeddedSubtitles" | "embeddedSubtitle" | "embeddedPictures" => {
                self.dispatch_embedded(action, req, host)
            }
            "subtitle" => self.dispatch_subtitle(req, &lib),
            "deleteImage" => {
                lib.run_op(
                    "deleteImage",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "assetId": req["assetId"].to_string(),
                    }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "imageUrlPreview" => self.dispatch_image_url_preview(req, host.as_ref()),
            "imageUrlApply" => {
                lib.run_op(
                    "importPicture",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "request": json!({ "token": req["token"], "cover": req["cover"] }).to_string(),
                    }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "metadataPreview" => self.dispatch_metadata_preview(req, host.as_ref()),
            "metadataApply" => {
                lib.run_op(
                    "importSource",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "request": req.to_string(),
                    }),
                    &noop,
                )?;
                crate::sources::clear_preview_cache();
                Ok(self.after(lib.snapshot()))
            }
            _ => Err("不支援的操作".into()),
        }
    }
}
