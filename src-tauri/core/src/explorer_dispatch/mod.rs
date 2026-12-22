// R-661 / R-667: dispatches `explorer:request` (ExplorerRequest in requests.rs) and `explorer:subtitleDrop` directly in Rust.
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
use crate::library::{self, Library};
use crate::library_dispatch::ActivityTracker;
use crate::native_text::{completion_notice, fmt};
use crate::probe;
use crate::requests::{self, ExplorerRequest, Int, Ref};
use crate::search::{self, locked};

pub use archive::host_archive_read;
pub use host_bridge::host_dispatch;

use archive::CachedArchive;
use metadata::Version;
use subtitles::{ExternalSubtitle, SubtitleFrom};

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
static EXPLORERS: LazyLock<Mutex<HashMap<String, Arc<ExplorerDispatcher>>>> = LazyLock::new(Mutex::default);

pub fn get_for_library(library_store: &str) -> Option<Arc<ExplorerDispatcher>> {
    locked(&EXPLORERS).get(library_store).cloned()
}

fn str_arg<'a>(req: &'a Value, key: &str) -> &'a str {
    req[key].as_str().unwrap_or("")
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
        search::close(&self.search_index);
        facts::close(&self.facts_index);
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
        library::sync_index(&self.search_index, &json!({ "store": self.library_store, "force": force }))?;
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

    // One change of a folder's record. The library reads the rest of the request itself, as the window sent it.
    fn edit(
        self: &Arc<Self>,
        lib: &Arc<Library>,
        row_id: &Ref,
        revision: Int,
        request: &Value,
    ) -> Result<Value, Failure> {
        let args = json!({ "rowId": row_id, "revision": revision, "request": request.to_string(), "file": "" });
        lib.run_op("edit", &args, &|_| {})?;
        Ok(self.after(lib.snapshot()))
    }

    // The same against the revision the record has now, naming the file whose place it keeps.
    fn edit_now(
        self: &Arc<Self>,
        lib: &Arc<Library>,
        row_id: &Ref,
        file: &str,
        request: &Value,
    ) -> Result<Value, Failure> {
        lib.run_op("editNow", &json!({ "rowId": row_id, "request": request.to_string(), "file": file }), &|_| {})?;
        Ok(self.after(lib.snapshot()))
    }

    // Many folders at once; what one folder refuses is told beside what was saved.
    fn edit_many(self: &Arc<Self>, lib: &Arc<Library>, request: &Value, done: &'static str) -> Result<Value, Failure> {
        let result = lib.run_op("editMany", &json!({ "request": request.to_string() }), &|_| {})?;
        let saved = result["saved"].as_u64().unwrap_or(0) as usize;
        let failures: Vec<String> = result["failed"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|pair| Some(format!("{}: Error: {}", pair[0].as_str()?, pair[1].as_str()?)))
            .collect();
        let more = if failures.is_empty() {
            String::new()
        } else {
            format!("\n{}\n{}", fmt("失敗（已成功項目保留）：", &[]), failures.join("\n"))
        };
        let message = fmt(done, &[&saved.to_string(), &more]);
        let mut out = self.after(lib.snapshot());
        out["notice"] = completion_notice(saved, failures.len(), message);
        Ok(out)
    }

    /// Runs one `explorer:request` from the renderer (or test harness).
    pub fn dispatch(
        self: &Arc<Self>,
        req: &Value,
        host: Arc<dyn ExplorerHost>,
        on_idle: &dyn Fn(),
    ) -> Result<Value, Failure> {
        use ExplorerRequest as Ask;
        let ask: Ask = requests::read(req)?;
        let _guard = self.activity.enter(false, on_idle);
        let noop = |_: Value| {};

        // R-418: metadataSearch only asks websites; needs neither library nor explorer.
        if let Ask::MetadataSearch { query, sources } = &ask {
            return self.search_websites(query, sources.as_deref(), host.as_ref());
        }

        let lib = library::get(&self.library_store)?;
        let media_base = host.media_base();

        match ask {
            // Answered above.
            Ask::MetadataSearch { .. } => Ok(Value::Null),
            Ask::Visit { row_id } => {
                lib.run_op("visit", &json!({ "rowId": row_id }), &noop)?;
                Ok(self.after(lib.snapshot()))
            }
            Ask::WarmThumbnails { row_ids } => {
                host.warm_thumbnails(row_ids.iter().map(|id| id.to_string()).collect())?;
                Ok(Value::Null)
            }
            Ask::Archive { row_id, file_id } => self.open_archive(&row_id, &file_id, &media_base),
            Ask::Novel { row_id, file_id, summary } => {
                self.open_novel(&row_id, &file_id, summary == Some(true), &media_base)
            }
            Ask::Overview { .. } => {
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
            Ask::Content { row_id, limit, cursor, sort } => {
                let mut args = json!({ "store": self.library_store, "rowId": row_id });
                if let Some(limit) = limit {
                    args["limit"] = json!(limit);
                }
                if let Some(cursor) = cursor {
                    args["cursor"] = json!(cursor);
                }
                if let Some(sort) = sort {
                    args["sort"] = json!(sort);
                }
                let mut result = content::request(&args)?;
                if let Some(entries) = result["entries"].as_array_mut() {
                    for entry in entries.iter_mut() {
                        let updated = serve_entry(&media_base, &row_id, entry.take());
                        *entry = updated;
                    }
                }
                Ok(json!({ "content": result }))
            }
            Ask::OpenExternal { url } => {
                host.open_external(&parse_http_url(&url).ok_or("網址無法開啟")?)?;
                Ok(json!({}))
            }
            Ask::OpenFile { row_id, file_id } => self.open_file(&row_id, &file_id, host.as_ref()),
            Ask::RevealFile { row_id, file_id } => {
                let served = self.served_file(&row_id, &file_id)?;
                host.reveal(served["file"].as_str().unwrap_or(""))?;
                Ok(json!({}))
            }
            Ask::FileProbe { row_id, file_id } => {
                let served = self.served_file(&row_id, &file_id)?;
                let kind = probe::probe(Path::new(served["file"].as_str().unwrap_or("")))?;
                Ok(json!({ "probe": { "kind": kind } }))
            }
            Ask::OpenExternalPlayer { row_id, file_id, time } => {
                self.open_in_player(&row_id, &file_id, time, host.as_ref())
            }
            Ask::SubtitleTrack { row_id, revision, .. }
            | Ask::Attributes { row_id, revision, .. }
            | Ask::RestoreAttribute { row_id, revision, .. }
            | Ask::RemoveSource { row_id, revision, .. }
            | Ask::Boundary { row_id, revision, .. }
            | Ask::Banner { row_id, revision, .. }
            | Ask::ActionVisible { row_id, revision, .. }
            | Ask::TargetLocale { row_id, revision, .. }
            | Ask::TargetArgs { row_id, revision, .. }
            | Ask::UnbindTarget { row_id, revision, .. }
            | Ask::CellImage { row_id, revision, .. } => self.edit(&lib, &row_id, revision, req),
            Ask::Search { query, query_ast, project_id, offset, limit } => {
                self.sync_index(false)?;
                let _lock = locked(&self.index_lock);
                let mut args = json!({
                    "query": query,
                    "offset": offset.map_or(0, Int::get),
                    "limit": limit.map_or(100, Int::get),
                });
                if let Some(id) = project_id {
                    args["projectId"] = json!(id);
                }
                if let Some(saved) = query_ast {
                    args["saved"] = json!(saved);
                }
                let result = search::search(&self.search_index, &args)?;
                Ok(json!({ "search": result }))
            }
            Ask::RebuildIndex => {
                self.sync_index(true)?;
                Ok(json!({ "notice": { "level": "success", "message": "索引已依資料夾資訊重建" } }))
            }
            Ask::Batch { .. } => self.edit_many(&lib, req, "批次保存 {0} 筆{1}"),
            Ask::FolderKinds { .. } => self.edit_many(&lib, req, "已指定 {0} 個資料夾的類型{1}"),
            Ask::Reading { row_id, .. } => self.edit_now(&lib, &row_id, "", req),
            Ask::FolderKind { row_id, revision, .. } => {
                let mut out = self.edit(&lib, &row_id, revision, req)?;
                out["notice"] = json!({ "level": "success", "message": "已更新資料夾類型" });
                Ok(out)
            }
            Ask::Playback { row_id, revision, file_id, .. } => {
                let served = self.served_file(&row_id, &file_id)?;
                if !served["mime"].as_str().unwrap_or("").starts_with("video/") {
                    return Err("不是影片".into());
                }
                self.edit(&lib, &row_id, revision, req)
            }
            Ask::NovelProgress { row_id, file_id, .. } | Ask::VolumeProgress { row_id, file_id, .. } => {
                let served = self.served_file(&row_id, &file_id)?;
                let file = Path::new(served["file"].as_str().unwrap_or(""));
                let name = file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
                self.edit_now(&lib, &row_id, &name, req)
            }
            Ask::ChooseSaveFolder { row_id, revision, clear: Some(true) } => self.edit(&lib, &row_id, revision, req),
            Ask::BindTarget { row_id, revision, .. } | Ask::ChooseSaveFolder { row_id, revision, .. } => {
                self.pick_for_game(&lib, &row_id, revision, req, host.as_ref())
            }
            Ask::RunTarget { row_id, template_id } => self.run_target(&lib, &row_id, &template_id, host.as_ref()),
            Ask::GameExtras { row_id } => self.game_extras(&lib, &row_id, host.as_ref()),
            Ask::GameAvailability { row_ids } => {
                let args = json!({
                    "rowIds": json!(row_ids).to_string(),
                    "steamReady": host.protocol_ready("steam"),
                    "home": host.home_dir(),
                });
                Ok(json!({ "availability": lib.run_op("availability", &args, &noop)? }))
            }
            Ask::RunExtra { row_id, extra } => {
                let args = json!({
                    "rowId": row_id,
                    "extra": extra,
                    "steamReady": host.protocol_ready("steam"),
                    "home": host.home_dir(),
                });
                let plan = lib.run_op("extra", &args, &noop)?;
                self.carry_out(&plan, host.as_ref())?;
                Ok(json!({}))
            }
            Ask::AddSuggestion { row_id, revision, name } => {
                let args = json!({ "rowId": row_id, "revision": revision, "name": json!(name).to_string() });
                lib.run_op("addSuggestion", &args, &noop)?;
                Ok(self.after(lib.snapshot()))
            }
            Ask::ListShortcuts { row_id } => {
                Ok(json!({ "shortcuts": lib.run_op("shortcuts", &json!({ "rowId": row_id }), &noop)? }))
            }
            Ask::ChooseLocaleEmulator { clear } => self.choose_program("localeEmulator", clear, host.as_ref()),
            Ask::ChooseFlashPlayer { clear } => self.choose_program("flashPlayer", clear, host.as_ref()),
            Ask::ChooseVideoPlayer { clear } => self.choose_program("videoPlayer", clear, host.as_ref()),
            Ask::KeyStatus => self.key_status(),
            Ask::SetKey { site, values } => self.change_key(&json!({ "do": "set", "site": site, "values": values })),
            Ask::ClearKey { site } => self.change_key(&json!({ "do": "clear", "site": site })),
            Ask::TestKey { site } => self.test_key(&site, host.as_ref()),
            Ask::FolderFacts { row_ids } => {
                self.ensure_facts_open()?;
                let mut out = Map::new();
                let mut seen = HashSet::new();
                for row_id in &row_ids {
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
            Ask::AudioTags { row_id, file_ids } => {
                let _ = self.ensure_facts_open();
                let mut out = Map::new();
                let mut seen = HashSet::new();
                for file_id in &file_ids {
                    if !seen.insert(file_id) {
                        continue;
                    }
                    let _audio_guard = locked(&self.audio_lock);
                    let tags = match self.served_file(&row_id, file_id) {
                        Ok(served) if served["mime"].as_str().unwrap_or("").starts_with("audio/") => {
                            facts::track_tags(&self.facts_index, Path::new(served["file"].as_str().unwrap_or("")))
                        }
                        _ => json!({}),
                    };
                    out.insert(file_id.to_string(), tags);
                }
                Ok(json!({ "audioTags": Value::Object(out) }))
            }
            Ask::ChooseSubtitle { row_id } => self.choose_subtitle(&row_id, None, host.as_ref()),
            Ask::EmbeddedSubtitles { row_id, file_id, early } => {
                let video = self.embedded_source(&row_id, &file_id, early, host)?;
                self.embedded.list(video)
            }
            Ask::EmbeddedSubtitle { row_id, file_id, track, early, time } => {
                let video = self.embedded_source(&row_id, &file_id, early, host)?;
                self.embedded.text(video, track.get(), time)
            }
            Ask::EmbeddedPictures { row_id, file_id, track, early, time } => {
                let video = self.embedded_source(&row_id, &file_id, early, host)?;
                self.embedded.pictures(video, track.get(), time.unwrap_or(0.0))
            }
            Ask::Subtitle { row_id, file_id, external_token, import, encoding } => {
                let from = file_id.as_ref().map(SubtitleFrom::Folder);
                let from = from.or(external_token.as_ref().map(SubtitleFrom::Chosen)).ok_or("外部字幕未授權")?;
                let encoding = encoding.as_deref().unwrap_or("utf-8");
                self.read_subtitle(&lib, &row_id, from, import == Some(true), encoding)
            }
            Ask::DeleteImage { row_id, revision, asset_id } => {
                let args = json!({ "rowId": row_id, "revision": revision, "assetId": json!(asset_id).to_string() });
                lib.run_op("deleteImage", &args, &noop)?;
                Ok(self.after(lib.snapshot()))
            }
            Ask::ImageUrlPreview { url } => self.preview_picture(&url, host.as_ref()),
            Ask::ImageUrlApply { row_id, revision, token, cover } => {
                let request = json!({ "token": token, "cover": cover }).to_string();
                let args = json!({ "rowId": row_id, "revision": revision, "request": request });
                lib.run_op("importPicture", &args, &noop)?;
                Ok(self.after(lib.snapshot()))
            }
            Ask::MetadataPreview { source, provider, release, track_count } => {
                let version = Version { release, track_count: track_count.map(Int::get) };
                self.preview_source(&source, provider.as_deref(), version, host.as_ref())
            }
            Ask::MetadataApply { row_id, revision, .. } => {
                let args = json!({ "rowId": row_id, "revision": revision, "request": req.to_string() });
                lib.run_op("importSource", &args, &noop)?;
                crate::sources::clear_preview_cache();
                Ok(self.after(lib.snapshot()))
            }
        }
    }
}
