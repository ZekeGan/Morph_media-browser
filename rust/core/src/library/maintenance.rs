// Changing many records in one go (removing a project whole, removing a field, making a field's values dates): all of
// them or none. Every file is first copied to <app data>\maintenance-backups\<token> with manifest.json, the list of
// what is there. While the records are being changed, unfinished.json is there as well; it goes when all is done or put
// back. So when the program is ended in between, the next start finds it and puts the records back (`recover`).
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::record_files::{
    self as records, definition, digest, exists, fingerprint, is_copy_backup, known_fingerprint, FOLDER_FILE,
};
use crate::files;
use crate::folder::{self, check, exact, key, within, Kind};
use crate::format::is_newer;
use crate::host::{sentence, words, Failure};
use crate::json;
use crate::records::array;
use crate::records::export::{is_data_dir, DATA_DIR, LEGACY_DATA_DIR};

pub const BACKUPS: &str = "maintenance-backups";
const LIST: &str = "manifest.json";
const UNFINISHED: &str = "unfinished.json";

/// A file as it was when it was looked at. `root`: the folder it belongs to; nothing outside that is touched.
#[derive(Clone, Debug, PartialEq)]
pub struct Managed {
    pub root: PathBuf,
    pub path: PathBuf,
    pub hash: String,
}

impl Managed {
    pub fn new(root: &Path, path: &Path) -> Result<Self, Failure> {
        Ok(Managed { root: root.into(), path: path.into(), hash: fingerprint(path)? })
    }

    /// Whether the file is still what it was; `changed` says that it is not.
    pub fn check(&self, changed: &str) -> Result<(), Failure> {
        check(&self.root, &self.path)?;
        if fingerprint(&self.path)? != self.hash {
            return Err(changed.into());
        }
        Ok(())
    }
}

pub struct Change {
    pub file: Managed,
    /// What the file is to hold; None deletes it.
    pub value: Option<Value>,
    /// It keeps a scan away from what is removed. It stays when anything else could not be put back: the scan would
    /// give those folders new records.
    pub stop_scan: bool,
}

/// What the app wrote below a folder.
#[derive(Clone, Debug, PartialEq)]
pub struct Tree {
    pub files: Vec<Managed>,
    /// What stays, each with its reason.
    pub skipped: Vec<String>,
    /// The data folders and the folders in them, the longest path first.
    pub directories: Vec<PathBuf>,
}

/// How JavaScript compares texts.
pub fn by_units(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn shown(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// `C:\…: why`
pub fn at(path: &Path, why: &str) -> String {
    format!("{}: {why}", shown(path))
}

/// A sentence that begins with a path.
pub fn about(text: &str, path: &Path) -> String {
    sentence(text, &shown(path)).message
}

/// A sentence that becomes part of a longer text.
pub fn part(text: &str) -> String {
    words(text, &[]).message
}

/// The records' own files: pictures and subtitles.
pub fn assets(record: &Value) -> impl Iterator<Item = &str> {
    let subtitles = array(&record["details"]["subtitles"]);
    array(&record["assets"]).iter().chain(subtitles).filter_map(|asset| asset["relativePath"].as_str())
}

pub fn tree(root: &Path) -> Result<Tree, Failure> {
    let mut tree = Tree { files: Vec::new(), skipped: Vec::new(), directories: Vec::new() };
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        check(root, &dir)?;
        let entries = folder::list(&dir)?.collect::<std::io::Result<Vec<_>>>()?;
        let any = entries.iter().find(|entry| entry.name.to_lowercase() == DATA_DIR);
        let legacy =
            entries.iter().find(|entry| entry.kind == Kind::Folder && entry.name.to_lowercase() == LEGACY_DATA_DIR);
        if let (Some(_), Some(legacy)) = (any, legacy) {
            let place = dir.join(&legacy.name);
            tree.skipped.push(about("{0}: 舊版記錄資料夾保留（已有 .morph）", &place));
        }
        // The old data folder does not stand in for a .morph that is something else (a link, a file).
        let data = any.map_or(legacy, |any| Some(any).filter(|any| any.kind == Kind::Folder));
        if let Some(data) = data {
            // Nothing below a folder of a newer version either: the scan does not go there.
            if tree.add_records(root, &dir.join(&data.name))? {
                continue;
            }
        }
        for entry in &entries {
            let path = dir.join(&entry.name);
            match entry.kind {
                Kind::Link => tree.skipped.push(about("{0}: 連結保留", &path)),
                Kind::Folder if !is_data_dir(&entry.name) => pending.push(path),
                _ => {}
            }
        }
    }
    // The same picture can be named by a record and by its backup.
    let mut seen = HashSet::new();
    tree.files.retain(|file| seen.insert(key(&file.path)));
    tree.files.sort_by_cached_key(|file| (key(&file.path), file.path.clone()));
    tree.skipped.sort_by(|a, b| by_units(a, b));
    tree.directories.sort_by_key(|dir| std::cmp::Reverse(shown(dir).encode_utf16().count()));
    Ok(tree)
}

impl Tree {
    fn add(&mut self, root: &Path, file: &Path) -> Result<(), Failure> {
        check(root, file)?;
        if exists(file)? {
            self.files.push(Managed::new(root, file)?);
        }
        Ok(())
    }

    // One data folder. True when a newer version wrote there: then all of it stays.
    fn add_records(&mut self, root: &Path, data: &Path) -> Result<bool, Failure> {
        let start = self.files.len();
        let mut found: Vec<Value> = Vec::new();
        let newer = |tree: &mut Tree| {
            tree.files.truncate(start);
            tree.skipped.push(about("{0}: 含較新版本的資料，整個保留", data));
            Ok(true)
        };
        for ending in ["", ".bak"] {
            let file = data.join(format!("{FOLDER_FILE}{ending}"));
            if !exists(&file)? {
                continue;
            }
            let read = check(root, &file).and_then(|()| records::folder_at(&file));
            let added = read.and_then(|record| {
                found.push(record);
                self.add(root, &file)
            });
            if let Err(failure) = added {
                self.skipped.push(at(&file, &failure.message));
                if is_newer(&failure) {
                    return newer(self);
                }
            }
        }
        let Some(first) = found.first() else {
            self.skipped.push(about("{0}: 無有效身分記錄，保留", data));
            return Ok(false);
        };
        let id = first["folderId"].clone();
        if found.iter().any(|record| record["folderId"] != id && !is_copy_backup(first, record)) {
            return Err(sentence("{0}: 主記錄與備份身分不符", &shown(data)));
        }
        let projects = data.join("projects");
        if exists(&projects)? {
            check(root, &projects)?;
            for entry in folder::list(&projects)? {
                let name = entry?.name;
                let Some(wanted) = definition(&name) else { continue };
                let file = projects.join(&name);
                let read = check(root, &file).and_then(|()| records::project_at(&file));
                let added = read.and_then(|project| {
                    if project["projectId"] != wanted.id || project["rootFolderId"] != id {
                        return Err("專案身分不符".into());
                    }
                    self.add(root, &file)
                });
                if let Err(failure) = added {
                    self.skipped.push(at(&file, &failure.message));
                    if is_newer(&failure) {
                        return newer(self);
                    }
                }
            }
        }
        for asset in found.iter().flat_map(assets) {
            self.add(root, &data.join(asset.replace('/', "\\")))?;
        }
        let known = self.files[start..].iter().map(|file| key(&file.path)).collect();
        self.add_unknown(root, data, &known)?;
        Ok(false)
    }

    fn add_unknown(&mut self, root: &Path, dir: &Path, known: &HashSet<String>) -> Result<(), Failure> {
        check(root, dir)?;
        self.directories.push(dir.into());
        for entry in folder::list(dir)? {
            let entry = entry?;
            let path = dir.join(&entry.name);
            if entry.kind == Kind::Folder {
                self.add_unknown(root, &path, known)?;
            } else if !known.contains(&key(&path)) {
                self.skipped.push(about("{0}: 未驗證歸屬，保留", &path));
            }
        }
        Ok(())
    }
}

// One file of unfinished.json. `before`, `after`: the file's fingerprints; no `after`: it is deleted. The copy of it as it
// was is the file `backup` beside the list.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    root: PathBuf,
    path: PathBuf,
    backup: String,
    before: String,
    after: Option<String>,
    stop_scan: bool,
}

/// What could not be changed. `incomplete`: not everything could be put back either, so what keeps the scan away stayed.
pub struct Broken {
    pub failure: Failure,
    pub incomplete: bool,
}

impl From<Failure> for Broken {
    fn from(failure: Failure) -> Self {
        Broken { failure, incomplete: false }
    }
}

const CHANGED: &str = "預覽後資料已變更，請重新預覽";

fn delete(file: &Path) -> Result<(), Failure> {
    Ok(std::fs::remove_file(exact(file))?)
}

/// Makes all the changes, or none. `recovery`: a new folder in the app's data for the copies, outside of every folder that
/// is changed. `before`: the last look, after the copies were made.
pub fn apply(
    changes: &[Change],
    recovery: &Path,
    user_data: &Path,
    roots: &[PathBuf],
    before: impl FnOnce() -> Result<(), Failure>,
) -> Result<(), Broken> {
    let mut texts = Vec::new();
    for change in changes {
        texts.push(change.value.as_ref().map(files::text).transpose()?.map(|text| text + "\n"));
    }
    let copies = || -> Result<Vec<Step>, Failure> {
        if roots.iter().any(|root| within(root, recovery)) {
            return Err("復原副本必須位於所有修改範圍外".into());
        }
        check(user_data, recovery)?;
        changes.iter().try_for_each(|change| change.file.check(CHANGED))?;
        std::fs::create_dir(exact(recovery))?;
        let mut steps = Vec::new();
        for (number, (change, text)) in changes.iter().zip(&texts).enumerate() {
            let Managed { root, path, hash } = &change.file;
            change.file.check(CHANGED)?;
            let copy = recovery.join(number.to_string());
            files::write_new(&copy, &records::bytes(path)?)?;
            if fingerprint(&copy)? != *hash {
                return Err("備份驗證失敗，未修改資料".into());
            }
            steps.push(Step {
                root: root.clone(),
                path: path.clone(),
                backup: number.to_string(),
                before: hash.clone(),
                after: text.as_ref().map(|text| digest(text.as_bytes())),
                stop_scan: change.stop_scan,
            });
        }
        let list: Vec<Value> =
            steps.iter().map(|step| json!({ "path": step.path, "hash": step.before, "backup": step.backup })).collect();
        files::write_new(&recovery.join(LIST), json::pretty(&json!({ "version": 1, "files": list })).as_bytes())?;
        before()?;
        // Written beside it and renamed, so that a list that is there is whole.
        files::replace(&recovery.join(UNFINISHED), unfinished(&steps).as_bytes())?;
        let _ = to_disk(recovery);
        Ok(steps)
    };
    let steps = copies()?;
    // Held alone while it counts: another program cannot get in the way of deleting it, and a second M:orph leaves it.
    let list = recovery.join(UNFINISHED);
    let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(exact(&list));
    let mut done = 0;
    let mut change = || -> Result<(), Failure> {
        for ((change, text), step) in changes.iter().zip(&texts).zip(&steps) {
            change.file.check(CHANGED)?;
            match text {
                Some(text) => files::replace(&step.path, text.as_bytes())?,
                None => delete(&step.path)?,
            }
            done += 1;
        }
        for step in &steps {
            if known_fingerprint(&step.path)? != step.after {
                return Err("寫入期間檔案已變更，請檢查復原副本".into());
            }
        }
        flush(&steps);
        // An older change that could not be put back yet must not undo this one later.
        forget(user_data, recovery, &steps)
    };
    let changed = change();
    // Nothing more to put back at the next start, also when not everything could be: the message says where the copies
    // are, and what is done after it must not be undone then.
    drop(held);
    let finished = || over(&list);
    let Err(failure) = changed else {
        return match finished() {
            Ok(()) => Ok(()),
            // The next start would undo the whole change, so it is undone now.
            Err(failure) => Err(undone(failure, &steps, recovery)),
        };
    };
    let broken = undone(failure, &steps[..done], recovery);
    let _ = finished();
    Err(broken)
}

// The list goes; where that is not possible, it names nothing any more.
fn over(list: &Path) -> Result<(), Failure> {
    records::delete_held(list).or_else(|_| Ok(std::fs::write(exact(list), unfinished(&[]))?))
}

// A renamed or deleted file is only gone for good when its folder is written to the disk too. Only a power cut within
// seconds would tell, so a folder that cannot be opened for this does not matter.
fn to_disk(dir: &Path) -> std::io::Result<()> {
    const WRITE: u32 = 0x4000_0000;
    const FOLDERS_TOO: u32 = 0x0200_0000;
    std::fs::OpenOptions::new().access_mode(WRITE).custom_flags(FOLDERS_TOO).open(exact(dir))?.sync_all()
}

// Before the list goes, which may be on another disk. Windows writes such changes of one disk in their order, so the last
// one on each is enough.
fn flush(steps: &[Step]) {
    let last: HashMap<&Path, &Path> =
        steps.iter().filter_map(|step| Some((step.root.ancestors().last()?, step.path.parent()?))).collect();
    for dir in last.into_values() {
        let _ = to_disk(dir);
    }
}

// The lists of changes that were cut off, each with its folder.
fn lists(user_data: &Path) -> Vec<(PathBuf, PathBuf)> {
    let place = user_data.join(BACKUPS);
    let mut names: Vec<String> = folder::list(&place).into_iter().flatten().flatten().map(|entry| entry.name).collect();
    names.sort();
    let list = |name: &String| (place.join(name), place.join(name).join(UNFINISHED));
    names.iter().map(list).filter(|(_, list)| exists(list).unwrap_or(false)).collect()
}

fn read_list(user_data: &Path, list: &Path) -> Result<Vec<Step>, Failure> {
    check(user_data, list)?;
    let value = files::json(&records::bytes(list)?)?;
    let steps: Vec<Step> = serde_json::from_value(value["files"].clone()).map_err(|error| error.to_string())?;
    let right = |step: &Step| step.root.is_absolute() && within(&step.root, &step.path);
    let number = |step: &Step| !step.backup.is_empty() && step.backup.bytes().all(|byte| byte.is_ascii_digit());
    if value["version"] != 1 || !steps.iter().all(|step| right(step) && number(step)) {
        return Err("unknown list".into());
    }
    Ok(steps)
}

// Takes the files that are changed now off the older lists: the user has seen them as they are and changes them again.
fn forget(user_data: &Path, recovery: &Path, changed: &[Step]) -> Result<(), Failure> {
    let changed: HashSet<String> = changed.iter().map(|step| key(&step.path)).collect();
    for (_, list) in lists(user_data).into_iter().filter(|(place, _)| place != recovery) {
        // One that cannot be read undoes nothing either.
        let Ok(mut steps) = read_list(user_data, &list) else { continue };
        let all = steps.len();
        steps.retain(|step| !changed.contains(&key(&step.path)));
        if steps.is_empty() {
            over(&list)?;
        } else if steps.len() < all {
            files::replace(&list, unfinished(&steps).as_bytes())?;
        }
    }
    Ok(())
}

fn unfinished(steps: &[Step]) -> String {
    json::pretty(&json!({ "version": 1, "files": steps }))
}

fn undone(failure: Failure, steps: &[Step], recovery: &Path) -> Broken {
    let Undone { failed, changed, .. } = undo(steps, recovery, true);
    let left = |step: &Step| at(&step.path, "復原期間檔案已變更，保留外部修改");
    let failed: Vec<String> = failed.into_iter().map(|(_, why)| why).chain(changed.iter().map(left)).collect();
    let state = if failed.is_empty() {
        part("已復原本次寫入")
    } else {
        format!("{}{}", part("部分復原未完成，保留停止掃描設定："), failed.join("；"))
    };
    let place = shown(recovery);
    let failure = words("{0}；{1}；復原位置：{2}", &[&failure.message, &state, &place]);
    Broken { failure, incomplete: !failed.is_empty() }
}

#[derive(Default)]
struct Undone {
    back: usize,
    /// Changed by something else meanwhile, so left as they are.
    changed: Vec<Step>,
    /// Could not be put back now, and why.
    failed: Vec<(Step, String)>,
}

enum Now {
    Before,
    After,
    Other,
}

fn now(step: &Step) -> Result<Now, Failure> {
    // Nothing can be said about a drive that is not there. A folder that is gone from its drive was moved or deleted.
    if let Err(error) = std::fs::metadata(exact(&step.root)) {
        let drive = step.root.ancestors().last().is_some_and(|drive| exact(drive).is_dir());
        return if folder::gone(&error) && drive { Ok(Now::Other) } else { Err(error.into()) };
    }
    check(&step.root, &step.path)?;
    let hash = known_fingerprint(&step.path)?;
    Ok(if hash.as_ref() == Some(&step.before) {
        Now::Before
    } else if hash == step.after && step.path.parent().is_some_and(|dir| exact(dir).is_dir()) {
        Now::After
    } else {
        Now::Other
    })
}

// Puts files back, the last one first. Only a file that is exactly what was written here is touched. What keeps a scan away
// stays while a file is missing that the scan would make anew: one that could not be put back, and with `strict` also one
// that something else changed just now.
fn undo(steps: &[Step], recovery: &Path, strict: bool) -> Undone {
    let mut undone = Undone::default();
    for step in steps.iter().rev() {
        if step.stop_scan && !(undone.failed.is_empty() && (undone.changed.is_empty() || !strict)) {
            undone.failed.push((step.clone(), sentence("{0}：等其他檔案復原後才復原", &shown(&step.path)).message));
            continue;
        }
        let back = || -> Result<Now, Failure> {
            let now = now(step)?;
            if let Now::After = now {
                let copy = records::bytes(&recovery.join(&step.backup))?;
                if digest(&copy) != step.before {
                    return Err("復原副本已變更".into());
                }
                files::replace(&step.path, &copy)?;
            }
            Ok(now)
        };
        match back() {
            Ok(Now::Before) => {}
            Ok(Now::After) => undone.back += 1,
            Ok(Now::Other) => undone.changed.push(step.clone()),
            Err(failure) => undone.failed.push((step.clone(), at(&step.path, &failure.message))),
        }
    }
    undone
}

/// At the start: changes that were cut off are undone. What to tell the user, one text for each.
pub fn recover(user_data: &Path) -> Vec<String> {
    let mut told = Vec::new();
    for (recovery, list) in lists(user_data) {
        told.extend(recover_one(user_data, &recovery, &list).unwrap_or_else(|failure| {
            let text = "上次的批次修改中途停止，但復原清單讀不出來：{0}；復原位置：{1}";
            Some(words(text, &[&failure.message, &shown(&recovery)]).message)
        }));
    }
    told
}

fn recover_one(user_data: &Path, recovery: &Path, list: &Path) -> Result<Option<String>, Failure> {
    let steps = read_list(user_data, list)?;
    let Undone { back, changed, failed } = undo(&steps, recovery, false);
    if failed.is_empty() {
        flush(&steps);
        over(list)?;
    } else {
        // In the order they were changed, for the next start.
        let order: HashMap<&Path, usize> =
            steps.iter().enumerate().map(|(at, step)| (step.path.as_path(), at)).collect();
        let mut left: Vec<Step> = failed.iter().map(|(step, _)| step.clone()).collect();
        left.sort_by_key(|step| order[step.path.as_path()]);
        files::replace(list, unfinished(&left).as_bytes())?;
    }
    if back == 0 && changed.is_empty() && failed.is_empty() {
        return Ok(None);
    }
    let mut told = words(
        "上次的批次修改中途停止，已把 {0} 個檔案復原成修改前的樣子；復原位置：{1}",
        &[&back.to_string(), &shown(recovery)],
    )
    .message;
    if !changed.is_empty() {
        let names: Vec<String> = changed.iter().map(|step| shown(&step.path)).collect();
        told += "\n";
        told += &sentence("這些檔案後來又被改過，所以沒有復原：{0}", &names.join("、")).message;
    }
    if !failed.is_empty() {
        let whys: Vec<String> = failed.into_iter().map(|(_, why)| why).collect();
        told += "\n";
        told += &sentence("這些檔案目前無法復原，下次啟動會再試：{0}", &whys.join("；")).message;
    }
    Ok(Some(told))
}
