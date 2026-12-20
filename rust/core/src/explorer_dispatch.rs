// R-661: dispatches `explorer:request` (all 57 actions) and `explorer:subtitleDrop` directly in Rust,
// mirroring src/backend/explorer-dispatch.ts, explorer-content.ts, explorer-overview.ts, explorer-source.ts,
// and embedded-subtitles.ts.
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Map, Value};
use url::Url;

use crate::audio;
use crate::content;
use crate::embedded_subtitles::EmbeddedManager;
use crate::facts;
use crate::foreign;
use crate::host::{Failure, Reply};
use crate::ipc_shape::{is_explorer_request, is_ref};
use crate::keys;
use crate::library;
use crate::library_dispatch::ActivityTracker;
use crate::native_text::{completion_notice, fmt};
use crate::novel;
use crate::probe;
use crate::search::{self, locked};
use crate::settings;
use crate::sources::{self, address};
use crate::subtitle_files;
use crate::subtitles_text::parse_subtitles;
use crate::zip;

const THUMB_EDGE: u64 = 640;
const SUBTITLE_EXTENSIONS: &[&str] = &[".srt", ".vtt", ".ass", ".ssa"];

const KEY_MISSING: &str = "這個網站需要你自己的金鑰；請到「應用程式設定 → 網站金鑰」填入";
const KEY_MAYBE_NSFW: &str = "找不到作品，或是需要權杖的成人作品；可到「應用程式設定 → 網站金鑰」填入權杖";
const KEY_REJECTED: &str = "網站拒絕了你的金鑰；請到「應用程式設定 → 網站金鑰」確認";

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

struct CachedArchive {
    token: String,
    file: PathBuf,
    index: Value,
}

struct ExternalSubtitle {
    row_id: String,
    file: PathBuf,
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

// Registry of active ExplorerDispatchers by library_store so sidecar `archiveStream` can read Rust-opened archives (R-661).
static EXPLORERS: LazyLock<Mutex<HashMap<String, Arc<ExplorerDispatcher>>>> = LazyLock::new(Mutex::default);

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

fn external_player_args(program: &str, file: &str, time: Option<f64>) -> Vec<String> {
    let name = program.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase();
    let kind = if name.starts_with("potplayer") && name.ends_with(".exe") {
        "potplayer"
    } else if name == "mpv.exe" {
        "mpv"
    } else {
        "other"
    };
    let valid_time = time.filter(|t| t.is_finite() && *t > 0.0 && *t < 1e9);
    let (Some(seconds), true) = (valid_time, kind != "other") else {
        return vec![file.to_string()];
    };
    if kind == "potplayer" {
        let whole = seconds.floor() as u64;
        let h = whole / 3600;
        let m = (whole / 60) % 60;
        let s = whole % 60;
        vec![file.to_string(), format!("/seek={h:02}:{m:02}:{s:02}")]
    } else {
        let rounded = (seconds * 1000.0).round() / 1000.0;
        vec![format!("--start={}", js_number(rounded)), file.to_string()]
    }
}

fn user_agent(version: &str) -> String {
    format!("Morph/{version} (https://github.com/ZekeGan/Morph_media-browser)")
}

fn map_source_error(err: Failure) -> (Option<&'static str>, Failure) {
    let Some(kind) = err.message.strip_prefix("source:") else {
        return (None, err);
    };
    match kind {
        "offline" => (Some("offline"), "無法連線到來源網站；網站可能暫時無法使用或已更換網址".into()),
        "busy" => (Some("busy"), "來源網站暫時拒絕過多的請求；請稍等一下再試".into()),
        "slow" => (Some("slow"), "來源網站回應太慢，已逾時；請稍後再試".into()),
        "notFound" => (Some("notFound"), "來源找不到這個作品；請確認網址或 ID 是否正確".into()),
        "restricted" => (Some("restricted"), "來源需要金鑰、登入或成人內容權限才能取得這個作品".into()),
        "format" => (Some("format"), "來源資料格式已變更，無法解析；未執行遠端程式".into()),
        "keyMissing" => (Some("keyMissing"), KEY_MISSING.into()),
        "keyRejected" => (Some("keyRejected"), KEY_REJECTED.into()),
        "keyMaybeNsfw" => (Some("keyMaybeNsfw"), KEY_MAYBE_NSFW.into()),
        _ => (None, err),
    }
}

fn key_site_sample(site: &str) -> Option<&'static str> {
    match site {
        "tmdb" => Some("https://www.themoviedb.org/movie/603"),
        "steamgriddb" => Some("https://www.steamgriddb.com/game/1254"),
        "bangumi" => Some("https://bgm.tv/subject/253"),
        "danbooru" => Some("https://danbooru.donmai.us/posts/1"),
        "googlebooks" => Some("https://books.google.com/books?id=zyTCAlFPjgYC"),
        "fanza" => Some("https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=d_000001/"),
        _ => None,
    }
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", B64.encode(bytes))
}

fn sort_archive_images(index: &mut Value) {
    if let Some(images) = index["images"].as_array_mut() {
        images.sort_by(|a, b| {
            let na = a["name"].as_str().unwrap_or("");
            let nb = b["name"].as_str().unwrap_or("");
            content::by_name(na, nb)
        });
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

    fn remember_archive(&self, token: String, file: PathBuf, index: Value) {
        let mut archives = locked(&self.archives);
        if index["memory"].is_string() {
            archives.retain(|kept| {
                if let Some(mem) = kept.index["memory"].as_str() {
                    foreign::close(mem);
                    false
                } else {
                    true
                }
            });
        }
        while archives.len() >= 4 {
            if let Some(oldest) = archives.pop_front() {
                if let Some(mem) = oldest.index["memory"].as_str() {
                    foreign::close(mem);
                }
            }
        }
        archives.push_back(CachedArchive { token, file, index });
    }

    /// Reads one page from a remembered archive (used by sidecar archiveStream in R-661 and Rust HTTP server in R-662).
    pub fn read_archive_entry(
        &self,
        row_id: &str,
        file_id: &str,
        token: &str,
        number: &str,
    ) -> Result<(String, Vec<u8>), Failure> {
        let served = self.served_file(row_id, file_id)?;
        let mime = served["mime"].as_str().unwrap_or("");
        if !matches!(
            mime,
            "application/zip"
                | "application/epub+zip"
                | "application/vnd.comicbook-rar"
                | "application/x-7z-compressed"
        ) {
            return Err("找不到壓縮檔裡的這一頁".into());
        }
        if number.is_empty() || number.len() > 5 || !number.bytes().all(|b| b.is_ascii_digit()) {
            return Err("找不到壓縮檔裡的這一頁".into());
        }
        let idx: usize = number.parse().map_err(|_| Failure::from("找不到壓縮檔裡的這一頁"))?;
        let served_path = PathBuf::from(served["file"].as_str().unwrap_or(""));

        let (entry, brief_index, is_foreign) = {
            let archives = locked(&self.archives);
            let cached = archives
                .iter()
                .find(|c| c.token == token)
                .ok_or_else(|| Failure::from("找不到壓縮檔裡的這一頁"))?;
            if cached.file != served_path {
                return Err("找不到壓縮檔裡的這一頁".into());
            }
            let entry = cached.index["images"]
                .as_array()
                .and_then(|imgs| imgs.get(idx))
                .cloned()
                .ok_or_else(|| Failure::from("壓縮頁面不存在"))?;
            let mut brief = cached.index.as_object().cloned().unwrap_or_default();
            brief.remove("images");
            brief.remove("texts");
            let is_foreign = brief.get("memory").is_some_and(Value::is_string);
            (entry, Value::Object(brief), is_foreign)
        };

        let bytes = if is_foreign {
            foreign::entry(&served_path, &brief_index, &entry)?
        } else {
            zip::entry(&served_path, &brief_index, &entry)?
        };
        let entry_mime = entry["mime"].as_str().unwrap_or("application/octet-stream").to_string();
        Ok((entry_mime, bytes))
    }

    fn key_for(&self, site: &str) -> Value {
        keys::request(&self.user_data, &json!({ "do": "get", "site": site }))
            .ok()
            .filter(|v| v.is_object())
            .unwrap_or_else(|| json!({}))
    }

    fn fetch_metadata_preview(
        &self,
        source_url: &str,
        expected: Option<&str>,
        release: Option<&Value>,
        track_count: Option<u64>,
        hold: bool,
        host: &dyn ExplorerHost,
    ) -> Result<Value, (Option<&'static str>, Failure)> {
        if source_url.len() > 2048 {
            return Err((None, "來源網址不合法".into()));
        }
        let trimmed = source_url.trim();
        let Some(provider) = address::provider_of(trimmed) else {
            return Err((None, "來源網址與選定來源不符或未支援".into()));
        };
        if let Some(exp) = expected {
            if exp != provider {
                return Err((None, "來源網址與選定來源不符或未支援".into()));
            }
        }
        let site_keys = if key_site_sample(provider).is_some() {
            self.key_for(provider)
        } else {
            json!({})
        };
        let mut args = json!({
            "source": trimmed,
            "provider": provider,
            "keys": site_keys,
            "languages": settings::source_languages(&self.settings_store),
            "agent": user_agent(&host.version()),
        });
        if let Some(rel) = release {
            args["release"] = rel.clone();
        }
        if let Some(tc) = track_count {
            args["trackCount"] = json!(tc);
        }
        let reply = if hold {
            library::hold_preview(&args)
        } else {
            sources::preview(&args)
        }
        .map_err(map_source_error)?;

        let (value, bytes) = match reply {
            Reply::Both(v, b) => (v, b),
            Reply::Json(v) => (v, Vec::new()),
            Reply::Bytes(_) => return Err((None, "來源資料格式已變更，無法解析；未執行遠端程式".into())),
        };
        let mut at = 0usize;
        let mut take_pic = |named: &Value| -> Option<(String, Value)> {
            let size = named["size"].as_u64()? as usize;
            if at + size > bytes.len() {
                return None;
            }
            let slice = &bytes[at..at + size];
            at += size;
            let mime = named["mime"].as_str().unwrap_or("image/jpeg");
            Some((data_url(mime, slice), named.clone()))
        };

        let mut preview = value["preview"].clone();
        if let Some(token) = value["token"].as_str() {
            preview["token"] = json!(token);
        }
        if !value["cover"].is_null() {
            if let Some((url, _)) = take_pic(&value["cover"]) {
                preview["image"] = json!(url);
            }
        }
        if !value["albumCover"].is_null() {
            if let Some((url, _)) = take_pic(&value["albumCover"]) {
                preview["albumImage"] = json!(url);
            }
        }
        if let Some(imgs) = value["images"].as_array() {
            let mut out_imgs = Vec::new();
            for item in imgs {
                if let Some((url, named)) = take_pic(item) {
                    let mut entry = json!({ "role": named["role"], "image": url });
                    if let Some(n) = named.get("n").filter(|n| !n.is_null() && n.as_u64() != Some(0)) {
                        entry["n"] = n.clone();
                    }
                    out_imgs.push(entry);
                }
            }
            if !out_imgs.is_empty() {
                preview["images"] = json!(out_imgs);
            }
        }
        Ok(preview)
    }

    fn carry_out(&self, plan: &Value, host: &dyn ExplorerHost) -> Result<(), Failure> {
        if let Some(url) = plan["external"].as_str() {
            host.open_external(url)?;
        } else if let Some(file) = plan["open"].as_str() {
            let err = host.open_path(file)?;
            if !err.is_empty() {
                return Err(err.into());
            }
        } else if let Some(file) = plan["launch"].as_str() {
            let args: Vec<String> = plan["args"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            let played = plan["played"].as_str().map(String::from);
            host.launch(file, &args, played, self.settings_store.clone())?;
        }
        Ok(())
    }

    fn choose_program(
        &self,
        kind: &str,
        clear: bool,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        if clear {
            settings::set_program(&self.settings_store, kind, None)?;
            return Ok(json!({}));
        }
        let Some(chosen) = host.choose("exe", None)? else {
            return Ok(json!({ "cancelled": true }));
        };
        let checked = library::program(&PathBuf::from(chosen), kind)?;
        let checked_str = checked.as_str().unwrap_or("");
        settings::set_program(&self.settings_store, kind, Some(checked_str))?;
        Ok(json!({ kind: checked }))
    }

    fn choose_subtitle(
        &self,
        row_id: &str,
        file_path: Option<&str>,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let lib = library::get(&self.library_store)?;
        lib.checked_row(row_id, false)?;
        let file = match file_path {
            Some(path) => path.to_string(),
            None => match host.choose("subtitle", None)? {
                Some(path) => path,
                None => return Ok(json!({ "cancelled": true })),
            },
        };
        let path = PathBuf::from(&file);
        if !path.is_absolute() || !has_ext(&path, SUBTITLE_EXTENSIONS) {
            return Err("僅支援 SRT／VTT／ASS／SSA".into());
        }
        let chosen = subtitle_files::chosen(&path)?;
        let real_file = PathBuf::from(chosen["file"].as_str().unwrap_or(""));
        if !has_ext(&real_file, SUBTITLE_EXTENSIONS) {
            return Err("僅支援 SRT／VTT／ASS／SSA".into());
        }
        let token = chosen["token"].as_str().unwrap_or("").to_string();
        let text = chosen["text"].as_str().unwrap_or("");
        let name = real_file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        locked(&self.externals).insert(
            format!("{row_id}/{token}"),
            ExternalSubtitle { row_id: row_id.to_string(), file: real_file },
        );
        Ok(json!({
            "subtitle": {
                "token": token,
                "name": name,
                "text": text,
                "portable": false,
            }
        }))
    }

    /// Handles `explorer:subtitleDrop` with the OS path provided by the Rust shell (never from the renderer).
    pub fn dropped_subtitle(
        self: &Arc<Self>,
        row_id: &str,
        file_path: &str,
        host: &dyn ExplorerHost,
        on_idle: &dyn Fn(),
    ) -> Result<Value, Failure> {
        if !is_ref(&json!(row_id)) || !is_ref(&json!(file_path)) {
            return Err("無效的操作".into());
        }
        let _guard = self.activity.enter(false, on_idle);
        self.choose_subtitle(row_id, Some(file_path), host)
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
            let mut keys_map = Map::new();
            for site in ["tmdb", "fanza", "bangumi"] {
                keys_map.insert(site.into(), self.key_for(site));
            }
            let mut args = json!({
                "query": req["query"],
                "languages": settings::source_languages(&self.settings_store),
                "keys": Value::Object(keys_map),
                "agent": user_agent(&host.version()),
            });
            if let Some(src) = req.get("sources") {
                args["sources"] = src.clone();
            }
            let reply = sources::search(&args).map_err(|e| map_source_error(e).1)?;
            return match reply {
                Reply::Json(val) => Ok(val),
                _ => Err("來源資料格式已變更，無法解析；未執行遠端程式".into()),
            };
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
            "archive" => {
                let row_id = str_arg(req, "rowId");
                let file_id = str_arg(req, "fileId");
                let served = self.served_file(row_id, file_id)?;
                let mime = served["mime"].as_str().unwrap_or("");
                if !matches!(
                    mime,
                    "application/zip" | "application/vnd.comicbook-rar" | "application/x-7z-compressed"
                ) {
                    return Err("不是漫畫壓縮檔（ZIP／CBZ、RAR／CBR、7z／CB7）".into());
                }
                let file_path = PathBuf::from(served["file"].as_str().unwrap_or(""));
                let mut index = foreign::open(&file_path)?;
                sort_archive_images(&mut index);
                let token = uuid::Uuid::new_v4().to_string();
                let modified = index["modified"].clone();
                let entries: Vec<Value> = index["images"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .enumerate()
                    .map(|(i, entry)| {
                        json!({
                            "id": format!("{token}-{i}"),
                            "name": entry["name"],
                            "kind": "image",
                            "mime": entry["mime"],
                            "size": entry["size"],
                            "modified": modified,
                            "url": format!("{media_base}archive/{row_id}/{file_id}/{token}/{i}"),
                        })
                    })
                    .collect();
                self.remember_archive(token, file_path, index);
                Ok(json!({ "content": { "entries": entries, "notices": [] } }))
            }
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
            "fileProbe" | "openFile" | "revealFile" => {
                let served = self.served_file(str_arg(req, "rowId"), str_arg(req, "fileId"))?;
                let file_str = served["file"].as_str().unwrap_or("");
                let mime = served["mime"].as_str().unwrap_or("");
                if action == "openFile" {
                    if !(mime.starts_with("video/") || mime.starts_with("audio/")) {
                        return Err("只能用系統預設程式開啟影音檔案".into());
                    }
                    let err = host.open_path(file_str)?;
                    if !err.is_empty() {
                        return Err(err.into());
                    }
                    return Ok(json!({}));
                }
                if action == "revealFile" {
                    host.reveal(file_str)?;
                    return Ok(json!({}));
                }
                let kind = probe::probe(Path::new(file_str))?;
                Ok(json!({ "probe": { "kind": kind } }))
            }
            "openExternalPlayer" => {
                let served = self.served_file(str_arg(req, "rowId"), str_arg(req, "fileId"))?;
                let file_str = served["file"].as_str().unwrap_or("");
                let mime = served["mime"].as_str().unwrap_or("");
                if !(mime.starts_with("video/") || mime.starts_with("audio/")) {
                    return Err("只能用外部播放器開啟影音檔案".into());
                }
                let Some(player) = settings::get_program(&self.settings_store, "videoPlayer") else {
                    let err = host.open_path(file_str)?;
                    if !err.is_empty() {
                        return Err(err.into());
                    }
                    return Ok(json!({}));
                };
                if !probe::is_file(Path::new(&player)) {
                    return Err("找不到外部播放器；請到應用程式設定重新指定".into());
                }
                let args = external_player_args(&player, file_str, req.get("time").and_then(Value::as_f64));
                host.launch(&player, &args, None, self.settings_store.clone())?;
                Ok(json!({}))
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
            "openExternal" => {
                let Some(normalized) = parse_http_url(str_arg(req, "url")) else {
                    return Err("網址無法開啟".into());
                };
                host.open_external(&normalized)?;
                Ok(json!({}))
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
            "bindTarget" | "chooseSaveFolder" => {
                if action == "chooseSaveFolder" && req["clear"] == true {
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
                    return Ok(self.after(lib.snapshot()));
                }
                let mut chosen: Vec<String> = Vec::new();
                loop {
                    let next = lib.run_op(
                        "pick",
                        &json!({
                            "rowId": str_arg(req, "rowId"),
                            "revision": req["revision"],
                            "request": req.to_string(),
                            "chosen": serde_json::to_string(&chosen).unwrap_or_else(|_| "[]".into()),
                        }),
                        &noop,
                    )?;
                    if next.is_null() {
                        break;
                    }
                    let kind = next["choose"].as_str().unwrap_or("file");
                    let at = next["at"].as_str().filter(|s| !s.is_empty());
                    let Some(picked) = host.choose(kind, at)? else {
                        return Ok(json!({ "cancelled": true }));
                    };
                    chosen.push(picked);
                }
                Ok(self.after(lib.snapshot()))
            }
            "runTarget" => {
                let mut args = json!({
                    "rowId": str_arg(req, "rowId"),
                    "templateId": str_arg(req, "templateId"),
                });
                if let Some(p) = settings::get_program(&self.settings_store, "flashPlayer") {
                    args["flashPlayer"] = json!(p);
                }
                if let Some(p) = settings::get_program(&self.settings_store, "localeEmulator") {
                    args["localeEmulator"] = json!(p);
                }
                let plan = lib.run_op("launch", &args, &noop)?;
                self.carry_out(&plan, host.as_ref())?;
                Ok(json!({ "notice": { "level": "success", "message": "已開啟指定目標" } }))
            }
            "gameExtras" => {
                let mut args = json!({
                    "rowId": str_arg(req, "rowId"),
                    "steamReady": host.protocol_ready("steam"),
                    "flashPlayer": settings::get_program(&self.settings_store, "flashPlayer").is_some(),
                    "home": host.home_dir(),
                });
                if let Some(p) = settings::get_program(&self.settings_store, "localeEmulator") {
                    args["localeEmulator"] = json!(p);
                }
                let extras = lib.run_op("extras", &args, &noop)?;
                Ok(json!({ "extras": extras }))
            }
            "gameAvailability" => {
                let ids = serde_json::to_string(&req["rowIds"]).unwrap_or_else(|_| "[]".into());
                let availability = lib.run_op(
                    "availability",
                    &json!({
                        "rowIds": ids,
                        "steamReady": host.protocol_ready("steam"),
                        "home": host.home_dir(),
                    }),
                    &noop,
                )?;
                Ok(json!({ "availability": availability }))
            }
            "runExtra" => {
                let plan = lib.run_op(
                    "extra",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "extra": str_arg(req, "extra"),
                        "steamReady": host.protocol_ready("steam"),
                        "home": host.home_dir(),
                    }),
                    &noop,
                )?;
                self.carry_out(&plan, host.as_ref())?;
                Ok(json!({}))
            }
            "addSuggestion" => {
                lib.run_op(
                    "addSuggestion",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "name": req["name"].to_string(),
                    }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "keyStatus" => {
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            "setKey" => {
                keys::request(
                    &self.user_data,
                    &json!({ "do": "set", "site": str_arg(req, "site"), "values": req["values"] }),
                )?;
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            "clearKey" => {
                keys::request(&self.user_data, &json!({ "do": "clear", "site": str_arg(req, "site") }))?;
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            "testKey" => {
                let site = str_arg(req, "site");
                let Some(sample) = key_site_sample(site) else {
                    return Err("沒有這個網站".into());
                };
                let mut result = "ok";
                if let Err((kind, err)) = self.fetch_metadata_preview(sample, None, None, None, false, host.as_ref()) {
                    if matches!(kind, Some("restricted") | Some("keyRejected")) || err.message == KEY_REJECTED {
                        result = "failed";
                    } else if matches!(kind, Some("offline") | Some("busy") | Some("slow")) {
                        return Err(err);
                    }
                }
                keys::request(&self.user_data, &json!({ "do": "mark", "site": site, "test": result }))?;
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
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
                            audio::tags(Path::new(served["file"].as_str().unwrap_or("")))
                        }
                        _ => json!({}),
                    };
                    out.insert(file_id.to_string(), tags);
                }
                Ok(json!({ "audioTags": Value::Object(out) }))
            }
            "novel" => {
                let row_id = str_arg(req, "rowId");
                let file_id = str_arg(req, "fileId");
                let served = self.served_file(row_id, file_id)?;
                let file_path = PathBuf::from(served["file"].as_str().unwrap_or(""));
                if !has_ext(&file_path, &[".txt", ".epub", ".md"]) {
                    return Err("不是文字書（TXT／EPUB／MD）".into());
                }
                let token = uuid::Uuid::new_v4().to_string();
                let mut book = novel::read(&file_path)?;
                let cover_name = book.as_object_mut().and_then(|o| o.remove("cover"));
                let image_names = book.as_object_mut().and_then(|o| o.remove("images"));
                if let Some(names) = image_names.and_then(|v| v.as_array().cloned()) {
                    let mut sorted: Vec<String> = names
                        .into_iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect();
                    sorted.sort_by(|a, b| content::by_name(a, b));
                    let mut img_map = Map::new();
                    for (number, name) in sorted.into_iter().enumerate() {
                        img_map.insert(name, json!(format!("{media_base}archive/{row_id}/{file_id}/{token}/{number}")));
                    }
                    if let Some(cname) = cover_name.and_then(|v| v.as_str().map(String::from)) {
                        if let Some(curl) = img_map.get(&cname).cloned() {
                            book["cover"] = curl;
                        }
                    }
                    book["images"] = Value::Object(img_map);
                }
                let summary = req["summary"] == true;
                let is_epub = book["format"].as_str() == Some("epub");
                let has_cover = book.get("cover").is_some_and(Value::is_string);
                if is_epub && (!summary || has_cover) {
                    let mut idx = zip::index(&file_path, true)?;
                    sort_archive_images(&mut idx);
                    self.remember_archive(token, file_path, idx);
                }
                if summary {
                    if let Some(obj) = book.as_object_mut() {
                        if let Some(chapters) = obj.get("chapters").and_then(Value::as_array) {
                            let brief: Vec<Value> = chapters
                                .iter()
                                .map(|ch| json!({ "title": ch["title"] }))
                                .collect();
                            obj.insert("chapters".into(), json!(brief));
                        }
                        obj.remove("images");
                    }
                }
                Ok(json!({ "novel": book }))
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
            "chooseLocaleEmulator" => self.choose_program("localeEmulator", req["clear"] == true, host.as_ref()),
            "chooseFlashPlayer" => self.choose_program("flashPlayer", req["clear"] == true, host.as_ref()),
            "chooseVideoPlayer" => self.choose_program("videoPlayer", req["clear"] == true, host.as_ref()),
            "listShortcuts" => {
                let shortcuts = lib.run_op("shortcuts", &json!({ "rowId": str_arg(req, "rowId") }), &noop)?;
                Ok(json!({ "shortcuts": shortcuts }))
            }
            "chooseSubtitle" => self.choose_subtitle(str_arg(req, "rowId"), None, host.as_ref()),
            "embeddedSubtitles" | "embeddedSubtitle" | "embeddedPictures" => {
                let row_id = str_arg(req, "rowId").to_string();
                let file_id = str_arg(req, "fileId").to_string();
                let served = self.served_file(&row_id, &file_id)?;
                let file_path = PathBuf::from(served["file"].as_str().unwrap_or(""));
                let size = served["stat"]["size"].as_u64().unwrap_or(0);
                let mtime_ms = served["stat"]["mtimeMs"].as_f64().unwrap_or(0.0);
                let early = req["early"] == true;
                let host_cb = Arc::clone(&host);
                let on_prog: Arc<dyn Fn(Value) + Send + Sync> =
                    Arc::new(move |progress| host_cb.on_subtitle_progress(progress));
                match action {
                    "embeddedSubtitles" => {
                        self.embedded.list(file_path, size, mtime_ms, row_id, file_id, early, on_prog)
                    }
                    "embeddedSubtitle" => self.embedded.text(
                        file_path,
                        size,
                        mtime_ms,
                        row_id,
                        file_id,
                        as_int_i64(&req["track"]).unwrap_or(0),
                        early,
                        req.get("time").and_then(Value::as_f64),
                        on_prog,
                    ),
                    _ => self.embedded.pictures(
                        file_path,
                        size,
                        mtime_ms,
                        row_id,
                        file_id,
                        as_int_i64(&req["track"]).unwrap_or(0),
                        early,
                        req.get("time").and_then(Value::as_f64).unwrap_or(0.0),
                        on_prog,
                    ),
                }
            }
            "subtitle" => {
                let row_id = str_arg(req, "rowId");
                let mut portable = false;
                let mut token = opt_str(req, "fileId")
                    .or_else(|| opt_str(req, "externalToken"))
                    .unwrap_or("")
                    .to_string();
                let file_path = if let Some(fid) = opt_str(req, "fileId") {
                    let served = self.served_file(row_id, fid)?;
                    let path = PathBuf::from(served["file"].as_str().unwrap_or(""));
                    if !has_ext(&path, SUBTITLE_EXTENSIONS) {
                        return Err("字幕格式未支援".into());
                    }
                    portable = true;
                    path
                } else {
                    let ext = locked(&self.externals).get(&format!("{row_id}/{token}")).map(|e| (e.row_id.clone(), e.file.clone()));
                    let Some((ext_row, path)) = ext.filter(|(r, _)| r == row_id) else {
                        return Err("外部字幕未授權".into());
                    };
                    let _ = ext_row;
                    path
                };
                let encoding = opt_str(req, "encoding").unwrap_or("utf-8");
                let decoded = subtitle_files::text(&file_path, encoding)?;
                let text = decoded["text"].as_str().unwrap_or("").to_string();
                let checked = decoded["checked"].as_str().unwrap_or("").to_string();
                parse_subtitles(&text)?;
                if req["import"] == true && !portable {
                    let imported = lib.run_op(
                        "importSubtitle",
                        &json!({ "rowId": row_id, "file": file_path, "checked": checked }),
                        &noop,
                    )?;
                    token = imported.as_str().unwrap_or("").to_string();
                    portable = true;
                    let _ = content::request(&json!({ "store": self.library_store, "rowId": row_id }));
                }
                let name = file_path
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                Ok(json!({
                    "subtitle": { "token": token, "name": name, "text": text, "portable": portable },
                    "snapshot": lib.snapshot(),
                }))
            }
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
            "imageUrlPreview" => {
                let args = json!({
                    "url": str_arg(req, "url"),
                    "agent": user_agent(&host.version()),
                });
                let reply = library::hold_picture(&args).map_err(|e| map_source_error(e).1)?;
                let (value, bytes) = match reply {
                    Reply::Both(v, b) => (v, b),
                    _ => return Err("圖片格式未支援".into()),
                };
                let mime = value["mime"].as_str().unwrap_or("image/jpeg");
                Ok(json!({
                    "imagePreview": {
                        "token": value["token"],
                        "image": data_url(mime, &bytes),
                        "name": value["name"],
                        "size": bytes.len(),
                    }
                }))
            }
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
            "metadataPreview" => {
                let preview = self
                    .fetch_metadata_preview(
                        str_arg(req, "source"),
                        opt_str(req, "provider"),
                        req.get("release"),
                        req.get("trackCount").and_then(as_int_u64),
                        true,
                        host.as_ref(),
                    )
                    .map_err(|(_, e)| e)?;
                Ok(json!({ "preview": preview }))
            }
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
                Ok(self.after(lib.snapshot()))
            }
            _ => Err("不支援的操作".into()),
        }
    }
}

/// Host op `archiveRead` for sidecar archiveStream during R-661: reads a page from a Rust-opened archive.
pub fn host_archive_read(args: &Value) -> Result<Reply, Failure> {
    let store = args["store"].as_str().unwrap_or("");
    let explorer = get_for_library(store).ok_or_else(|| Failure::from("找不到壓縮檔裡的這一頁"))?;
    let (mime, bytes) = explorer.read_archive_entry(
        str_arg(args, "rowId"),
        str_arg(args, "fileId"),
        str_arg(args, "token"),
        str_arg(args, "number"),
    )?;
    Ok(Reply::Both(json!({ "mime": mime }), bytes))
}

static TEST_PROGRESS: LazyLock<Mutex<HashMap<String, Vec<Value>>>> = LazyLock::new(Mutex::default);

/// Host op `explorerDispatch` for unit tests.
pub fn host_dispatch(args: &Value, event: &dyn Fn(Value)) -> Result<Value, Failure> {
    struct MockHost {
        store: String,
        version: String,
        locale: String,
        media_base: String,
        home: PathBuf,
        choices: Mutex<VecDeque<Option<String>>>,
        open_error: String,
        steam_ready: bool,
        opened: Mutex<Vec<String>>,
        revealed: Mutex<Vec<String>>,
        externals: Mutex<Vec<String>>,
        launched: Mutex<Vec<Value>>,
    }

    impl ExplorerHost for MockHost {
        fn version(&self) -> String {
            self.version.clone()
        }
        fn locale(&self) -> String {
            self.locale.clone()
        }
        fn media_base(&self) -> String {
            self.media_base.clone()
        }
        fn home_dir(&self) -> PathBuf {
            self.home.clone()
        }
        fn choose(&self, _kind: &str, _initial_path: Option<&str>) -> Result<Option<String>, Failure> {
            Ok(locked(&self.choices).pop_front().flatten())
        }
        fn open_path(&self, file: &str) -> Result<String, Failure> {
            locked(&self.opened).push(file.to_string());
            Ok(self.open_error.clone())
        }
        fn reveal(&self, file: &str) -> Result<(), Failure> {
            locked(&self.revealed).push(file.to_string());
            Ok(())
        }
        fn open_external(&self, url: &str) -> Result<(), Failure> {
            locked(&self.externals).push(url.to_string());
            Ok(())
        }
        fn launch(
            &self,
            file: &str,
            args: &[String],
            played_folder: Option<String>,
            _settings_store: String,
        ) -> Result<(), Failure> {
            locked(&self.launched).push(json!({ "file": file, "args": args, "played": played_folder }));
            Ok(())
        }
        fn protocol_ready(&self, scheme: &str) -> bool {
            scheme == "steam" && self.steam_ready
        }
        fn on_subtitle_progress(&self, progress: Value) {
            locked(&TEST_PROGRESS).entry(self.store.clone()).or_default().push(progress);
        }
    }

    let _ = event;
    let lib_store = args["libraryStore"].as_str().unwrap_or("");
    if args["close"] == true {
        locked(&TEST_PROGRESS).remove(lib_store);
        // Take it out first: close() locks EXPLORERS again, and the guard of an `if let` lasts through its body.
        let removed = locked(&EXPLORERS).remove(lib_store);
        if let Some(ex) = removed {
            ex.close();
        }
        return Ok(Value::Null);
    }
    if args["clearEmbedded"] == true {
        if let Some(ex) = get_for_library(lib_store) {
            ex.clear_embedded();
        }
        return Ok(Value::Null);
    }
    let settings_store = args["settingsStore"].as_str().unwrap_or("");
    let lib = library::get(lib_store)?;
    let explorer = get_for_library(lib_store).unwrap_or_else(|| {
        ExplorerDispatcher::new(
            lib_store.to_string(),
            settings_store.to_string(),
            lib.user_data().to_path_buf(),
            Arc::new(ActivityTracker::default()),
        )
    });
    let h = &args["host"];
    let default_home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\test"));
    let home = h["home"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or(default_home);
    let choices: VecDeque<Option<String>> = if let Some(arr) = h["choices"].as_array() {
        arr.iter().map(|v| v.as_str().map(String::from)).collect()
    } else {
        VecDeque::from([h["choose"].as_str().map(String::from)])
    };
    let mock = Arc::new(MockHost {
        store: lib_store.to_string(),
        version: h["version"].as_str().unwrap_or("0.0.0").into(),
        locale: h["locale"].as_str().unwrap_or("zh-TW").into(),
        media_base: h["mediaBase"].as_str().unwrap_or("media://").into(),
        home,
        choices: Mutex::new(choices),
        open_error: h["openError"].as_str().unwrap_or("").into(),
        steam_ready: h["steamReady"] == true,
        opened: Mutex::new(Vec::new()),
        revealed: Mutex::new(Vec::new()),
        externals: Mutex::new(Vec::new()),
        launched: Mutex::new(Vec::new()),
    });
    let noop = || {};
    let response = if let Some(drop_file) = args["dropFile"].as_str() {
        explorer.dropped_subtitle(str_arg(args, "rowId"), drop_file, mock.as_ref(), &noop)?
    } else {
        explorer.dispatch(&args["request"], mock.clone(), &noop)?
    };
    let progress = locked(&TEST_PROGRESS).remove(lib_store).unwrap_or_default();
    Ok(json!({
        "response": response,
        "opened": locked(&mock.opened).clone(),
        "revealed": locked(&mock.revealed).clone(),
        "externals": locked(&mock.externals).clone(),
        "launched": locked(&mock.launched).clone(),
        "progress": progress,
    }))
}
