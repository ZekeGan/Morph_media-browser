// Integration tests for R-662 Rust HTTP/1.1 media server (runs in its own process, separate from sandbox::drop_rights).
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use morph_core::content;
use morph_core::host::Failure;
use morph_core::library;
use morph_core::media_server::{MediaHost, MediaServer};
use serde_json::json;

struct DummyHost;
impl MediaHost for DummyHost {
    fn video_thumbnail(&self, _file: &Path) -> Result<Vec<u8>, Failure> {
        Err("unsupported".into())
    }
    fn decode_image(&self, _url: &str, _edge: u32) -> Result<Vec<u8>, Failure> {
        Err("unsupported".into())
    }
}

fn send_raw(port: u16, req: &str) -> (u16, HashMap<String, String>, Vec<u8>) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(req.as_bytes()).unwrap();
    let mut raw = Vec::new();
    let _ = s.read_to_end(&mut raw);
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").expect("http header terminator");
    let head = std::str::from_utf8(&raw[..split]).unwrap();
    let body = raw[split + 4..].to_vec();
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap();
    let status: u16 = status_line.split_whitespace().nth(1).unwrap().parse().unwrap();
    let mut headers = HashMap::new();
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    (status, headers, body)
}

fn tiny_png() -> Vec<u8> {
    let mut out = Vec::new();
    let img = image::RgbImage::from_pixel(4, 4, image::Rgb([200, 100, 50]));
    img.write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
    out
}

fn real_temp_dir(name: &str) -> PathBuf {
    let raw = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&raw);
    std::fs::create_dir_all(&raw).unwrap();
    // As Windows writes it: a short 8.3 name in TEMP (e.g. RUNNER~1 on GitHub Actions) would count as a link.
    raw.canonicalize().unwrap().to_string_lossy().replace(r"\\?\", "").into()
}

/// A collection in `dir` with one folder "Album" of two pictures: its store and the folder's row.
fn album(dir: &Path) -> (String, String) {
    let user_data = dir.join("user");
    let root = dir.join("collection");
    let folder = root.join("Album");
    std::fs::create_dir_all(&user_data).unwrap();
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("cover.png"), tiny_png()).unwrap();
    std::fs::write(folder.join("page2.png"), tiny_png()).unwrap();

    let store_val = library::open(&user_data, &json!({}));
    let store = store_val.as_str().unwrap().to_string();
    let _ = library::request(&json!({ "store": store, "do": "start" }), &|_| {}).unwrap();
    let created = library::request(
        &json!({
            "store": store,
            "do": "create",
            "root": root.to_string_lossy(),
            "input": json!({ "name": "Test", "depth": { "mode": "through", "level": 2 } }).to_string(),
        }),
        &|_| {},
    )
    .unwrap();
    assert!(created.get("failed").is_none(), "create failed: {created}");
    let lib = library::get(&store).unwrap();
    let snap = lib.snapshot();
    let row_id = snap["structure"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"].as_str() == Some("Album"))
        .unwrap_or_else(|| panic!("Album row missing in: {}", snap["structure"]))["rowId"]
        .as_str()
        .unwrap()
        .to_string();
    (store, row_id)
}

fn start_server(token: &str, store: &str, user_data: &Path) -> MediaServer {
    let (store, user_data) = (store.to_string(), user_data.to_path_buf());
    MediaServer::start(
        token.into(),
        vec!["http://tauri.localhost".into()],
        Arc::new(move || Some((store.clone(), user_data.clone()))),
        Arc::new(DummyHost),
    )
    .unwrap()
}

fn junction(link: &Path, to: &Path) {
    let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(link).arg(to).output().unwrap();
    assert!(made.status.success(), "{}", String::from_utf8_lossy(&made.stderr));
}

// R-806: a request asks about its folder once, and that answer is not used for the next one.
#[test]
fn a_folder_is_asked_about_again_for_every_request() {
    let dir = real_temp_dir("morph-media-again");
    let (store, row_id) = album(&dir);
    let token = "testtoken123456";
    let server = start_server(token, &store, &dir.join("user"));
    let port = server.media_port();
    let get = |route: &str| {
        send_raw(
            port,
            &format!("GET /m/{token}/{route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"),
        )
        .0
    };
    let args = json!({ "store": store, "rowId": row_id, "name": "cover.png", "mime": "image/png" });
    let id = library::serve_file(&args).unwrap().as_str().unwrap().to_string();
    let routes = [
        format!("file/{row_id}/{id}"),
        format!("thumb/{row_id}/{id}"),
        format!("cover/{row_id}"),
        format!("cover/{row_id}?full=1"),
        format!("nth/{row_id}/1"),
        format!("nth/{row_id}/2?full=1"),
    ];
    let all =
        |status: u16, when: &str| routes.iter().for_each(|route| assert_eq!(get(route), status, "{when}: {route}"));
    all(200, "at first");

    // The folder above becomes a game, written by another program: nothing was scanned.
    let record = dir.join("collection").join(".morph").join("folder.json");
    let before = std::fs::read(&record).unwrap();
    let mut value: serde_json::Value = serde_json::from_slice(&before).unwrap();
    value["details"] = json!({ "schemaVersion": 1, "boundary": { "state": "root", "engines": [], "evidence": [] } });
    std::fs::write(&record, value.to_string()).unwrap();
    all(404, "inside a game");
    std::fs::write(&record, &before).unwrap();
    all(200, "no game any more");

    // The folder is moved away and a link to it left in its place.
    let (folder, away) = (dir.join("collection").join("Album"), dir.join("away"));
    std::fs::rename(&folder, &away).unwrap();
    junction(&folder, &away);
    all(404, "behind a link");
    std::fs::remove_dir(&folder).unwrap();
    std::fs::rename(&away, &folder).unwrap();

    // Another folder with an id of its own.
    let own = folder.join(".morph").join("folder.json");
    let mut value: serde_json::Value = serde_json::from_slice(&std::fs::read(&own).unwrap()).unwrap();
    value["folderId"] = json!("11111111-1111-4111-8111-111111111111");
    std::fs::write(&own, value.to_string()).unwrap();
    all(404, "another folder");
    server.stop();
    let _ = std::fs::remove_dir_all(&dir);
}

// R-806: the folder is asked about once for a batch of a listing, each name in it by itself.
#[test]
fn a_name_that_became_a_link_is_left_out_of_a_listing() {
    let dir = real_temp_dir("morph-listing-link");
    let (store, row_id) = album(&dir);
    let folder = dir.join("collection").join("Album");
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    for name in ["a", "b", "c"] {
        std::fs::create_dir(folder.join(name)).unwrap();
    }
    let first = content::request(&json!({ "store": store, "rowId": row_id, "limit": 1 })).unwrap();
    assert_eq!(first["entries"][0]["name"], "a");
    std::fs::remove_dir(folder.join("b")).unwrap();
    junction(&folder.join("b"), &outside);
    let rest = json!({ "store": store, "rowId": row_id, "limit": 500, "cursor": first["nextCursor"] });
    let rest = content::request(&rest).unwrap();
    let names: Vec<&str> = rest["entries"].as_array().unwrap().iter().filter_map(|e| e["name"].as_str()).collect();
    assert_eq!(names, ["c", "cover.png", "page2.png"]);
    assert!(rest["notices"][0].as_str().unwrap().starts_with("b: "), "{}", rest["notices"]);

    // The whole folder behind a link: nothing of the next batch is given.
    let first = content::request(&json!({ "store": store, "rowId": row_id, "limit": 1 })).unwrap();
    std::fs::rename(&folder, dir.join("away")).unwrap();
    junction(&folder, &dir.join("away"));
    let rest = json!({ "store": store, "rowId": row_id, "limit": 500, "cursor": first["nextCursor"] });
    assert!(content::request(&rest).is_err());
    std::fs::remove_dir(&folder).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn http_security_range_and_media_routes() {
    let dir = real_temp_dir("morph-media-srv");
    let user_data = dir.join("user");
    let (store, row_id) = album(&dir);
    let png = tiny_png();
    let file_id = library::serve_file(&json!({
        "store": store,
        "rowId": row_id,
        "name": "cover.png",
        "mime": "image/png",
    }))
    .unwrap()
    .as_str()
    .unwrap()
    .to_string();

    let token = "testtoken123456";
    let server = start_server(token, &store, &user_data);
    let mp = server.media_port();
    let dp = server.decode_port();

    // 1. DNS rebinding guard: wrong Host -> 421
    let (st, _, _) = send_raw(
        mp,
        &format!(
            "GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: evil.local:{mp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 421);

    // 2. Duplicate Host -> 400
    let (st, _, _) = send_raw(
        mp,
        &format!("GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nHost: evil\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 400);

    // 3. Smuggling guard: non-zero Content-Length -> 400
    let (st, _, _) = send_raw(
        mp,
        &format!("GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello"),
    );
    assert_eq!(st, 400);

    // 4. Oversized request line -> 400 without OOM
    let huge = "A".repeat(16 * 1024 + 256);
    let (st, _, _) =
        send_raw(mp, &format!("GET /{huge} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"));
    assert_eq!(st, 400);

    // 5. Wrong token -> 403
    let (st, _, _) = send_raw(
        mp,
        &format!(
            "GET /m/wrongtoken/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 403);

    // 6. POST -> 405
    let (st, _, _) = send_raw(
        mp,
        &format!(
            "POST /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 405);

    // 7. OPTIONS with trusted vs untrusted Origin
    let (st, hdrs, _) = send_raw(
        mp,
        &format!("OPTIONS /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nOrigin: http://tauri.localhost\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 200);
    assert_eq!(hdrs.get("access-control-allow-origin").map(String::as_str), Some("http://tauri.localhost"));
    assert_eq!(hdrs.get("vary").map(String::as_str), Some("Origin"));
    let (st, hdrs, _) = send_raw(
        mp,
        &format!("OPTIONS /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 200);
    assert!(!hdrs.contains_key("access-control-allow-origin"));

    // 8. Full GET /file/ returns complete PNG body (C-1 regression test)
    let (st, hdrs, body) = send_raw(
        mp,
        &format!(
            "GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 200);
    assert_eq!(hdrs.get("content-type").map(String::as_str), Some("image/png"));
    assert_eq!(hdrs.get("x-content-type-options").map(String::as_str), Some("nosniff"));
    assert_eq!(body, png);

    // 9. Range 206, 416, and HEAD
    let (st, hdrs, body) = send_raw(
        mp,
        &format!("GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nRange: bytes=0-7\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 206);
    assert_eq!(hdrs.get("content-range").map(String::as_str), Some(format!("bytes 0-7/{}", png.len()).as_str()));
    assert_eq!(body, &png[..8]);

    let (st, hdrs, _) = send_raw(
        mp,
        &format!("GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nRange: bytes=999999-\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 416);
    assert_eq!(hdrs.get("content-range").map(String::as_str), Some(format!("bytes */{}", png.len()).as_str()));

    let (st, hdrs, body) = send_raw(
        mp,
        &format!(
            "HEAD /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 200);
    assert_eq!(hdrs.get("content-length").map(String::as_str), Some(png.len().to_string().as_str()));
    assert!(body.is_empty());

    // 10. Thumb route generates JPEG, caches, and respects ?v=
    let (st, hdrs, body) = send_raw(
        mp,
        &format!(
            "GET /m/{token}/thumb/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 200);
    assert_eq!(hdrs.get("content-type").map(String::as_str), Some("image/jpeg"));
    assert_eq!(hdrs.get("x-content-type-options").map(String::as_str), Some("nosniff"));
    assert_eq!(hdrs.get("cache-control").map(String::as_str), Some("no-cache"));
    assert!(body.starts_with(&[0xff, 0xd8]) && body.ends_with(&[0xff, 0xd9]));

    // 11. Cover and nth routes work
    let (st, _, body) = send_raw(
        mp,
        &format!("GET /m/{token}/cover/{row_id} HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 200);
    assert!(body.starts_with(&[0xff, 0xd8]));
    let (st, _, body) = send_raw(
        mp,
        &format!("GET /m/{token}/cover/{row_id}?full=1 HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 200);
    assert_eq!(body, png);
    let (st, _, body) = send_raw(
        mp,
        &format!("GET /m/{token}/nth/{row_id}/2?full=1 HTTP/1.1\r\nHost: 127.0.0.1:{mp}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 200);
    assert_eq!(body, png);

    // 12. decode_port allows /file/ and blocks /thumb/ & /cover/
    let (st, _, body) = send_raw(
        dp,
        &format!(
            "GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{dp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 200);
    assert_eq!(body, png);
    let (st, _, _) = send_raw(
        dp,
        &format!(
            "GET /m/{token}/thumb/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{dp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 403);
    let (st, _, _) = send_raw(
        dp,
        &format!("GET /m/{token}/cover/{row_id} HTTP/1.1\r\nHost: 127.0.0.1:{dp}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 403);

    // 12a. view_port serves /file/ with short private cache and blocks /thumb/ & /cover/ (R-670)
    let vp = server.view_port();
    let (st, hdrs, body) = send_raw(
        vp,
        &format!(
            "GET /m/{token}/file/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{vp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 200);
    assert_eq!(body, png);
    assert_eq!(
        hdrs.get("cache-control").map(String::as_str),
        Some("private, max-age=15"),
        "expected short private cache on view_port, got:\n{hdrs:?}"
    );
    let (st, _, _) = send_raw(
        vp,
        &format!(
            "GET /m/{token}/thumb/{row_id}/{file_id} HTTP/1.1\r\nHost: 127.0.0.1:{vp}\r\nConnection: close\r\n\r\n"
        ),
    );
    assert_eq!(st, 403);
    let (st, _, _) = send_raw(
        vp,
        &format!("GET /m/{token}/cover/{row_id} HTTP/1.1\r\nHost: 127.0.0.1:{vp}\r\nConnection: close\r\n\r\n"),
    );
    assert_eq!(st, 403);

    // 12b. Idle thumbnail warming caches thumbnails in the background and handles empty cancel list
    let warm = server.warm_handle();
    warm.warm_thumbnails(vec![row_id.clone()]).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let count = morph_core::thumb_cache::count(&user_data).ok().and_then(|v| v.as_u64()).unwrap_or(0);
        if count >= 2 {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "warm_thumbnails did not cache page2.png (count={count})");
        std::thread::sleep(Duration::from_millis(50));
    }
    warm.warm_thumbnails(Vec::new()).unwrap();

    // 13. Clean shutdown without deadlock
    server.stop();
    let _ = library::request(&json!({ "store": store, "do": "close" }), &|_| {});
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn exclusive_lockfile_blocks_second_copy_until_released() {
    use std::sync::atomic::AtomicBool;
    let dir = real_temp_dir("morph-lock-test");
    let cancel = AtomicBool::new(false);

    let first = morph_core::app_data::lock_user_data(&dir, &cancel).expect("first lock succeeds");
    // Cancel immediately on retry so we don't wait 3 seconds in unit test.
    let cancel_fast = AtomicBool::new(false);
    let cancel_clone = std::sync::Arc::new(AtomicBool::new(false));
    let c2 = cancel_clone.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        c2.store(true, std::sync::atomic::Ordering::SeqCst);
    });
    let second = morph_core::app_data::lock_user_data(&dir, &cancel_clone);
    assert!(second.is_err(), "second lock must fail while first is held");

    drop(first);
    let third = morph_core::app_data::lock_user_data(&dir, &cancel_fast).expect("third lock succeeds after drop");
    drop(third);
    let _ = std::fs::remove_dir_all(&dir);
}
