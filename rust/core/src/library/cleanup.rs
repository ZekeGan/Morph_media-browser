// Deleting records: of one folder, of everything below a folder, of all linked projects, or only one project's own values
// of a folder. First a preview that lists every file; then exactly those files go, and only while they are unchanged. What
// the app did not write stays.
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::maintenance::{about, assets, at, shown, Managed};
use super::record_files::{
    self as records, backup, data_dir, definition, exists, fingerprint, legacy_data_dir, next_revision, project_file,
    read_folder, read_project, remove_emptied, save_folder, used_dir, FOLDER_FILE,
};
use super::{boundary, is_protected, take, token, Job};
use crate::files;
use crate::folder::{self, check, exact, key, relative, within, Kind};
use crate::host::Failure;
use crate::records::array;
use crate::records::export::is_data_dir;

const ONLY_WHOLE: &str = "這個資料夾在受保護的遊戲裡面，只能整筆刪除資訊，不能只清只在這個專案的資訊";
const MOST_FOLDERS: usize = 20_000;

struct Entry {
    dir: PathBuf,
    files: Vec<Managed>,
}

pub struct Plan {
    scope: String,
    skipped: Vec<String>,
    entries: Vec<Entry>,
    /// The project whose own values go.
    project: Option<String>,
}

/// Looks for folders with a record. Links are not followed.
#[derive(Default)]
struct Search {
    /// Only what is below one folder: other projects in there stay (R-464).
    tree: bool,
    others: HashSet<String>,
    visited: usize,
    seen: HashSet<PathBuf>,
    found: Vec<PathBuf>,
    skipped: Vec<String>,
}

impl Search {
    fn look(&mut self, dir: &Path, root: &Path) {
        if let Err(failure) = self.look_in(dir, root) {
            self.skipped.push(at(dir, &failure.message));
        }
    }

    fn look_in(&mut self, dir: &Path, root: &Path) -> Result<(), Failure> {
        check(root, dir)?;
        if self.others.contains(&key(dir)) || (self.tree && dir != root && has_projects(dir)) {
            self.skipped.push(about("{0}: 另一個專案的根目錄，保留", dir));
            return Ok(());
        }
        self.visited += 1;
        if self.visited > MOST_FOLDERS {
            if self.visited == MOST_FOLDERS + 1 {
                self.skipped.push(about("{0}: 資料夾太多，之後的沒有列入", dir));
            }
            return Ok(());
        }
        let has_data = exists(&data_dir(dir))? || exists(&legacy_data_dir(dir))?;
        if has_data && self.seen.insert(dir.into()) {
            self.found.push(dir.into());
        }
        for entry in folder::list(dir)? {
            let entry = entry?;
            if entry.kind == Kind::Folder && !is_data_dir(&entry.name) {
                self.look(&dir.join(&entry.name), root);
            }
        }
        Ok(())
    }
}

// The root of a project that is not linked keeps its definition too.
fn has_projects(dir: &Path) -> bool {
    [data_dir(dir), legacy_data_dir(dir)].iter().any(|data| {
        let names = folder::list(&data.join("projects")).into_iter().flatten().flatten();
        names.into_iter().any(|entry| entry.name.to_lowercase().ends_with(".json"))
    })
}

fn list_entry(dir: &Path, scope: &str, skipped: &mut Vec<String>) -> Result<Option<Entry>, Failure> {
    let record = read_folder(dir)?;
    // A decision that this is a game or a tool is kept, so its protection does not go with the tree.
    if scope == "tree" && boundary(&record).is_some() {
        skipped.push(about("{0}: 有遊戲／工具的判定，保留", dir));
        return Ok(None);
    }
    let private = scope == "private";
    let data = used_dir(dir)?;
    let file = data.join(FOLDER_FILE);
    let mut paths = vec![file.clone()];
    let mut found = vec![record];
    if exists(&backup(&file))? {
        check(dir, &backup(&file))?;
        found.push(records::folder_at(&backup(&file))?);
        paths.push(backup(&file));
    }
    if !private {
        for asset in found.iter().flat_map(assets) {
            let asset = data.join(asset.replace('/', "\\"));
            if exists(&asset)? {
                paths.push(asset);
            }
        }
        let projects = data.join("projects");
        if exists(&projects)? {
            check(dir, &projects)?;
            for entry in folder::list(&projects)? {
                let name = entry?.name;
                let Some(wanted) = definition(&name).filter(|wanted| !wanted.removed) else { continue };
                let file = projects.join(&name);
                check(dir, &file)?;
                let project = records::project_at(&file)?;
                if project["rootFolderId"] == found[0]["folderId"] && project["projectId"] == wanted.id {
                    paths.push(file);
                }
            }
        }
    }
    let mut files: Vec<Managed> = Vec::new();
    for path in paths {
        if !files.iter().any(|known| known.path == path) {
            check(dir, &path)?;
            files.push(Managed::new(dir, &path)?);
        }
    }
    Ok(Some(Entry { dir: dir.into(), files }))
}

fn list_unknown(dir: &Path, known: &HashSet<String>, skipped: &mut Vec<String>) -> Result<(), Failure> {
    for entry in folder::list(dir)? {
        let entry = entry?;
        let path = dir.join(&entry.name);
        if entry.kind == Kind::Folder {
            list_unknown(&path, known, skipped)?;
        } else if !known.contains(&key(&path)) {
            skipped.push(about("{0}: 未驗證歸屬，保留", &path));
        }
    }
    Ok(())
}

impl Job<'_> {
    /// `scope`: "folder", "private" (only one project's own values), "tree" (the folder and all below it) or, without a
    /// row, "all".
    pub fn preview_cleanup(&mut self, id: Option<&str>, scope: &str) -> Result<Value, Failure> {
        let state = self.state();
        let row = id.map(|id| state.row(id)).transpose()?;
        let is_root = |dir: &Path| self.work.refs.iter().any(|item| key(&item.root) == key(dir));
        if let ("private", Some(row)) = (scope, row) {
            // Nothing is written inside a game: records left there can only be removed whole (R-245).
            if row.readonly || is_protected(&row.path)? {
                return Err(ONLY_WHOLE.into());
            }
        }
        if scope == "tree" {
            let row = row.ok_or("請選擇要清理的資料夾")?;
            if row.readonly {
                return Err("此資料夾為唯讀，不能清理".into());
            }
            if is_root(&row.path) {
                return Err("這是專案的根目錄；要清除整個專案的資訊，請用專案的「完全移除」".into());
            }
        }
        let mut search = Search { tree: scope == "tree", ..Search::default() };
        match row {
            Some(row) if scope == "tree" => {
                search.others = self.work.refs.iter().map(|item| key(&item.root)).collect();
                search.look(&row.path, &row.path);
            }
            Some(row) => search.found.push(row.path.clone()),
            None => {
                let mut roots: Vec<&Path> = Vec::new();
                for item in &self.work.refs {
                    if !roots.contains(&item.root.as_path()) {
                        roots.push(&item.root);
                        search.look(&item.root, &item.root);
                    }
                }
            }
        }
        let Search { found, mut skipped, .. } = search;
        let mut entries: Vec<Entry> = Vec::new();
        for dir in &found {
            let listed = list_entry(dir, scope, &mut skipped).and_then(|entry| {
                let Some(entry) = entry else { return Ok(()) };
                let known = entry.files.iter().map(|file| key(&file.path)).collect();
                entries.push(entry);
                if scope == "private" {
                    Ok(())
                } else {
                    list_unknown(&used_dir(dir)?, &known, &mut skipped)
                }
            });
            if let Err(failure) = listed {
                skipped.push(at(dir, &failure.message));
            }
        }
        let project = row.map(|row| row.project.clone());
        if scope == "private" {
            let own = |dir: &Path| -> Result<bool, Failure> {
                let record = read_folder(dir)?;
                Ok(!array(&record["projectOverrides"][project.as_deref().unwrap_or("")]).is_empty())
            };
            let some = entries.first().map(|entry| own(&entry.dir)).transpose()?;
            if some != Some(true) {
                return Err("沒有只在這個專案的資訊可以清".into());
            }
        }
        let id = token();
        let paths: Vec<String> = entries.iter().flat_map(|entry| &entry.files).map(|file| shown(&file.path)).collect();
        let preview =
            json!({ "token": id, "paths": paths, "skipped": skipped, "count": entries.len(), "scope": scope });
        self.work.cleanup = Some((id, Plan { scope: scope.into(), skipped, entries, project }));
        Ok(preview)
    }

    /// `restart`: the folders get new, empty records at once; without it no record is kept there any more.
    pub fn cleanup(&mut self, token: &str, restart: bool) -> Result<Value, Failure> {
        let plan = take(&mut self.work.cleanup, token).ok_or("清理預覽已過期，請重新預覽")?;
        for file in plan.entries.iter().flat_map(|entry| &entry.files) {
            file.check("預覽後資料已變更，清理未執行，請重新預覽")?;
        }
        let mut removed = 0;
        let mut failed: Vec<String> = Vec::new();
        if plan.scope == "private" {
            let dir = &plan.entries[0].dir;
            // It may have become a game since the preview.
            if is_protected(dir)? {
                return Err(ONLY_WHOLE.into());
            }
            let mut record = read_folder(dir)?;
            if let Some(own) = record["projectOverrides"].as_object_mut() {
                own.shift_remove(plan.project.as_deref().unwrap_or(""));
            }
            let revision = record["revision"].as_f64().unwrap_or(0.0);
            save_folder(dir, record, revision, self.hide, true)?;
            self.scan();
            return Ok(json!({ "removed": 1, "failed": failed, "skipped": plan.skipped }));
        }
        let cleared: HashSet<String> = plan.entries.iter().map(|entry| key(&entry.dir)).collect();
        if plan.scope != "all" && !restart {
            self.stop_recording(&plan, &cleared)?;
        }
        // A project whose root is cleared is unlinked before its definition goes.
        let all = plan.scope == "all";
        self.work.refs.retain(|item| !all && !cleared.contains(&key(&item.root)));
        self.save_refs()?;
        for entry in &plan.entries {
            match delete_entry(entry) {
                Ok(()) => removed += 1,
                Err(failure) => failed.push(at(&entry.dir, &failure.message)),
            }
        }
        if all {
            for file in [self.registry(), backup(&self.registry())] {
                match std::fs::remove_file(exact(&file)) {
                    Err(error) if !folder::gone(&error) => failed.push(at(&file, &error.to_string())),
                    _ => {}
                }
            }
        }
        self.scan();
        Ok(json!({ "removed": removed, "failed": failed, "skipped": plan.skipped }))
    }

    // The projects that stay no longer keep records in the cleared folders.
    fn stop_recording(&self, plan: &Plan, cleared: &HashSet<String>) -> Result<(), Failure> {
        for linked in self.state().projects.iter().filter(|linked| !cleared.contains(&key(&linked.root))) {
            let inside = plan.entries.iter().filter(|entry| within(&linked.root, &entry.dir));
            let below: Vec<String> = inside.map(|entry| relative(&linked.root, &entry.dir)).collect();
            // A project whose root is inside a game by now is not written (R-245); the records still go.
            if below.is_empty() || is_protected(&linked.root)? {
                continue;
            }
            let mut project = read_project(&linked.root, &linked.id)?;
            add_stopped(&mut project, below);
            let revision = next_revision(&mut project);
            files::save(&project_file(&linked.root, &linked.id)?, &project, Some(revision))?;
        }
        Ok(())
    }
}

/// Adds folders where a project keeps no records any more, each once.
pub fn add_stopped(project: &mut Value, below: impl IntoIterator<Item = String>) {
    if let Some(stopped) = project["excludedRelativePaths"].as_array_mut() {
        for path in below {
            if !stopped.iter().any(|known| *known == path) {
                stopped.push(path.into());
            }
        }
    }
}

// The record itself goes last, so a folder never has data without one.
fn delete_entry(entry: &Entry) -> Result<(), Failure> {
    let is_record = |file: &&Managed| file.path.file_name().is_some_and(|name| name == FOLDER_FILE);
    let record = entry.files.iter().find(is_record);
    let others = entry.files.iter().filter(|file| record.is_none_or(|record| record.path != file.path));
    let mut deleted: Vec<PathBuf> = Vec::new();
    for file in others.chain(record) {
        check(&entry.dir, &file.path)?;
        if fingerprint(&file.path)? != file.hash {
            return Err("清理期間檔案已變更，停止此筆清理".into());
        }
        std::fs::remove_file(exact(&file.path))?;
        deleted.push(file.path.clone());
    }
    let data = match record.and_then(|record| record.path.parent()) {
        Some(data) => data.to_path_buf(),
        None => used_dir(&entry.dir)?,
    };
    for dir in [data.join("assets"), data.join("subtitles"), data.join("projects"), data] {
        // Only a folder that is really gone counts as ours when the one around it is removed next.
        if remove_emptied(&dir, &deleted).is_ok() {
            deleted.push(dir);
        }
    }
    Ok(())
}
