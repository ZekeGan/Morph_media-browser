// Subtitle files the backend reads for the player (R-646): one the user chose outside the folder or one of the folder's
// own, decoded as asked; and the local cache of the subtitle tracks read from videos (a rebuildable copy, never part
// of a record). The parser that checks the text stays with the window's (src/shared/subtitles.ts).
use std::path::{Path, PathBuf};

use encoding_rs::Encoding;
use serde_json::{json, Value};

use crate::folder::{exact, read_small, real};
use crate::host::{Failure, Reply};
use crate::novel::decode_text;
use crate::thumb_cache::left_behind;

const MOST: u64 = 5 * 1024 * 1024;

fn digest(bytes: &[u8]) -> String {
    crate::library::digest(bytes)
}

/// The label that leaves the encoding to the reader (R-723): told from the bytes, as a novel's is.
const AUTO: &str = "auto";

/// Text as the page's TextDecoder gives it: the encoding by its WHATWG label, its own byte order mark left out; bytes
/// the encoding cannot read are refused.
fn decode(bytes: &[u8], label: &str) -> Result<String, Failure> {
    // Labels of the "replacement" encoding are named by it, as the page does.
    let encoding =
        Encoding::for_label(label.as_bytes()).ok_or_else(|| format!("The \"{label}\" encoding is not supported"))?;
    if encoding == encoding_rs::REPLACEMENT {
        return Err("The \"replacement\" encoding is not supported".into());
    }
    // A byte order mark is only taken away when it is that of the encoding itself, as the page does.
    let bom = Encoding::for_bom(bytes).filter(|(found, _)| *found == encoding).map_or(0, |(_, length)| length);
    encoding
        .decode_without_bom_handling_and_without_replacement(&bytes[bom..])
        .map(|text| text.into_owned())
        .ok_or_else(|| format!("The encoded data was not valid for encoding {}", encoding.name().to_lowercase()).into())
}

/// The request "subtitleChosen": a subtitle file the user chose: where it really is, its token (by its bytes) and its
/// text in the encoding its bytes tell. The backend has checked the path is absolute and the ending is one of a subtitle.
pub fn chosen(path: &Path) -> Result<Value, Failure> {
    let file = real(path)?;
    let meta = std::fs::metadata(exact(&file))?;
    if !meta.is_file() || meta.len() > MOST {
        return Err("字幕需為 5MB 以內的文字檔".into());
    }
    let bytes = read_small(&file, MOST).ok_or("字幕需為 5MB 以內的文字檔")?;
    Ok(json!({ "file": file, "token": format!("ext-{}", digest(&bytes)), "text": decode_text(&bytes).0 }))
}

/// The request "subtitleText": a subtitle file the backend checked, read whole and decoded strictly; with the SHA-256
/// of the bytes, so a copy into the folder takes only these.
pub fn text(path: &Path, label: &str) -> Result<Value, Failure> {
    if std::fs::metadata(exact(path))?.len() > MOST {
        return Err("字幕過大".into());
    }
    let bytes = read_small(path, MOST).ok_or("字幕過大")?;
    let text = if label == AUTO { decode_text(&bytes).0 } else { decode(&bytes, label)? };
    Ok(json!({ "text": text, "checked": digest(&bytes) }))
}

// The cache of subtitle tracks read from videos, beside the thumbnails: <root>/subtitle-cache/<64 hex>.json.
const CACHE_FILES: usize = 80;
const CACHE_BYTES: u64 = 32 * 1024 * 1024;

fn cache_file(root: &Path, key: &str) -> Result<PathBuf, Failure> {
    if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err("快取名稱不合法".into());
    }
    Ok(root.join("subtitle-cache").join(format!("{key}.json")))
}

/// The request "subtitleCacheRead": what was kept under a key, as JSON, or nothing (no file, too large, not JSON).
pub fn cache_read(root: &Path, key: &str) -> Result<Value, Failure> {
    let file = cache_file(root, key)?;
    let kept = read_small(&file, CACHE_BYTES).and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    Ok(kept.unwrap_or(Value::Null))
}

/// The request "subtitleCacheWrite": keeps the content under a key (written aside, then put in place), then keeps
/// only the 80 newest and 32 MiB of them.
pub fn cache_write(root: &Path, key: &str, content: &str) -> Result<Reply, Failure> {
    let file = cache_file(root, key)?;
    let dir = root.join("subtitle-cache");
    std::fs::create_dir_all(exact(&dir))?;
    let aside = dir.join(format!("{key}.json.{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(exact(&aside), content)?;
    if let Err(error) = std::fs::rename(exact(&aside), exact(&file)) {
        let _ = std::fs::remove_file(exact(&aside));
        return Err(error.into());
    }
    let mut kept = Vec::new();
    for entry in std::fs::read_dir(exact(&dir))? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let named = name.strip_suffix(".json").is_some_and(|stem| cache_file(root, stem).is_ok());
        let Ok(meta) = entry.metadata() else { continue };
        if named && meta.is_file() {
            kept.push((meta.modified().ok(), meta.len(), entry.path()));
        } else if left_behind(&name, "json", &meta) {
            let _ = std::fs::remove_file(exact(&entry.path()));
        }
    }
    kept.sort_by_key(|file| std::cmp::Reverse(file.0));
    let mut bytes = 0;
    for (index, (_, size, path)) in kept.iter().enumerate() {
        bytes += size;
        if index >= CACHE_FILES || bytes > CACHE_BYTES {
            let _ = std::fs::remove_file(exact(path));
        }
    }
    Ok(Reply::Json(Value::Null))
}
