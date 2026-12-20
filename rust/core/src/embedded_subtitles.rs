// R-661: embedded MKV/WebM subtitle manager, mirroring src/backend/embedded-subtitles.ts.
// Keeps up to 6 parsed track lists in memory, caches finished/failed reads via subtitle_files.rs,
// runs at most one background mkv::read at a time, and supports early partial cue/picture responses.
use std::collections::{HashMap, VecDeque};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use serde_json::{json, Value};

use crate::host::Failure;
use crate::library;
use crate::mkv;
use crate::search::locked;
use crate::subtitle_files;
use crate::subtitles_text::{cues_to_srt, Cue};

const CACHE_VERSION: u64 = 3;
const KEPT: usize = 6;
const PICTURES_TOTAL: usize = 200_000;
const PICTURE_BACK: f64 = 10.0;
const PICTURE_CUES: usize = 80;
const PICTURE_BYTES: usize = 3 * 1024 * 1024;
const CANCELLED: &str = "已取消讀取內嵌字幕";
const TIMED_OUT: &str = "讀取內嵌字幕逾時";

fn whole(value: &Value, least: i64, most: i64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n.fract() == 0.0 && n >= least as f64 && n <= most as f64)
}

fn valid_cached_tracks(value: &Value) -> bool {
    let Some(tracks) = value.as_array() else { return false };
    if tracks.len() > 64 {
        return false;
    }
    let total_pics: usize = tracks
        .iter()
        .map(|t| t["pictures"].as_array().map_or(0, Vec::len))
        .sum();
    if total_pics > PICTURES_TOTAL {
        return false;
    }
    tracks.iter().all(|track| {
        let Some(obj) = track.as_object() else { return false };
        if !whole(obj.get("number").unwrap_or(&Value::Null), i64::MIN / 2, i64::MAX / 2)
            || !obj.get("graphic").is_some_and(Value::is_boolean)
        {
            return false;
        }
        let Some(cues) = obj.get("cues").and_then(Value::as_array) else { return false };
        if cues.len() > 100_000
            || !cues.iter().all(|cue| {
                cue["start"].is_number() && cue["end"].is_number() && cue["text"].is_string()
            })
        {
            return false;
        }
        let has_pic = obj.contains_key("picture") && !obj["picture"].is_null();
        let has_pics = obj.contains_key("pictures") && !obj["pictures"].is_null();
        if has_pic != has_pics {
            return false;
        }
        if !has_pic {
            return true;
        }
        let pic = &obj["picture"];
        let Some(pics) = obj["pictures"].as_array() else { return false };
        obj["graphic"] == true
            && whole(&pic["width"], 1, 4096)
            && whole(&pic["height"], 1, 4096)
            && pic["zlib"].is_boolean()
            && pic.get("strip").is_none_or(|s| s.is_null() || s.as_str().is_some_and(|t| t.len() <= 512))
            && pic["palette"]
                .as_array()
                .is_some_and(|pal| pal.len() == 16 && pal.iter().all(|c| whole(c, 0, 0xff_ffff)))
            && pics.len() <= 100_000
            && pics.iter().all(|cue| {
                cue["start"].is_number()
                    && cue["end"].is_number()
                    && whole(&cue["at"], 0, 9_007_199_254_740_991)
                    && whole(&cue["size"], 1, 64 * 1024)
            })
    })
}

struct JobState {
    ready: bool,
    done: bool,
    live: Option<Vec<Value>>,
    result: Option<Result<Vec<Value>, Failure>>,
}

struct EmbeddedJob {
    mkv_job_id: String,
    aborted: AtomicBool,
    turn: AtomicU64,
    state: Mutex<JobState>,
    cond: Condvar,
}

impl EmbeddedJob {
    fn abort(&self) {
        self.aborted.store(true, Ordering::SeqCst);
        mkv::control(&json!({ "job": self.mkv_job_id, "stop": true }));
    }

    fn set_focus(&self, time: f64) {
        if time >= 0.0 && time.is_finite() {
            let turn = self.turn.fetch_add(1, Ordering::SeqCst) + 1;
            mkv::control(&json!({ "job": self.mkv_job_id, "turn": turn, "focus": time }));
        }
    }

    fn wait_ready(&self) -> Result<(Vec<Value>, bool), Failure> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while !st.ready && !st.done {
            st = self.cond.wait(st).unwrap_or_else(|e| e.into_inner());
        }
        if st.done {
            match st.result.as_ref().unwrap() {
                Ok(tracks) => Ok((tracks.clone(), false)),
                Err(err) => Err(err.clone()),
            }
        } else {
            Ok((st.live.clone().unwrap_or_default(), true))
        }
    }

    fn wait_done(&self) -> Result<Vec<Value>, Failure> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while !st.done {
            st = self.cond.wait(st).unwrap_or_else(|e| e.into_inner());
        }
        st.result.as_ref().unwrap().clone()
    }
}

pub struct EmbeddedManager {
    root: PathBuf,
    kept: Mutex<VecDeque<(String, Vec<Value>)>>,
    jobs: Mutex<HashMap<String, Arc<EmbeddedJob>>>,
}

enum FoundJob {
    Cached(Vec<Value>, PathBuf),
    Running(Arc<EmbeddedJob>, PathBuf),
}

fn cache_key(file: &Path, size: u64, mtime_ms: f64) -> String {
    // Match JS template string `${CACHE_VERSION}|${found.file}|${found.stat.size}|${found.stat.mtimeMs}`.
    let mtime_str = if mtime_ms.fract() == 0.0 && mtime_ms.abs() < 9_007_199_254_740_992.0 {
        format!("{}", mtime_ms as i64)
    } else {
        format!("{mtime_ms}")
    };
    library::digest(format!("{CACHE_VERSION}|{}|{size}|{mtime_str}", file.to_string_lossy()).as_bytes())
}

fn read_disk_cache(root: &Path, key: &str, size: u64, mtime_ms: f64) -> Option<Result<Vec<Value>, String>> {
    let saved = subtitle_files::cache_read(root, key).ok()?;
    if saved.is_null() {
        return None;
    }
    if saved["version"].as_u64() != Some(CACHE_VERSION)
        || saved["size"].as_u64() != Some(size)
        || saved["mtimeMs"].as_f64() != Some(mtime_ms)
    {
        return None;
    }
    if let Some(err) = saved["error"].as_str().filter(|s| s.len() <= 200) {
        return Some(Err(err.to_string()));
    }
    if valid_cached_tracks(&saved["tracks"]) {
        return Some(Ok(saved["tracks"].as_array().cloned().unwrap_or_default()));
    }
    None
}

fn save_disk_cache(root: &Path, key: &str, body: Value) {
    let mut obj = body.as_object().cloned().unwrap_or_default();
    obj.insert("version".into(), json!(CACHE_VERSION));
    let _ = subtitle_files::cache_write(root, key, &Value::Object(obj).to_string());
}

fn is_lasting(err: &Failure) -> bool {
    !err.system && !err.gone && err.message != CANCELLED && err.message != TIMED_OUT
}

fn track_info(track: &Value) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("number".into(), track["number"].clone());
    if let Some(lang) = track["language"].as_str().filter(|s| !s.is_empty()) {
        obj.insert("language".into(), json!(lang));
    }
    if let Some(name) = track["name"].as_str().filter(|s| !s.is_empty()) {
        obj.insert("name".into(), json!(name));
    }
    if let Some(format) = track["format"].as_str().filter(|s| !s.is_empty()) {
        obj.insert("format".into(), json!(format));
    }
    if track["default"] == true {
        obj.insert("default".into(), json!(true));
    }
    if track["forced"] == true {
        obj.insert("forced".into(), json!(true));
    }
    obj.insert("graphic".into(), json!(track["graphic"] == true));
    if !track["picture"].is_null() {
        obj.insert("picture".into(), json!(true));
    }
    if track["truncated"] == true {
        obj.insert("truncated".into(), json!(true));
    }
    let cues_count = track["pictures"]
        .as_array()
        .map(Vec::len)
        .unwrap_or_else(|| track["cues"].as_array().map_or(0, Vec::len));
    obj.insert("cues".into(), json!(cues_count));
    Value::Object(obj)
}

fn track_name(track: &Value, number: i64) -> String {
    track["name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| track["language"].as_str().filter(|s| !s.is_empty()))
        .map(String::from)
        .unwrap_or_else(|| format!("#{number}"))
}

impl EmbeddedManager {
    pub fn new(root: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            root,
            kept: Mutex::new(VecDeque::new()),
            jobs: Mutex::new(HashMap::new()),
        })
    }

    pub fn abort_all(&self) {
        let running: Vec<Arc<EmbeddedJob>> = locked(&self.jobs).values().cloned().collect();
        for job in running {
            job.abort();
        }
    }

    pub fn clear(&self) {
        self.abort_all();
        locked(&self.kept).clear();
    }

    fn start_or_get(
        self: &Arc<Self>,
        file: PathBuf,
        size: u64,
        mtime_ms: f64,
        row_id: String,
        file_id: String,
        on_progress: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Result<FoundJob, Failure> {
        let lower = file.to_string_lossy().to_ascii_lowercase();
        if !(lower.ends_with(".mkv") || lower.ends_with(".webm") || lower.ends_with(".mka")) {
            return Err("只有 Matroska（MKV／WebM）影片能讀內嵌字幕".into());
        }
        let key = cache_key(&file, size, mtime_ms);
        if let Some((_, tracks)) = locked(&self.kept).iter().find(|(k, _)| k == &key) {
            return Ok(FoundJob::Cached(tracks.clone(), file));
        }

        let mut jobs = locked(&self.jobs);
        if let Some(running) = jobs.get(&key) {
            if !running.aborted.load(Ordering::SeqCst) {
                return Ok(FoundJob::Running(running.clone(), file));
            }
        }
        // R-425: stop reads of other videos so disk stays responsive.
        for other in jobs.values() {
            other.abort();
        }

        let job = Arc::new(EmbeddedJob {
            mkv_job_id: uuid::Uuid::new_v4().to_string(),
            aborted: AtomicBool::new(false),
            turn: AtomicU64::new(0),
            state: Mutex::new(JobState { ready: false, done: false, live: None, result: None }),
            cond: Condvar::new(),
        });
        jobs.insert(key.clone(), job.clone());
        drop(jobs);

        let manager = Arc::clone(self);
        let job_bg = Arc::clone(&job);
        let file_bg = file.clone();
        let key_bg = key.clone();
        std::thread::spawn(move || {
            let outcome: Result<Vec<Value>, Failure> = catch_unwind(AssertUnwindSafe(|| {
                if let Some(cached) = read_disk_cache(&manager.root, &key_bg, size, mtime_ms) {
                    return cached.map_err(Failure::from);
                }
                let last_percent = Mutex::new(-1i64);
                let on_event = |event: Value| {
                    if let Some(tracks) = event["tracks"].as_array() {
                        let mut st = job_bg.state.lock().unwrap_or_else(|e| e.into_inner());
                        st.live = Some(tracks.clone());
                        st.ready = true;
                        job_bg.cond.notify_all();
                    }
                    if event["reset"] == true {
                        let mut st = job_bg.state.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(live) = st.live.as_mut() {
                            for track in live.iter_mut() {
                                if let Some(cues) = track["cues"].as_array_mut() {
                                    cues.clear();
                                }
                                if let Some(pics) = track["pictures"].as_array_mut() {
                                    pics.clear();
                                }
                                if let Some(obj) = track.as_object_mut() {
                                    obj.remove("truncated");
                                }
                            }
                        }
                    }
                    if let Some(cues) = event["cues"].as_array() {
                        let mut st = job_bg.state.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(live) = st.live.as_mut() {
                            for item in cues {
                                let Some(arr) = item.as_array() else { continue };
                                let Some(idx) = arr.first().and_then(Value::as_u64).map(|n| n as usize) else {
                                    continue;
                                };
                                let Some(track) = live.get_mut(idx) else { continue };
                                if let Some(text) = arr.get(3).and_then(Value::as_str) {
                                    if let Some(list) = track["cues"].as_array_mut() {
                                        list.push(json!({ "start": arr[1], "end": arr[2], "text": text }));
                                    }
                                } else if let (Some(at), Some(sz)) = (arr.get(3), arr.get(4)) {
                                    if let Some(list) = track["pictures"].as_array_mut() {
                                        list.push(json!({ "start": arr[1], "end": arr[2], "at": at, "size": sz }));
                                    }
                                }
                            }
                        }
                    }
                    if let Some(truncated) = event["truncated"].as_array() {
                        let mut st = job_bg.state.lock().unwrap_or_else(|e| e.into_inner());
                        if let Some(live) = st.live.as_mut() {
                            for idx in truncated.iter().filter_map(Value::as_u64) {
                                if let Some(track) = live.get_mut(idx as usize) {
                                    track["truncated"] = json!(true);
                                }
                            }
                        }
                    }
                    if let Some(fraction) = event["fraction"].as_f64() {
                        let pct = (fraction * 100.0).floor() as i64;
                        let mut prev = locked(&last_percent);
                        if pct != *prev {
                            *prev = pct;
                            drop(prev);
                            on_progress(json!({ "rowId": row_id, "fileId": file_id, "fraction": fraction }));
                        }
                    }
                };

                let args = json!({ "job": job_bg.mkv_job_id, "focus": 0 });
                match mkv::read(&file_bg, &args, &on_event) {
                    Ok(val) => {
                        let tracks = val.as_array().cloned().unwrap_or_default();
                        save_disk_cache(
                            &manager.root,
                            &key_bg,
                            json!({ "size": size, "mtimeMs": mtime_ms, "tracks": tracks }),
                        );
                        Ok(tracks)
                    }
                    Err(err) => {
                        if is_lasting(&err) {
                            let msg: String = err.message.chars().take(200).collect();
                            save_disk_cache(
                                &manager.root,
                                &key_bg,
                                json!({ "size": size, "mtimeMs": mtime_ms, "error": msg }),
                            );
                        }
                        Err(err)
                    }
                }
            }))
            .unwrap_or_else(|_| Err("mkvSubtitles failed".into()));

            if let Ok(ref tracks) = outcome {
                let mut kept = locked(&manager.kept);
                kept.retain(|(k, _)| k != &key_bg);
                while kept.len() >= KEPT {
                    kept.pop_front();
                }
                kept.push_back((key_bg.clone(), tracks.clone()));
            }
            {
                let mut st = job_bg.state.lock().unwrap_or_else(|e| e.into_inner());
                st.ready = true;
                st.done = true;
                st.live = None;
                st.result = Some(outcome);
                job_bg.cond.notify_all();
            }
            let mut jobs = locked(&manager.jobs);
            if jobs.get(&key_bg).is_some_and(|current| Arc::ptr_eq(current, &job_bg)) {
                jobs.remove(&key_bg);
            }
        });

        Ok(FoundJob::Running(job, file))
    }

    pub fn list(
        self: &Arc<Self>,
        file: PathBuf,
        size: u64,
        mtime_ms: f64,
        row_id: String,
        file_id: String,
        early: bool,
        on_progress: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Result<Value, Failure> {
        let found = self.start_or_get(file, size, mtime_ms, row_id, file_id.clone(), on_progress)?;
        let (tracks, reading) = match found {
            FoundJob::Cached(tracks, _) => (tracks, false),
            FoundJob::Running(job, _) if early => job.wait_ready()?,
            FoundJob::Running(job, _) => (job.wait_done()?, false),
        };
        let infos: Vec<Value> = tracks.iter().map(track_info).collect();
        let mut embedded = json!({ "fileId": file_id, "tracks": infos });
        if early {
            embedded["reading"] = json!(reading);
        }
        Ok(json!({ "embedded": embedded }))
    }

    pub fn text(
        self: &Arc<Self>,
        file: PathBuf,
        size: u64,
        mtime_ms: f64,
        row_id: String,
        file_id: String,
        number: i64,
        early: bool,
        time: Option<f64>,
        on_progress: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Result<Value, Failure> {
        let found = self.start_or_get(file, size, mtime_ms, row_id, file_id, on_progress)?;
        let (tracks, partial) = match found {
            FoundJob::Cached(tracks, _) => (tracks, false),
            FoundJob::Running(job, _) if early => {
                if let Some(t) = time {
                    job.set_focus(t);
                }
                job.wait_ready()?
            }
            FoundJob::Running(job, _) => (job.wait_done()?, false),
        };
        let track = tracks
            .iter()
            .find(|item| item["number"].as_i64() == Some(number))
            .ok_or_else(|| Failure::from("找不到這個字幕軌"))?;
        if track["graphic"] == true {
            return Err("有圖形字幕，目前無法顯示".into());
        }
        let mut cues: Vec<Cue> = track["cues"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| Cue {
                start: c["start"].as_f64().unwrap_or(0.0),
                end: c["end"].as_f64().unwrap_or(0.0),
                text: c["text"].as_str().unwrap_or("").to_string(),
            })
            .collect();
        if cues.is_empty() && !partial {
            return Err("這個字幕軌沒有可顯示的文字".into());
        }
        if partial {
            cues.sort_by(|a, b| a.start.total_cmp(&b.start).then_with(|| a.end.total_cmp(&b.end)));
        }
        let mut subtitle = json!({
            "token": format!("emb-{number}"),
            "name": track_name(track, number),
            "text": cues_to_srt(&cues),
            "portable": false,
        });
        if partial {
            subtitle["partial"] = json!(true);
        }
        Ok(json!({ "subtitle": subtitle }))
    }

    pub fn pictures(
        self: &Arc<Self>,
        file: PathBuf,
        size: u64,
        mtime_ms: f64,
        row_id: String,
        file_id: String,
        number: i64,
        early: bool,
        time: f64,
        on_progress: Arc<dyn Fn(Value) + Send + Sync>,
    ) -> Result<Value, Failure> {
        let found = self.start_or_get(file, size, mtime_ms, row_id, file_id, on_progress)?;
        let (tracks, partial, path) = match found {
            FoundJob::Cached(tracks, path) => (tracks, false, path),
            FoundJob::Running(job, path) if early => {
                job.set_focus(time);
                let (t, p) = job.wait_ready()?;
                (t, p, path)
            }
            FoundJob::Running(job, path) => (job.wait_done()?, false, path),
        };
        let track = tracks
            .iter()
            .find(|item| item["number"].as_i64() == Some(number))
            .ok_or_else(|| Failure::from("找不到這個字幕軌"))?;
        let (picture, raw_pics) = match (track.get("picture"), track.get("pictures").and_then(Value::as_array)) {
            (Some(p), Some(list)) if !p.is_null() => (p, list),
            _ => {
                if track["graphic"] == true {
                    return Err("有圖形字幕，目前無法顯示".into());
                }
                return Err("這個字幕軌不是圖形字幕".into());
            }
        };
        if raw_pics.is_empty() && !partial {
            return Err("這個字幕軌沒有可顯示的圖片".into());
        }
        let mut all = raw_pics.clone();
        if partial {
            all.sort_by(|a, b| {
                a["start"]
                    .as_f64()
                    .unwrap_or(0.0)
                    .total_cmp(&b["start"].as_f64().unwrap_or(0.0))
                    .then_with(|| a["at"].as_u64().unwrap_or(0).cmp(&b["at"].as_u64().unwrap_or(0)))
            });
        }
        let from = (time - PICTURE_BACK).max(0.0);
        let mut chosen: Vec<&Value> = Vec::new();
        let mut until: Option<f64> = None;
        let mut bytes: usize = 0;
        for cue in &all {
            if cue["end"].as_f64().unwrap_or(0.0) <= from {
                continue;
            }
            if chosen.len() >= PICTURE_CUES || bytes > PICTURE_BYTES {
                until = cue["start"].as_f64();
                break;
            }
            chosen.push(cue);
            bytes += (cue["size"].as_u64().unwrap_or(0) as usize) * 4;
        }
        let cue_args: Vec<Value> = chosen
            .iter()
            .map(|c| json!({ "at": c["at"], "size": c["size"] }))
            .collect();
        let packets = mkv::pictures(
            &path,
            &json!({
                "zlib": picture["zlib"],
                "strip": picture["strip"],
                "cues": cue_args,
            }),
        )?;
        let packet_list = packets.as_array().cloned().unwrap_or_default();
        let cues_out: Vec<Value> = chosen
            .iter()
            .zip(packet_list.iter())
            .filter_map(|(cue, pkt)| {
                pkt.as_str().map(|data| json!({ "start": cue["start"], "end": cue["end"], "data": data }))
            })
            .collect();
        let mut out = json!({
            "token": format!("emb-{number}"),
            "name": track_name(track, number),
            "width": picture["width"],
            "height": picture["height"],
            "palette": picture["palette"],
            "from": from,
            "cues": cues_out,
        });
        if let Some(u) = until {
            out["until"] = json!(u);
        }
        if partial {
            out["partial"] = json!(true);
        }
        Ok(json!({ "pictures": out }))
    }
}
