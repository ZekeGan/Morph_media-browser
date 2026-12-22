// The linked projects: making, linking and unlinking one, saving its definition, and putting a damaged one back from its
// .bak. A definition lives in its root folder; which ones are linked is a list in the app's own data.
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::maintenance::shown;
use super::record_files::{
    self as records, backup, definition, ensure_folder, exists, migrate, next_revision, project_file, read_folder,
    read_project, used_dir, FOLDER_FILE,
};
use super::state::Row;
use super::{is_protected, protector, token, Job, Library, Ref};
use crate::files;
use crate::folder::{self, check, exact, key, real};
use crate::format::is_newer;
use crate::host::{sentence, Failure};
use crate::json;
use crate::query::{stabilize, Field};
use crate::records::{array, check as rules, truthy, without_group_cells};

const DEFINITION_MOST: u64 = 2 * 1024 * 1024;

// What the card of a new project shows: the cover and the name, as the editor's "cover" template (starterCardCells in
// src/shared/layouts.ts; R-691).
fn first_cells() -> Value {
    let style = json!({ "textColor": "#e4e6e8", "backgroundColor": "transparent" });
    let mut name = style.clone();
    name["weight"] = json!("bold");
    json!([
        {
            "cellId": token(),
            "kind": "image",
            "imageCover": true,
            "imageFit": "cover",
            "grid": { "x": 0, "y": 0, "w": 12, "h": 4 },
            "style": style,
        },
        { "cellId": token(), "kind": "name", "grid": { "x": 0, "y": 4, "w": 12, "h": 1 }, "style": name },
    ])
}

fn field(project: &str, id: &Value, name: &Value, kind: &Value) -> Field {
    let text = |value: &Value| value.as_str().unwrap_or("").to_string();
    Field { key: text(name), kind: text(kind), project_id: project.into(), attribute_id: text(id) }
}

/// The fields a project defines.
pub fn defined_fields<'a>(id: &'a str, project: &'a Value) -> impl Iterator<Item = Field> + 'a {
    array(&project["fieldBindings"])
        .iter()
        .map(move |item| field(id, &item["attributeId"], &item["alias"], &item["type"]))
}

impl Library {
    /// Every field a search can name: those of the projects, and those that only records in `rows` have. `current`: a
    /// definition to use instead of the one known for that project.
    pub fn all_fields<'a>(
        &self,
        rows: impl Iterator<Item = &'a Arc<Row>> + Clone,
        current: Option<&Value>,
    ) -> Vec<Field> {
        let mut fields = Vec::new();
        for linked in &self.state().projects {
            let current = current.filter(|current| current["projectId"] == linked.id.as_str());
            let defined = defined_fields(&linked.id, current.unwrap_or(linked.definition()));
            let mut ids = HashSet::new();
            fields.extend(defined.filter(|field| ids.insert(field.attribute_id.clone())));
            for row in rows.clone().filter(|row| row.project == linked.id) {
                let record = row.record();
                let own = array(&record["projectOverrides"][&linked.id]);
                for item in array(&record["attributes"]).iter().chain(own) {
                    if ids.insert(item["attributeId"].as_str().unwrap_or("").into()) {
                        fields.push(field(&linked.id, &item["attributeId"], &item["key"], &item["type"]));
                    }
                }
            }
        }
        fields
    }
}

/// A saved search from before searches kept their fields' ids gets them now, if its names are clear.
pub fn resolved(search: &mut Value, fields: &[Field]) -> Result<(), Failure> {
    let known = stabilize(search["query"].as_str().unwrap_or(""), &fields.iter().collect::<Vec<_>>())?;
    search["queryAst"] = known;
    Ok(())
}

pub fn unresolved(search: &Value) -> bool {
    !truthy(&search["queryAst"])
}

impl Job<'_> {
    /// Makes a project in a folder and links it. `input`: its name, depth and whether everything is scanned.
    pub fn create(&mut self, root: &Path, input: Value) -> Result<(), Failure> {
        let root = real(root)?;
        if let Some(game) = protector(&root)? {
            return Err(sentence("這裡在受保護的遊戲或 App 裡面，請選擇外層資料夾：{0}", &shown(&game)));
        }
        let id = token();
        let mut project = json!({
            "kind": "media-viewer.project",
            "schemaVersion": 4,
            "projectId": id,
            "rootFolderId": "pending",
            "revision": 1,
            "name": input["name"],
            "depth": input["depth"],
            "fieldBindings": [],
            "cells": first_cells(),
            "list": { "itemsPerRow": 3, "pageSize": 100 },
            "excludedRelativePaths": [],
        });
        rules::project(&project)?;
        project["cardView"] = json!({ "mode": "single", "level": 1 });
        if truthy(&input["scanAll"]) {
            project["scanAll"] = json!(true);
        }
        project["rootFolderId"] = ensure_folder(&root, self.hide)?.0["folderId"].clone();
        let projects = migrate(&root, self.hide)?.join("projects");
        let file = projects.join(format!("{id}.json"));
        check(&root, &file)?;
        std::fs::create_dir_all(exact(&projects))?;
        files::save(&file, &project, None)?;
        self.work.refs.push(Ref::new(&root, &id));
        self.save_refs()?;
        self.scan();
        Ok(())
    }

    /// The projects whose definitions are already in a folder, so that they can be brought back instead of making a new
    /// one. `linked`: linked at this very place.
    pub fn projects_at(&self, root: &Path) -> Result<Vec<Value>, Failure> {
        let root = real(root)?;
        let root_id = read_folder(&root)?["folderId"].clone();
        let dir = used_dir(&root)?.join("projects");
        let names =
            folder::list(&dir)?.map(|entry| entry.map(|entry| entry.name)).collect::<std::io::Result<Vec<_>>>()?;
        let current = |name: &&String| definition(name).is_some_and(|found| !found.backup && !found.removed);
        let offer = |name: &String| -> Option<Value> {
            let file = dir.join(name);
            check(&root, &file).ok()?;
            if std::fs::metadata(exact(&file)).ok()?.len() > DEFINITION_MOST {
                return None;
            }
            // What `link` would refuse is not offered.
            let project = records::project_at(&file).ok()?;
            let id = project["projectId"].as_str()?;
            if *name != format!("{id}.json") || project["rootFolderId"] != root_id {
                return None;
            }
            let here = |item: &Ref| item.id == id && key(&item.root) == key(&root);
            Some(json!({ "projectId": id, "name": project["name"], "linked": self.work.refs.iter().any(here) }))
        };
        Ok(names.iter().filter(current).take(50).filter_map(offer).collect())
    }

    /// Links every project whose definition is in a folder. A damaged record or definition is taken from its .bak, for the
    /// user to put back.
    pub fn link(&mut self, root: &Path) -> Result<(), Failure> {
        let root = real(root)?;
        let data = used_dir(&root)?;
        let record = match read_folder(&root) {
            Ok(record) => record,
            Err(failure) if is_newer(&failure) => return Err(failure),
            Err(failure) => {
                let kept = backup(&data.join(FOLDER_FILE));
                check(&root, &kept)?;
                if !exists(&kept)? {
                    return Err(if failure.gone {
                        "這裡沒有可以重新連結的專案資訊或備份；如果專案已移除或清理，請重新新增專案，之前的設定不會自動還原"
                            .into()
                    } else {
                        sentence("專案資訊讀不出來，也沒有可復原的備份；原檔保留：{0}", &failure.message)
                    });
                }
                records::folder_at(&kept)?
            }
        };
        let dir = data.join("projects");
        check(&root, &dir)?;
        let mut names: Vec<String> = Vec::new();
        for entry in folder::list(&dir)? {
            let name = entry?.name;
            if let Some(found) = definition(&name).filter(|found| !found.removed) {
                let name = format!("{}.json", found.id);
                if !names.contains(&name) {
                    names.push(name);
                }
            }
        }
        let read = |file: &Path| -> Result<Value, Failure> {
            let mut project = records::read(file)?;
            without_group_cells(&mut project);
            rules::project(&project)?;
            Ok(project)
        };
        let mut found: Vec<String> = Vec::new();
        let mut mismatch = false;
        let mut first_failure = None;
        for name in names {
            let file = dir.join(&name);
            check(&root, &file)?;
            let project = match read(&file) {
                Ok(project) => project,
                Err(failure) if is_newer(&failure) => return Err(failure),
                Err(failure) => {
                    check(&root, &backup(&file))?;
                    match read(&backup(&file)) {
                        Ok(project) => project,
                        Err(of_backup) if is_newer(&of_backup) => return Err(of_backup),
                        Err(of_backup) => {
                            first_failure.get_or_insert(if failure.gone { of_backup } else { failure });
                            continue;
                        }
                    }
                }
            };
            let id = project["projectId"].as_str().unwrap_or("").to_string();
            if project["rootFolderId"] != record["folderId"] || name != format!("{id}.json") {
                mismatch = true;
                continue;
            }
            let elsewhere = self.work.refs.iter().find(|item| item.id == id && key(&item.root) != key(&root));
            if let Some(old) = elsewhere {
                if exists(&old.root)? {
                    return Err("同一專案的原根仍存在；若是搬移，先取消舊連結後再連結新位置".into());
                }
            }
            found.push(id);
        }
        if found.is_empty() {
            return Err(match first_failure {
                _ if mismatch => "專案與根資料夾身分不符".into(),
                Some(failure) => failure,
                None => "這個資料夾沒有專案設定；可以新增專案來讀取底下資料夾的資訊".into(),
            });
        }
        for id in found {
            self.work.refs.retain(|item| item.id != id);
            self.work.refs.push(Ref::new(&root, &id));
        }
        self.save_refs()?;
        self.scan();
        Ok(())
    }

    pub fn unlink(&mut self, id: &str) -> Result<(), Failure> {
        self.work.refs.retain(|item| item.id != id);
        self.save_refs()?;
        self.scan();
        Ok(())
    }

    /// Saves a definition the user changed. The folders are only scanned again when that can find others.
    pub fn save_project(&mut self, mut next: Value) -> Result<(), Failure> {
        rules::project(&next)?;
        let id = next["projectId"].as_str().unwrap_or("").to_string();
        let linked = self.linked(&id)?;
        let current = read_project(&linked.root, &id)?;
        self.resolve_searches(&mut next, &current);
        if is_protected(&linked.root)? {
            return Err("專案在受保護的遊戲或 App 裡面，不能修改設定".into());
        }
        let same = |key: &str| next[key] == current[key];
        if !same("rootFolderId") || !same("excludedRelativePaths") {
            return Err("根身分與清理排除須由受控操作修改".into());
        }
        if !same("revision") {
            return Err("版本衝突：資料已在別處改變，你還沒保存的修改保留，請重新載入後比較".into());
        }
        let others = !same("scanAll") || !same("depth");
        migrate(&linked.root, self.hide)?;
        if let Some(project) = next.as_object_mut() {
            // R-510: the read-only look inside a game is gone; an older project drops it here.
            project.shift_remove("traversal");
        }
        let revision = next_revision(&mut next);
        files::save(&project_file(&linked.root, &id)?, &next, Some(revision))?;
        if others {
            self.scan();
        } else {
            self.change(|state| {
                for linked in state.projects.iter_mut().filter(|linked| linked.id == id) {
                    Arc::make_mut(linked).project = Some(next.clone());
                }
            });
        }
        Ok(())
    }

    // Only a save of the project does this. A search is read with the names the fields had when it was written: the old
    // ones, unless the search itself is new or changed.
    fn resolve_searches(&self, next: &mut Value, current: &Value) {
        if !array(&next["savedSearches"]).iter().any(unresolved) {
            return;
        }
        let id = next["projectId"].as_str().unwrap_or("").to_string();
        let old = self.all_fields(self.state().shown_rows(), Some(current));
        let names: HashMap<String, String> =
            defined_fields(&id, next).map(|field| (field.attribute_id, field.key)).collect();
        let renamed: Vec<Field> = old
            .iter()
            .map(|field| {
                let name = names.get(&field.attribute_id).filter(|_| field.project_id == id);
                Field { key: name.unwrap_or(&field.key).clone(), ..field.clone() }
            })
            .collect();
        for search in next["savedSearches"].as_array_mut().into_iter().flatten().filter(|search| unresolved(search)) {
            let same = |old: &Value| old["id"] == search["id"] && old["query"] == search["query"];
            let fields = if array(&current["savedSearches"]).iter().any(same) { &old } else { &renamed };
            // Unclear names are never guessed: the search stays as it is.
            let _ = resolved(search, fields);
        }
    }

    /// Puts a folder's damaged record back from its .bak.
    pub fn restore(&mut self, id: &str) -> Result<(), Failure> {
        let state = self.state();
        let row = state.row(id)?;
        if row.readonly || is_protected(&row.path)? {
            return Err("這個資料夾在受保護的遊戲或 App 裡面".into());
        }
        let file = records::folder_file(&row.path)?;
        let root = &self.linked(&row.project)?.root;
        let right = |kept: &Value| row.record.is_none() || kept["folderId"] == row.record()["folderId"];
        records::restore(root, &file, rules::folder, right)?;
        migrate(&row.path, self.hide)?;
        self.scan();
        Ok(())
    }

    /// Puts a project's damaged definition, the damaged record of its root, or both back from their .bak. Both are
    /// checked before either is written, and it can be done again when it fails half way.
    pub fn restore_project(&mut self, id: &str) -> Result<(), Failure> {
        let known = self.work.refs.iter().find(|item| item.id == id);
        let root = known.ok_or("此專案未連結")?.root.clone();
        if is_protected(&root)? {
            return Err("專案在受保護的遊戲或 App 裡面，不能復原".into());
        }
        let folder_file = records::folder_file(&root)?;
        let file = project_file(&root, id)?;
        let (project, repair_project) = match read_project(&root, id) {
            Ok(project) => (project, false),
            Err(failure) if is_newer(&failure) => return Err(failure),
            Err(_) => {
                check(&root, &backup(&file))?;
                let kept = records::project_at(&backup(&file))?;
                if kept["projectId"] != id {
                    return Err("專案備份 ID 不符".into());
                }
                (kept, true)
            }
        };
        let (record, repair_root) = match read_folder(&root) {
            Ok(record) => (record, false),
            Err(failure) if is_newer(&failure) => return Err(failure),
            Err(_) => {
                check(&root, &backup(&folder_file))?;
                (records::folder_at(&backup(&folder_file))?, true)
            }
        };
        if record["folderId"] != project["rootFolderId"] {
            return Err("根資料夾與專案備份身分不符，未復原".into());
        }
        if repair_root {
            let right = |kept: &Value| kept["folderId"] == project["rootFolderId"];
            records::restore(&root, &folder_file, rules::folder, right)?;
        }
        if repair_project {
            let right = |kept: &Value| kept["projectId"] == id && kept["rootFolderId"] == record["folderId"];
            records::restore(&root, &file, rules::project, right)?;
        }
        if repair_root || repair_project {
            migrate(&root, self.hide)?;
        }
        self.scan();
        Ok(())
    }
}

/// Whether two values are the same file.
pub fn same_text(a: &Value, b: &Value) -> bool {
    json::compact(a) == json::compact(b)
}
