// R-646: the thumbnails kept in the app's folder (<root>/thumbnails), read, written and trimmed here; which thumbnail is
// made next, and by whom, is decided by media_server/thumb_queue.rs.
// A thumbnail is named by its file, the file's size and time, and what it was made at, so a changed file or a new size
// makes a new one; the names are the same as older versions made, so thumbnails already kept stay in use.
use std::fs::{self, FileTimes, OpenOptions};
use std::io::Write;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};

use crate::folder::{exact, safe_path};
use crate::host::{Failure, Reply};

const FOLDER: &str = "thumbnails";
const MAX_THUMB_BYTES: usize = 8 * 1024 * 1024;
/// The longer side of a thumbnail.
pub const EDGE: u32 = 640;
/// A file written aside is put in its place at once; one this old was left by a program that ended meanwhile.
const LEFT_BEHIND: Duration = Duration::from_secs(24 * 60 * 60);

/// A number as JavaScript writes it.
pub fn js_number(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

/// What a thumbnail's address says about its file, so another file or time is another address.
pub fn version(size: u64, modified: f64) -> String {
    format!("{size}-{}-{EDGE}", js_number(modified))
}

/// Whether `name` is `<64 hex>.<ending>.<uuid>.tmp`, what a cache of the app writes aside, and long left behind.
pub fn left_behind(name: &str, ending: &str, meta: &fs::Metadata) -> bool {
    let parts: Vec<&str> = name.split('.').collect();
    let [stem, end, id, "tmp"] = parts[..] else { return false };
    let ours = named(stem).is_ok() && end == ending && id.len() == 36 && uuid::Uuid::try_parse(id).is_ok();
    let old = || meta.modified().ok().and_then(|at| at.elapsed().ok()).is_some_and(|age| age > LEFT_BEHIND);
    ours && meta.is_file() && !meta.file_type().is_symlink() && old()
}

// A JPEG starts with FF D8 and ends with FF D9: a thumbnail cut short by a crash is made again.
fn jpeg(bytes: &[u8]) -> bool {
    bytes.len() > 4 && bytes.len() <= MAX_THUMB_BYTES && bytes.starts_with(&[255, 216]) && bytes.ends_with(&[255, 217])
}

/// Strictly decodes base64 thumbnail bytes with size cap (used by Tauri page_decode_reply).
pub fn decode_base64_jpeg(input: &str) -> Result<Vec<u8>, Failure> {
    if input.len() > (MAX_THUMB_BYTES / 3 + 2) * 4 {
        return Err("縮圖解碼失敗".into());
    }
    let bytes = B64.decode(input).map_err(|_| Failure::from("縮圖解碼失敗"))?;
    if !jpeg(&bytes) {
        return Err("縮圖解碼失敗".into());
    }
    Ok(bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `<file>/<size>/<time>/<made at>`, as JavaScript writes the numbers.
pub fn name(file: &str, size: u64, modified: f64, made_at: &str) -> String {
    let key = format!("{file}/{size}/{modified}/{made_at}");
    hex(ring::digest::digest(&ring::digest::SHA256, key.as_bytes()).as_ref())
}

fn named(name: &str) -> Result<&str, Failure> {
    let valid = name.len() == 64 && name.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    valid.then_some(name).ok_or_else(|| "invalid thumbnail".into())
}

// The thumbnail's place, after checking that no link is on the way from the app's folder.
fn place(root: &Path, name: &str) -> Result<PathBuf, Failure> {
    let below = Path::new(FOLDER).join(format!("{}.jpg", named(name)?));
    safe_path(root, &below)?;
    Ok(root.join(below))
}

/// The name of a file's thumbnail and, when it is kept, its bytes. A thumbnail read counts as used (R-502), unless
/// `peek` only asks whether it is there.
pub fn read(root: &Path, args: &Value) -> Result<Reply, Failure> {
    let (Some(file), Some(size), Some(modified), Some(made_at)) =
        (args["file"].as_str(), args["size"].as_u64(), args["modified"].as_f64(), args["madeAt"].as_str())
    else {
        return Err("invalid thumbnail".into());
    };
    let name = name(file, size, modified, made_at);
    let path = place(root, &name)?;
    let bytes = match fs::read(exact(&path)) {
        Ok(bytes) if jpeg(&bytes) => bytes,
        _ => return Ok(Reply::Json(json!({ "name": name }))),
    };
    if args["peek"] == true {
        return Ok(Reply::Json(json!({ "name": name, "kept": true })));
    }
    // Only its times are changed, as Node's utimes did; not being able to (a read-only file) does not stop it from
    // being shown.
    const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
    let now = SystemTime::now();
    if let Ok(kept) = OpenOptions::new().access_mode(FILE_WRITE_ATTRIBUTES).open(exact(&path)) {
        let _ = kept.set_times(FileTimes::new().set_accessed(now).set_modified(now));
    }
    Ok(Reply::Both(json!({ "name": name }), bytes))
}

/// Keeps a thumbnail just made from raw JPEG bytes (used directly by Rust media_server).
pub fn write_bytes(root: &Path, name: &str, bytes: &[u8]) -> Result<(), Failure> {
    let path = place(root, name)?;
    if !jpeg(bytes) {
        return Err("縮圖解碼失敗".into());
    }
    fs::create_dir_all(exact(&root.join(FOLDER)))?;
    let temp = path.with_extension(format!("jpg.{}.tmp", uuid::Uuid::new_v4()));
    let written = (|| {
        let mut file = OpenOptions::new().write(true).create_new(true).open(exact(&temp))?;
        file.write_all(bytes)?;
        drop(file);
        fs::rename(exact(&temp), exact(&path))
    })();
    let _ = fs::remove_file(exact(&temp));
    written?;
    Ok(())
}

/// Keeps a thumbnail just made: written beside it under a name of its own, then put in its place, so a reader never
/// sees half of one.
pub fn write(root: &Path, args: &Value) -> Result<Value, Failure> {
    let bytes = B64.decode(args["bytes"].as_str().unwrap_or("")).map_err(|_| "invalid thumbnail")?;
    write_bytes(root, args["name"].as_str().unwrap_or(""), &bytes)?;
    Ok(Value::Null)
}

/// Drops the thumbnails used longest ago until at most `files` of them and `bytes` in all are kept (R-502), and what a
/// program that ended while writing left behind.
pub fn trim(root: &Path, args: &Value) -> Result<Value, Failure> {
    let (Some(most_files), Some(most_bytes)) = (args["files"].as_u64(), args["bytes"].as_u64()) else {
        return Err("invalid limit".into());
    };
    safe_path(root, Path::new(FOLDER))?;
    let folder = root.join(FOLDER);
    let listed = match fs::read_dir(exact(&folder)) {
        Ok(listed) => listed,
        Err(error) if crate::folder::gone(&error) => return Ok(json!(0)),
        Err(error) => return Err(error.into()),
    };
    let mut kept = Vec::new();
    for entry in listed {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let stem = name.strip_suffix(".jpg").filter(|stem| named(stem).is_ok());
        if stem.is_none() && !name.ends_with(".tmp") {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(meta) => meta,
            Err(error) if crate::folder::gone(&error) => continue,
            Err(error) => return Err(error.into()),
        };
        let Some(stem) = stem else {
            if left_behind(&name, "jpg", &meta) {
                let _ = fs::remove_file(exact(&folder.join(&name)));
            }
            continue;
        };
        if meta.is_file() && !meta.file_type().is_symlink() {
            let used = match meta.modified() {
                Ok(used) => used,
                Err(error) if crate::folder::gone(&error) => continue,
                Err(error) => return Err(error.into()),
            };
            kept.push((used, meta.len(), stem.to_string()));
        }
    }
    let (mut count, mut size) = (kept.len() as u64, kept.iter().map(|(_, bytes, _)| bytes).sum::<u64>());
    kept.sort_by_key(|(used, _, _)| *used);
    let mut dropped = 0;
    for (_, bytes, name) in kept {
        if count <= most_files && size <= most_bytes {
            break;
        }
        // One already gone (removed by hand, or by another trim) is as good as removed.
        match fs::remove_file(exact(&place(root, &name)?)) {
            Err(error) if !crate::folder::gone(&error) => return Err(error.into()),
            _ => {}
        }
        (count, size, dropped) = (count - 1, size - bytes, dropped + 1);
    }
    Ok(json!(dropped))
}

/// How many entries the folder holds (warming stops when it is full enough).
pub fn count(root: &Path) -> Result<Value, Failure> {
    safe_path(root, Path::new(FOLDER))?;
    match fs::read_dir(exact(&root.join(FOLDER))) {
        Ok(listed) => Ok(json!(listed.count())),
        Err(error) if crate::folder::gone(&error) => Ok(json!(0)),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_the_ones_the_backend_made() {
        // Node: createHash('sha256').update('C:\\a\\b.jpg/1234/' + 1734512345678.1235 + '/640').digest('hex')
        assert_eq!(
            name(r"C:\a\b.jpg", 1234, 1734512345678.1235, "640"),
            "adc519b8c61f25605ead1cc4c869b5524ddebac697fe3357473e8a24ea030521"
        );
        assert_eq!(
            name(r"C:\a\b.jpg", 0, 1734512345000.0, "audio-cover/640"),
            hex(ring::digest::digest(&ring::digest::SHA256, br"C:\a\b.jpg/0/1734512345000/audio-cover/640").as_ref()),
            "a whole number has no .0, as in JavaScript"
        );
        assert!(named("../x").is_err());
        assert_eq!(version(12, 1734512345000.0), "12-1734512345000-640");
        assert_eq!(version(12, 1734512345678.125), "12-1734512345678.125-640");
        assert!(named(&"A".repeat(64)).is_err());
    }
}
