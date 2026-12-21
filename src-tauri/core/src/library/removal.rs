// Removing a project. `remove_project` takes out its own values and puts its definition away; its root's record goes as
// well when nothing else uses it. `remove_fully` deletes everything the app wrote below the project's root. Each is first
// shown as a preview, and only done while nothing has changed since.
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::cleanup::add_stopped;
use super::maintenance::{self, about, apply, at, shown, tree, Change, Managed, Tree, BACKUPS};
use super::record_files::{
    self as records, backup, definition, exists, fingerprint, folder_file, known_folder, migrate, next_revision,
    project_file, read_folder, read_project, remove_emptied, save_folder, used_dir, Kept, FOLDER_FILE,
};
use super::{boundary, detect, in_app_bundle, is_protected, take, token, Job, Ref};
use crate::files;
use crate::folder::{self, check, exact, key, relative, within, Kind};
use crate::host::{sentence, words, Failure};
use crate::records::array;
use crate::records::export::is_data_dir;

const KEPT_PROJECTS: &str = "project-removals";

pub struct FullPlan {
    root: PathBuf,
    skipped: Vec<String>,
    tree: Tree,
    refs: Vec<Ref>,
    /// The definitions of the projects around this one and the list of linked projects: they change as well.
    guards: Vec<Managed>,
    /// Backups that did not exist and still must not.
    absent: Vec<PathBuf>,
}

pub struct Plan {
    project: String,
    root: PathBuf,
    skipped: Vec<String>,
    /// The folders with values of this project's own, and the record's revision.
    records: Vec<(PathBuf, f64)>,
    files: Vec<Managed>,
    definitions: Vec<PathBuf>,
    /// All of the root's data folder, when it can go.
    root_files: Option<Vec<Managed>>,
    recovery: PathBuf,
}

/// The .bak files that the guarded files do not have.
pub fn absent_backups(guards: &[Managed]) -> Result<Vec<PathBuf>, Failure> {
    let files = guards.iter().filter(|guard| !shown(&guard.path).ends_with(".bak"));
    let mut absent = Vec::new();
    for file in files.map(|guard| backup(&guard.path)) {
        if !exists(&file)? {
            absent.push(file);
        }
    }
    Ok(absent)
}

fn same_files(now: &[Managed], then: &[Managed]) -> bool {
    now.len() == then.len()
        && now.iter().all(|file| then.iter().any(|old| old.path == file.path && old.hash == file.hash))
}

/// Writes a file that was not there, and reads it back.
fn keep_copy(target: &Path, bytes: &[u8], hash: &str) -> Result<(), Failure> {
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(exact(dir))?;
    }
    files::write_new(target, bytes)?;
    if fingerprint(target)? != hash {
        return Err("復原的副本檢查沒通過，專案資訊保留".into());
    }
    Ok(())
}

impl Job<'_> {
    /// Where the copies of a change of many records go.
    pub fn recovery_for(&self, token: &str, roots: &[PathBuf]) -> Result<PathBuf, Failure> {
        if roots.iter().any(|root| within(root, &self.user_data)) {
            return Err("本機復原區位於修改範圍內，操作未執行".into());
        }
        let parent = self.user_data.join(BACKUPS);
        check(&self.user_data, &parent)?;
        std::fs::create_dir_all(exact(&parent))?;
        Ok(parent.join(token))
    }

    pub fn preview_full_removal(&mut self, id: &str) -> Result<Value, Failure> {
        let linked = self.linked(id)?;
        let root = &linked.root;
        read_project(root, id)?;
        if is_protected(root)? {
            return Err("這個專案在受保護的遊戲裡面，只能從清單移除".into());
        }
        let token = token();
        let tree = tree(root)?;
        let mut guards = Vec::new();
        for item in self.work.refs.iter().filter(|item| within(&item.root, root) && !within(root, &item.root)) {
            let file = project_file(&item.root, &item.id)?;
            check(&item.root, &file)?;
            let project = read_project(&item.root, &item.id)?;
            guards.push(Managed::new(&item.root, &file)?);
            let kept = backup(&file);
            if exists(&kept)? {
                check(&item.root, &kept)?;
                let old = records::project_at(&kept)?;
                if ["projectId", "rootFolderId"].iter().any(|key| old[key] != project[key]) {
                    return Err("祖先專案備份身分不符".into());
                }
                guards.push(Managed::new(&item.root, &kept)?);
            }
        }
        let registry = self.registry();
        guards.push(Managed::new(&self.user_data, &registry)?);
        if exists(&backup(&registry))? {
            guards.push(Managed::new(&self.user_data, &backup(&registry))?);
        }
        let mut skipped = tree.skipped.clone();
        skipped.push("只檢查目前可存取的清理樹與已連結專案；離線、未連結副本無法判斷。".into());
        let state = self.state();
        let overlapping = state
            .projects
            .iter()
            .filter(|other| other.id != id && (within(root, &other.root) || within(&other.root, root)));
        let affected: Vec<Value> = overlapping
            .map(|other| json!({ "projectId": other.id, "name": other.name(), "root": other.root }))
            .collect();
        let preview = json!({
            "token": token,
            "projectId": id,
            "name": linked.name(),
            "root": root,
            "paths": tree.files.iter().map(|file| &file.path).collect::<Vec<_>>(),
            "skipped": skipped,
            "affectedProjects": affected,
            "recoveryPath": self.user_data.join(BACKUPS).join(&token),
        });
        let absent = absent_backups(&guards)?;
        let refs = self.work.refs.clone();
        self.work.full_removal = Some((token, FullPlan { root: root.clone(), skipped, tree, refs, guards, absent }));
        Ok(preview)
    }

    pub fn remove_fully(&mut self, token: &str) -> Result<Value, Failure> {
        let plan = take(&mut self.work.full_removal, token).filter(|plan| plan.refs == self.work.refs);
        let FullPlan { root, mut skipped, tree, guards, absent, .. } = plan.ok_or("完全移除預覽已過期，請重新預覽")?;
        if is_protected(&root)? {
            return Err("受保護的遊戲範圍變了，沒有移除".into());
        }
        if maintenance::tree(&root)? != tree {
            return Err("預覽後資料已變更，移除未執行".into());
        }
        let left: Vec<Ref> = self.work.refs.iter().filter(|item| !within(&root, &item.root)).cloned().collect();
        let list: Value = left.iter().map(|item| item.value.clone()).collect();
        let registry = self.registry();
        let mut changes = Vec::new();
        for guard in &guards {
            guard.check("預覽後專案已變更，移除未執行")?;
            let value = if guard.path == registry || guard.path == backup(&registry) {
                list.clone()
            } else {
                let mut project = records::project_at(&guard.path)?;
                next_revision(&mut project);
                add_stopped(&mut project, [relative(&guard.root, &root)]);
                project
            };
            changes.push(Change { file: guard.clone(), value: Some(value), stop_scan: true });
        }
        // The scans that would reach the folders are stopped before anything there goes, the records themselves last.
        let is_record = |file: &&Managed| file.path.file_name().is_some_and(|name| name == FOLDER_FILE);
        let (records, others): (Vec<_>, Vec<_>) = tree.files.iter().partition(is_record);
        let gone = others.into_iter().chain(records).cloned();
        changes.extend(gone.map(|file| Change { file, value: None, stop_scan: false }));
        let recovery = self.recovery_for(token, std::slice::from_ref(&root))?;
        let last_look = || -> Result<(), Failure> {
            if maintenance::tree(&root)? != tree {
                return Err("備份期間資料已變更，移除未執行".into());
            }
            for file in &absent {
                if exists(file)? {
                    return Err("預覽後備份已變更，移除未執行".into());
                }
            }
            guards.iter().try_for_each(|guard| guard.check("備份期間專案已變更，移除未執行"))
        };
        if let Err(broken) = apply(&changes, &recovery, &self.user_data, std::slice::from_ref(&root), last_look) {
            if broken.incomplete {
                self.work.refs = left;
                self.scan();
            }
            return Err(broken.failure);
        }
        self.work.refs = left;
        let mut failed: Vec<String> = Vec::new();
        let mut deleted: Vec<PathBuf> = tree.files.iter().map(|file| file.path.clone()).collect();
        for dir in &tree.directories {
            match check(&root, dir).map_err(Kept::Failed).and_then(|()| remove_emptied(dir, &deleted)) {
                Ok(()) => deleted.push(dir.clone()),
                Err(Kept::NotEmpty) => skipped.push(about("{0}: 尚有未驗證資料，目錄保留", dir)),
                Err(Kept::Failed(failure)) => failed.push(at(dir, &failure.message)),
            }
        }
        self.scan();
        Ok(json!({ "removed": tree.files.len(), "failed": failed, "skipped": skipped }))
    }

    // Everything in the root's data folder when the project is the only thing that uses it, else nothing: shared values,
    // settings, other projects, unknown files and links keep the folder's identity in place.
    fn removable_root(&self, root: &Path, id: &str) -> Result<Option<Vec<Managed>>, Failure> {
        let overlaps = |item: &Ref| item.id != id && (within(&item.root, root) || within(root, &item.root));
        if self.work.refs.iter().any(overlaps) {
            return Ok(None);
        }
        let record = read_folder(root)?;
        let only = |object: &Value, keys: &[&str]| {
            object.as_object().is_none_or(|object| object.keys().all(|key| keys.contains(&key.as_str())))
        };
        let known =
            ["kind", "schemaVersion", "folderId", "revision", "attributes", "projectOverrides", "assets", "details"];
        if !array(&record["attributes"]).is_empty()
            || !array(&record["assets"]).is_empty()
            || !only(&record["projectOverrides"], &[id])
            || !only(&record["details"], &["schemaVersion"])
            || !only(&record, &known)
        {
            return Ok(None);
        }
        let data = used_dir(root)?;
        let mut files = Vec::new();
        for entry in folder::list(&data)? {
            let entry = entry?;
            let path = data.join(&entry.name);
            match entry.kind {
                Kind::File if entry.name == FOLDER_FILE || entry.name == format!("{FOLDER_FILE}.bak") => {
                    check(root, &path)?;
                    if records::folder_at(&path)?["folderId"] != record["folderId"] {
                        return Ok(None);
                    }
                    files.push(Managed::new(root, &path)?);
                }
                Kind::Folder if entry.name == "projects" => {
                    check(root, &path)?;
                    for child in folder::list(&path)? {
                        let child = child?;
                        let wanted = definition(&child.name)
                            .filter(|wanted| child.kind == Kind::File && (wanted.removed || wanted.id == id));
                        let Some(wanted) = wanted else { return Ok(None) };
                        let file = path.join(&child.name);
                        check(root, &file)?;
                        if records::project_at(&file)?["projectId"] != wanted.id {
                            return Ok(None);
                        }
                        files.push(Managed::new(root, &file)?);
                    }
                }
                _ => return Ok(None),
            }
        }
        Ok(Some(files))
    }

    pub fn preview_removal(&mut self, id: &str) -> Result<Value, Failure> {
        let linked = self.linked(id)?;
        let root = &linked.root;
        let project = read_project(root, id)?;
        if is_protected(root)? {
            return Err("這個專案在受保護的遊戲或 App 裡面，只能從清單移除".into());
        }
        let mut files: Vec<Managed> = Vec::new();
        let mut definitions: Vec<PathBuf> = Vec::new();
        let file = project_file(root, id)?;
        for file in [file.clone(), backup(&file)] {
            if exists(&file)? {
                check(root, &file)?;
                let value = records::project_at(&file)?;
                if value["projectId"] != id || value["rootFolderId"] != project["rootFolderId"] {
                    return Err("專案設定身分不符，無法移除".into());
                }
                files.push(Managed::new(root, &file)?);
                definitions.push(file);
            }
        }
        let mut found: Vec<(PathBuf, f64)> = Vec::new();
        let mut paths = definitions.clone();
        let mut skipped: Vec<String> = Vec::new();
        let mut pending = vec![root.clone()];
        while let Some(dir) = pending.pop() {
            let mut look = || -> Result<(), Failure> {
                check(root, &dir)?;
                if in_app_bundle(&dir) {
                    skipped.push(about("{0}: App 內資料保留", &dir));
                    return Ok(());
                }
                let record = known_folder(&dir)?;
                if let Some(record) = record.as_ref().filter(|record| record["projectOverrides"][id].is_array()) {
                    let file = folder_file(&dir)?;
                    let managed = Managed::new(root, &file)?;
                    found.push((dir.clone(), record["revision"].as_f64().unwrap_or(0.0)));
                    files.push(managed);
                    paths.push(file);
                }
                let saved = record.as_ref().and_then(boundary);
                let open = saved.is_some_and(|saved| saved["state"] == "not-game");
                if !open && (saved.is_some() || detect(&dir, dir != *root)?.is_some()) {
                    skipped.push(about("{0}: 遊戲內部記錄保留", &dir));
                    return Ok(());
                }
                for entry in folder::list(&dir)? {
                    let entry = entry?;
                    if entry.kind == Kind::Folder && !is_data_dir(&entry.name) {
                        pending.push(dir.join(&entry.name));
                    }
                }
                Ok(())
            };
            if let Err(failure) = look() {
                skipped.push(at(&dir, &failure.message));
            }
        }
        let root_files = self.removable_root(root, id)?;
        let token = token();
        for file in root_files.iter().flatten() {
            if !paths.contains(&file.path) {
                paths.push(file.path.clone());
            }
            if !files.iter().any(|known| known.path == file.path) {
                files.push(file.clone());
            }
        }
        if root_files.is_none() {
            skipped.push(about("{0}：專案資訊裡還有共用的資訊、其他專案或認不得的檔案，所以保留", root));
        }
        let recovery = self.user_data.join(KEPT_PROJECTS).join(&token);
        let mut preview = json!({
            "token": token,
            "projectId": id,
            "name": project["name"],
            "paths": paths,
            "skipped": skipped,
            "privateCount": found.len(),
            "rootCleanup": root_files.is_some(),
        });
        if root_files.is_some() {
            preview["recoveryPath"] = json!(recovery);
        }
        let (project, root) = (id.to_string(), root.clone());
        let plan = Plan { project, root, skipped, records: found, files, definitions, root_files, recovery };
        self.work.removal = Some((token, plan));
        Ok(preview)
    }

    pub fn remove_project(&mut self, token: &str) -> Result<Value, Failure> {
        let mut plan = take(&mut self.work.removal, token).ok_or("專案移除預覽已過期，請重新預覽")?;
        self.linked(&plan.project)?;
        if is_protected(&plan.root)? {
            return Err("受保護的遊戲範圍變了，沒有移除".into());
        }
        for file in &plan.files {
            file.check("預覽後資料已變更，移除未執行，請重新預覽")?;
        }
        if let Some(files) = &plan.root_files {
            let now = self.removable_root(&plan.root, &plan.project)?;
            if !now.is_some_and(|now| same_files(&now, files)) {
                return Err("預覽後根資料夾內容或歸屬已變更，移除未執行".into());
            }
        }
        let mut removed = 0;
        let mut failed: Vec<String> = Vec::new();
        for (dir, revision) in &plan.records {
            match self.remove_own_values(dir, *revision, &plan) {
                Ok(()) => removed += 1,
                Err(failure) => failed.push(at(dir, &failure.message)),
            }
        }
        let has_own = |dir: &Path| plan.records.iter().any(|(known, _)| key(known) == key(dir));
        let root_changed = has_own(&plan.root);
        if failed.is_empty() {
            if let (true, Some(files)) = (root_changed, &mut plan.root_files) {
                let record = folder_file(&plan.root)?;
                for file in files.iter_mut().filter(|file| file.path == record || file.path == backup(&record)) {
                    file.hash = fingerprint(&file.path)?;
                }
            }
        }
        // The project stays as it is when values could not be taken out: it can be tried again.
        if !failed.is_empty() {
            self.scan();
            return Ok(json!({ "removed": removed, "failed": failed, "skipped": plan.skipped }));
        }
        let before = self.work.refs.clone();
        self.work.refs.retain(|item| item.id != plan.project);
        if let Err(failure) = self.save_refs() {
            self.work.refs = before;
            return Err(failure);
        }
        for file in &plan.definitions {
            let hash = plan.files.iter().find(|known| known.path == *file).map(|known| known.hash.clone());
            match put_away(&plan.root, file, hash.as_deref().unwrap_or(""), token) {
                Ok(archive) => {
                    let kept = plan.root_files.iter_mut().flatten().find(|known| known.path == *file);
                    if let Some(kept) = kept {
                        kept.path = archive;
                    }
                }
                Err(failure) => failed.push(at(file, &failure.message)),
            }
        }
        if failed.is_empty() {
            match &plan.root_files {
                None if root_changed => drop(migrate(&plan.root, self.hide)),
                None => {}
                Some(files) => match self.remove_root(&plan, files) {
                    Ok(()) => removed += 1,
                    Err(failure) => {
                        if let Err(failure) = put_record_back(&self.user_data, &plan, files) {
                            failed.push(sentence("專案資訊沒有完全復原：{0}", &failure.message).message);
                        }
                        let values: &[&str] = &[&shown(&plan.root), &failure.message, &shown(&plan.recovery)];
                        failed.push(words("{0}: {1}；復原位置：{2}", values).message);
                    }
                },
            }
        }
        self.scan();
        Ok(json!({ "removed": removed, "failed": failed, "skipped": plan.skipped }))
    }

    fn remove_own_values(&self, dir: &Path, revision: f64, plan: &Plan) -> Result<(), Failure> {
        if is_protected(dir)? {
            return Err("這裡變成受保護的遊戲，只在這個專案的資訊保留".into());
        }
        let mut record = read_folder(dir)?;
        if let Some(own) = record["projectOverrides"].as_object_mut() {
            own.shift_remove(&plan.project);
        }
        // The root's data folder keeps its name until the definitions in it are put away: the plan names them.
        save_folder(dir, record, revision, self.hide, key(dir) != key(&plan.root))
    }

    // Copies all of the root's data folder to the app's data, reads the copies back, and only then deletes it.
    fn remove_root(&self, plan: &Plan, files: &[Managed]) -> Result<(), Failure> {
        let (root, recovery) = (&plan.root, &plan.recovery);
        let now = self.removable_root(root, &plan.project)?.filter(|now| same_files(now, files));
        let now = now.ok_or("專案資料夾有變動，專案資訊保留")?;
        check(&self.user_data, recovery)?;
        std::fs::create_dir_all(exact(recovery))?;
        let below = |file: &Managed| relative(root, &file.path);
        for file in &now {
            let target = recovery.join(below(file).replace('/', "\\"));
            check(&self.user_data, &target)?;
            keep_copy(&target, &records::bytes(&file.path)?, &file.hash)?;
        }
        let list: Vec<Value> = now.iter().map(|file| json!({ "path": below(file), "hash": file.hash })).collect();
        let list = json!({ "root": root, "projectId": plan.project, "files": list });
        files::save(&recovery.join("manifest.json"), &list, None)?;
        if !self.removable_root(root, &plan.project)?.is_some_and(|again| same_files(&again, &now)) {
            return Err("備份時專案資料夾有變動，專案資訊保留".into());
        }
        now.iter().try_for_each(|file| file.check("備份時資料有變動，專案資訊保留"))?;
        // The folder keeps its identity until every other file has gone.
        let record = folder_file(root)?;
        let (last, first): (Vec<&Managed>, Vec<&Managed>) = now.iter().partition(|file| file.path == record);
        for file in first.into_iter().chain(last) {
            file.check("清理期間資料已變更，停止此筆清理")?;
            std::fs::remove_file(exact(&file.path))?;
        }
        let mut deleted: Vec<PathBuf> = now.iter().map(|file| file.path.clone()).collect();
        let data = record.parent().unwrap_or(root).to_path_buf();
        for dir in [data.join("projects"), data] {
            remove_emptied(&dir, &deleted).map_err(|kept| match kept {
                Kept::NotEmpty => Failure::from("專案資料夾有變動，專案資訊保留"),
                Kept::Failed(failure) => failure,
            })?;
            deleted.push(dir);
        }
        Ok(())
    }
}

// A definition of a removed project is kept beside where it was, under a name that `link` does not read.
fn put_away(root: &Path, file: &Path, hash: &str, token: &str) -> Result<PathBuf, Failure> {
    let archive = crate::search::beside(file, &format!(".removed-{token}"));
    check(root, file)?;
    check(root, &archive)?;
    if exists(&archive)? || fingerprint(file)? != hash {
        return Err("移除期間設定已變更，保留原檔".into());
    }
    std::fs::rename(exact(file), exact(&archive))?;
    Ok(archive)
}

// Data that stayed must not be left without the folder's identity: the record comes back from its copy, over nothing.
fn put_record_back(user_data: &Path, plan: &Plan, files: &[Managed]) -> Result<(), Failure> {
    let is_record = |file: &&Managed| file.path.file_name().is_some_and(|name| name == FOLDER_FILE);
    let Some(record) = files.iter().find(is_record) else { return Ok(()) };
    let copy = plan.recovery.join(relative(&plan.root, &record.path).replace('/', "\\"));
    if exists(&record.path)? || !exists(&copy)? {
        return Ok(());
    }
    check(user_data, &copy)?;
    let bytes = records::bytes(&copy)?;
    if records::digest(&bytes) != record.hash {
        return Err("復原副本已變更".into());
    }
    records::folder_at(&copy)?;
    check(&plan.root, &record.path)?;
    if let Some(dir) = record.path.parent() {
        std::fs::create_dir_all(exact(dir))?;
    }
    Ok(files::write_new(&record.path, &bytes)?)
}
