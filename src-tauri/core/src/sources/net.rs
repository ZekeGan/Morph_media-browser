// The only place here that reaches the network. Redirects are never followed here: the caller checks the next address
// first. An address anyone could have typed (a web page, a picture's address) goes through `checked`: its host is
// resolved once, every answer must be a public address, and the connection goes to exactly those, so a second answer
// of the name server cannot point it at this computer or the local network (R-334).
use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::prelude::{Engine, BASE64_STANDARD};
use serde_json::{json, Value};
use ureq::unversioned::resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver};
use ureq::unversioned::transport::{DefaultConnector, NextTimeout};
use url::{Host, Url};

use super::{source, Failure};
use crate::host::{Answer, Reply};

pub const TIME: Duration = Duration::from_secs(15);
// R-677, R-828: MusicBrainz may take 10 to 20 seconds to answer a new connection, and be busy after that. The window
// names this time while it waits (FolderSourceImport.tsx).
pub const MB_TIME: Duration = Duration::from_secs(45);
// How much of an answer nobody needs is read to keep its connection, and how long that may hold up the next try.
const UNREAD_MOST: u64 = 64 * 1024;
const UNREAD_TIME: Duration = Duration::from_secs(1);
const TOO_LARGE: &str = "來源回應過大";
const PRIVATE: &str = "不允許本機或內網位址";

// Waits in milliseconds; unit tests make them short. A busy site is asked again after the time it gives (Retry-After),
// kept between 1 and 10 seconds (R-461); a dropped connection or 502/504 after a short pause (R-570).
static BUSY: AtomicU64 = AtomicU64::new(2000);
static BUSY_MOST: AtomicU64 = AtomicU64::new(10_000);
static DROPPED: AtomicU64 = AtomicU64::new(400);
// MusicBrainz asks for at most one request a second.
static PACE: AtomicU64 = AtomicU64::new(1000);

#[derive(Clone)]
pub struct Request {
    pub url: Url,
    pub headers: Vec<(&'static str, String)>,
    /// A body makes it a POST, else it is a GET.
    pub body: Option<String>,
    /// A redirect is an answer to look at; else it is a failure.
    pub redirects: bool,
    /// The only addresses to connect to.
    pub addresses: Option<Vec<IpAddr>>,
    pub until: Instant,
}

impl Request {
    pub fn new(url: Url, headers: Vec<(&'static str, String)>) -> Self {
        let budget =
            if url.host_str().is_some_and(|h| h.eq_ignore_ascii_case("musicbrainz.org")) { MB_TIME } else { TIME };
        let until = Instant::now() + budget;
        Request { url, headers, body: None, redirects: false, addresses: None, until }
    }

    fn late(&self) -> bool {
        Instant::now() >= self.until
    }

    fn wait(&self, ms: u64) {
        std::thread::sleep(Duration::from_millis(ms).min(self.until.saturating_duration_since(Instant::now())));
    }
}

pub struct Response {
    pub status: u16,
    headers: HashMap<String, String>,
    body: Box<dyn Read + Send>,
    until: Instant,
}

#[derive(Debug, PartialEq)]
pub enum Broken {
    Offline,
    Slow,
}

impl From<Broken> for Failure {
    fn from(broken: Broken) -> Self {
        source(if broken == Broken::Slow { "slow" } else { "offline" })
    }
}

impl Response {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(String::as_str)
    }

    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn redirects(&self) -> bool {
        matches!(self.status, 301 | 302 | 303 | 307 | 308)
    }

    /// Reads what is left of an answer nobody needs, as only then its connection is used again (R-828).
    pub fn finish(self) {
        let (done, wait) = channel();
        // One that stops halfway is left to this thread, which ends with the time of its request.
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut self.body.take(UNREAD_MOST), &mut std::io::sink());
            let _ = done.send(());
        });
        let _ = wait.recv_timeout(UNREAD_TIME);
    }

    /// The body, when it is not larger than `limit` (also once unpacked).
    pub fn bytes(self, limit: usize) -> Result<Vec<u8>, Failure> {
        if self.header("content-length").and_then(|size| size.parse::<u64>().ok()).is_some_and(|n| n > limit as u64) {
            return Err(TOO_LARGE.into());
        }
        let mut bytes = Vec::new();
        let read = self.body.take(limit as u64 + 1).read_to_end(&mut bytes);
        if bytes.len() > limit {
            return Err(TOO_LARGE.into());
        }
        match read {
            Ok(_) => Ok(bytes),
            Err(_) if Instant::now() >= self.until => Err(source("slow")),
            Err(_) => Err(source("offline")),
        }
    }
}

// No proxy from the environment: it would look up the host again, past the check of `checked`.
static AGENT: LazyLock<ureq::Agent> = LazyLock::new(|| agent(Anywhere(DefaultResolver::default())));

fn agent(resolver: impl Resolver) -> ureq::Agent {
    // Not the TLS of Windows: to complete a certificate it may fetch an address the certificate names, also one in the
    // local network, past every check here.
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::Rustls)
        .root_certs(ureq::tls::RootCerts::WebPki)
        .build();
    let config = ureq::Agent::config_builder()
        .tls_config(tls)
        .proxy(None)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .build();
    ureq::Agent::with_parts(config, DefaultConnector::default(), resolver)
}

// One address is tried after the other, so IPv4 goes first: where IPv6 is dropped without a word, every request would
// wait for it.
#[derive(Debug)]
struct Anywhere(DefaultResolver);

impl Resolver for Anywhere {
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        config: &ureq::config::Config,
        timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let mut found = self.0.resolve(uri, config, timeout)?;
        found.sort_by_key(SocketAddr::is_ipv6);
        Ok(found)
    }
}

#[derive(Debug)]
struct Only(Vec<IpAddr>);

impl Resolver for Only {
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        _: &ureq::config::Config,
        _: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let port = uri.port_u16().unwrap_or(if uri.scheme_str() == Some("http") { 80 } else { 443 });
        let mut found = self.empty();
        let mut addresses = self.0.clone();
        addresses.sort_by_key(IpAddr::is_ipv6);
        // As many as fit.
        for address in addresses.into_iter().take(16) {
            found.push(SocketAddr::new(address, port));
        }
        Ok(found)
    }
}

pub fn send(request: &Request) -> Result<Response, Broken> {
    if request.late() {
        return Err(Broken::Slow);
    }
    if let Some(ask) = ASKED.get() {
        return asked(ask, request);
    }
    let sent = match &request.addresses {
        Some(addresses) => run(&agent(Only(addresses.clone())), request),
        None => run(&AGENT, request),
    };
    match sent {
        Ok(response) if response.redirects() && !request.redirects => Err(Broken::Offline),
        Ok(response) => Ok(response),
        Err(ureq::Error::Timeout(_)) => Err(Broken::Slow),
        Err(_) if request.late() => Err(Broken::Slow),
        Err(_) => Err(Broken::Offline),
    }
}

fn run(agent: &ureq::Agent, request: &Request) -> Result<Response, ureq::Error> {
    let method = if request.body.is_some() { "POST" } else { "GET" };
    let mut builder = ureq::http::Request::builder().method(method).uri(request.url.as_str());
    for (name, value) in &request.headers {
        builder = builder.header(*name, value);
    }
    let left = request.until.saturating_duration_since(Instant::now());
    let answer = match &request.body {
        Some(body) => {
            let sent = builder.body(body.as_str())?;
            agent.run(agent.configure_request(sent).timeout_global(Some(left)).build())?
        }
        None => {
            let sent = builder.body(())?;
            agent.run(agent.configure_request(sent).timeout_global(Some(left)).build())?
        }
    };
    let (parts, body) = answer.into_parts();
    let headers = parts
        .headers
        .iter()
        .filter_map(|(name, value)| Some((name.as_str().to_string(), value.to_str().ok()?.to_string())))
        .collect();
    Ok(Response { status: parts.status.as_u16(), headers, body: Box::new(body.into_reader()), until: request.until })
}

// --- Addresses ---

fn private_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    matches!(a, 0 | 10 | 127 | 224..)
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        // Protocol assignments, documentation and benchmarking ranges.
        || (a == 192 && b == 0)
        || (a == 198 && matches!(b, 18 | 19 | 51))
        || (a == 203 && b == 0)
}

/// Any IPv6 form that carries an IPv4 address (mapped, NAT64, 6to4) is judged by that one.
pub fn private(ip: IpAddr) -> bool {
    let ip = match ip {
        IpAddr::V4(ip) => return private_v4(ip),
        IpAddr::V6(ip) => ip,
    };
    let g = ip.segments();
    let v4 = |high: u16, low: u16| Ipv4Addr::from(u32::from(high) << 16 | u32::from(low));
    if g[..5] == [0; 5] && (g[5] == 0xffff || g[5] == 0) {
        return (g[5] == 0 && g[6] == 0) || private_v4(v4(g[6], g[7]));
    }
    if g[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return private_v4(v4(g[6], g[7]));
    }
    if g[0] == 0x2002 {
        return private_v4(v4(g[1], g[2]));
    }
    ip == Ipv6Addr::UNSPECIFIED
        || (g[0] & 0xfe00) == 0xfc00
        // Link-local and the old site-local.
        || (g[0] & 0xff80) == 0xfe80
        || (g[0] & 0xff00) == 0xff00
        // Teredo and documentation.
        || (g[0] == 0x2001 && matches!(g[1], 0 | 0x0db8))
        // NAT64 of a local network.
        || g[..3] == [0x64, 0xff9b, 1]
}

fn resolve(host: &str) -> Vec<IpAddr> {
    if let Some(ask) = ASKED.get() {
        let answer = question(ask, json!({ "lookup": host }), TIME).unwrap_or_default();
        return super::values::list(&answer["addresses"]).iter().filter_map(|ip| ip.as_str()?.parse().ok()).collect();
    }
    let (found, wait) = channel();
    let name = host.to_string();
    // The name server may take longer than anyone waits; the thread ends when it answers.
    std::thread::spawn(move || {
        let _ = found.send((name.as_str(), 0).to_socket_addrs().map(|list| list.map(|one| one.ip()).collect()));
    });
    wait.recv_timeout(TIME).ok().and_then(Result::ok).unwrap_or_default()
}

/// Where an address anyone could have typed may be connected to. `unknown`: what to say when its host has no address.
pub fn checked(url: &Url, unknown: Failure) -> Result<Vec<IpAddr>, Failure> {
    let addresses = match url.host() {
        Some(Host::Ipv4(ip)) => vec![IpAddr::V4(ip)],
        Some(Host::Ipv6(ip)) => vec![IpAddr::V6(ip)],
        Some(Host::Domain(name)) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            if name == "localhost" || name.ends_with(".localhost") {
                return Err(PRIVATE.into());
            }
            resolve(&name)
        }
        None => Vec::new(),
    };
    if addresses.is_empty() {
        return Err(unknown);
    }
    if addresses.iter().any(|ip| private(*ip)) {
        return Err(PRIVATE.into());
    }
    Ok(addresses)
}

// --- Asking a source ---

pub fn kind_of(status: u16) -> &'static str {
    match status {
        404 | 410 => "notFound",
        // 400 is how token endpoints answer wrong credentials.
        400 | 401 | 403 => "restricted",
        429 | 503 => "busy",
        _ => "offline",
    }
}

const MAX_BUSY_RETRIES: u32 = 3;
// R-831: an overloaded MusicBrainz turns most requests away, whoever asks, so it is asked again until its time is over
// (about ten times); this many only bounds the short waits of tests.
const MB_BUSY_RETRIES: u32 = 14;
const MAX_COOLDOWN_MS: u64 = 60_000;
const MAX_COOLDOWNS: usize = 64;
const MAX_PACERS: usize = 64;

struct HostSlot {
    state: Mutex<(bool, Option<Instant>)>,
    ready: Condvar,
}

impl HostSlot {
    fn new() -> Self {
        Self { state: Mutex::new((false, None)), ready: Condvar::new() }
    }
}

struct SlotGuard<'a> {
    slot: &'a HostSlot,
}

impl Drop for SlotGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.slot.state.lock().unwrap_or_else(|broken| broken.into_inner());
        guard.0 = false;
        guard.1 = Some(Instant::now());
        self.slot.ready.notify_one();
    }
}

static JITTER: AtomicU64 = AtomicU64::new(1);
static COOLDOWNS: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);
static HOST_PACERS: LazyLock<Mutex<HashMap<String, Arc<HostSlot>>>> = LazyLock::new(Mutex::default);

pub fn clear_cooldowns() {
    COOLDOWNS.lock().unwrap_or_else(|broken| broken.into_inner()).clear();
}

fn cooldown_key(url: &Url) -> String {
    format!("{}:{}", url.host_str().unwrap_or("").to_ascii_lowercase(), url.port_or_known_default().unwrap_or(0))
}

fn cooldown_secs(key: &str) -> Option<u64> {
    let mut map = COOLDOWNS.lock().unwrap_or_else(|broken| broken.into_inner());
    let now = Instant::now();
    match map.get(key) {
        Some(&until) if until > now => {
            let ms = until.saturating_duration_since(now).as_millis() as u64;
            Some(ms.div_ceil(1000).max(1))
        }
        Some(_) => {
            map.remove(key);
            None
        }
        None => None,
    }
}

fn busy_failure(secs: Option<u64>) -> Failure {
    match secs.filter(|&s| s > 0) {
        Some(s) => format!("source:busy:{s}").into(),
        None => source("busy"),
    }
}

fn set_cooldown(key: String, ms: u64) {
    let clamped = ms.min(MAX_COOLDOWN_MS);
    if clamped == 0 {
        return;
    }
    let mut map = COOLDOWNS.lock().unwrap_or_else(|broken| broken.into_inner());
    let now = Instant::now();
    map.retain(|_, until| *until > now);
    if map.len() >= MAX_COOLDOWNS && !map.contains_key(&key) {
        if let Some(soonest) = map.iter().min_by_key(|(_, until)| *until).map(|(k, _)| k.clone()) {
            map.remove(&soonest);
        }
    }
    let until = now + Duration::from_millis(clamped);
    map.entry(key)
        .and_modify(|existing| {
            if until > *existing {
                *existing = until;
            }
        })
        .or_insert(until);
}

/// R-671, R-677: per-host minimum interval (scaled by `PACE` so unit tests stay fast).
fn host_pace_ms(host: &str) -> u64 {
    let base = match host {
        "musicbrainz.org" => 1500,
        "coverartarchive.org" => 500,
        "itunes.apple.com" | "nhentai.net" | "api.syosetu.com" => 1100,
        "api.mangadex.org" | "openlibrary.org" | "api.deezer.com" | "graphql.anilist.co" | "api.vndb.org" => 300,
        _ => return 0,
    };
    let pace = PACE.load(Ordering::Relaxed);
    if pace == 0 {
        return 0;
    }
    (base * pace / 1000).max(1)
}

fn send_paced(request: &Request) -> Result<Response, Broken> {
    let host = request.url.host_str().unwrap_or("").to_ascii_lowercase();
    let pace_ms = host_pace_ms(&host);
    if pace_ms == 0 {
        return send(request);
    }
    let slot = {
        let mut map = HOST_PACERS.lock().unwrap_or_else(|broken| broken.into_inner());
        if map.len() >= MAX_PACERS && !map.contains_key(&host) {
            return send(request);
        }
        map.entry(host).or_insert_with(|| Arc::new(HostSlot::new())).clone()
    };
    let pace = Duration::from_millis(pace_ms);
    {
        let mut guard = slot.state.lock().unwrap_or_else(|broken| broken.into_inner());
        loop {
            let now = Instant::now();
            if now >= request.until {
                return Err(Broken::Slow);
            }
            let left = request.until.saturating_duration_since(now);
            if guard.0 {
                let (next, _) = slot.ready.wait_timeout(guard, left).unwrap_or_else(|broken| broken.into_inner());
                guard = next;
                continue;
            }
            if let Some(prev) = guard.1 {
                let need = pace.saturating_sub(prev.elapsed());
                if !need.is_zero() {
                    if need >= left {
                        return Err(Broken::Slow);
                    }
                    let (next, _) = slot.ready.wait_timeout(guard, need).unwrap_or_else(|broken| broken.into_inner());
                    guard = next;
                    continue;
                }
            }
            guard.0 = true;
            break;
        }
    }
    let _release = SlotGuard { slot: &slot };
    send(request)
}

/// Parses explicit rate-limit wait headers in milliseconds (Retry-After, X-RateLimit-Retry-After, X-RateLimit-Reset).
fn explicit_busy_wait_ms(response: &Response) -> Option<u64> {
    let parse_secs = |name: &str| {
        response
            .header(name)
            .and_then(|text| text.trim().parse::<f64>().ok())
            .filter(|secs| secs.is_finite() && *secs > 0.0)
    };
    if let Some(secs) = parse_secs("retry-after").or_else(|| parse_secs("x-ratelimit-retry-after")) {
        return Some((secs * 1000.0).min(120_000.0) as u64);
    }
    if let Some(reset) = parse_secs("x-ratelimit-reset") {
        let secs = if reset >= 1_000_000_000.0 {
            let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64();
            reset - now
        } else {
            reset
        };
        if secs > 0.0 {
            return Some((secs * 1000.0).min(120_000.0) as u64);
        }
    }
    None
}

fn backoff_wait_ms(attempt: u32, host: &str) -> u64 {
    let base = BUSY.load(Ordering::Relaxed);
    let most = BUSY_MOST.load(Ordering::Relaxed);
    let scaled = if host == "musicbrainz.org" && base >= 1000 {
        if attempt == 0 {
            2500
        } else {
            3500
        }
    } else {
        match attempt {
            0 => base,
            1 => base.saturating_mul(3) / 2,
            _ => base.saturating_mul(5) / 2,
        }
    };
    let jitter =
        if base >= 4 { JITTER.fetch_add(1, Ordering::Relaxed).wrapping_mul(2_654_435_761) % (base / 4 + 1) } else { 0 };
    scaled.saturating_add(jitter).min(most)
}

/// Asks a source, retrying busy (429/503) up to 3 times (MusicBrainz: until its time is over) with backoff/headers and
/// per-host cooldown, and once on dropped GET / 502 / 504 (R-461, R-570, R-671, R-677, R-831). A failure says why (see `source`).
pub fn ask(request: &Request) -> Result<Response, Failure> {
    let key = cooldown_key(&request.url);
    let host = request.url.host_str().unwrap_or("").to_ascii_lowercase();
    let get = request.body.is_none();
    let most_retries = if host == "musicbrainz.org" { MB_BUSY_RETRIES } else { MAX_BUSY_RETRIES };
    let mut busy_retries = 0u32;
    let mut dropped_retried = false;
    loop {
        if let Some(secs) = cooldown_secs(&key) {
            return Err(busy_failure(Some(secs)));
        }
        match send_paced(request) {
            Err(Broken::Offline) if !dropped_retried && get && !request.late() => {
                dropped_retried = true;
                request.wait(DROPPED.load(Ordering::Relaxed));
                if request.late() {
                    return Err(source("slow"));
                }
            }
            Err(broken) => return Err(broken.into()),
            Ok(response) => {
                if response.ok() || (request.redirects && response.redirects()) {
                    return Ok(response);
                }
                let kind = kind_of(response.status);
                if kind == "busy" {
                    let explicit = explicit_busy_wait_ms(&response);
                    response.finish();
                    let left_ms = request.until.saturating_duration_since(Instant::now()).as_millis() as u64;
                    let most = BUSY_MOST.load(Ordering::Relaxed);
                    if let Some(wait_ms) = explicit {
                        let effective = wait_ms.max(1000).min(most);
                        // A wait longer than the remaining budget (or production max wait) fails fast and sets host cooldown.
                        let exceeds_cap = most >= 1000 && wait_ms > most;
                        let max_budget = if host == "musicbrainz.org" { MB_TIME } else { TIME }.as_millis() as u64;
                        if wait_ms >= left_ms || effective >= left_ms || wait_ms > max_budget || exceeds_cap {
                            set_cooldown(key.clone(), wait_ms);
                            return Err(busy_failure(cooldown_secs(&key)));
                        }
                    }
                    if busy_retries >= most_retries {
                        if let Some(wait_ms) = explicit {
                            set_cooldown(key.clone(), wait_ms);
                            return Err(busy_failure(cooldown_secs(&key)));
                        }
                        return Err(source("busy"));
                    }
                    let pause = match explicit {
                        // R-828: MusicBrainz always says 1 second, also when all of it is overloaded.
                        Some(wait_ms) if host == "musicbrainz.org" => {
                            wait_ms.max(backoff_wait_ms(busy_retries, &host)).min(most)
                        }
                        Some(wait_ms) => wait_ms.max(1000).min(most),
                        None => backoff_wait_ms(busy_retries, &host),
                    };
                    if pause >= left_ms {
                        return Err(source("busy"));
                    }
                    busy_retries += 1;
                    request.wait(pause);
                    if let Some(secs) = cooldown_secs(&key) {
                        return Err(busy_failure(Some(secs)));
                    }
                    if request.late() {
                        return Err(source("busy"));
                    }
                    continue;
                }
                let gateway = get && matches!(response.status, 502 | 504);
                if !dropped_retried && gateway {
                    dropped_retried = true;
                    response.finish();
                    request.wait(DROPPED.load(Ordering::Relaxed));
                    if request.late() {
                        return Err(source("slow"));
                    }
                    continue;
                }
                response.finish();
                return Err(source(kind));
            }
        }
    }
}

/// Compatibility shim: per-host pacing is now enforced inside `ask()` for all paced hosts (R-671).
pub fn musicbrainz_turn<T>(job: impl FnOnce() -> T) -> T {
    job()
}

// --- Tests ---
// Tests never reach a website: once `ask_instead` was called, every request and lookup is sent out as a question
// ({"net":{…}}, without an id) and answered by `reply`. Only the program for unit tests and a window started by a UI
// test call it (src-tauri/core/src/main.rs, src-tauri/src/native.rs).

type Asker = Box<dyn Fn(&Value) + Send + Sync>;
static ASKED: OnceLock<Asker> = OnceLock::new();
static QUESTIONS: LazyLock<Mutex<HashMap<String, Sender<Value>>>> = LazyLock::new(Mutex::default);

pub fn ask_instead(args: &Value, send: Asker) {
    let _ = ASKED.set(send);
    super::clear_caches();
    for (name, value) in [("busy", &BUSY), ("busyMost", &BUSY_MOST), ("dropped", &DROPPED), ("pace", &PACE)] {
        if let Some(ms) = args[name].as_u64() {
            value.store(ms, Ordering::Relaxed);
        }
    }
}

pub fn reply(args: &Value) -> Answer {
    let waiting = QUESTIONS.lock().unwrap().remove(args["id"].as_str().unwrap_or(""));
    if let Some(waiting) = waiting {
        let _ = waiting.send(args.clone());
    }
    Ok(Reply::Json(Value::Null))
}

fn question(ask: &Asker, mut net: Value, time: Duration) -> Option<Value> {
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, answer) = channel();
    QUESTIONS.lock().unwrap().insert(id.clone(), sender);
    net["id"] = json!(id);
    ask(&json!({ "net": net }));
    let answer = answer.recv_timeout(time).ok();
    QUESTIONS.lock().unwrap().remove(&id);
    answer
}

fn asked(ask: &Asker, request: &Request) -> Result<Response, Broken> {
    let headers: HashMap<_, _> = request.headers.iter().cloned().collect();
    let net = json!({
        "url": request.url.as_str(),
        "method": if request.body.is_some() { "POST" } else { "GET" },
        "headers": headers,
        "body": request.body,
        "redirect": if request.redirects { "manual" } else { "error" },
    });
    let left = request.until.saturating_duration_since(Instant::now());
    let answer = question(ask, net, left).ok_or(Broken::Slow)?;
    if answer["error"].is_string() {
        return Err(if answer["error"] == "slow" { Broken::Slow } else { Broken::Offline });
    }
    let headers = answer["headers"]
        .as_object()
        .map(|all| all.iter().map(|(name, value)| (name.to_ascii_lowercase(), super::values::text(value))).collect())
        .unwrap_or_default();
    let body = BASE64_STANDARD.decode(answer["body"].as_str().unwrap_or("")).unwrap_or_default();
    Ok(Response {
        status: answer["status"].as_u64().unwrap_or(0) as u16,
        headers,
        body: Box::new(std::io::Cursor::new(body)),
        until: request.until,
    })
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::net::TcpListener;

    use super::*;

    #[test]
    fn private_addresses_are_known_in_every_form() {
        for ip in [
            "10.1.2.3",
            "127.0.0.1",
            "169.254.1.1",
            "172.16.0.1",
            "192.168.0.1",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "198.18.0.1",
            "192.0.0.8",
            "203.0.113.5",
            "::ffff:127.0.0.1",
            "::ffff:a00:1",
            "64:ff9b::a00:1",
            "::1",
            "::",
            "fd00::1",
            "fe80::1",
            "ff02::1",
            "2001:db8::1",
            "::ffff:10.0.0.1",
            "::ffff:7f00:1",
            "64:ff9b::7f00:1",
            "64:ff9b:1::a00:1",
            "fec0::1",
            "2001:0:4136:e378::1",
            "2002:7f00:1::",
            "::7f00:1",
        ] {
            assert!(private(ip.parse().unwrap()), "{ip}");
        }
        for ip in
            ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "64:ff9b::5db8:d822"]
        {
            assert!(!private(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn an_address_anyone_typed_never_leads_to_this_computer() {
        for url in [
            "http://127.0.0.1/",
            "https://[::1]/",
            "https://192.168.0.2/x",
            "https://a.localhost/",
            "https://localhost./",
            "http://2130706433/",
            "http://0x7f.1/",
        ] {
            let refused = checked(&Url::parse(url).unwrap(), source("offline")).unwrap_err();
            assert_eq!(refused.message, PRIVATE, "{url}");
        }
    }

    // One answer per connection, then the listener is gone.
    fn serve(answers: Vec<Vec<u8>>) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    if stream.read(&mut byte).unwrap_or(0) == 0 {
                        break;
                    }
                    head.push(byte[0]);
                }
                seen.push(String::from_utf8_lossy(&head).to_lowercase());
                let _ = stream.write_all(&answer);
            }
            seen
        });
        (port, seen)
    }

    fn plain(text: &str) -> Vec<u8> {
        text.replace('\n', "\r\n").into_bytes()
    }

    #[test]
    fn the_connection_goes_only_to_the_checked_address_and_follows_nothing() {
        let (port, seen) = serve(vec![
            plain("HTTP/1.1 200 OK\nContent-Length: 2\nConnection: close\n\nhi"),
            plain("HTTP/1.1 302 Found\nLocation: http://127.0.0.1/x\nContent-Length: 0\nConnection: close\n\n"),
        ]);
        // No name server knows this host; the connection goes to the address given.
        let url = Url::parse(&format!("http://pinned.invalid:{port}/a?b=1")).unwrap();
        let mut request = Request::new(url, vec![("user-agent", "Morph/test".into())]);
        request.addresses = Some(vec!["127.0.0.1".parse().unwrap()]);
        assert_eq!(send(&request).unwrap().bytes(10).unwrap(), b"hi");
        request.redirects = true;
        let response = send(&request).unwrap();
        assert_eq!((response.status, response.header("location")), (302, Some("http://127.0.0.1/x")));
        let seen = seen.join().unwrap();
        assert!(seen[0].starts_with("get /a?b=1 http/1.1\r\n"), "{}", seen[0]);
        assert!(seen[0].contains(&format!("host: pinned.invalid:{port}\r\n")), "{}", seen[0]);
        assert!(seen[0].contains("user-agent: morph/test\r\n"), "{}", seen[0]);
    }

    #[test]
    fn a_busy_answer_keeps_its_connection_for_the_next_try() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // Only one connection is ever accepted.
        let seen = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            drop(listener);
            let busy = "HTTP/1.1 503 Busy\nRetry-After: 1\nTransfer-Encoding: chunked\n\n4\nbusy\n0\n\n";
            for answer in [busy, "HTTP/1.1 200 OK\nContent-Length: 2\n\nhi"] {
                let mut head = Vec::new();
                while !head.ends_with(b"\r\n\r\n") {
                    let mut byte = [0];
                    if stream.read(&mut byte).unwrap_or(0) == 0 {
                        return false;
                    }
                    head.push(byte[0]);
                }
                stream.write_all(&plain(answer)).unwrap();
            }
            true
        });
        let request = Request::new(Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap(), vec![]);
        let answer = ask(&request)
            .map_err(|failure| failure.message)
            .and_then(|found| found.bytes(10).map_err(|failure| failure.message));
        assert_eq!(answer, Ok(b"hi".to_vec()));
        assert!(seen.join().unwrap());
    }

    #[test]
    fn a_busy_answer_that_stops_halfway_does_not_use_up_the_time() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut open = Vec::new();
            let half = "HTTP/1.1 503 Busy\nRetry-After: 1\nContent-Length: 50\n\nhalf";
            for answer in [half, "HTTP/1.1 200 OK\nContent-Length: 2\n\nhi"] {
                let (mut stream, _) = listener.accept().unwrap();
                let _ = stream.read(&mut [0; 1024]);
                stream.write_all(&plain(answer)).unwrap();
                open.push(stream);
            }
            std::thread::sleep(Duration::from_secs(10));
        });
        let request = Request::new(Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap(), vec![]);
        let started = Instant::now();
        assert_eq!(ask(&request).unwrap_or_else(|_| panic!("asked again")).status, 200);
        assert!(started.elapsed() < Duration::from_secs(6));
    }

    #[test]
    fn large_packed_and_slow_answers_are_cut_off() {
        let mut packed = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        packed.write_all(&vec![0; 1_000_000]).unwrap();
        let packed = packed.finish().unwrap();
        let mut bomb = plain(&format!(
            "HTTP/1.1 200 OK\nContent-Encoding: gzip\nContent-Length: {}\nConnection: close\n\n",
            packed.len()
        ));
        bomb.extend(packed);
        let (port, seen) = serve(vec![
            plain("HTTP/1.1 200 OK\nContent-Length: 5000\nConnection: close\n\n"),
            bomb,
            plain("HTTP/1.1 200 OK\nContent-Length: 50\nConnection: close\n\nshort"),
            plain("HTTP/1.1 301 Moved\nLocation: /y\nContent-Length: 0\nConnection: close\n\n"),
        ]);
        let request = || Request::new(Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap(), vec![]);
        let body = |limit| send(&request()).unwrap().bytes(limit).map_err(|failure| failure.message);
        assert_eq!(body(1000), Err(TOO_LARGE.into()), "by its own word");
        assert_eq!(body(100_000), Err(TOO_LARGE.into()), "once unpacked");
        assert_eq!(body(100_000), Err("source:offline".into()), "cut short");
        assert_eq!(send(&request()).err(), Some(Broken::Offline), "a redirect nobody asked for");
        seen.join().unwrap();

        // A busy site whose wait outlasts the time is still "busy" (with cooldown seconds), and not asked again.
        let (port, seen) =
            serve(vec![plain("HTTP/1.1 503 Busy\nRetry-After: 5\nContent-Length: 0\nConnection: close\n\n")]);
        let mut request = Request::new(Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap(), vec![]);
        request.until = Instant::now() + Duration::from_millis(700);
        let busy_msg = ask(&request).err().unwrap().message;
        assert!(busy_msg == "source:busy:5" || busy_msg == "source:busy:4", "{busy_msg}");
        assert_eq!(seen.join().unwrap().len(), 1);

        let silent = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut request =
            Request::new(Url::parse(&format!("http://{}/", silent.local_addr().unwrap())).unwrap(), vec![]);
        request.until = Instant::now() + Duration::from_millis(300);
        assert_eq!(ask(&request).err().unwrap().message, "source:slow");
        assert!(request.until.elapsed() < Duration::from_secs(5));
    }
}
