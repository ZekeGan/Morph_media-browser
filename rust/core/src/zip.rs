// ZIP and EPUB files: the list of pictures (and of an EPUB's text files) and one entry at a time. Random access only;
// nothing is extracted to disk. The file is untrusted: every size and place is checked before it is used.
use std::collections::HashSet;
use std::fs::{File, Metadata};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::UNIX_EPOCH;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};

use crate::host::Failure;
use crate::packed::unpack;
use crate::picture_type;

const MIB: u64 = 1024 * 1024;
const MAX_ENTRY: u64 = 64 * MIB;
const MAX_TEXT: u64 = 16 * MIB;
const MAX_TOTAL: u64 = 2048 * MIB;

fn read(file: &mut File, length: u64, at: u64) -> Result<Vec<u8>, Failure> {
    let mut bytes = vec![0; length as usize];
    file.seek(SeekFrom::Start(at))?;
    file.read_exact(&mut bytes).map_err(|error| match error.kind() {
        std::io::ErrorKind::UnexpectedEof => "壓縮檔已截斷或變更".into(),
        _ => Failure::from(error),
    })?;
    Ok(bytes)
}

/// Tells whether a file changed since it was listed; only ever compared with itself.
pub fn stamp(meta: &Metadata) -> Result<String, Failure> {
    let modified = meta.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default();
    Ok(format!("{}-{}", meta.len(), modified.as_nanos()))
}

/// The modified time in milliseconds, as Node gives it.
pub fn modified_ms(meta: &Metadata) -> Result<f64, Failure> {
    let modified = meta.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default();
    Ok(modified.as_secs() as f64 * 1000.0 + f64::from(modified.subsec_nanos()) / 1e6)
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

// Names not marked as UTF-8 are read byte by byte (Latin-1): old archives use many code pages and do not say which.
fn decode_name(raw: &[u8], utf8: bool) -> Option<String> {
    if utf8 {
        return String::from_utf8(raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(raw).to_vec()).ok();
    }
    Some(raw.iter().map(|&byte| char::from(byte)).collect())
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains(['\\', ':'])
        && !name.chars().any(|c| c < ' ')
        && !name.split('/').any(|part| part == ".." || part == ".")
}

// The text files of an EPUB: chapters, package and table of contents.
fn is_text(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".htm", ".html", ".xhtm", ".xhtml", ".opf", ".ncx", ".xml"].iter().any(|end| lower.ends_with(end))
}

pub fn index(path: &Path, with_texts: bool) -> Result<Value, Failure> {
    let mut file = File::open(path)?;
    let meta = file.metadata()?;
    let length = meta.len().min(65557);
    if length < 22 {
        return Err("不是有效的 ZIP／CBZ".into());
    }
    let tail_at = meta.len() - length;
    let tail = read(&mut file, length, tail_at)?;
    let ends_here = |&at: &usize| {
        u32_at(&tail, at) == 0x0605_4b50 && at + 22 + usize::from(u16_at(&tail, at + 20)) == tail.len()
    };
    let end = (0..=tail.len() - 22).rev().find(ends_here).ok_or("找不到 ZIP 目錄")?;
    let count = u16_at(&tail, end + 10);
    let (central_size, central) = (u32_at(&tail, end + 12), u32_at(&tail, end + 16));
    if u16_at(&tail, end + 4) != 0
        || u16_at(&tail, end + 6) != 0
        || u16_at(&tail, end + 8) != count
        || count == u16::MAX
        || central == u32::MAX
        || central_size == u32::MAX
    {
        return Err("暫不支援分卷或 ZIP64".into());
    }
    let (central_size, central) = (u64::from(central_size), u64::from(central));
    if count > 20000 || central_size > 8 * MIB || central + central_size != tail_at + end as u64 {
        return Err("壓縮檔目錄超出限制".into());
    }
    let directory = read(&mut file, central_size, central)?;
    let (mut images, mut texts) = (Vec::new(), Vec::new());
    let mut names = HashSet::new();
    let mut cursor = 0;
    let mut total = 0;
    for _ in 0..count {
        if cursor + 46 > directory.len() || u32_at(&directory, cursor) != 0x0201_4b50 {
            return Err("ZIP 目錄損壞".into());
        }
        let flags = u16_at(&directory, cursor + 8);
        let method = u16_at(&directory, cursor + 10);
        let crc = u32_at(&directory, cursor + 16);
        let [packed, size, offset] = [20, 24, 42].map(|at| u32_at(&directory, cursor + at));
        let [name_length, extra, comment] = [28, 30, 32].map(|at| usize::from(u16_at(&directory, cursor + at)));
        let next = cursor + 46 + name_length + extra + comment;
        if next > directory.len()
            || u16_at(&directory, cursor + 34) != 0
            || [packed, size, offset].contains(&u32::MAX)
        {
            return Err("ZIP 項目損壞或不支援".into());
        }
        let [packed, size, offset] = [packed, size, offset].map(u64::from);
        let raw = &directory[cursor + 46..cursor + 46 + name_length];
        let name = decode_name(raw, flags & 2048 != 0)
            .filter(|name| safe_name(name))
            .ok_or("壓縮檔包含不安全路徑")?;
        if !names.insert(name.clone()) {
            return Err("壓縮檔包含重複路徑".into());
        }
        if (u32_at(&directory, cursor + 38) >> 16) & 0xf000 == 0xa000 {
            return Err("壓縮檔包含符號連結".into());
        }
        if offset + 30 + packed > central {
            return Err("ZIP 項目超出範圍".into());
        }
        cursor = next;
        let mime = picture_type::by_name(&name);
        if name.ends_with('/') || (mime.is_none() && !(with_texts && is_text(&name))) {
            continue;
        }
        let unreadable = flags & 0x41 != 0 || ![0, 8].contains(&method);
        let too_packed = size > (packed * 200).max(MIB);
        total += size;
        let list = if mime.is_some() {
            if unreadable {
                return Err("圖片使用加密或不支援的壓縮方式".into());
            }
            if packed > MAX_ENTRY + MIB || size > MAX_ENTRY || size == 0 || too_packed || total > MAX_TOTAL {
                return Err("壓縮圖片大小或壓縮比例超出限制".into());
            }
            &mut images
        } else {
            if unreadable {
                return Err("文字使用加密或不支援的壓縮方式".into());
            }
            if size > MAX_TEXT || too_packed {
                return Err("壓縮文字大小或壓縮比例超出限制".into());
            }
            if total > MAX_TOTAL {
                return Err("壓縮檔內容超出限制".into());
            }
            &mut texts
        };
        list.push(json!({
            "name": name,
            "raw": B64.encode(raw),
            "offset": offset,
            "packed": packed,
            "size": size,
            "crc": crc,
            "method": method,
            "flags": flags,
            "mime": mime.unwrap_or("text/plain"),
        }));
    }
    if cursor != directory.len() {
        return Err("ZIP 目錄長度不符".into());
    }
    Ok(json!({
        "stamp": stamp(&meta)?,
        "modified": modified_ms(&meta)?,
        "central": central,
        "images": images,
        "texts": texts,
    }))
}

pub fn entry(path: &Path, index: &Value, entry: &Value) -> Result<Vec<u8>, Failure> {
    let number = |value: &Value| value.as_u64().ok_or("ZIP 項目損壞或不支援");
    let (offset, packed, size) = (number(&entry["offset"])?, number(&entry["packed"])?, number(&entry["size"])?);
    let (crc, method, flags) = (number(&entry["crc"])?, number(&entry["method"])?, number(&entry["flags"])?);
    let central = number(&index["central"])?;
    if packed > MAX_ENTRY + MIB || size > MAX_ENTRY || offset > u64::from(u32::MAX) {
        return Err("壓縮圖片大小或壓縮比例超出限制".into());
    }
    let mut file = File::open(path)?;
    if index["stamp"].as_str() != Some(&stamp(&file.metadata()?)?) {
        return Err("壓縮檔已變更，請重新開啟".into());
    }
    let header = read(&mut file, 30, offset)?;
    if u32_at(&header, 0) != 0x0403_4b50
        || u64::from(u16_at(&header, 6)) != flags
        || u64::from(u16_at(&header, 8)) != method
    {
        return Err("ZIP 圖片標頭不符".into());
    }
    let name_length = u64::from(u16_at(&header, 26));
    let start = offset + 30 + name_length + u64::from(u16_at(&header, 28));
    if start + packed > central
        || entry["raw"].as_str() != Some(&B64.encode(read(&mut file, name_length, offset + 30)?))
    {
        return Err("ZIP 圖片位置不符".into());
    }
    let stored = read(&mut file, packed, start)?;
    let bytes = if method == 0 { Some(stored) } else { unpack(&stored, false, size as usize) };
    let mime = entry["mime"].as_str().unwrap_or("");
    bytes
        .filter(|bytes| {
            bytes.len() as u64 == size
                && u64::from(crc32fast::hash(bytes)) == crc
                && (!mime.starts_with("image/") || picture_type::by_content(bytes) == Some(mime))
        })
        .ok_or_else(|| "ZIP 圖片內容或校驗不符".into())
}
