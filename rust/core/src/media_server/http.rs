// HTTP/1.1 connection handling, security guards, Range streaming, and media routes (R-662 / R-667).
use std::collections::HashMap;
use std::io::{BufRead, BufReader, ErrorKind, Write};
use std::net::{TcpListener, TcpStream};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::audio;
use crate::content;
use crate::explorer_dispatch;
use crate::host::Reply;
use crate::library;
use crate::search::locked;
use crate::stream;
use crate::thumb_cache;
use crate::thumbnail;

use super::{audio_mime, image_mime, js_number, thumb_version, PortKind, ServerShared, THUMB_EDGE};

const MAX_HEADER_BYTES: usize = 16 * 1024;
const HEADER_DEADLINE: Duration = Duration::from_secs(5);
const IDLE_READ_TIMEOUT: Duration = Duration::from_secs(15);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);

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

fn parsed_dim(query: &str, name: &str) -> Option<u32> {
    query_param(query, name)
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|&v| v > 0)
        .map(|v| v.clamp(320, 4096))
}

fn valid_header_piece(s: &str) -> bool {
    !s.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0)
}

fn valid_header_name(s: &str) -> bool {
    !s.is_empty()
        && s.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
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

pub(super) fn client_disconnected(peer: &TcpStream) -> bool {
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

struct ConnGuard(Arc<AtomicUsize>);
impl Drop for ConnGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(super) fn spawn_accept_loop(
    listener: TcpListener,
    local_port: u16,
    port_kind: PortKind,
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
                    handle_connection(stream, local_port, port_kind, &s);
                }));
            });
            if spawned.is_err() {
                connections.fetch_sub(1, Ordering::SeqCst);
            }
        }
    });
}

fn handle_connection(stream: TcpStream, local_port: u16, port_kind: PortKind, shared: &ServerShared) {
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
            port_kind,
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
    port_kind: PortKind,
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
    if port_kind == PortKind::Decode && !matches!((host_kind, parts.len()), ("file", 2) | ("audio-cover", 2)) {
        return empty_response(403);
    }
    if port_kind == PortKind::View && !matches!((host_kind, parts.len()), ("file", 2) | ("archive", 4)) {
        return empty_response(403);
    }
    let Some((store, user_data)) = (shared.store_provider)() else {
        return empty_response(404);
    };

    match (host_kind, parts.len()) {
        ("audio-cover", 2) => handle_audio_cover(shared, &store, &parts[0], &parts[1]),
        ("file", 2) => handle_stream(shared, &store, &user_data, &parts[0], &parts[1], query, range, is_head, false, port_kind, peer),
        ("thumb", 2) => handle_stream(shared, &store, &user_data, &parts[0], &parts[1], query, range, is_head, true, port_kind, peer),
        ("cover", 1) => handle_folder_cover(shared, &store, &user_data, &parts[0], query, range, is_head, peer),
        ("nth", 2) => handle_nth_image(shared, &store, &user_data, &parts[0], &parts[1], query, range, is_head, peer),
        ("archive", 4) => handle_archive(shared, &store, &parts[0], &parts[1], &parts[2], &parts[3], query, port_kind),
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
    port_kind: PortKind,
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
    // R-634 / R-669 / R-670: deliver viewport-sized image copies when the reader asks for ?w= / ?h= so Chromium never
    // decodes 48 MB bitmaps for a 900 px viewport. On `PortKind::View`, short-lived private caching (15 s) lets
    // hover prewarm + preload `new Image()` + DOM `<img>` share one Chromium decode without retaining memory after exit.
    let cache_ctrl = if port_kind == PortKind::View { "private, max-age=15" } else { "no-store" };
    if port_kind != PortKind::Decode && !is_head && range.is_none() && mime.starts_with("image/") {
        let max_w = parsed_dim(query, "w");
        let max_h = parsed_dim(query, "h");
        if (max_w.is_some() || max_h.is_some()) && !client_disconnected(peer) {
            let key = format!("f:{}:{size}:{}:{:?}:{:?}", file.to_string_lossy(), js_number(mtime_ms), max_w, max_h);
            if let Some(cached) = shared.view_cache.get(&key) {
                return bytes_response(200, "image/jpeg", cache_ctrl, cached);
            }
            if let Ok(Some(bytes)) = thumbnail::view_sized(&file, max_w, max_h) {
                shared.view_cache.put(key, bytes.clone());
                return bytes_response(200, "image/jpeg", cache_ctrl, bytes);
            }
        }
    }
    serve_ranged_file(&file, mime, range, is_head, cache_ctrl)
}

fn serve_ranged_file(
    file: &Path,
    mime: &str,
    range: Option<&str>,
    is_head: bool,
    cache_control: &str,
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
    if !cache_control.is_empty() {
        headers.push(("Cache-Control".into(), cache_control.into()));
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
                let res = serve_ranged_file(&path, mime, range, is_head, "");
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
        return handle_stream(shared, store, user_data, row_id, id, query, range, is_head, false, PortKind::Media, peer);
    }
    let small = handle_stream(shared, store, user_data, row_id, id, query, range, is_head, true, PortKind::Media, peer);
    if (200..300).contains(&small.status) {
        small
    } else {
        handle_stream(shared, store, user_data, row_id, id, query, range, is_head, false, PortKind::Media, peer)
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
    handle_stream(shared, store, user_data, row_id, id, query, range, is_head, !full, PortKind::Media, peer)
}

#[allow(clippy::too_many_arguments)]
fn handle_archive(
    shared: &ServerShared,
    store: &str,
    row_id: &str,
    file_id: &str,
    token: &str,
    number: &str,
    query: &str,
    port_kind: PortKind,
) -> HttpResponse {
    let Some(explorer) = explorer_dispatch::get_for_library(store) else {
        return empty_response(404);
    };
    let cache_ctrl = if port_kind == PortKind::View { "private, max-age=15" } else { "no-store" };
    let max_w = parsed_dim(query, "w");
    let max_h = parsed_dim(query, "h");
    let cache_key = (max_w.is_some() || max_h.is_some())
        .then(|| format!("a:{row_id}:{file_id}:{token}:{number}:{max_w:?}:{max_h:?}"));
    if let Some(ref key) = cache_key {
        if let Some(cached) = shared.view_cache.get(key) {
            return bytes_response(200, "image/jpeg", cache_ctrl, cached);
        }
    }
    match explorer.read_archive_entry(row_id, file_id, token, number) {
        Ok((mime, bytes)) => {
            if let Some(key) = cache_key.filter(|_| mime.starts_with("image/")) {
                if let Ok(Some(resized)) = thumbnail::view_sized_bytes(&bytes, max_w, max_h) {
                    shared.view_cache.put(key, resized.clone());
                    return bytes_response(200, "image/jpeg", cache_ctrl, resized);
                }
            }
            bytes_response(200, &mime, cache_ctrl, bytes)
        }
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
    serve_ranged_file(&file, mime, range, is_head, "")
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
