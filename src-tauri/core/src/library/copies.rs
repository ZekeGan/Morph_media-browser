// A copied folder has the id of the one it was copied from, and gets one of its own here. Where projects are kept in that
// folder, they name it by its id: the record and the projects change together or not at all (R-833).
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::maintenance::{apply, Change, Managed};
use super::record_files::{
    self as records, backup, definition, exists, migrate, next_revision, read_project, FOLDER_FILE,
};
use super::row::PROTECTED;
use super::{is_protected, token, Job, Ref};
use crate::files;
use crate::folder::{self, check, key};
use crate::format::is_newer;
use crate::host::{sentence, Failure};

impl Job<'_> {
    /// Gives a copied folder an id of its own. The projects that belong to it keep their settings.
    pub fn copy_identity(&mut self, id: &str) -> Result<(), Failure> {
        let (row, mut record) = self.checked_record(id, false)?;
        if row.readonly || is_protected(&row.path)? {
            return Err(PROTECTED.into());
        }
        if !row.duplicate {
            return Err("此項不是重複 ID".into());
        }
        let data = migrate(&row.path, self.hide)?;
        let file = data.join(FOLDER_FILE);
        let (old, new) = (record["folderId"].clone(), token());
        let definitions = self.definitions_of(&row.path, &data, &old)?;
        if definitions.is_empty() {
            record["folderId"] = json!(new);
            let revision = next_revision(&mut record);
            files::save(&file, &record, Some(revision))?;
            // Once more, so the backup has the new id too (R-655).
            let revision = next_revision(&mut record);
            files::save(&file, &record, Some(revision))?;
            self.scan();
            return Ok(());
        }
        let mut changes = renamed(&row.path, &file, records::folder_at, |record| record["folderId"] = json!(new))?;
        for definition in &definitions {
            let rename = |project: &mut Value| rename_root(project, &old, &new);
            changes.extend(renamed(&row.path, definition, records::project_at, rename)?);
        }
        let roots = std::slice::from_ref(&row.path);
        let recovery = self.recovery_for(&token(), roots)?;
        let changed = apply(&changes, &recovery, &self.user_data, roots, || Ok(()));
        if changed.as_ref().map_or_else(|broken| broken.incomplete, |()| true) {
            self.scan();
        }
        changed.map_err(|broken| broken.failure)
    }

    // The files of the definitions in a folder's data that belong to it: of projects linked here, and of those not linked
    // now. One that is linked at another place came along with the copy, and stays as it is.
    fn definitions_of(&self, dir: &Path, data: &Path, folder: &Value) -> Result<Vec<PathBuf>, Failure> {
        let unread =
            |failure: Failure| sentence("建在這裡的專案設定目前讀不出來，請先處理好再另配新 ID：{0}", &failure.message);
        let is_here = |item: &Ref| key(&item.root) == key(dir);
        for item in self.work.refs.iter().filter(|item| is_here(item)) {
            read_project(dir, &item.id).map_err(unread)?;
        }
        let projects = data.join("projects");
        let mut found = Vec::new();
        if !exists(&projects)? {
            return Ok(found);
        }
        check(dir, &projects)?;
        let mut ids = BTreeSet::new();
        for entry in folder::list(&projects)? {
            let name = entry?.name;
            ids.extend(definition(&name).filter(|wanted| !wanted.removed).map(|wanted| wanted.id.to_string()));
        }
        for id in ids {
            if self.work.refs.iter().any(|item| item.id == id && !is_here(item)) {
                continue;
            }
            let file = projects.join(format!("{id}.json"));
            // A damaged definition is put back from its .bak when it is linked again, so then that one is renamed.
            for file in [file.clone(), backup(&file)] {
                check(dir, &file)?;
                match records::project_at(&file) {
                    Ok(project) => {
                        if project["projectId"] == *id && project["rootFolderId"] == *folder {
                            found.push(file);
                        }
                        break;
                    }
                    // It may well be right: nothing is changed without it.
                    Err(failure) if is_newer(&failure) || (failure.system && !failure.gone) => {
                        return Err(unread(failure));
                    }
                    Err(_) => {}
                }
            }
        }
        Ok(found)
    }
}

// A record after `rename`, and its .bak as after any save: the record as it was, but with the new id as well.
fn renamed(
    root: &Path,
    file: &Path,
    read: fn(&Path) -> Result<Value, Failure>,
    rename: impl Fn(&mut Value),
) -> Result<Vec<Change>, Failure> {
    let change = |file: Managed, value: &Value| Change { file, value: Some(value.clone()), stop_scan: false };
    // The fingerprint first, so that a change made after the reading is noticed.
    let managed = Managed::new(root, file)?;
    let mut record = read(file)?;
    rename(&mut record);
    let mut changes = Vec::new();
    let kept = backup(file);
    if exists(&kept)? {
        check(root, &kept)?;
        changes.push(change(Managed::new(root, &kept)?, &record));
    }
    next_revision(&mut record);
    changes.push(change(managed, &record));
    Ok(changes)
}

// What a project keeps for its root folder follows that folder's id.
fn rename_root(project: &mut Value, old: &Value, new: &str) {
    project["rootFolderId"] = json!(new);
    let old = old.as_str().unwrap_or("");
    for place in ["/layoutRules/card/folders", "/layoutRules/panel/folders", "/groupSources"] {
        let Some(folders) = project.pointer_mut(place).and_then(Value::as_object_mut) else { continue };
        if let Some(own) = folders.shift_remove(old) {
            folders.insert(new.into(), own);
        }
    }
}
