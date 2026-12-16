// The process that runs libarchive (see ../foreign.rs). One request a line on stdin, one answer a line on stdout.
use std::ffi::{c_int, c_void};
use std::io::{BufRead, Read, Write};

use serde_json::{json, Value};

// Linked for libarchive's packing methods.
use {bzip2_sys as _, liblzma_sys as _, libz_sys as _};

use super::{sandbox, CHANGED, MAX_ENTRIES, MAX_ENTRY, MAX_TOTAL, READER, TOO_LARGE, UNREADABLE};

#[repr(C)]
struct CArchive([u8; 0]);
#[repr(C)]
struct CEntry([u8; 0]);

extern "C" {
    fn morph_open(data: *const c_void, size: usize, status: *mut c_int) -> *mut CArchive;
    fn morph_next(archive: *mut CArchive, status: *mut c_int) -> *mut CEntry;
    fn morph_format(archive: *mut CArchive) -> c_int;
    fn morph_read(archive: *mut CArchive, buffer: *mut c_void, size: usize) -> isize;
    fn morph_close(archive: *mut CArchive);
    fn morph_entry_name(entry: *mut CEntry) -> *const u16;
    fn morph_entry_size(entry: *mut CEntry) -> i64;
    fn morph_entry_is_file(entry: *mut CEntry) -> c_int;
    fn morph_entry_encrypted(entry: *mut CEntry) -> c_int;
}

// libarchive's status codes (archive.h).
const EOF: c_int = 1;
const WARN: c_int = -20;

/// Does the reader's work and returns true when this process was started for it.
pub fn run_as_reader() -> bool {
    if std::env::args_os().nth(1).is_none_or(|argument| argument != READER) {
        return false;
    }
    let mut lines = std::io::stdin().lock().lines().map_while(Result::ok);
    let mut data = None;
    while let Some(request) = lines.next().and_then(|line| serde_json::from_str::<Value>(&line).ok()) {
        let answer = match &data {
            None => load(&request).and_then(|bytes| {
                let entries = list(&bytes, if request["format"] == "rar" { 1 } else { 2 })?;
                data = Some(bytes);
                // One entry a line, so the other side can stop reading at its limits.
                let lines: String = entries.iter().map(|entry| format!("{entry}\n")).collect();
                Ok((json!({ "entries": entries.len() }), lines.into_bytes()))
            }),
            Some(bytes) => extract(bytes, &request).map(|page| (json!({ "bytes": page.len() }), page)),
        };
        let (line, bytes) = answer.unwrap_or_else(|error| (json!({ "error": error }), Vec::new()));
        let mut out = std::io::stdout().lock();
        if writeln!(out, "{line}").and_then(|()| out.write_all(&bytes)).and_then(|()| out.flush()).is_err() {
            break;
        }
    }
    true
}

// The last thing done with any rights: from here on only the bytes in memory are read.
fn load(request: &Value) -> Result<Vec<u8>, &'static str> {
    let size = request["size"].as_u64().unwrap_or(0);
    let file = std::fs::File::open(request["path"].as_str().unwrap_or("")).map_err(|_| UNREADABLE)?;
    let mut bytes = Vec::with_capacity(size as usize + 1);
    file.take(size + 1).read_to_end(&mut bytes).map_err(|_| UNREADABLE)?;
    if bytes.len() as u64 != size {
        return Err(CHANGED);
    }
    sandbox::drop_rights().map_err(|_| UNREADABLE)?;
    Ok(bytes)
}

struct Archive(*mut CArchive);

impl Archive {
    fn open(data: &[u8]) -> Result<Self, &'static str> {
        let mut status = 0;
        let archive = Archive(unsafe { morph_open(data.as_ptr().cast(), data.len(), &mut status) });
        if archive.0.is_null() || status < WARN {
            return Err(UNREADABLE);
        }
        Ok(archive)
    }

    // The next entry; a damaged or cut archive is an error instead of an early end.
    fn next(&self) -> Result<Option<Entry>, &'static str> {
        let mut status = 0;
        let entry = unsafe { morph_next(self.0, &mut status) };
        match status {
            _ if !entry.is_null() => Ok(Some(Entry(entry))),
            EOF => Ok(None),
            _ => Err(UNREADABLE),
        }
    }
}

impl Drop for Archive {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { morph_close(self.0) }
        }
    }
}

// Valid until the archive's next entry is asked for.
struct Entry(*mut CEntry);

impl Entry {
    fn name(&self) -> String {
        unsafe {
            let name = morph_entry_name(self.0);
            if name.is_null() {
                return String::new();
            }
            let length = (0..).take_while(|&at| *name.add(at) != 0).count();
            // A name that is not text is refused as unsafe, like an empty one.
            String::from_utf16(std::slice::from_raw_parts(name, length)).unwrap_or_default()
        }
    }

    fn is_file(&self) -> bool {
        unsafe { morph_entry_is_file(self.0) != 0 }
    }
}

fn list(data: &[u8], format: c_int) -> Result<Vec<Value>, &'static str> {
    let archive = Archive::open(data)?;
    let mut entries = Vec::new();
    let mut total = 0;
    while let Some(entry) = archive.next()? {
        if entries.len() >= MAX_ENTRIES {
            return Err("壓縮檔目錄超出限制");
        }
        if entries.is_empty() && unsafe { morph_format(archive.0) } != format {
            return Err("壓縮檔格式不符");
        }
        let (size, encrypted) = unsafe { (morph_entry_size(entry.0), morph_entry_encrypted(entry.0) != 0) };
        // Checked before the next entry: in a solid archive reaching it unpacks this one.
        if entry.is_file() {
            total += u64::try_from(size).ok().filter(|&size| size <= MAX_TOTAL).ok_or(TOO_LARGE)?;
            if total > MAX_TOTAL {
                return Err(TOO_LARGE);
            }
        }
        entries.push(json!({ "name": entry.name(), "size": size, "file": entry.is_file(), "encrypted": encrypted }));
    }
    Ok(entries)
}

fn extract(data: &[u8], request: &Value) -> Result<Vec<u8>, &'static str> {
    const FAILED: &str = "壓縮圖片無法解壓";
    let name = request["name"].as_str().ok_or(FAILED)?;
    let size = request["size"].as_u64().filter(|&size| size <= MAX_ENTRY).ok_or(FAILED)? as usize;
    let archive = Archive::open(data)?;
    while let Some(entry) = archive.next()? {
        if !entry.is_file() || entry.name() != name {
            continue;
        }
        // One byte more than declared, so an entry longer than its header says is noticed. Read to its end:
        // libarchive reports a CRC mismatch there.
        let mut page = vec![0; size + 1];
        let mut read = 0;
        while read < page.len() {
            let rest = &mut page[read..];
            match unsafe { morph_read(archive.0, rest.as_mut_ptr().cast(), rest.len()) } {
                0 => break,
                more if more > 0 => read += more as usize,
                _ => return Err(FAILED),
            }
        }
        if read != size {
            return Err("壓縮圖片內容或校驗不符");
        }
        page.truncate(read);
        return Ok(page);
    }
    Err(FAILED)
}
