// The files of the portable records: <folder>\.morph\folder.json and, in a project's root, .morph\projects\<id>.json, each
// with the one before it as .bak. Older versions named the data folder .media-viewer (R-587): it is read where it is and
// only becomes .morph when something is written.
//
// Nothing here follows a link, replaces a record of a newer version or gives a folder a new identity beside data that
// may belong to its old one.
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use crate::files;
use crate::folder::{self, check, exact, key, Kind};
use crate::hidden;
use crate::host::{sentence, Failure};
use crate::json;
use crate::records::export::{word, DATA_DIR, LEGACY_DATA_DIR};
use crate::records::{check as rules, upgrade};
use crate::search::beside;

pub const FOLDER_FILE: &str = "folder.json";

pub fn data_dir(dir: &Path) -> PathBuf {
    dir.join(DATA_DIR)
}

pub fn legacy_data_dir(dir: &Path) -> PathBuf {
    dir.join(LEGACY_DATA_DIR)
}

/// Whether something is there, a link included.
pub fn exists(file: &Path) -> Result<bool, Failure> {
    match std::fs::symlink_metadata(exact(file)) {
        Ok(_) => Ok(true),
        Err(error) if folder::gone(&error) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

/// The data folder a folder has: .morph, or the old one where that is all there is. .morph when there is none.
pub fn used_dir(dir: &Path) -> Result<PathBuf, Failure> {
    let (current, legacy) = (data_dir(dir), legacy_data_dir(dir));
    Ok(if !exists(&current)? && exists(&legacy)? { legacy } else { current })
}

pub fn folder_file(dir: &Path) -> Result<PathBuf, Failure> {
    Ok(used_dir(dir)?.join(FOLDER_FILE))
}

pub fn project_file(root: &Path, id: &str) -> Result<PathBuf, Failure> {
    Ok(used_dir(root)?.join("projects").join(format!("{id}.json")))
}

pub fn backup(file: &Path) -> PathBuf {
    beside(file, ".bak")
}

/// A file of the folder "projects": <id>.json, its .bak, or either put away when the project was removed.
pub struct Definition<'a> {
    pub id: &'a str,
    pub backup: bool,
    pub removed: bool,
}

pub fn definition(name: &str) -> Option<Definition<'_>> {
    let (id, rest) = name.split_once(".json")?;
    let (backup, rest) = rest.strip_prefix(".bak").map_or((false, rest), |rest| (true, rest));
    let removed = rest.strip_prefix(".removed-").is_some_and(word);
    (word(id) && (rest.is_empty() || removed)).then_some(Definition { id, backup, removed })
}

pub fn bytes(file: &Path) -> Result<Vec<u8>, Failure> {
    Ok(std::fs::read(exact(file))?)
}

pub fn digest(bytes: &[u8]) -> String {
    let hash = ring::digest::digest(&ring::digest::SHA256, bytes);
    hash.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn fingerprint(file: &Path) -> Result<String, Failure> {
    Ok(digest(&bytes(file)?))
}

/// The fingerprint, or None when the file is not there.
pub fn known_fingerprint(file: &Path) -> Result<Option<String>, Failure> {
    Ok(files::read(file)?.map(|bytes| digest(&bytes)))
}

/// The JSON of a file; a record in today's format. An older one is written like that only when it is saved next. A record
/// of a newer version is an error.
pub fn read(file: &Path) -> Result<Value, Failure> {
    upgrade::stored(files::json(&bytes(file)?)?)
}

/// A folder's record. The error says `gone` when it has none.
pub fn read_folder(dir: &Path) -> Result<Value, Failure> {
    let file = folder_file(dir)?;
    check(dir, &file)?;
    folder_at(&file)
}

/// The same; None when there is none.
pub fn known_folder(dir: &Path) -> Result<Option<Value>, Failure> {
    match read_folder(dir) {
        Ok(record) => Ok(Some(record)),
        Err(failure) if failure.gone => Ok(None),
        Err(failure) => Err(failure),
    }
}

/// A folder's record, or its .bak, at this very place.
pub fn folder_at(file: &Path) -> Result<Value, Failure> {
    let record = read(file)?;
    rules::folder(&record)?;
    Ok(record)
}

pub fn project_at(file: &Path) -> Result<Value, Failure> {
    let project = read(file)?;
    rules::project(&project)?;
    Ok(project)
}

pub fn read_project(root: &Path, id: &str) -> Result<Value, Failure> {
    let file = project_file(root, id)?;
    check(root, &file)?;
    let project = project_at(&file)?;
    if project["projectId"] != id {
        return Err("專案 ID 不符".into());
    }
    Ok(project)
}

/// Raises a record's revision and says what it was.
pub fn next_revision(record: &mut Value) -> f64 {
    let old = record["revision"].as_f64().unwrap_or(0.0);
    record["revision"] = json!((old + 1.0) as i64);
    old
}

/// A backup left by giving a copied folder an id of its own before R-655: the record one save earlier, the old id
/// being all that differs.
pub fn is_copy_backup(record: &Value, backup: &Value) -> bool {
    let mut before = backup.clone();
    before["folderId"] = record["folderId"].clone();
    next_revision(&mut before);
    before == *record
}

const DENIED: i32 = 5;
const NOT_EMPTY: i32 = 145;

/// Deletes a file; another program may hold it for a moment.
pub fn delete_held(file: &Path) -> Result<(), Failure> {
    for attempt in 1.. {
        match std::fs::remove_file(exact(file)) {
            Err(error) if attempt < ATTEMPTS && held(&error) => wait(attempt),
            Err(error) if folder::gone(&error) => break,
            done => return Ok(done?),
        }
    }
    Ok(())
}

// Another program holds it for a moment: an antivirus scan, the search indexer.
fn held(error: &std::io::Error) -> bool {
    const SHARING: i32 = 32;
    const LOCKED: i32 = 33;
    matches!(error.raw_os_error(), Some(DENIED | SHARING | LOCKED))
}

const ATTEMPTS: u32 = 8;

fn wait(attempt: u32) {
    std::thread::sleep(Duration::from_millis(50 * u64::from(attempt)));
}

/// Makes the old data folder .morph, with everything in it. An existing .morph is never replaced.
pub fn migrate(dir: &Path, hide: bool) -> Result<PathBuf, Failure> {
    let (target, legacy) = (data_dir(dir), legacy_data_dir(dir));
    if exists(&target)? {
        check(dir, &target)?;
        return Ok(target);
    }
    if !exists(&legacy)? {
        return Ok(target);
    }
    check(dir, &legacy)?;
    let meta = std::fs::symlink_metadata(exact(&legacy))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err("舊版資料夾資訊位置不是一般資料夾，未遷移".into());
    }
    for attempt in 1.. {
        match std::fs::rename(exact(&legacy), exact(&target)) {
            Ok(()) => break,
            Err(error) if folder::gone(&error) && exists(&target)? => break,
            Err(error) if attempt >= ATTEMPTS || !held(&error) => return Err(error.into()),
            Err(_) => wait(attempt),
        }
    }
    check(dir, &target)?;
    if hide {
        let _ = hidden::hide_one(&target);
    }
    Ok(target)
}

// What is left when the program ended while it wrote a folder's first record: folder.json.<uuid>.tmp and the .bak of that.
// Every later record has its file or the .bak, and those are looked for first.
fn never_placed(name: &str) -> bool {
    let id = name.strip_prefix(FOLDER_FILE).and_then(|rest| rest.strip_prefix('.'));
    let id = id.and_then(|rest| rest.strip_suffix(".tmp").or(rest.strip_suffix(".tmp.bak")));
    id.is_some_and(|id| id.len() == 36 && uuid::Uuid::try_parse(id).is_ok())
}

// A data folder can be left after a cleanup, because the definitions of removed projects are kept. Only an empty one, or
// one with nothing but such definitions, may get a new identity.
fn reusable(dir: &Path, data: &Path) -> Result<bool, Failure> {
    check(dir, data)?;
    for entry in folder::list(data)? {
        let entry = entry?;
        if entry.kind == Kind::File && never_placed(&entry.name) {
            continue;
        }
        if entry.kind != Kind::Folder || !entry.name.eq_ignore_ascii_case("projects") {
            return Ok(false);
        }
        let projects = data.join(&entry.name);
        check(dir, &projects)?;
        for archive in folder::list(&projects)? {
            let archive = archive?;
            let Some(name) = definition(&archive.name).filter(|name| name.removed && archive.kind == Kind::File) else {
                return Ok(false);
            };
            let file = projects.join(&archive.name);
            check(dir, &file)?;
            let Ok(value) = files::json(&bytes(&file)?) else { return Ok(false) };
            let project = upgrade::stored(value)?;
            if rules::project(&project).is_err() || project["projectId"] != name.id {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// The folder's record, made when the folder has none; and whether it was made.
pub fn ensure_folder(dir: &Path, hide: bool) -> Result<(Value, bool), Failure> {
    let mut data = used_dir(dir)?;
    let reuse = exists(&data)?;
    if reuse {
        if let Some(record) = known_folder(dir)? {
            return Ok((record, false));
        }
        let file = data.join(FOLDER_FILE);
        if exists(&backup(&file))? {
            return Err("資料夾記錄遺失，但復原備份仍存在；請重新連結並從備份復原，未建立新身分".into());
        }
        if !reusable(dir, &data)? {
            return Err("資料夾資訊不見了，但還有專案、圖片或認不得的資料；原檔保留，請先復原資料夾資訊再試".into());
        }
        // Asked again after looking at the definitions: a new record is never replaced.
        if exists(&file)? {
            return Ok((read_folder(dir)?, false));
        }
        // A blank record in an empty .morph would hide what the old data folder holds.
        if key(&data) == key(&data_dir(dir)) && exists(&legacy_data_dir(dir))? {
            return Err("資料夾資訊不見了，但還有舊版 .media-viewer 資料；原檔保留，請先檢查再試".into());
        }
        data = migrate(dir, hide)?;
    }
    let record = json!({
        "kind": "media-viewer.folder",
        "schemaVersion": 2,
        "folderId": uuid::Uuid::new_v4().to_string(),
        "revision": 1,
        "attributes": [],
        "projectOverrides": {},
        "assets": [],
    });
    check(dir, &data)?;
    if !reuse {
        match std::fs::create_dir(exact(&data)) {
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Ok((read_folder(dir)?, false)),
            made => made?,
        }
    }
    let written = files::save(&data_dir(dir).join(FOLDER_FILE), &record, None).and_then(|()| {
        if hide {
            hidden::hide_one(&data)
        } else {
            Ok(())
        }
    });
    written.map_err(|failure| sentence("建立資料夾資訊失敗：{0}", &failure.message))?;
    Ok((record, true))
}

/// Replaces a folder's record. `migrate`: the old data folder may become .morph on the way.
pub fn save_folder(dir: &Path, mut next: Value, revision: f64, hide: bool, migrating: bool) -> Result<(), Failure> {
    rules::folder(&next)?;
    let mut file = folder_file(dir)?;
    check(dir, &file)?;
    let current = read_folder(dir)?;
    if current["folderId"] != next["folderId"] || current["revision"].as_f64() != Some(revision) {
        return Err("資料夾身分或版本已改變，請重新掃描".into());
    }
    if migrating {
        file = migrate(dir, hide)?.join(FOLDER_FILE);
    }
    next["revision"] = json!(revision);
    next_revision(&mut next);
    files::save(&file, &next, Some(revision))
}

/// Puts the .bak of a damaged record back in its place and keeps both files. `right`: whether it is the record wanted.
pub fn restore(
    root: &Path,
    file: &Path,
    rule: fn(&Value) -> Result<(), Failure>,
    right: impl Fn(&Value) -> bool,
) -> Result<(), Failure> {
    let kept_file = backup(file);
    let safe = || check(root, file).and_then(|()| check(root, &kept_file));
    safe()?;
    let kept = bytes(&kept_file)?;
    let mut value = upgrade::stored(files::json(&kept)?)?;
    rule(&value)?;
    if !right(&value) {
        return Err("備份身分與目前專案不符，未復原".into());
    }
    let original = files::read(file)?;
    if let Some(original) = &original {
        // A record of a newer version is not damaged.
        if let Ok(value) = files::json(original) {
            upgrade::stored(value)?;
        }
        files::write_new(&beside(file, &format!(".{}.damaged", uuid::Uuid::new_v4())), original)?;
    }
    next_revision(&mut value);
    let new = beside(file, &format!(".{}.tmp", uuid::Uuid::new_v4()));
    files::write_new(&new, json::pretty(&value).as_bytes())?;
    let place = || -> Result<(), Failure> {
        safe()?;
        if files::read(file)? != original || bytes(&kept_file)? != kept {
            return Err("復原期間資料已變更，請重新檢查".into());
        }
        Ok(std::fs::rename(exact(&new), exact(file))?)
    };
    place().inspect_err(|_| drop(std::fs::remove_file(exact(&new))))
}

/// Why a folder that was just emptied is still there.
pub enum Kept {
    /// Something that this work did not delete is in it.
    NotEmpty,
    Failed(Failure),
}

/// Removes a folder this work has just emptied; one that is already gone is fine. On Windows a deleted file stays in its
/// folder until every handle on it closes, so this waits a little, but only while all that is still listed is what was
/// `deleted` here: anything else is real content.
pub fn remove_emptied(dir: &Path, deleted: &[PathBuf]) -> Result<(), Kept> {
    remove_with(dir, deleted, |dir| std::fs::remove_dir(exact(dir)))
}

fn remove_with(
    dir: &Path,
    deleted: &[PathBuf],
    mut remove: impl FnMut(&Path) -> std::io::Result<()>,
) -> Result<(), Kept> {
    let ours = |name: String| deleted.iter().any(|file| key(file) == key(&dir.join(&name)));
    // What is left must be listed and be ours; a folder that cannot be listed is not waited for either.
    let only_ours = || -> std::io::Result<bool> {
        let names: std::io::Result<Vec<_>> = folder::list(dir)?.map(|entry| entry.map(|entry| entry.name)).collect();
        Ok(names?.into_iter().all(ours))
    };
    let mut first = None;
    for attempt in 1.. {
        let error = match remove(dir) {
            Ok(()) => return Ok(()),
            Err(error) if folder::gone(&error) => return Ok(()),
            Err(error) => error,
        };
        let waiting = held(&error) || error.raw_os_error() == Some(NOT_EMPTY);
        let first = first.get_or_insert(error);
        if attempt >= ATTEMPTS || !waiting || !only_ours().unwrap_or(false) {
            return Err(match first.raw_os_error() {
                Some(NOT_EMPTY) => Kept::NotEmpty,
                _ => Kept::Failed(Failure { message: first.to_string(), system: true, gone: false }),
            });
        }
        wait(attempt);
    }
    unreachable!("the last attempt returns")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_of_definitions() {
        let parts = |name| definition(name).map(|found| (found.id, found.backup, found.removed));
        assert_eq!(parts("a-1.json"), Some(("a-1", false, false)));
        assert_eq!(parts("a.json.bak"), Some(("a", true, false)));
        assert_eq!(parts("a.json.bak.removed-x_1"), Some(("a", true, true)));
        assert_eq!(parts("a.json.removed-x"), Some(("a", false, true)));
        for name in [".json", "a.json.tmp", "a b.json", "a.json.removed-", "a.json.removed-x.y", "a.b.json", "a"] {
            assert!(definition(name).is_none(), "{name}");
        }
    }

    // A folder emptied a moment ago may still list what was deleted while another program closes its handle (R-227).
    #[test]
    fn an_emptied_folder_is_waited_for_only_while_nothing_else_is_in_it() {
        let here = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("library");
        let all: Vec<PathBuf> = folder::list(&here).unwrap().map(|entry| here.join(entry.unwrap().name)).collect();
        let times = |dir: &Path, deleted: &[PathBuf], code: i32, works_at: u32| {
            let mut calls = 0;
            let result = remove_with(dir, deleted, |_| {
                calls += 1;
                if calls == works_at {
                    Ok(())
                } else {
                    Err(std::io::Error::from_raw_os_error(code))
                }
            });
            (calls, result.map_err(|kept| matches!(kept, Kept::NotEmpty)))
        };
        assert_eq!(times(&here, &all, NOT_EMPTY, 3), (3, Ok(())));
        // Real content is neither waited for nor removed.
        assert_eq!(times(&here, &all[1..], NOT_EMPTY, 3), (1, Err(true)));
        // Any other error, and a folder that cannot be listed.
        assert_eq!(times(&here, &all, 112, 3), (1, Err(false)));
        assert_eq!(times(&here.join("none"), &all, NOT_EMPTY, 3), (1, Err(true)));
        assert_eq!(times(&here, &all, 2, 9), (1, Ok(())));
    }
}
