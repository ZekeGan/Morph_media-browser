// A project's records as one folder to take elsewhere (records/export.rs says what is in it), and bringing such a folder in.
// An import writes only records and pictures, into folders that exist, and undoes what it wrote when any of it fails. A
// folder that has a record keeps it.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::maintenance::{part, shown, tree};
use super::record_files::{
    self as records, backup, digest, exists, fingerprint, folder_file, known_fingerprint, read_folder, used_dir,
};
use super::{is_protected, protector, token, Job};
use crate::files;
use crate::folder::{check, exact, key, relative, safe_path, within};
use crate::format::is_newer;
use crate::hidden;
use crate::host::{sentence, words, Failure};
use crate::json;
use crate::records::export::{self as rules, is_data_dir, Role, DATA_DIR};
use crate::records::{array, check as shape, upgrade};
use crate::search::beside;
use crate::settings;
use crate::shape::{whole, ANY};

const LIST: &str = "manifest.json";
const LIST_MOST: u64 = 16 * 1024 * 1024;
const PLAN_LASTS: Duration = Duration::from_secs(3600);

#[derive(Clone, Copy, PartialEq)]
enum State {
    Add,
    Same,
    Conflict,
}

/// One file of the export and where it would go.
struct Entry {
    below: String,
    role: Role,
    hash: String,
    target: PathBuf,
    /// The data folder it goes to.
    data: PathBuf,
    state: State,
    /// The fingerprint of the file that is there.
    existing: Option<String>,
}

pub struct Plan {
    from: PathBuf,
    root: PathBuf,
    version: i64,
    project: String,
    name: String,
    made: Instant,
    blocker: Option<String>,
    entries: Vec<Entry>,
}

fn system(path: &str) -> String {
    path.replace('/', "\\")
}

fn in_export(export: &Path, below: &str) -> PathBuf {
    export.join("files").join(system(below))
}

// A name for the folder: what is not a letter, a digit, _, . or - becomes one _.
fn plain_name(name: &str) -> String {
    let mut plain = String::new();
    let mut other = false;
    for c in name.chars() {
        let keep = c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-');
        if keep {
            plain.push(c);
        } else if !other {
            plain.push('_');
        }
        other = !keep;
    }
    plain.truncate(40);
    if plain.is_empty() {
        "project".into()
    } else {
        plain
    }
}

fn copy(from: &Path, to: &Path, over: bool) -> Result<(), Failure> {
    if !over && exists(to)? {
        return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists).into());
    }
    std::fs::copy(exact(from), exact(to))?;
    Ok(())
}

fn make_parent(file: &Path) -> Result<(), Failure> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(exact(dir))?;
    }
    Ok(())
}

fn delete(file: &Path) -> Result<(), Failure> {
    match std::fs::remove_file(exact(file)) {
        Err(error) if !crate::folder::gone(&error) => Err(error.into()),
        _ => Ok(()),
    }
}

impl Job<'_> {
    /// Makes a folder in `to` with the project's records and pictures. Nothing in the project changes.
    pub fn export(&self, id: &str, to: &Path, app_version: &str) -> Result<Value, Failure> {
        let known = self.work.refs.iter().find(|item| item.id == id).ok_or("找不到要匯出的專案")?;
        let root = crate::folder::real(&known.root)?;
        if within(&root, to) {
            return Err("匯出位置不能在專案資料夾內，請選擇其他位置".into());
        }
        let tree = tree(&root)?;
        let definition = format!("{DATA_DIR}/projects/{id}.json");
        let mut chosen = Vec::new();
        for file in &tree.files {
            let below = relative(&root, &file.path);
            let normal = rules::normal(&below);
            match rules::role(&below) {
                Some(Role::Project) if normal != definition => {}
                Some(_) => chosen.push((file, below, normal)),
                None => {}
            }
        }
        let own = chosen.iter().find(|(_, _, normal)| *normal == definition);
        let (own, ..) = own.ok_or("專案定義檔不存在或無法驗證，未匯出")?;
        let project = records::read(&own.path)?;
        let name = project["name"].as_str().unwrap_or(id);
        let stamp: String = settings::now().replace(['-', ':'], "").chars().take(13).collect();
        // Names in other scripts all become "_": projects exported in the same minute get a number.
        let place = shown(&to.join(format!("M-orph-export-{}-{stamp}", plain_name(name))));
        let mut n = 1;
        let out = loop {
            let out = PathBuf::from(if n == 1 { place.clone() } else { format!("{place}-{n}") });
            match std::fs::create_dir(exact(&out)) {
                Ok(()) => break out,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
                Err(error) => return Err(error.into()),
            }
        };
        let write = || -> Result<usize, Failure> {
            let mut list = Vec::new();
            for (file, below, normal) in &chosen {
                let bytes = records::bytes(&file.path)?;
                if digest(&bytes) != file.hash {
                    return Err(sentence("匯出期間檔案已改變，請重試：{0}", below));
                }
                let target = in_export(&out, normal);
                make_parent(&target)?;
                files::write_new(&target, &bytes)?;
                list.push(json!({ "path": normal, "sha256": file.hash, "size": bytes.len() }));
            }
            let manifest = json!({
                "kind": rules::KIND,
                "schemaVersion": rules::VERSION,
                "exportedAt": settings::now(),
                "appVersion": app_version,
                "projectId": id,
                "projectName": name,
                "files": list,
            });
            files::write_new(&out.join(LIST), json::pretty(&manifest).as_bytes())?;
            Ok(chosen.len())
        };
        match write() {
            Ok(files) => Ok(json!({ "dir": out, "files": files, "skipped": tree.skipped.len() })),
            Err(failure) => {
                let _ = std::fs::remove_dir_all(exact(&out));
                Err(failure)
            }
        }
    }

    /// What bringing an export into a folder would do.
    pub fn preview_import(&mut self, from: &Path, root: &Path) -> Result<Value, Failure> {
        if within(from, root) || within(root, from) {
            return Err("匯出資料夾與目標資料夾不能互相包含".into());
        }
        let list = from.join(LIST);
        safe_path(from, Path::new(LIST))?;
        if std::fs::metadata(exact(&list))?.len() > LIST_MOST {
            return Err("匯出清單過大".into());
        }
        let manifest = records::read(&list)?;
        rules::manifest(&manifest)?;
        let id = manifest["projectId"].as_str().unwrap_or("");
        let mut blocker = protector(root)?
            .map(|game| sentence("目標位置在受保護的遊戲或 App 裡面，請選擇外層資料夾：{0}", &shown(&game)).message);
        let linked = self.work.refs.iter().find(|item| item.id == id);
        if let Some(linked) = linked.filter(|linked| key(&linked.root) != key(root)) {
            if exists(&linked.root)? {
                let text = "同一專案仍連結在另一個位置：{0}。若要搬移，請先取消那個連結";
                blocker = Some(sentence(text, &shown(&linked.root)).message);
            }
        }
        let mut entries: Vec<Entry> = Vec::new();
        let mut folders: HashMap<PathBuf, bool> = HashMap::new();
        let (mut missing, mut protected) = (0, 0);
        let mut usable = |dir: &Path| -> Result<bool, Failure> {
            if let Some(known) = folders.get(dir) {
                return Ok(*known);
            }
            let there = check(root, dir).is_ok() && std::fs::metadata(exact(dir)).is_ok_and(|meta| meta.is_dir());
            let closed = there && dir != root && is_protected(dir)?;
            missing += usize::from(!there);
            protected += usize::from(closed);
            folders.insert(dir.into(), there && !closed);
            Ok(there && !closed)
        };
        for file in array(&manifest["files"]) {
            let below = file["path"].as_str().unwrap_or("");
            let source = in_export(from, below);
            check(from, &source)?;
            let meta = std::fs::metadata(exact(&source)).ok().filter(|meta| meta.is_file());
            if meta.map(|meta| meta.len() as f64) != file["size"].as_f64() {
                return Err(sentence("匯出資料不完整：{0}", below));
            }
            if file["sha256"] != fingerprint(&source)? {
                return Err(sentence("匯出資料已損壞：{0}", below));
            }
            let parts: Vec<&str> = below.split('/').collect();
            let Some(data_at) = parts.iter().position(|part| is_data_dir(part)) else { continue };
            let dir = parts[..data_at].iter().fold(root.to_path_buf(), |dir, part| dir.join(part));
            if !usable(&dir)? {
                continue;
            }
            let Some(role) = rules::role(below) else { continue };
            if role == Role::Project && data_at != 0 {
                continue;
            }
            let data = used_dir(&dir)?;
            let target = parts[data_at + 1..].iter().fold(data.clone(), |place, part| place.join(part));
            check(root, &target)?;
            let existing = if exists(&target)? { Some(fingerprint(&target)?) } else { None };
            let hash = file["sha256"].as_str().unwrap_or("").to_string();
            let state = match &existing {
                None => State::Add,
                Some(known) if *known == hash => State::Same,
                Some(_) => State::Conflict,
            };
            entries.push(Entry { below: below.into(), role, hash, target, data, state, existing });
        }
        let count = |state: State| entries.iter().filter(|entry| entry.state == state).count();
        let (added, same, conflicts) = (count(State::Add), count(State::Same), count(State::Conflict));
        let mut warnings = Vec::new();
        if !entries.iter().any(|entry| entry.role == Role::Project) {
            warnings.push("這個位置沒有可放入專案定義的資料夾，無法匯入");
        }
        if conflicts > 0 {
            warnings.push(
                "部分檔案在目標位置已有不同內容；預設保留現有內容。勾選取代會先備份，但已有資訊的資料夾一律保留現有資訊",
            );
        }
        if missing > 0 {
            warnings.push("匯出資料中的部分資料夾在目標位置不存在，已略過");
        }
        if protected > 0 {
            warnings.push("有些資料夾在遊戲裡面，為了保護已略過");
        }
        let token = token();
        let mut preview = json!({
            "token": token,
            "bundle": from,
            "projectName": manifest["projectName"],
            "root": root,
            "folders": entries.iter().filter(|entry| entry.role == Role::Folder).count(),
            "files": entries.len(),
            "added": added,
            "same": same,
            "conflicts": conflicts,
            "missingFolders": missing,
            "protectedSkipped": protected,
            "fromVersion": manifest["schemaVersion"],
            "warnings": warnings,
        });
        if let Some(blocker) = &blocker {
            preview["blocker"] = json!(blocker);
        }
        let plan = Plan {
            from: from.into(),
            root: root.into(),
            version: manifest["schemaVersion"].as_i64().unwrap_or(0),
            project: id.into(),
            name: manifest["projectName"].as_str().unwrap_or("").into(),
            made: Instant::now(),
            blocker,
            entries,
        };
        self.work.imports.retain(|_, plan| plan.made.elapsed() < PLAN_LASTS);
        self.work.imports.insert(token, plan);
        Ok(preview)
    }

    /// `overwrite`: files that differ are replaced, after a copy of them was made. A folder's record never is.
    pub fn import(&mut self, token: &str, overwrite: bool) -> Result<Value, Failure> {
        let plan = self.work.imports.remove(token).filter(|plan| plan.made.elapsed() < PLAN_LASTS);
        let plan = plan.ok_or("匯入預覽已過期，請重新選擇")?;
        if let Some(blocker) = &plan.blocker {
            return Err(blocker.clone().into());
        }
        if !plan.entries.iter().any(|entry| entry.role == Role::Project) {
            return Err("沒有可匯入的專案定義".into());
        }
        // The export is read once and written from memory, so what is written is what was looked at.
        let mut all_bytes: Vec<Vec<u8>> = Vec::new();
        for entry in &plan.entries {
            all_bytes.push(read_again(&plan, entry)?);
        }
        let wanted = |entry: &Entry| match entry.state {
            State::Add => true,
            State::Same => false,
            State::Conflict => overwrite && entry.role != Role::Folder,
        };
        // Every record is read, brought up to date and checked before the first one is written.
        let mut todo: Vec<(&Entry, Content)> = Vec::new();
        for (entry, bytes) in plan.entries.iter().zip(all_bytes).filter(|(entry, _)| wanted(entry)) {
            let project = entry.role == Role::Project;
            let content = if entry.role == Role::Asset {
                Content::Bytes(bytes)
            } else {
                let value = upgrade::stored(rules::upgrade(plan.version, files::json(&bytes)?, project))?;
                if project { shape::project(&value) } else { shape::folder(&value) }?;
                Content::Record(value)
            };
            todo.push((entry, content));
        }
        todo.sort_by_key(|(entry, _)| match entry.role {
            Role::Asset => 0,
            Role::Folder => 1,
            Role::Project => 2,
        });
        let had_ref = self.work.refs.iter().any(|item| item.id == plan.project);
        let mut written = Written {
            root: &plan.root,
            place: self.user_data.join("import-backups").join(super::token()).join("files"),
            copies: HashSet::new(),
            done: Vec::new(),
        };
        let count = todo.len();
        let all = || -> Result<(), Failure> {
            for (entry, content) in todo {
                written.put(entry, content, self.hide)?;
            }
            self.link(&plan.root)
        };
        let result = all();
        let place = written.place.parent().unwrap_or(&written.place).to_path_buf();
        let kept = !written.copies.is_empty();
        if let Err(failure) = result {
            let mut whole = written.undo();
            if !had_ref && self.work.refs.iter().any(|item| item.id == plan.project) {
                whole &= self.unlink(&plan.project).is_ok();
            }
            let state = part(if whole { "；已還原變更" } else { "；部分變更無法自動還原" });
            let copies = if kept { sentence("（備份：{0}）", &shown(&place)).message } else { String::new() };
            return Err(words("匯入失敗：{0}{1}{2}", &[&failure.message, &state, &copies]));
        }
        let mut result = json!({ "written": count, "kept": plan.entries.len() - count, "projectName": plan.name });
        if kept {
            result["backup"] = json!(place);
        }
        Ok(result)
    }
}

enum Content {
    Bytes(Vec<u8>),
    Record(Value),
}

// A file of the export, when neither it nor its place has changed since the preview.
fn read_again(plan: &Plan, entry: &Entry) -> Result<Vec<u8>, Failure> {
    let source = in_export(&plan.from, &entry.below);
    check(&plan.from, &source)?;
    let bytes = records::bytes(&source)?;
    if digest(&bytes) != entry.hash {
        return Err(sentence("匯出資料已改變：{0}", &entry.below));
    }
    check(&plan.root, &entry.target)?;
    let dir = entry.data.parent().unwrap_or(&entry.data);
    if key(&used_dir(dir)?) != key(&entry.data) || known_fingerprint(&entry.target)? != entry.existing {
        return Err(sentence("目標檔案在預覽後已改變，請重新預覽：{0}", &entry.below));
    }
    // A record of a newer version, or its backup, is never replaced.
    if entry.role != Role::Asset {
        for file in [entry.target.clone(), backup(&entry.target)] {
            if let Err(failure) = records::read(&file) {
                if is_newer(&failure) {
                    return Err(failure);
                }
            }
        }
    }
    Ok(bytes)
}

fn revision_of(file: &Path) -> Option<f64> {
    let record = records::read(file).ok()?;
    Some(&record["revision"]).filter(|revision| whole(revision, -ANY, ANY)).and_then(Value::as_f64)
}

/// What an import has written so far, and the copies of what was there before.
struct Written<'a> {
    root: &'a Path,
    place: PathBuf,
    copies: HashSet<String>,
    /// The file, and whether there was one.
    done: Vec<(PathBuf, bool)>,
}

impl Written<'_> {
    fn copy_of(&self, file: &Path) -> PathBuf {
        self.place.join(system(&relative(self.root, file)))
    }

    fn keep(&mut self, file: &Path) -> Result<(), Failure> {
        let target = self.copy_of(file);
        make_parent(&target)?;
        copy(file, &target, false)?;
        self.copies.insert(key(file));
        Ok(())
    }

    fn put(&mut self, entry: &Entry, content: Content, hide: bool) -> Result<(), Failure> {
        let target = &entry.target;
        let had_data = exists(&entry.data)?;
        // What this could replace is copied first: the file, and its last good copy.
        let existed = entry.state == State::Conflict;
        if existed {
            self.keep(target)?;
        }
        if exists(&backup(target))? {
            self.keep(&backup(target))?;
        }
        if let Some(dir) = target.parent() {
            check(self.root, dir)?;
        }
        make_parent(target)?;
        check(self.root, target)?;
        if !had_data && hide {
            let _ = hidden::hide_one(&entry.data);
        }
        match content {
            Content::Bytes(bytes) => {
                let new = beside(target, &format!(".{}.tmp", token()));
                files::write_new(&new, &bytes)?;
                std::fs::rename(exact(&new), exact(target)).inspect_err(|_| drop(delete(&new)))?;
            }
            Content::Record(mut value) => {
                let old = if existed { revision_of(target) } else { None };
                if let Some(old) = old {
                    let new = value["revision"].as_f64().unwrap_or(0.0).max(old) + 1.0;
                    value["revision"] = json!(new as i64);
                }
                if entry.role == Role::Project {
                    if !exists(&folder_file(self.root)?)? {
                        return Err("目標根資料夾沒有記錄，無法連結專案".into());
                    }
                    value["rootFolderId"] = read_folder(self.root)?["folderId"].clone();
                    shape::project(&value)?;
                }
                files::save(target, &value, old)?;
            }
        }
        self.done.push((target.clone(), existed));
        Ok(())
    }

    /// Whether everything is as it was.
    fn undo(&self) -> bool {
        let back = |file: &Path| copy(&self.copy_of(file), file, true);
        let one = |(file, existed): &(PathBuf, bool)| -> Result<(), Failure> {
            if *existed {
                back(file)?
            } else {
                delete(file)?
            }
            let kept = backup(file);
            if self.copies.contains(&key(&kept)) {
                back(&kept)?;
            } else if !existed {
                delete(&kept)?;
            }
            Ok(())
        };
        // Every step is tried, also after one failed.
        let mut whole = true;
        for item in self.done.iter().rev() {
            whole &= one(item).is_ok();
        }
        whole
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_of_exports() {
        assert_eq!(plain_name("My Games (2)"), "My_Games_2_");
        assert_eq!(plain_name("漫畫"), "_");
        assert_eq!(plain_name(""), "project");
        assert_eq!(plain_name(&"a".repeat(50)).len(), 40);
    }
}
