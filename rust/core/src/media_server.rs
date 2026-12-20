// R-662: Rust HTTP/1.1 media server serving `/m/<media_token>/<route>` directly from morph_core without the Node
// sidecar. Binds two loopback ports (127.0.0.1:0): `media_port` for the page's media URLs and `decode_port` (raw
// `file` and `audio-cover` routes only) so the page's `decodeImage` fallback never deadlocks behind 6 waiting
// thumbnail connections.
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::{TcpListener, TcpStream};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::audio;
use crate::content;
use crate::explorer_dispatch;
use crate::host::{Failure, Reply};
use crate::library;
use crate::picture_type;
use crate::search::locked;
use crate::stream;
use crate::thumb_cache;
use crate::thumbnail;

const THUMB_EDGE: u32 = 640;
const THUMB_SMALL_BYTES: u64 = 512 * 1024;
const THUMB_BURST_MS: u128 = 50;
const THUMB_CACHE_FILES: u64 = 20_000;
const THUMB_CACHE_BYTES: u64 = 1024 * 1024 * 1024;
const WARM_FOLDERS: usize = 60;
const WARM_PER_FOLDER: usize = 48;
const WARM_MAX_FILES: u64 = 5_000;
const WARM_CACHE_FULL: u64 = (THUMB_CACHE_FILES * 6) / 10;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_DEADLINE: Duration = Duration::from_secs(5);
const IDLE_READ_TIMEOUT: Duration = Duration::from_secs(15);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_MEDIA_CONNECTIONS: usize = 128;
const MAX_DECODE_CONNECTIONS: usize = 16;

pub trait MediaHost: Send + Sync {
    fn video_thumbnail(&self, file: &Path) -> Result<Vec<u8>, Failure>;
    fn decode_image(&self, url: &str, edge: u32) -> Result<Vec<u8>, Failure>;
    fn decode_image_cancelable(
        &self,
        url: &str,
        edge: u32,
        _cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Vec<u8>, Failure> {
        self.decode_image(url, edge)
    }
}

pub type StoreProvider = Arc<dyn Fn() -> Option<(String, PathBuf)> + Send + Sync>;

fn image_mime(name: &str) -> Option<&'static str> {
    picture_type::by_name(name)
}

fn audio_mime(name: &str) -> Option<&'static str> {
    let dot = name.rfind('.')?;
    if dot == 0 {
        return None;
    }
    match name[dot + 1..].to_ascii_lowercase().as_str() {
        "mp3" => Some("audio/mpeg"),
        "m4a" => Some("audio/mp4"),
        "aac" => Some("audio/aac"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "ogg" | "opus" => Some("audio/ogg"),
        "weba" => Some("audio/webm"),
        _ => None,
    }
}

fn is_rust_thumb_mime(mime: &str) -> bool {
    matches!(mime, "image/jpeg" | "image/png" | "image/gif" | "image/webp")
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

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn query_param(query: &str, name: &str) -> Option<String> {
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k == name {
            return percent_decode(&v.replace('+', " "));
        }
    }
    None
}

fn valid_header_piece(s: &str) -> bool {
    !s.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

fn valid_header_name(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'!' | b'#' | b'$' | b'%' | b'&' | b'\'' | b'*' | b'+' | b'-' | b'.' | b'^' | b'_' | b'`' | b'|' | b'~'))
}

fn token_prefix_matches(raw_path: &str, prefix: &str) -> bool {
    let raw = raw_path.as_bytes();
    let expected = prefix.as_bytes();
    if raw.len() < expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in raw[..expected.len()].iter().zip(expected.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn client_disconnected(peer: &TcpStream) -> bool {
    if peer.set_nonblocking(true).is_err() {
        return false;
    }
    let mut probe = [0u8; 1];
    let gone = match peer.peek(&mut probe) {
        Ok(0) => true,
        Ok(_) => false,
        Err(e) if e.kind() == ErrorKind::WouldBlock => false,
        Err(_) => true,
    };
    let _ = peer.set_nonblocking(false);
    gone
}

// --- Thumbnail worker queue with burst priority, small-first, deduplication, and abort cancellation (R-441, R-519) ---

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

struct ThumbQueue {
    state: Mutex<QueueState>,
    cond: Condvar,
    inflight: Mutex<HashMap<String, Arc<ThumbJobOutcome>>>,
    foreground_active: AtomicUsize,
    reads: AtomicU64,
    trimming: AtomicBool,
    last_trim: Mutex<Option<Instant>>,
}

impl ThumbQueue {
    fn new() -> Arc<Self> {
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

    fn stop(&self) {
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

    fn maybe_trim(self: &Arc<Self>, root: &Path) {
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
    fn get(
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

    fn is_foreground_busy(&self) -> bool {
        self.foreground_active.load(Ordering::SeqCst) > 0
    }

    /// Generates and caches a single thumbnail during idle background warming without bumping LRU on cache hits.
    #[allow(clippy::too_many_arguments)]
    fn warm_one(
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

// --- HTTP/1.1 Response helpers ---

struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: ResponseBody,
}

enum ResponseBody {
    Empty,
    Bytes(Vec<u8>),
    Stream {
        file: PathBuf,
        identity: String,
        start: u64,
        end: u64,
    },
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        416 => "Range Not Satisfiable",
        421 => "Misdirected Request",
        422 => "Unprocessable Entity",
        500 => "Internal Server Error",
        _ => "Status",
    }
}

fn empty_response(status: u16) -> HttpResponse {
    HttpResponse { status, headers: Vec::new(), body: ResponseBody::Empty }
}

fn bytes_response(status: u16, content_type: &str, cache: &str, bytes: Vec<u8>) -> HttpResponse {
    let mut headers = vec![
        ("Content-Type".into(), content_type.into()),
        ("X-Content-Type-Options".into(), "nosniff".into()),
    ];
    if !cache.is_empty() {
        headers.push(("Cache-Control".into(), cache.into()));
    }
    HttpResponse { status, headers, body: ResponseBody::Bytes(bytes) }
}

// --- Bounded HTTP line reader ---

enum LineRead {
    Eof,
    Line(String),
    TooLong,
    Closed,
}

fn read_bounded_line(
    reader: &mut BufReader<TcpStream>,
    max_bytes: usize,
    deadline: Option<Instant>,
) -> LineRead {
    let mut buf = Vec::new();
    loop {
        if let Some(limit) = deadline {
            let Some(rem) = limit.checked_duration_since(Instant::now()) else {
                return LineRead::Closed;
            };
            let _ = reader.get_ref().set_read_timeout(Some(rem.max(Duration::from_millis(1))));
        }
        let avail = match reader.fill_buf() {
            Ok(slice) => slice,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return LineRead::Closed,
        };
        if avail.is_empty() {
            return if buf.is_empty() { LineRead::Eof } else { LineRead::Closed };
        }
        if let Some(pos) = avail.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if buf.len() + take > max_bytes {
                return LineRead::TooLong;
            }
            buf.extend_from_slice(&avail[..take]);
            reader.consume(take);
            return match String::from_utf8(buf) {
                Ok(s) => LineRead::Line(s),
                Err(_) => LineRead::TooLong,
            };
        }
        let n = avail.len();
        if buf.len() + n > max_bytes {
            return LineRead::TooLong;
        }
        buf.extend_from_slice(avail);
        reader.consume(n);
    }
}

// --- Media Server ---

struct WarmState {
    generation: u64,
    pending: Option<Vec<String>>,
    stopped: bool,
    exited: bool,
}

struct WarmCoord {
    state: Mutex<WarmState>,
    cond: Condvar,
    warmed: Mutex<HashSet<String>>,
}

impl WarmCoord {
    fn new() -> Self {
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

struct ServerShared {
    media_token: String,
    media_prefix: String,
    media_base: String,
    allowed_origins: HashSet<String>,
    store_provider: StoreProvider,
    host: Arc<dyn MediaHost>,
    thumbs: Arc<ThumbQueue>,
    audio_lock: Mutex<()>,
    stopped: AtomicBool,
    warm: WarmCoord,
}

/// Cloneable handle for triggering or cancelling idle thumbnail warming (R-505, R-663).
#[derive(Clone)]
pub struct MediaWarmHandle {
    shared: Arc<ServerShared>,
}

impl MediaWarmHandle {
    pub fn warm_thumbnails(&self, row_ids: Vec<String>) -> Result<(), Failure> {
        start_warm_thumbnails(&self.shared, row_ids)
    }
}

pub struct MediaServer {
    media_port: u16,
    decode_port: u16,
    shared: Arc<ServerShared>,
}

impl MediaServer {
    pub fn start(
        media_token: String,
        allowed_origins: Vec<String>,
        store_provider: StoreProvider,
        host: Arc<dyn MediaHost>,
    ) -> Result<Self, Failure> {
        let media_listener = TcpListener::bind("127.0.0.1:0")?;
        let decode_listener = TcpListener::bind("127.0.0.1:0")?;
        let media_port = media_listener.local_addr()?.port();
        let decode_port = decode_listener.local_addr()?.port();
        let media_prefix = format!("/m/{media_token}/");
        let media_base = format!("http://127.0.0.1:{media_port}/m/{media_token}/");

        let shared = Arc::new(ServerShared {
            media_token,
            media_prefix,
            media_base,
            allowed_origins: allowed_origins.into_iter().collect(),
            store_provider,
            host,
            thumbs: ThumbQueue::new(),
            audio_lock: Mutex::new(()),
            stopped: AtomicBool::new(false),
            warm: WarmCoord::new(),
        });

        spawn_accept_loop(
            media_listener,
            media_port,
            false,
            MAX_MEDIA_CONNECTIONS,
            Arc::clone(&shared),
        );
        spawn_accept_loop(
            decode_listener,
            decode_port,
            true,
            MAX_DECODE_CONNECTIONS,
            Arc::clone(&shared),
        );
        spawn_warm_worker(Arc::clone(&shared));

        Ok(Self { media_port, decode_port, shared })
    }

    pub fn media_port(&self) -> u16 {
        self.media_port
    }

    pub fn decode_port(&self) -> u16 {
        self.decode_port
    }

    pub fn media_base(&self) -> String {
        format!("http://127.0.0.1:{}/m/{}/", self.media_port, self.shared.media_token)
    }

    pub fn warm_handle(&self) -> MediaWarmHandle {
        MediaWarmHandle { shared: Arc::clone(&self.shared) }
    }

    pub fn stop(&self) {
        self.shared.stopped.store(true, Ordering::SeqCst);
        {
            let mut st = self.shared.warm.state.lock().unwrap_or_else(|e| e.into_inner());
            st.stopped = true;
            st.generation = st.generation.wrapping_add(1);
            st.pending = None;
            self.shared.warm.cond.notify_all();
        }
        self.shared.thumbs.stop();
        // Wake up blocking accept() calls cleanly.
        let _ = TcpStream::connect(("127.0.0.1", self.media_port));
        let _ = TcpStream::connect(("127.0.0.1", self.decode_port));
        // Wait briefly for the single warm worker to exit so no thumbnail writes happen after lock release.
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut st = self.shared.warm.state.lock().unwrap_or_else(|e| e.into_inner());
        while !st.exited {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let (next, _) = self
                .shared
                .warm
                .cond
                .wait_timeout(st, rem)
                .unwrap_or_else(|e| e.into_inner());
            st = next;
        }
    }
}

fn spawn_warm_worker(shared: Arc<ServerShared>) {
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

fn start_warm_thumbnails(shared: &Arc<ServerShared>, row_ids: Vec<String>) -> Result<(), Failure> {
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

struct ConnGuard(Arc<AtomicUsize>);
impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn spawn_accept_loop(
    listener: TcpListener,
    local_port: u16,
    decode_only: bool,
    max_connections: usize,
    shared: Arc<ServerShared>,
) {
    let connections = Arc::new(AtomicUsize::new(0));
    let _ = std::thread::Builder::new().name("morph-http-accept".into()).spawn(move || {
        for incoming in listener.incoming() {
            if shared.stopped.load(Ordering::SeqCst) {
                break;
            }
            let Ok(stream) = incoming else { continue };
            if connections.fetch_add(1, Ordering::SeqCst) >= max_connections {
                connections.fetch_sub(1, Ordering::SeqCst);
                continue;
            }
            let s = Arc::clone(&shared);
            let conns = Arc::clone(&connections);
            let spawned = std::thread::Builder::new().name("morph-http".into()).spawn(move || {
                let _guard = ConnGuard(conns);
                let _ = catch_unwind(AssertUnwindSafe(|| {
                    handle_connection(stream, local_port, decode_only, &s);
                }));
            });
            if spawned.is_err() {
                connections.fetch_sub(1, Ordering::SeqCst);
            }
        }
    });
}

fn handle_connection(stream: TcpStream, local_port: u16, decode_only: bool, shared: &ServerShared) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
    let Ok(mut writer) = stream.try_clone() else { return };
    let mut reader = BufReader::new(stream);
    let expected_host = format!("127.0.0.1:{local_port}");

    loop {
        if shared.stopped.load(Ordering::SeqCst) {
            return;
        }
        // Wait for the start of the next request with the idle keep-alive timeout.
        let _ = reader.get_ref().set_read_timeout(Some(IDLE_READ_TIMEOUT));
        let req_line = match read_bounded_line(&mut reader, MAX_HEADER_BYTES, None) {
            LineRead::Eof | LineRead::Closed => return,
            LineRead::TooLong => {
                let _ = write_response(&mut writer, empty_response(400), None, false, false);
                return;
            }
            LineRead::Line(line) => line,
        };
        let header_deadline = Instant::now() + HEADER_DEADLINE;
        let mut remaining = MAX_HEADER_BYTES.saturating_sub(req_line.len());

        let line = req_line.trim_end_matches(['\r', '\n']);
        let mut parts = line.split_whitespace();
        let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next()) else {
            let _ = write_response(&mut writer, empty_response(400), None, false, false);
            return;
        };
        if parts.next().is_some()
            || (!version.eq_ignore_ascii_case("HTTP/1.1") && !version.eq_ignore_ascii_case("HTTP/1.0"))
        {
            let _ = write_response(&mut writer, empty_response(400), None, false, false);
            return;
        }

        let mut headers: HashMap<String, String> = HashMap::new();
        loop {
            if remaining == 0 {
                let _ = write_response(&mut writer, empty_response(400), None, false, false);
                return;
            }
            let hline = match read_bounded_line(&mut reader, remaining, Some(header_deadline)) {
                LineRead::Eof | LineRead::Closed => return,
                LineRead::TooLong => {
                    let _ = write_response(&mut writer, empty_response(400), None, false, false);
                    return;
                }
                LineRead::Line(l) => l,
            };
            remaining = remaining.saturating_sub(hline.len());
            let trimmed = hline.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                break;
            }
            let Some((raw_k, raw_v)) = trimmed.split_once(':') else {
                let _ = write_response(&mut writer, empty_response(400), None, false, false);
                return;
            };
            if !valid_header_name(raw_k) {
                let _ = write_response(&mut writer, empty_response(400), None, false, false);
                return;
            }
            let key = raw_k.to_ascii_lowercase();
            let val = raw_v.trim().to_string();
            // RFC 9112 §3.2: reject duplicate Host or Origin headers instead of overwriting.
            if (key == "host" || key == "origin") && headers.contains_key(&key) {
                let _ = write_response(&mut writer, empty_response(400), None, false, false);
                return;
            }
            headers.insert(key, val);
        }

        // Reject any request body framing on this read-only server so keep-alive can never desync/smuggle.
        if headers.contains_key("transfer-encoding")
            || headers.get("content-length").is_some_and(|v| v != "0")
        {
            let _ = write_response(&mut writer, empty_response(400), None, false, false);
            return;
        }

        let conn_tokens = headers.get("connection").map(String::as_str).unwrap_or("");
        let has_close = conn_tokens.split(',').any(|t| t.trim().eq_ignore_ascii_case("close"));
        let has_keep = conn_tokens.split(',').any(|t| t.trim().eq_ignore_ascii_case("keep-alive"));
        let keep_alive = if version.eq_ignore_ascii_case("HTTP/1.1") {
            !has_close
        } else {
            has_keep && !has_close
        };

        // DNS rebinding guard: Host must match exact 127.0.0.1:<local_port>.
        if headers.get("host").map(String::as_str) != Some(expected_host.as_str()) {
            let _ = write_response(&mut writer, empty_response(421), None, false, false);
            return;
        }

        let origin = headers
            .get("origin")
            .filter(|o| shared.allowed_origins.contains(o.as_str()))
            .map(String::as_str);

        if method == "OPTIONS" {
            if write_response(&mut writer, empty_response(200), origin, false, keep_alive).is_err()
                || !keep_alive
            {
                return;
            }
            continue;
        }

        let (raw_path, query) = target.split_once('?').unwrap_or((target, ""));
        if !token_prefix_matches(raw_path, &shared.media_prefix) {
            let _ = write_response(&mut writer, empty_response(403), origin, false, false);
            return;
        }
        if method != "GET" && method != "HEAD" {
            let _ = write_response(&mut writer, empty_response(405), origin, false, false);
            return;
        }

        let is_head = method == "HEAD";
        let range = headers.get("range").map(String::as_str);
        let response = route_media(
            shared,
            &raw_path[shared.media_prefix.len()..],
            query,
            range,
            is_head,
            decode_only,
            &writer,
        );
        let can_keep = keep_alive && response.status < 400;
        let ok = write_response(&mut writer, response, origin, is_head, can_keep).is_ok();
        if !ok || !can_keep {
            return;
        }
    }
}

fn write_response(
    writer: &mut TcpStream,
    res: HttpResponse,
    origin: Option<&str>,
    is_head: bool,
    keep_alive: bool,
) -> std::io::Result<()> {
    let no_body_status =
        res.status == 204 || res.status == 304 || (100..200).contains(&res.status);
    let content_len = match &res.body {
        ResponseBody::Empty => None,
        ResponseBody::Bytes(b) => Some(b.len() as u64),
        ResponseBody::Stream { start, end, .. } => Some(end.saturating_sub(*start) + 1),
    };
    let has_explicit_cl = res
        .headers
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("content-length"));

    let mut head = format!("HTTP/1.1 {} {}\r\nVary: Origin\r\n", res.status, reason_phrase(res.status));
    if let Some(orig) = origin.filter(|o| valid_header_piece(o)) {
        head.push_str(&format!(
            "Access-Control-Allow-Origin: {orig}\r\n\
             Access-Control-Allow-Headers: content-type, x-morph-token, range\r\n\
             Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n"
        ));
    }
    for (k, v) in &res.headers {
        if valid_header_name(k) && valid_header_piece(v) {
            if no_body_status && k.eq_ignore_ascii_case("content-length") {
                continue;
            }
            head.push_str(&format!("{k}: {v}\r\n"));
        }
    }
    if !no_body_status && !has_explicit_cl {
        head.push_str(&format!("Content-Length: {}\r\n", content_len.unwrap_or(0)));
    }
    head.push_str(if keep_alive { "Connection: keep-alive\r\n\r\n" } else { "Connection: close\r\n\r\n" });
    writer.write_all(head.as_bytes())?;

    if is_head || no_body_status {
        writer.flush()?;
        return Ok(());
    }
    match res.body {
        ResponseBody::Empty => {}
        ResponseBody::Bytes(bytes) => {
            writer.write_all(&bytes)?;
        }
        ResponseBody::Stream { file, identity, start, end } => {
            let mut at = start;
            while at <= end {
                let len = stream::PART.min(end - at + 1);
                let chunk = stream::read(&file, at, len, &identity)
                    .map_err(|e| std::io::Error::new(ErrorKind::BrokenPipe, e.message))?;
                if chunk.is_empty() {
                    // File truncated mid-stream: close socket so client never treats short body as complete.
                    return Err(std::io::Error::new(ErrorKind::UnexpectedEof, "truncated"));
                }
                writer.write_all(&chunk)?;
                at += chunk.len() as u64;
            }
        }
    }
    writer.flush()
}

fn route_media(
    shared: &ServerShared,
    rest: &str,
    query: &str,
    range: Option<&str>,
    is_head: bool,
    decode_only: bool,
    peer: &TcpStream,
) -> HttpResponse {
    let mut segments = Vec::new();
    for raw in rest.split('/').filter(|s| !s.is_empty()) {
        let Some(decoded) = percent_decode(raw) else { return empty_response(404) };
        segments.push(decoded);
    }
    let Some(host_kind) = segments.first().map(String::as_str) else {
        return empty_response(403);
    };
    let parts = &segments[1..];
    if decode_only && !matches!((host_kind, parts.len()), ("file", 2) | ("audio-cover", 2)) {
        return empty_response(403);
    }
    let Some((store, user_data)) = (shared.store_provider)() else {
        return empty_response(404);
    };

    match (host_kind, parts.len()) {
        ("audio-cover", 2) => handle_audio_cover(shared, &store, &parts[0], &parts[1]),
        ("file", 2) => handle_stream(shared, &store, &user_data, &parts[0], &parts[1], query, range, is_head, false, peer),
        ("thumb", 2) => handle_stream(shared, &store, &user_data, &parts[0], &parts[1], query, range, is_head, true, peer),
        ("cover", 1) => handle_folder_cover(shared, &store, &user_data, &parts[0], query, range, is_head, peer),
        ("nth", 2) => handle_nth_image(shared, &store, &user_data, &parts[0], &parts[1], query, range, is_head, peer),
        ("archive", 4) => handle_archive(&store, &parts[0], &parts[1], &parts[2], &parts[3]),
        ("asset", 2) => handle_asset(&store, &parts[0], &parts[1], range, is_head),
        _ => empty_response(403),
    }
}

fn handle_audio_cover(shared: &ServerShared, store: &str, row_id: &str, file_id: &str) -> HttpResponse {
    let _audio = locked(&shared.audio_lock);
    let Ok(entry) = library::served_file(&json!({ "store": store, "rowId": row_id, "fileId": file_id })) else {
        return empty_response(422);
    };
    if !entry["mime"].as_str().unwrap_or("").starts_with("audio/") {
        return empty_response(415);
    }
    match audio::cover(Path::new(entry["file"].as_str().unwrap_or(""))) {
        Ok((mime, bytes)) => bytes_response(200, mime, "no-store", bytes),
        Err(status) => empty_response(status),
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_stream(
    shared: &ServerShared,
    store: &str,
    user_data: &Path,
    row_id: &str,
    file_id: &str,
    query: &str,
    range: Option<&str>,
    is_head: bool,
    is_thumb: bool,
    peer: &TcpStream,
) -> HttpResponse {
    let Ok(entry) = library::served_file(&json!({ "store": store, "rowId": row_id, "fileId": file_id })) else {
        return empty_response(404);
    };
    let file = PathBuf::from(entry["file"].as_str().unwrap_or(""));
    let mime = entry["mime"].as_str().unwrap_or("");
    let size = entry["stat"]["size"].as_u64().unwrap_or(0);
    let mtime_ms = entry["stat"]["mtimeMs"].as_f64().unwrap_or(0.0);

    if is_thumb {
        if !(mime.starts_with("image/") || mime.starts_with("video/")) {
            return empty_response(415);
        }
        let made_at = if mime.starts_with("video/") { "480" } else { "640" };
        let decode_url = format!("{}file/{row_id}/{file_id}", shared.media_base);
        let Ok(bytes) = shared.thumbs.get(
            user_data,
            &file,
            size,
            size,
            mtime_ms,
            made_at,
            mime,
            decode_url,
            None,
            Arc::clone(&shared.host),
            Some(peer),
        ) else {
            return empty_response(404);
        };
        let cache = if query_param(query, "v").as_deref() == Some(thumb_version(size, mtime_ms).as_str()) {
            "private, max-age=86400, immutable"
        } else {
            "no-cache"
        };
        return bytes_response(200, "image/jpeg", cache, bytes);
    }

    if !(mime.starts_with("image/") || mime.starts_with("video/") || mime.starts_with("audio/") || mime == "application/pdf") {
        return empty_response(415);
    }
    serve_ranged_file(&file, mime, range, is_head, true)
}

fn serve_ranged_file(
    file: &Path,
    mime: &str,
    range: Option<&str>,
    is_head: bool,
    no_store: bool,
) -> HttpResponse {
    let Ok(info) = stream::range(file, range) else {
        return empty_response(404);
    };
    let status = info["status"].as_u64().unwrap_or(404) as u16;
    let size = info["size"].as_u64().unwrap_or(0);
    if status == 416 {
        return HttpResponse {
            status: 416,
            headers: vec![("Content-Range".into(), format!("bytes */{size}"))],
            body: ResponseBody::Empty,
        };
    }
    let start = info["start"].as_u64().unwrap_or(0);
    let end = info["end"]
        .as_i64()
        .or_else(|| info["end"].as_f64().map(|v| v as i64))
        .unwrap_or(-1);
    let identity = info["identity"].as_str().unwrap_or("").to_string();
    let content_len = if size == 0 || end < start as i64 {
        0
    } else {
        (end as u64) - start + 1
    };

    let mut headers = vec![
        ("Content-Type".into(), mime.into()),
        ("Accept-Ranges".into(), "bytes".into()),
        ("X-Content-Type-Options".into(), "nosniff".into()),
        ("Content-Length".into(), content_len.to_string()),
    ];
    if no_store {
        headers.push(("Cache-Control".into(), "no-store".into()));
    }
    if status == 206 {
        headers.push(("Content-Range".into(), format!("bytes {start}-{end}/{size}")));
    }
    if is_head || size == 0 || content_len == 0 {
        return HttpResponse { status, headers, body: ResponseBody::Empty };
    }
    HttpResponse {
        status,
        headers,
        body: ResponseBody::Stream { file: file.to_path_buf(), identity, start, end: end as u64 },
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_folder_cover(
    shared: &ServerShared,
    store: &str,
    user_data: &Path,
    row_id: &str,
    query: &str,
    range: Option<&str>,
    is_head: bool,
    peer: &TcpStream,
) -> HttpResponse {
    let Ok(lib) = library::get(store) else { return empty_response(404) };
    let Ok(row) = lib.readable_row(row_id) else { return empty_response(404) };
    let full = query_param(query, "full").as_deref() == Some("1");

    // 1. Chosen banner asset or first non-role asset in the record (streamed safely with reparse-point check).
    if let Some(record) = row.record.as_deref() {
        let banner_id = record["details"]["bannerAssetId"].as_str();
        let assets = record["assets"].as_array();
        let chosen = assets
            .and_then(|list| {
                banner_id
                    .and_then(|bid| list.iter().find(|a| a["assetId"].as_str() == Some(bid)))
                    .or_else(|| list.iter().find(|a| a.get("role").is_none_or(Value::is_null)))
            })
            .and_then(|a| a["assetId"].as_str());
        if let Some(asset_id) = chosen {
            if let Ok(asset) = lib.asset(row_id, asset_id) {
                let path = PathBuf::from(asset["file"].as_str().unwrap_or(""));
                let mime = asset["mediaType"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| path.file_name().and_then(|n| image_mime(&n.to_string_lossy())))
                    .unwrap_or("application/octet-stream");
                let res = serve_ranged_file(&path, mime, range, is_head, false);
                if res.status != 404 {
                    return res;
                }
            }
        }
    }

    // 2. Folder file list: check first audio track's embedded cover via library::served_file (reparse-safe).
    let Ok(names_val) = content::files(&row.path) else { return empty_response(404) };
    let names: Vec<String> = names_val
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();

    if let Some(track) = names.iter().find(|n| audio_mime(n).is_some()) {
        if let Some(mime) = audio_mime(track) {
            if let Ok(id_val) = library::serve_file(&json!({
                "store": store,
                "rowId": row_id,
                "name": track,
                "mime": mime,
            })) {
                let id = id_val.as_str().unwrap_or("");
                if let Ok(entry) = library::served_file(&json!({ "store": store, "rowId": row_id, "fileId": id })) {
                    let track_path = PathBuf::from(entry["file"].as_str().unwrap_or(""));
                    let size = entry["stat"]["size"].as_u64().unwrap_or(0);
                    let mtime_ms = entry["stat"]["mtimeMs"].as_f64().unwrap_or(0.0);
                    let made_at = format!("audio-cover/{THUMB_EDGE}");
                    if !full {
                        if let Ok(Reply::Both(_, bytes)) = thumb_cache::read(
                            user_data,
                            &json!({
                                "file": track_path.to_string_lossy(),
                                "size": size,
                                "modified": mtime_ms,
                                "madeAt": made_at,
                            }),
                        ) {
                            shared.thumbs.maybe_trim(user_data);
                            return bytes_response(200, "image/jpeg", "", bytes);
                        }
                    }
                    let cover = {
                        let _audio = locked(&shared.audio_lock);
                        audio::cover(&track_path)
                    };
                    if let Ok((cover_mime, cover_bytes)) = cover {
                        if full {
                            return bytes_response(200, cover_mime, "no-store", cover_bytes);
                        }
                        let cover_len = cover_bytes.len() as u64;
                        let decode_url = format!("{}audio-cover/{row_id}/{id}", shared.media_base);
                        match shared.thumbs.get(
                            user_data,
                            &track_path,
                            size,
                            cover_len,
                            mtime_ms,
                            &made_at,
                            "image/jpeg",
                            decode_url,
                            Some(cover_bytes.clone()),
                            Arc::clone(&shared.host),
                            Some(peer),
                        ) {
                            Ok(thumb) => return bytes_response(200, "image/jpeg", "", thumb),
                            Err(_) => return bytes_response(200, cover_mime, "no-store", cover_bytes),
                        }
                    }
                }
            }
        }
    }

    // 3. Unique cover/folder/front/artist image, or first image in folder.
    let images: Vec<&String> = names.iter().filter(|n| image_mime(n).is_some()).collect();
    let named: Vec<&String> = images
        .iter()
        .copied()
        .filter(|n| {
            let Some((stem, ext)) = n.rsplit_once('.') else { return false };
            !ext.is_empty() && matches!(stem.to_ascii_lowercase().as_str(), "cover" | "folder" | "front" | "artist")
        })
        .collect();
    let chosen_name = if named.len() == 1 {
        Some(named[0])
    } else {
        images.first().copied()
    };
    let Some(name) = chosen_name else { return empty_response(404) };
    let Some(mime) = image_mime(name) else { return empty_response(404) };
    let Ok(id_val) = library::serve_file(&json!({
        "store": store,
        "rowId": row_id,
        "name": name,
        "mime": mime,
    })) else {
        return empty_response(404);
    };
    let id = id_val.as_str().unwrap_or("");
    if full {
        return handle_stream(shared, store, user_data, row_id, id, query, range, is_head, false, peer);
    }
    let small = handle_stream(shared, store, user_data, row_id, id, query, range, is_head, true, peer);
    if (200..300).contains(&small.status) {
        small
    } else {
        handle_stream(shared, store, user_data, row_id, id, query, range, is_head, false, peer)
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_nth_image(
    shared: &ServerShared,
    store: &str,
    user_data: &Path,
    row_id: &str,
    index_str: &str,
    query: &str,
    range: Option<&str>,
    is_head: bool,
    peer: &TcpStream,
) -> HttpResponse {
    let Ok(index) = index_str.parse::<usize>() else { return empty_response(404) };
    if !(1..=999).contains(&index) {
        return empty_response(404);
    }
    let Ok(lib) = library::get(store) else { return empty_response(404) };
    let Ok(row) = lib.readable_row(row_id) else { return empty_response(404) };
    let Ok(names_val) = content::files(&row.path) else { return empty_response(404) };
    let chosen = names_val
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|name| image_mime(name).is_some())
        .nth(index - 1);
    let Some(name) = chosen else { return empty_response(404) };
    let Some(mime) = image_mime(name) else { return empty_response(404) };
    let Ok(id_val) = library::serve_file(&json!({
        "store": store,
        "rowId": row_id,
        "name": name,
        "mime": mime,
    })) else {
        return empty_response(404);
    };
    let id = id_val.as_str().unwrap_or("");
    let full = query_param(query, "full").as_deref() == Some("1");
    handle_stream(shared, store, user_data, row_id, id, query, range, is_head, !full, peer)
}

fn handle_archive(store: &str, row_id: &str, file_id: &str, token: &str, number: &str) -> HttpResponse {
    let Some(explorer) = explorer_dispatch::get_for_library(store) else {
        return empty_response(404);
    };
    match explorer.read_archive_entry(row_id, file_id, token, number) {
        Ok((mime, bytes)) => bytes_response(200, &mime, "no-store", bytes),
        Err(_) => empty_response(404),
    }
}

fn handle_asset(store: &str, row_id: &str, asset_id: &str, range: Option<&str>, is_head: bool) -> HttpResponse {
    let Ok(lib) = library::get(store) else { return empty_response(404) };
    let Ok(asset) = lib.asset(row_id, asset_id) else { return empty_response(404) };
    let file = PathBuf::from(asset["file"].as_str().unwrap_or(""));
    let mime = asset["mediaType"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| file.file_name().and_then(|n| image_mime(&n.to_string_lossy())))
        .unwrap_or("application/octet-stream");
    serve_ranged_file(&file, mime, range, is_head, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_decoding_and_query_parsing_work() {
        assert_eq!(percent_decode("a%20b%2Fc"), Some("a b/c".into()));
        assert_eq!(percent_decode("bad%2"), None);
        assert_eq!(query_param("full=1&v=123", "full"), Some("1".into()));
        assert_eq!(query_param("v=123-456-640", "v"), Some("123-456-640".into()));
        assert_eq!(image_mime(".jpg"), None);
        assert_eq!(audio_mime(".mp3"), None);
        assert_eq!(image_mime("a.jpg"), Some("image/jpeg"));
        assert_eq!(audio_mime("a.mp3"), Some("audio/mpeg"));
    }
}
