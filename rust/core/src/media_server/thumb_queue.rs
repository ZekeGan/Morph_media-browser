// Thumbnail worker queue with burst priority, small-first, deduplication, and abort cancellation (R-441, R-519, R-667).
use std::collections::HashMap;
use std::net::TcpStream;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;

use crate::host::{Failure, Reply};
use crate::search::locked;
use crate::thumb_cache;
use crate::thumbnail;

use super::http::client_disconnected;
use super::{is_rust_thumb_mime, MediaHost, THUMB_EDGE};

const THUMB_SMALL_BYTES: u64 = 512 * 1024;
const THUMB_BURST_MS: u128 = 50;
pub(super) const THUMB_CACHE_FILES: u64 = 20_000;
const THUMB_CACHE_BYTES: u64 = 1024 * 1024 * 1024;

struct ThumbJobOutcome {
    result: Mutex<Option<Result<Vec<u8>, Failure>>>,
    cond: Condvar,
    waiters: AtomicUsize,
}

impl ThumbJobOutcome {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            result: Mutex::new(None),
            cond: Condvar::new(),
            waiters: AtomicUsize::new(0),
        })
    }

    fn finish(&self, outcome: Result<Vec<u8>, Failure>) {
        let mut slot = self.result.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() {
            *slot = Some(outcome);
        }
        self.cond.notify_all();
    }

    fn wait(&self, peer: Option<&TcpStream>) -> Result<Vec<u8>, Failure> {
        let mut slot = self.result.lock().unwrap_or_else(|e| e.into_inner());
        while slot.is_none() {
            if let Some(sock) = peer {
                let (next, _) = self
                    .cond
                    .wait_timeout(slot, Duration::from_millis(120))
                    .unwrap_or_else(|e| e.into_inner());
                slot = next;
                if slot.is_none() && client_disconnected(sock) {
                    return Err("cancelled".into());
                }
            } else {
                slot = self.cond.wait(slot).unwrap_or_else(|e| e.into_inner());
            }
        }
        slot.as_ref().unwrap().clone()
    }
}

struct WaiterGuard(Arc<ThumbJobOutcome>);
impl Drop for WaiterGuard {
    fn drop(&mut self) {
        self.0.waiters.fetch_sub(1, Ordering::SeqCst);
    }
}

struct TrimGuard(Arc<ThumbQueue>);
impl Drop for TrimGuard {
    fn drop(&mut self) {
        self.0.trimming.store(false, Ordering::SeqCst);
    }
}

struct FgGuard<'a>(&'a AtomicUsize);
impl Drop for FgGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

struct PendingThumb {
    burst: u64,
    small: bool,
    work: Box<dyn FnOnce() + Send>,
}

struct QueueState {
    items: Vec<PendingThumb>,
    burst_id: u64,
    burst_at: Option<Instant>,
    stopped: bool,
}

pub(super) struct ThumbQueue {
    state: Mutex<QueueState>,
    cond: Condvar,
    inflight: Mutex<HashMap<String, Arc<ThumbJobOutcome>>>,
    foreground_active: AtomicUsize,
    reads: AtomicU64,
    trimming: AtomicBool,
    last_trim: Mutex<Option<Instant>>,
}

impl ThumbQueue {
    pub(super) fn new() -> Arc<Self> {
        let workers = std::thread::available_parallelism()
            .map(|n| (n.get() / 2).clamp(2, 4))
            .unwrap_or(2);
        let queue = Arc::new(Self {
            state: Mutex::new(QueueState {
                items: Vec::new(),
                burst_id: 0,
                burst_at: None,
                stopped: false,
            }),
            cond: Condvar::new(),
            inflight: Mutex::new(HashMap::new()),
            foreground_active: AtomicUsize::new(0),
            reads: AtomicU64::new(0),
            trimming: AtomicBool::new(false),
            last_trim: Mutex::new(None),
        });
        for _ in 0..workers {
            let q = Arc::clone(&queue);
            let _ = std::thread::Builder::new()
                .name("morph-thumb".into())
                .spawn(move || q.worker_loop());
        }
        queue
    }

    pub(super) fn stop(&self) {
        {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.stopped = true;
            st.items.clear();
            self.cond.notify_all();
        }
        // Wake every HTTP thread waiting on a discarded or in-flight thumbnail so shutdown never deadlocks.
        let pending: Vec<Arc<ThumbJobOutcome>> = {
            let mut map = locked(&self.inflight);
            map.drain().map(|(_, v)| v).collect()
        };
        for outcome in pending {
            outcome.finish(Err("視窗已關閉".into()));
        }
    }

    fn worker_loop(&self) {
        loop {
            let job = {
                let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
                while st.items.is_empty() && !st.stopped {
                    st = self.cond.wait(st).unwrap_or_else(|e| e.into_inner());
                }
                if st.stopped {
                    return;
                }
                // R-519: newest burst first, small files first inside a burst, FIFO on ties.
                let mut pick = 0;
                for i in 1..st.items.len() {
                    let a = &st.items[i];
                    let b = &st.items[pick];
                    if a.burst > b.burst || (a.burst == b.burst && a.small && !b.small) {
                        pick = i;
                    }
                }
                st.items.remove(pick)
            };
            let _ = catch_unwind(AssertUnwindSafe(job.work));
        }
    }

    pub(super) fn maybe_trim(self: &Arc<Self>, root: &Path) {
        let n = self.reads.fetch_add(1, Ordering::Relaxed) + 1;
        if n % 32 != 1 {
            return;
        }
        let should_trim = {
            let mut last = locked(&self.last_trim);
            let due = last.is_none_or(|at| at.elapsed() > Duration::from_secs(60));
            if due && !self.trimming.swap(true, Ordering::SeqCst) {
                *last = Some(Instant::now());
                true
            } else {
                false
            }
        };
        if should_trim {
            let root = root.to_path_buf();
            let q = Arc::clone(self);
            let spawned = std::thread::Builder::new().name("morph-trim".into()).spawn(move || {
                let _guard = TrimGuard(q);
                let _ = catch_unwind(AssertUnwindSafe(|| {
                    let _ = thumb_cache::trim(
                        &root,
                        &json!({ "files": THUMB_CACHE_FILES, "bytes": THUMB_CACHE_BYTES }),
                    );
                }));
            });
            if spawned.is_err() {
                self.trimming.store(false, Ordering::SeqCst);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn get(
        self: &Arc<Self>,
        root: &Path,
        file: &Path,
        cache_size: u64,
        image_size: u64,
        modified: f64,
        made_at: &str,
        mime: &str,
        decode_url: String,
        inline_bytes: Option<Vec<u8>>,
        host: Arc<dyn MediaHost>,
        peer: Option<&TcpStream>,
    ) -> Result<Vec<u8>, Failure> {
        let file_str = file.to_string_lossy().into_owned();
        let read_args = json!({
            "file": file_str,
            "size": cache_size,
            "modified": modified,
            "madeAt": made_at,
        });
        let name = match thumb_cache::read(root, &read_args)? {
            Reply::Both(_, bytes) => {
                self.maybe_trim(root);
                return Ok(bytes);
            }
            Reply::Json(val) => val["name"].as_str().unwrap_or("").to_string(),
            Reply::Bytes(bytes) => {
                self.maybe_trim(root);
                return Ok(bytes);
            }
        };

        self.foreground_active.fetch_add(1, Ordering::SeqCst);
        let _fg = FgGuard(&self.foreground_active);

        // Deduplicate concurrent requests for the same thumbnail cache key.
        let (outcome, is_owner) = {
            let mut map = locked(&self.inflight);
            if let Some(existing) = map.get(&name) {
                existing.waiters.fetch_add(1, Ordering::SeqCst);
                (Arc::clone(existing), false)
            } else {
                let created = ThumbJobOutcome::new();
                created.waiters.fetch_add(1, Ordering::SeqCst);
                map.insert(name.clone(), Arc::clone(&created));
                (created, true)
            }
        };
        let _waiter = WaiterGuard(Arc::clone(&outcome));

        if !is_owner {
            let bytes = outcome.wait(peer)?;
            self.maybe_trim(root);
            return Ok(bytes);
        }

        let q = Arc::clone(self);
        let root_bg = root.to_path_buf();
        let file_bg = file.to_path_buf();
        let mime_bg = mime.to_string();
        let name_bg = name.clone();
        let outcome_bg = Arc::clone(&outcome);
        let work = Box::new(move || {
            let res: Result<Vec<u8>, Failure> = catch_unwind(AssertUnwindSafe(|| {
                if outcome_bg.waiters.load(Ordering::SeqCst) == 0 {
                    return Err("cancelled".into());
                }
                // Re-check cache in case another job finished just before us.
                if let Ok(Reply::Both(_, bytes)) = thumb_cache::read(&root_bg, &read_args) {
                    return Ok(bytes);
                }
                if mime_bg.starts_with("image/") && image_size > 100 * 1024 * 1024 {
                    return Err("圖片過大，請直接檢視原圖".into());
                }
                let bytes = if mime_bg.starts_with("video/") {
                    host.video_thumbnail(&file_bg)?
                } else if let Some(raw) = inline_bytes {
                    thumbnail::thumbnail_bytes(&raw, THUMB_EDGE)
                        .or_else(|_| host.decode_image(&decode_url, THUMB_EDGE).map_err(|e| e.message))
                        .map_err(Failure::from)?
                } else if is_rust_thumb_mime(&mime_bg) {
                    thumbnail::thumbnail(&file_bg, THUMB_EDGE)
                        .or_else(|_| host.decode_image(&decode_url, THUMB_EDGE).map_err(|e| e.message))
                        .map_err(Failure::from)?
                } else {
                    host.decode_image(&decode_url, THUMB_EDGE)?
                };
                thumb_cache::write_bytes(&root_bg, &name_bg, &bytes)?;
                Ok(bytes)
            }))
            .unwrap_or_else(|_| Err("縮圖解碼失敗".into()));

            locked(&q.inflight).remove(&name_bg);
            outcome_bg.finish(res);
        });

        {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.stopped {
                locked(&self.inflight).remove(&name);
                outcome.finish(Err("視窗已關閉".into()));
                return Err("視窗已關閉".into());
            }
            let now = Instant::now();
            if st.burst_at.is_none_or(|at| now.duration_since(at).as_millis() > THUMB_BURST_MS) {
                st.burst_id += 1;
            }
            st.burst_at = Some(now);
            let burst = st.burst_id;
            st.items.push(PendingThumb {
                burst,
                small: image_size <= THUMB_SMALL_BYTES,
                work,
            });
            self.cond.notify_one();
        }

        let bytes = outcome.wait(peer)?;
        self.maybe_trim(root);
        Ok(bytes)
    }

    pub(super) fn is_foreground_busy(&self) -> bool {
        self.foreground_active.load(Ordering::SeqCst) > 0
    }

    /// Generates and caches a single thumbnail during idle background warming without bumping LRU on cache hits.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn warm_one(
        &self,
        root: &Path,
        file: &Path,
        size: u64,
        modified: f64,
        mime: &str,
        decode_url: &str,
        host: &Arc<dyn MediaHost>,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<(), Failure> {
        if cancelled() {
            return Ok(());
        }
        let peek_args = json!({
            "file": file.to_string_lossy(),
            "size": size,
            "modified": modified,
            "madeAt": "640",
            "peek": true,
        });
        let name = match thumb_cache::read(root, &peek_args)? {
            Reply::Json(val) if val["kept"] == true => return Ok(()),
            Reply::Json(val) => val["name"].as_str().unwrap_or("").to_string(),
            Reply::Both(_, _) | Reply::Bytes(_) => return Ok(()),
        };
        if name.is_empty() || size > 100 * 1024 * 1024 || cancelled() {
            return Ok(());
        }
        // Skip if a foreground request is already generating this exact thumbnail.
        if locked(&self.inflight).contains_key(&name) {
            return Ok(());
        }
        let bytes = if is_rust_thumb_mime(mime) {
            thumbnail::thumbnail(file, THUMB_EDGE)
                .or_else(|_| {
                    host.decode_image_cancelable(decode_url, THUMB_EDGE, cancelled)
                        .map_err(|e| e.message)
                })
                .map_err(Failure::from)?
        } else {
            host.decode_image_cancelable(decode_url, THUMB_EDGE, cancelled)?
        };
        if cancelled() {
            return Ok(());
        }
        thumb_cache::write_bytes(root, &name, &bytes)?;
        Ok(())
    }
}
