// R-662 / R-667: Rust HTTP/1.1 media server serving `/m/<media_token>/<route>` directly from morph_core.
// Split into focused submodules: http (protocol & routes), thumb_queue (worker pool & dedup), and warmer (idle warming).
mod http;
mod thumb_queue;
mod warmer;

use std::collections::{HashSet, VecDeque};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::host::Failure;
use crate::picture_type;

use http::spawn_accept_loop;
use thumb_queue::ThumbQueue;
use warmer::{spawn_warm_worker, start_warm_thumbnails, WarmCoord};

const THUMB_EDGE: u32 = 640;
const MAX_MEDIA_CONNECTIONS: usize = 128;
const MAX_DECODE_CONNECTIONS: usize = 16;
const MAX_VIEW_CONNECTIONS: usize = 32;

/// Distinguishes the three loopback ports so viewer images get dedicated Chromium HTTP/1.1 sockets (R-670).
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PortKind {
    Media,
    Decode,
    View,
}
// R-669: tiny bounded RAM cache for viewport-sized viewer images so the reader's preload + DOM <img> + peeks
// never decode/encode the same photo twice over no-store loopback HTTP. Cleared on memory_level(low).
const VIEW_CACHE_ENTRIES: usize = 8;
const VIEW_CACHE_BYTES: usize = 6 * 1024 * 1024;

pub(super) struct ViewCache {
    inner: Mutex<(VecDeque<(String, Vec<u8>)>, usize)>,
}

impl ViewCache {
    fn new() -> Self {
        Self { inner: Mutex::new((VecDeque::new(), 0)) }
    }

    pub(super) fn get(&self, key: &str) -> Option<Vec<u8>> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let pos = guard.0.iter().position(|(k, _)| k == key)?;
        let item = guard.0.remove(pos)?;
        let bytes = item.1.clone();
        guard.0.push_back(item);
        Some(bytes)
    }

    pub(super) fn put(&self, key: String, bytes: Vec<u8>) {
        if bytes.len() > VIEW_CACHE_BYTES {
            return;
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = guard.0.iter().position(|(k, _)| k == &key) {
            if let Some((_, old)) = guard.0.remove(pos) {
                guard.1 = guard.1.saturating_sub(old.len());
            }
        }
        while guard.0.len() >= VIEW_CACHE_ENTRIES || guard.1 + bytes.len() > VIEW_CACHE_BYTES {
            let Some((_, evicted)) = guard.0.pop_front() else { break };
            guard.1 = guard.1.saturating_sub(evicted.len());
        }
        guard.1 += bytes.len();
        guard.0.push_back((key, bytes));
    }

    pub(super) fn clear(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.0.clear();
        guard.1 = 0;
    }
}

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

struct ServerShared {
    media_token: String,
    media_prefix: String,
    media_base: String,
    allowed_origins: HashSet<String>,
    store_provider: StoreProvider,
    host: Arc<dyn MediaHost>,
    thumbs: Arc<ThumbQueue>,
    view_cache: ViewCache,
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
    view_port: u16,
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
        let view_listener = TcpListener::bind("127.0.0.1:0")?;
        let media_port = media_listener.local_addr()?.port();
        let decode_port = decode_listener.local_addr()?.port();
        let view_port = view_listener.local_addr()?.port();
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
            view_cache: ViewCache::new(),
            audio_lock: Mutex::new(()),
            stopped: AtomicBool::new(false),
            warm: WarmCoord::new(),
        });

        spawn_accept_loop(
            media_listener,
            media_port,
            PortKind::Media,
            MAX_MEDIA_CONNECTIONS,
            Arc::clone(&shared),
        );
        spawn_accept_loop(
            decode_listener,
            decode_port,
            PortKind::Decode,
            MAX_DECODE_CONNECTIONS,
            Arc::clone(&shared),
        );
        spawn_accept_loop(
            view_listener,
            view_port,
            PortKind::View,
            MAX_VIEW_CONNECTIONS,
            Arc::clone(&shared),
        );
        spawn_warm_worker(Arc::clone(&shared));

        Ok(Self { media_port, decode_port, view_port, shared })
    }

    pub fn media_port(&self) -> u16 {
        self.media_port
    }

    pub fn decode_port(&self) -> u16 {
        self.decode_port
    }

    pub fn view_port(&self) -> u16 {
        self.view_port
    }

    pub fn media_base(&self) -> String {
        format!("http://127.0.0.1:{}/m/{}/", self.media_port, self.shared.media_token)
    }

    pub fn warm_handle(&self) -> MediaWarmHandle {
        MediaWarmHandle { shared: Arc::clone(&self.shared) }
    }

    pub fn clear_view_cache(&self) {
        self.shared.view_cache.clear();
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
        let _ = TcpStream::connect(("127.0.0.1", self.view_port));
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
