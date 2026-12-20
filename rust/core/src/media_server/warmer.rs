// Idle background thumbnail warmer (R-505, R-663, R-667).
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::content;
use crate::host::Failure;
use crate::library;
use crate::search::locked;
use crate::thumb_cache;

use super::thumb_queue::THUMB_CACHE_FILES;
use super::{image_mime, ServerShared};

const WARM_FOLDERS: usize = 60;
const WARM_PER_FOLDER: usize = 48;
const WARM_MAX_FILES: u64 = 5_000;
const WARM_CACHE_FULL: u64 = (THUMB_CACHE_FILES * 6) / 10;

pub(super) struct WarmState {
    pub(super) generation: u64,
    pub(super) pending: Option<Vec<String>>,
    pub(super) stopped: bool,
    pub(super) exited: bool,
}

pub(super) struct WarmCoord {
    pub(super) state: Mutex<WarmState>,
    pub(super) cond: Condvar,
    warmed: Mutex<HashSet<String>>,
}

impl WarmCoord {
    pub(super) fn new() -> Self {
        Self {
            state: Mutex::new(WarmState {
                generation: 0,
                pending: None,
                stopped: false,
                exited: false,
            }),
            cond: Condvar::new(),
            warmed: Mutex::new(HashSet::new()),
        }
    }

    fn is_stale(&self, generation: u64) -> bool {
        let st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.stopped || st.generation != generation
    }
}

struct WarmExitGuard(Arc<ServerShared>);
impl Drop for WarmExitGuard {
    fn drop(&mut self) {
        let mut st = self.0.warm.state.lock().unwrap_or_else(|e| e.into_inner());
        st.exited = true;
        self.0.warm.cond.notify_all();
    }
}

pub(super) fn spawn_warm_worker(shared: Arc<ServerShared>) {
    let worker_shared = Arc::clone(&shared);
    let spawned = std::thread::Builder::new().name("morph-warm".into()).spawn(move || {
        let _exit = WarmExitGuard(Arc::clone(&worker_shared));
        loop {
            let (generation, row_ids) = {
                let mut st = worker_shared.warm.state.lock().unwrap_or_else(|e| e.into_inner());
                while st.pending.is_none() && !st.stopped {
                    st = worker_shared.warm.cond.wait(st).unwrap_or_else(|e| e.into_inner());
                }
                if st.stopped {
                    return;
                }
                let ids = st.pending.take().unwrap_or_default();
                (st.generation, ids)
            };
            let _ = catch_unwind(AssertUnwindSafe(|| {
                run_warm_thumbnails(&worker_shared, row_ids, generation);
            }));
        }
    });
    if spawned.is_err() {
        let mut st = shared.warm.state.lock().unwrap_or_else(|e| e.into_inner());
        st.exited = true;
    }
}

pub(super) fn start_warm_thumbnails(shared: &Arc<ServerShared>, row_ids: Vec<String>) -> Result<(), Failure> {
    if row_ids.len() > 100 {
        return Err("縮圖預備範圍不合法".into());
    }
    let mut st = shared.warm.state.lock().unwrap_or_else(|e| e.into_inner());
    st.generation = st.generation.wrapping_add(1);
    if st.stopped || row_ids.is_empty() {
        st.pending = None;
    } else {
        st.pending = Some(row_ids);
    }
    shared.warm.cond.notify_all();
    Ok(())
}

fn run_warm_thumbnails(shared: &Arc<ServerShared>, row_ids: Vec<String>, generation: u64) {
    let is_aborted = || shared.stopped.load(Ordering::SeqCst) || shared.warm.is_stale(generation);
    if is_aborted() {
        return;
    }
    let Some((store, user_data)) = (shared.store_provider)() else {
        return;
    };
    let kept = thumb_cache::count(&user_data)
        .ok()
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    if kept >= WARM_CACHE_FULL {
        return;
    }
    let Ok(lib) = library::get(&store) else {
        return;
    };
    for row_id in row_ids.into_iter().take(WARM_FOLDERS) {
        if is_aborted() {
            return;
        }
        if locked(&shared.warm.warmed).contains(&row_id) {
            continue;
        }
        let Ok(row) = lib.readable_row(&row_id) else {
            continue;
        };
        let total = row
            .contents
            .as_ref()
            .and_then(|c| c["total"].as_u64())
            .unwrap_or(0);
        if total > WARM_MAX_FILES {
            continue;
        }
        let Ok(names_val) = content::files(&row.path) else {
            continue;
        };
        let images: Vec<(String, &'static str)> = names_val
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter_map(|name| image_mime(name).map(|mime| (name.to_string(), mime)))
            .take(WARM_PER_FOLDER)
            .collect();

        for (name, mime) in images {
            while !is_aborted() && shared.thumbs.is_foreground_busy() {
                let st = shared.warm.state.lock().unwrap_or_else(|e| e.into_inner());
                if st.stopped || st.generation != generation {
                    return;
                }
                let _ = shared.warm.cond.wait_timeout(st, Duration::from_millis(250));
            }
            if is_aborted() {
                return;
            }
            let Ok(id_val) = library::serve_file(&json!({
                "store": store,
                "rowId": row_id,
                "name": name,
                "mime": mime,
            })) else {
                continue;
            };
            let id = id_val.as_str().unwrap_or("");
            let Ok(entry) = library::served_file(&json!({
                "store": store,
                "rowId": row_id,
                "fileId": id,
            })) else {
                continue;
            };
            let file = PathBuf::from(entry["file"].as_str().unwrap_or(""));
            let size = entry["stat"]["size"].as_u64().unwrap_or(0);
            let mtime_ms = entry["stat"]["mtimeMs"].as_f64().unwrap_or(0.0);
            let decode_url = format!("{}file/{row_id}/{id}", shared.media_base);
            let _ = shared.thumbs.warm_one(
                &user_data,
                &file,
                size,
                mtime_ms,
                mime,
                &decode_url,
                &shared.host,
                &is_aborted,
            );
        }
        if is_aborted() {
            return;
        }
        let mut warmed = locked(&shared.warm.warmed);
        if warmed.len() >= 5_000 {
            warmed.clear();
        }
        warmed.insert(row_id);
    }
}
