// The user's own keys for websites (R-285, R-644), only in site-keys.json in this computer's app data and encrypted there. They
// never go into portable records, settings packages, messages, errors or the window, which only learns whether a key is set.
//
// They are encrypted as Electron's safeStorage did on Windows, so keys saved by the Electron version (up to 0.44) stay
// readable: Chromium keeps one AES-256 key in "Local State" (os_crypt.encrypted_key: "DPAPI" and the key protected for this
// Windows user); a value is "v10", a 12-byte nonce, AES-GCM ciphertext and a 16-byte tag, as base64.
use std::path::Path;
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Map, Value};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{LocalFree, HLOCAL};
use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};

use crate::files;
use crate::folder::{exact, safe_path};
use crate::host::Failure;
use crate::json;
use crate::search::locked;
use crate::format::{not_newer, Format};
use crate::sources::values::{length, trim};

static FORMAT: Format = Format::new("網站金鑰", &[]);
const FILE: &str = "site-keys.json";
const LOCAL_STATE: &str = "Local State";
const DPAPI: &[u8] = b"DPAPI";
const VERSION: &[u8] = b"v10";
const NONCE: usize = 12;
const KEY: usize = 32;

// The fields of each website; src/shared/keys.ts has them with their names for the window (tests/keys.test.ts compares).
const SITES: [(&str, &[&str]); 6] = [
    ("tmdb", &["token"]),
    ("steamgriddb", &["apiKey"]),
    ("bangumi", &["token"]),
    ("danbooru", &["login", "apiKey"]),
    ("googlebooks", &["apiKey"]),
    ("fanza", &["apiId", "affiliateId"]),
];

// Protected for the current Windows user, or made readable again.
fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // Safe: Windows only reads `data`, and its own buffer is copied before it is freed.
    unsafe {
        if protect {
            CryptProtectData(&input, PCWSTR::null(), None, None, None, 0, &mut output).ok()?;
        } else {
            CryptUnprotectData(&input, None, None, None, None, 0, &mut output).ok()?;
        }
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as _)));
        Some(bytes)
    }
}

// Chromium's key on this computer; `make` one, as Chromium would, when there is none yet. A file that cannot be read, or a
// key of another Windows user, is left alone: keys then cannot be saved and count as not set.
fn cipher(root: &Path, make: bool) -> Option<LessSafeKey> {
    let file = root.join(LOCAL_STATE);
    let mut state = match files::read(&file).ok()? {
        Some(bytes) => files::json(&bytes).ok().filter(Value::is_object)?,
        None => json!({}),
    };
    let key = match state["os_crypt"]["encrypted_key"].as_str().filter(|stored| !stored.is_empty()) {
        Some(stored) => dpapi(STANDARD.decode(stored).ok()?.strip_prefix(DPAPI)?, false)?,
        None if make => {
            let mut key = vec![0; KEY];
            SystemRandom::new().fill(&mut key).ok()?;
            let stored = STANDARD.encode([DPAPI, &dpapi(&key, true)?].concat());
            if !state["os_crypt"].is_object() {
                state["os_crypt"] = json!({});
            }
            // Everything else in the file stays.
            state["os_crypt"]["encrypted_key"] = json!(stored);
            files::replace(&file, json::compact(&state).as_bytes()).ok()?;
            key
        }
        None => return None,
    };
    Some(LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).ok()?))
}

fn encrypt(cipher: &LessSafeKey, text: &str) -> Option<String> {
    let mut nonce = [0; NONCE];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let mut body = text.as_bytes().to_vec();
    cipher.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut body).ok()?;
    Some(STANDARD.encode([VERSION, &nonce, &body].concat()))
}

fn decrypt(cipher: &LessSafeKey, value: &Value) -> Option<String> {
    let bytes = STANDARD.decode(value.as_str()?).ok()?;
    let (nonce, body) = bytes.strip_prefix(VERSION)?.split_at_checked(NONCE)?;
    let mut body = body.to_vec();
    let nonce = Nonce::try_assume_unique_for_key(nonce).ok()?;
    let text = cipher.open_in_place(nonce, Aad::empty(), &mut body).ok()?;
    Some(String::from_utf8_lossy(text).into_owned())
}

// The saved sites. Those no longer offered are left out, and so gone at the next save (R-321). A damaged file counts as
// empty; one that only cannot be read now is an error, or saving one key would drop all others; so is one of a
// newer version.
fn load(root: &Path) -> Result<Map<String, Value>, Failure> {
    safe_path(root, Path::new(FILE))?;
    let Some(bytes) = files::read(&root.join(FILE))? else { return Ok(Map::new()) };
    let saved = files::json(&bytes).unwrap_or_default();
    not_newer(&FORMAT, &saved)?;
    let known = saved["schemaVersion"].as_f64() == Some(1.0);
    let mut sites = saved["sites"].as_object().filter(|_| known).cloned().unwrap_or_default();
    sites.retain(|site, _| SITES.iter().any(|(id, _)| id == site));
    Ok(sites)
}

fn save(root: &Path, sites: Map<String, Value>) -> Result<(), Failure> {
    let _step = crate::library::write_step()?;
    std::fs::create_dir_all(exact(root))?;
    safe_path(root, Path::new(FILE))?;
    files::save(&root.join(FILE), &json!({ "schemaVersion": 1, "sites": sites }), None)
}

// The readable values of one site; None when one of them cannot be read, as after moving to another Windows user.
fn values(cipher: &LessSafeKey, entry: &Value) -> Option<Map<String, Value>> {
    let stored = entry["values"].as_object()?;
    stored.iter().map(|(field, value)| Some((field.clone(), json!(decrypt(cipher, value)?)))).collect()
}

fn set(root: &Path, site: &str, given: &Value) -> Result<(), Failure> {
    let (_, fields) = SITES.iter().find(|(id, _)| *id == site).ok_or("沒有這個網站")?;
    std::fs::create_dir_all(exact(root))?;
    let no_cipher = || Failure::from("這台電腦無法加密保存金鑰");
    let cipher = cipher(root, true).ok_or_else(no_cipher)?;
    let mut stored = Map::new();
    for field in *fields {
        let value = trim(given[*field].as_str().unwrap_or(""));
        if value.is_empty() {
            return Err("金鑰欄位未填".into());
        }
        if length(value) > 2000 || value.contains(['\0', '\r', '\n']) {
            return Err("金鑰格式不合法".into());
        }
        stored.insert(field.to_string(), json!(encrypt(&cipher, value).ok_or_else(no_cipher)?));
    }
    let mut sites = load(root)?;
    sites.insert(site.into(), json!({ "values": stored }));
    save(root, sites)
}

static CHANGING: Mutex<()> = Mutex::new(());

/// The request "keys": status (which sites have a key), get (one site's values, for a request to it), set, clear and mark
/// (how the test of the key went).
pub fn request(root: &Path, args: &Value) -> Result<Value, Failure> {
    let _one_at_a_time = locked(&CHANGING);
    let site = args["site"].as_str().unwrap_or("");
    match args["do"].as_str().unwrap_or("") {
        "status" => {
            let (Ok(sites), Some(cipher)) = (load(root), cipher(root, false)) else { return Ok(json!({})) };
            let readable = sites.iter().filter(|(_, entry)| values(&cipher, entry).is_some());
            let status = readable.map(|(site, entry)| {
                let mut status = json!({ "set": true });
                if let Some(test) = entry["test"].as_str() {
                    status["test"] = json!(test);
                }
                (site.clone(), status)
            });
            Ok(Value::Object(status.collect()))
        }
        "get" => {
            let (Ok(sites), Some(cipher)) = (load(root), cipher(root, false)) else { return Ok(Value::Null) };
            Ok(json!(sites.get(site).and_then(|entry| values(&cipher, entry))))
        }
        "set" => set(root, site, &args["values"]).map(|()| Value::Null),
        "clear" => {
            let mut sites = load(root)?;
            sites.shift_remove(site);
            save(root, sites).map(|()| Value::Null)
        }
        "mark" => {
            let mut sites = load(root)?;
            if let Some(entry) = sites.get_mut(site).filter(|entry| entry.is_object()) {
                entry["test"] = json!(if args["test"] == "ok" { "ok" } else { "failed" });
                save(root, sites)?;
            }
            Ok(Value::Null)
        }
        _ => Err("unknown keys request".into()),
    }
}
