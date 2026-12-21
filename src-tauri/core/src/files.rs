// Writing files: the app's own (settings, keys, backups; R-644) and the records of the collection (R-645). A file is
// replaced whole or not at all: the new one is written beside it and renamed.
use std::io::Write;
use std::path::Path;

use serde_json::Value;

use crate::folder::{exact, gone};
use crate::host::Failure;
use crate::json;
use crate::search::beside;

/// The whole file; None when there is none.
pub fn read(file: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(exact(file)) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if gone(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

/// The JSON of a file; bytes that are no text are replaced, as Node does. Its error never quotes the file.
pub fn json(bytes: &[u8]) -> Result<Value, Failure> {
    json::parse(&String::from_utf8_lossy(bytes)).map_err(|error| error.to_string().into())
}

/// A file that was not there before, on the disk when this returns. Nothing of it stays when it fails.
pub fn write_new(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut out = std::fs::File::create_new(exact(file))?;
    let written = out.write_all(bytes).and_then(|()| out.sync_all());
    drop(out);
    if written.is_err() {
        remove(file);
    }
    written
}

fn remove(file: &Path) {
    let _ = std::fs::remove_file(exact(file));
}

fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::rename(exact(from), exact(to))
}

/// Puts the bytes in the file's place. `kept`: the file as it was when it was read; it goes to <file>.bak first, and a
/// file that has changed since is not replaced.
fn swap(file: &Path, bytes: &[u8], kept: Option<&[u8]>) -> Result<(), Failure> {
    let new = beside(file, &format!(".{}.tmp", uuid::Uuid::new_v4()));
    let new_backup = beside(&new, ".bak");
    write_new(&new, bytes)?;
    let place = || -> Result<(), Failure> {
        if read(file)?.as_deref() != kept {
            return Err("版本衝突：寫入期間檔案已改變".into());
        }
        let backup = beside(file, ".bak");
        match std::fs::symlink_metadata(exact(&backup)) {
            Ok(meta) if meta.file_type().is_symlink() => return Err("備份路徑不能是符號連結".into()),
            Err(error) if !gone(&error) => return Err(error.into()),
            _ => {}
        }
        write_new(&new_backup, kept.unwrap_or(bytes))?;
        rename(&new_backup, &backup)?;
        Ok(rename(&new, file)?)
    };
    let placed = place();
    if placed.is_err() {
        remove(&new_backup);
        remove(&new);
    }
    placed
}

/// JSON as it is written. What could not be read again must never take the place of what can.
pub fn text(value: &Value) -> Result<String, Failure> {
    let text = json::pretty(value);
    json::parse(&text).map_err(|error| error.to_string())?;
    Ok(text)
}

/// Replaces a JSON file and keeps the one before it as <file>.bak. `revision`: the one the file must still have.
pub fn save(file: &Path, value: &Value, revision: Option<f64>) -> Result<(), Failure> {
    let old = read(file)?;
    if let Some(revision) = revision {
        let saved = match &old {
            Some(bytes) => json(bytes)?["revision"].as_f64(),
            None => None,
        };
        if saved != Some(revision) {
            return Err("版本衝突：資料已在別處改變，你還沒保存的修改保留，請重新載入後比較".into());
        }
    }
    swap(file, text(value)?.as_bytes(), old.as_deref())
}

/// Replaces a file of another program, without a copy beside it.
pub fn replace(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let new = beside(file, &format!(".{}.tmp", uuid::Uuid::new_v4()));
    write_new(&new, bytes)?;
    rename(&new, file).inspect_err(|_| remove(&new))
}
