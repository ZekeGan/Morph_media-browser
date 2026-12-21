// Removing a field, and turning a field's texts into dates, in every record that has it. Both first show what would change
// and then change exactly that, all of it or nothing (maintenance.rs).
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use super::maintenance::{apply, shown, Change, Managed, BACKUPS};
use super::project::{defined_fields, resolved, same_text, unresolved};
use super::record_files::{
    self as records, backup, exists, fingerprint, folder_file, is_copy_backup, next_revision, project_file,
    read_folder, read_project,
};
use super::removal::absent_backups;
use super::state::{Linked, State};
use super::{is_protected, take, token, Job, Ref};
use crate::folder::{check, key, within};
use crate::host::{sentence, words, Failure};
use crate::query::{parse, Field};
use crate::records::fields::{text_as_date, unify_target};
use crate::records::{array, cells, without_field};
use crate::sources::values::{cut, trim};

type Scope = Vec<(String, String, Option<String>, bool, bool, Option<String>)>;

pub struct Plan {
    changes: Vec<Change>,
    /// Every file that was read for the preview.
    guards: Vec<Managed>,
    refs: Vec<Ref>,
    scope: Scope,
    /// Backups that did not exist and still must not.
    absent: Vec<PathBuf>,
}

struct Words {
    expired: &'static str,
    changed: &'static str,
    backups: &'static str,
    protected: &'static str,
}

// Which folders the collection has and which of them can be changed: a preview only counts while that is the same.
fn scope(state: &State) -> Scope {
    let mut scope: Scope = state
        .structure
        .iter()
        .map(|row| {
            let id = row.record()["folderId"].as_str().map(str::to_string);
            (row.project.clone(), key(&row.path), id, row.readonly, row.stopped, row.error.clone())
        })
        .collect();
    scope.sort();
    scope
}

/// Reads a file that nothing changes meanwhile, so a plan never holds old content with the fingerprint of a file saved in
/// between: carrying it out would undo that save (R-366).
fn stable(managed: &Managed, read: impl FnOnce() -> Result<Value, Failure>) -> Result<Value, Failure> {
    let value = read()?;
    if fingerprint(&managed.path)? != managed.hash {
        return Err("資料正在變更，請稍後再預覽".into());
    }
    Ok(value)
}

fn has(item: &Value, field: &str) -> bool {
    item["attributeId"] == field
}

/// Nothing, as a value: the preview does not count it.
fn empty(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.is_empty(),
        Value::Array(list) => list.is_empty(),
        _ => false,
    }
}

/// What a preview of removing a field counts and says.
struct Removal<'a> {
    field: &'a str,
    /// Every field a search can name.
    known: Vec<Field>,
    fields: usize,
    layouts: usize,
    searches: usize,
    backups: usize,
    folders: usize,
    values: usize,
    groups: Vec<String>,
    skipped: Vec<String>,
    changes: Vec<Change>,
    guards: Vec<Managed>,
    affected: HashSet<String>,
}

impl Removal<'_> {
    // Saved searches from before they kept their fields' ids get them, to see which of them use the field.
    fn with_searches(&mut self, id: &str, project: &Value) -> Result<Value, Failure> {
        let mut next = project.clone();
        let own: Vec<Field> = defined_fields(id, project).collect();
        let defined =
            |field: &Field| field.project_id == id && own.iter().any(|one| one.attribute_id == field.attribute_id);
        let searches = next.get_mut("savedSearches").and_then(Value::as_array_mut);
        for search in searches.into_iter().flatten().filter(|search| unresolved(search)) {
            let others = self.known.iter().filter(|field| !defined(field));
            let available: Vec<Field> = others.chain(&own).cloned().collect();
            let Err(failure) = resolved(search, &available) else { continue };
            let aliases: Vec<String> = available
                .iter()
                .filter(|field| field.attribute_id == self.field)
                .map(|field| field.key.to_lowercase())
                .collect();
            let name = search["name"].as_str().unwrap_or("");
            let terms = parse(search["query"].as_str().unwrap_or("")).unwrap_or_default();
            let exact = format!("@{}", self.field.to_lowercase());
            let mut keys = terms.iter().flatten().filter_map(|term| term.key.as_ref());
            if keys.any(|key| aliases.contains(key) || key.ends_with(&exact)) {
                let values = [name, &failure.message];
                return Err(words("常用搜尋「{0}」的欄位身分不明，請先修正：{1}", &values));
            }
            let text = "常用搜尋「{0}」看不懂，原樣保留；裡面用到的欄位可能沒清掉";
            self.skipped.push(sentence(text, name).message);
        }
        Ok(next)
    }

    /// The project without the field, if that changes it.
    fn stripped(&mut self, id: &str, project: &Value) -> Result<Option<Value>, Failure> {
        let without = |mut project: Value, field: &str| {
            if let Some(object) = project.as_object_mut() {
                without_field(object, field);
            }
            project
        };
        let plain = without(project.clone(), self.field);
        let next = without(self.with_searches(id, project)?, self.field);
        let searches = |project: &Value| array(&project["savedSearches"]).len();
        let changed = !same_text(&plain, project) || searches(&next) != searches(project);
        Ok(changed.then_some(next))
    }

    fn count(&mut self, project: &Value, next: &Value) {
        self.fields += array(&project["fieldBindings"]).iter().filter(|item| has(item, self.field)).count();
        self.layouts += self.components(project);
        let searches = |project: &Value| array(&project["savedSearches"]).len();
        self.searches += searches(project) - searches(next);
        let group =
            array(&project["fieldGroups"]).iter().find(|group| array(&group["memberIds"]).contains(&self.field.into()));
        self.groups.extend(group.and_then(|group| group["name"].as_str()).map(str::to_string));
    }

    // The components that show the field or read it. The card is a copy of the layout in use, which is counted once.
    fn components(&self, project: &Value) -> usize {
        let active = project["activeLayoutId"].as_str().unwrap_or("default");
        let layouts = array(&project[cells::LAYOUTS]);
        let saved = layouts.iter().any(|layout| layout["id"] == active);
        let panels = array(&project[cells::PANELS]);
        let card = (!saved).then_some(project);
        let lists = card.into_iter().chain(layouts).chain(panels).map(|holder| array(&holder["cells"]));
        let member = |group: &Value| {
            let groups = array(&project["fieldGroups"]).iter();
            let mut groups = groups.filter(|known| !group.is_null() && known["groupId"] == *group);
            groups.next().is_some_and(|group| array(&group["memberIds"]).contains(&self.field.into()))
        };
        let uses = |cell: &&Value| {
            has(cell, self.field)
                || array(&cell["fallbackIds"]).contains(&self.field.into())
                || member(&cell["groupId"])
                || cells::conditions(cell).any(|condition| has(condition, self.field))
        };
        lists.flatten().filter(uses).count()
    }
}

impl Job<'_> {
    pub fn preview_field_removal(&mut self, id: &str, field: &str) -> Result<Value, Failure> {
        let linked = self.linked(id)?;
        let binding = array(&linked.definition()["fieldBindings"]).iter().find(|item| has(item, field));
        let name = binding.ok_or("找不到自訂欄位，請重新載入")?["alias"].clone();
        let state = self.state();
        let mut removal = Removal {
            field,
            known: self.all_fields(state.structure.iter(), None),
            fields: 0,
            layouts: 0,
            searches: 0,
            backups: 0,
            folders: 0,
            values: 0,
            groups: Vec::new(),
            skipped: vec!["只處理已連結且已納入的可存取記錄；離線、未索引及外部副本不在範圍。".into()],
            changes: Vec::new(),
            guards: Vec::new(),
            affected: HashSet::new(),
        };
        for linked in &state.projects {
            self.remove_from_project(&mut removal, linked)?;
        }
        let ids: HashSet<&str> = self.work.refs.iter().map(|item| item.id.as_str()).collect();
        for row in state.usable(|_| true) {
            self.remove_from_folder(&mut removal, &row.path, &ids, &state)?;
        }
        let affected = state.projects.iter().filter(|linked| removal.affected.contains(&linked.id));
        let projects: Vec<Value> = affected
            .map(|linked| json!({ "projectId": linked.id, "name": linked.name(), "root": linked.root }))
            .collect();
        let token = token();
        let mut seen = HashSet::new();
        let mut preview = json!({
            "token": token,
            "attributeId": field,
            "name": name,
            "fields": removal.fields,
            "folders": removal.folders,
            "values": removal.values,
            "references": removal.layouts + removal.fields + removal.searches,
            "layouts": removal.layouts,
            "tables": removal.fields,
            "searches": removal.searches,
            "backups": removal.backups,
            "projects": projects,
            "skipped": removal.skipped.iter().filter(|text| seen.insert(*text)).collect::<Vec<_>>(),
            "recoveryPath": self.user_data.join(BACKUPS).join(&token),
        });
        if !removal.groups.is_empty() {
            preview["groups"] = json!(removal.groups);
        }
        let absent = absent_backups(&removal.guards)?;
        let refs = self.work.refs.clone();
        let Removal { changes, guards, .. } = removal;
        self.work.field_removal = Some((token, Plan { changes, guards, refs, scope: scope(&state), absent }));
        Ok(preview)
    }

    fn remove_from_project(&self, removal: &mut Removal, linked: &Arc<Linked>) -> Result<(), Failure> {
        let (root, id) = (&linked.root, &linked.id);
        if linked.project.is_none() || linked.error.is_some() {
            removal.skipped.push(sentence("{0}: 專案不可用，保留", &shown(root)).message);
            return Ok(());
        }
        let file = project_file(root, id)?;
        check(root, &file)?;
        let managed = Managed::new(root, &file)?;
        let project = stable(&managed, || read_project(root, id))?;
        removal.guards.push(managed.clone());
        let mut changed = false;
        if let Some(mut next) = removal.stripped(id, &project)? {
            removal.count(&project, &next);
            next_revision(&mut next);
            removal.changes.push(Change { file: managed, value: Some(next), stop_scan: false });
            changed = true;
        }
        let kept = backup(&file);
        if exists(&kept)? {
            check(root, &kept)?;
            let managed = Managed::new(root, &kept)?;
            let old = stable(&managed, || records::project_at(&kept))?;
            if ["projectId", "rootFolderId"].iter().any(|key| old[key] != project[key]) {
                return Err("專案備份身分不符".into());
            }
            removal.guards.push(managed.clone());
            if let Some(next) = removal.stripped(id, &old)? {
                removal.changes.push(Change { file: managed, value: Some(next), stop_scan: false });
                removal.backups += 1;
                changed = true;
            }
        }
        if changed {
            if is_protected(root)? {
                return Err("受影響的專案在受保護的遊戲裡面，不能刪除欄位".into());
            }
            removal.affected.insert(id.clone());
        }
        Ok(())
    }

    fn remove_from_folder(
        &self,
        removal: &mut Removal,
        dir: &std::path::Path,
        linked: &HashSet<&str>,
        state: &State,
    ) -> Result<(), Failure> {
        let field = removal.field;
        let file = folder_file(dir)?;
        check(dir, &file)?;
        let managed = Managed::new(dir, &file)?;
        let record = stable(&managed, || read_folder(dir))?;
        removal.guards.push(managed.clone());
        let mut strip = |mut record: Value| {
            if let Some(attributes) = record["attributes"].as_array_mut() {
                attributes.retain(|item| !has(item, field));
            }
            for (id, values) in record["projectOverrides"].as_object_mut().into_iter().flatten() {
                let Some(values) = values.as_array_mut() else { continue };
                if linked.contains(id.as_str()) {
                    values.retain(|item| !has(item, field));
                } else if values.iter().any(|item| has(item, field)) {
                    let text = "{0}：專案 {1} 沒有連結，只在它自己的資訊保留、沒有刪除";
                    removal.skipped.push(words(text, &[&shown(dir), id]).message);
                }
            }
            if let Some(pictures) = record.pointer_mut("/details/cellImages").and_then(Value::as_object_mut) {
                pictures.shift_remove(field);
            }
            record
        };
        let mut changed = false;
        let mut next = strip(record.clone());
        if !same_text(&next, &record) {
            let overrides = record["projectOverrides"].as_object().into_iter().flatten();
            let own = overrides.filter(|(id, _)| linked.contains(id.as_str())).flat_map(|(_, values)| array(values));
            let values = array(&record["attributes"]).iter().chain(own);
            removal.values += values.filter(|item| has(item, field) && !empty(&item["value"])).count();
            next_revision(&mut next);
            removal.changes.push(Change { file: managed, value: Some(next), stop_scan: false });
            changed = true;
        }
        let kept = backup(&file);
        if exists(&kept)? {
            check(dir, &kept)?;
            let managed = Managed::new(dir, &kept)?;
            let old = stable(&managed, || records::folder_at(&kept))?;
            let copied = old["folderId"] != record["folderId"];
            if copied && !is_copy_backup(&record, &old) {
                return Err("資料夾備份身分不符".into());
            }
            removal.guards.push(managed.clone());
            let mut next = strip(old.clone());
            let stripped = !same_text(&next, &old);
            // A copy's backup written again gets the new id, or it no longer passes once the record has moved on.
            if copied {
                next["folderId"] = record["folderId"].clone();
            }
            if stripped || (copied && changed) {
                removal.changes.push(Change { file: managed, value: Some(next), stop_scan: false });
                removal.backups += 1;
                changed = true;
            }
        }
        if changed {
            if is_protected(dir)? {
                return Err("受影響的資料夾在受保護的遊戲裡面，不能刪除欄位".into());
            }
            removal.folders += 1;
            let around = state.projects.iter().filter(|linked| within(&linked.root, dir));
            removal.affected.extend(around.map(|linked| linked.id.clone()));
        }
        Ok(())
    }

    /// A field that is text in some folders and a date in others (imports kept dates as text before R-240) becomes a date
    /// in all of one project's folders (R-364): their shared values and the project's own; nothing else.
    pub fn preview_field_dates(&mut self, id: &str, field: &str) -> Result<Value, Failure> {
        let linked = self.work.refs.iter().find(|item| item.id == id).ok_or("專案未連結，請重新載入")?;
        if is_protected(&linked.root)? {
            return Err("專案在受保護的遊戲裡面，不能改寫欄位".into());
        }
        let state = self.state();
        let mut found: Vec<(Managed, Value)> = Vec::new();
        for row in state.usable(|row| row.project == id) {
            let file = folder_file(&row.path)?;
            check(&row.path, &file)?;
            let managed = Managed::new(&row.path, &file)?;
            let record = stable(&managed, || read_folder(&row.path))?;
            found.push((managed, record));
        }
        let lists = found.iter().flat_map(|(_, record)| [&record["attributes"], &record["projectOverrides"][id]]);
        let values: Vec<&Value> = lists.flat_map(array).filter(|item| has(item, field)).collect();
        let to = unify_target(values.iter().filter_map(|item| item["type"].as_str()));
        let to = to.ok_or("這個欄位不是文字與日期混用，沒有可統一的值")?;
        let name = values.first().map_or(json!(field), |item| item["key"].clone());
        // Every project that links a folder reads its shared values: one that uses the field as another type would see
        // them change, so then nothing is changed.
        for other in &state.projects {
            let binding = array(&other.definition()["fieldBindings"]).iter().find(|item| has(item, field));
            if binding.is_some_and(|binding| binding["type"] != to) {
                return Err(sentence("專案「{0}」把這個欄位當成其他格式使用，不能統一", other.name()));
            }
        }
        let (mut changed_values, mut unreadable) = (0, Vec::new());
        let (mut changes, mut guards) = (Vec::new(), Vec::new());
        for (managed, mut record) in found {
            let mut changed = 0;
            let mut convert = |values: Option<&mut Value>| {
                for item in values.and_then(Value::as_array_mut).into_iter().flatten() {
                    if !has(item, field) || item["type"] != "string" {
                        continue;
                    }
                    if let Some(date) = text_as_date(&item["value"], to) {
                        item["type"] = json!(to);
                        item["value"] = json!(date);
                        changed += 1;
                    } else if let Some(text) = item["value"].as_str().filter(|text| !trim(text).is_empty()) {
                        if unreadable.len() < 50 {
                            unreadable.push(json!({ "path": managed.root, "value": cut(text, 200) }));
                        }
                    }
                }
            };
            convert(record.get_mut("attributes"));
            convert(record.get_mut("projectOverrides").and_then(|own| own.get_mut(id)));
            if changed > 0 {
                next_revision(&mut record);
                guards.push(managed.clone());
                changes.push(Change { file: managed, value: Some(record), stop_scan: false });
                changed_values += changed;
            }
        }
        let token = token();
        let preview = json!({
            "token": token,
            "attributeId": field,
            "name": name,
            "to": to,
            "folders": changes.len(),
            "values": changed_values,
            "unreadable": unreadable,
            "recoveryPath": self.user_data.join(BACKUPS).join(&token),
        });
        let refs = self.work.refs.clone();
        let plan = Plan { changes, guards, refs, scope: scope(&state), absent: Vec::new() };
        self.work.field_dates = Some((token, plan));
        Ok(preview)
    }

    pub fn remove_field(&mut self, token: &str) -> Result<Value, Failure> {
        let plan = take(&mut self.work.field_removal, token);
        self.carry_out(
            token,
            plan,
            Words {
                expired: "欄位刪除預覽已過期，請重新預覽",
                changed: "預覽後資料已變更，刪除未執行",
                backups: "預覽後備份已變更，刪除未執行",
                protected: "受保護的範圍變了，沒有刪除",
            },
        )
    }

    pub fn make_field_dates(&mut self, token: &str) -> Result<Value, Failure> {
        let plan = take(&mut self.work.field_dates, token);
        if plan.as_ref().is_some_and(|plan| plan.changes.is_empty()) {
            return Err("沒有可統一的值".into());
        }
        self.carry_out(
            token,
            plan,
            Words {
                expired: "欄位統一預覽已過期，請重新預覽",
                changed: "預覽後資料已變更，未執行統一",
                backups: "預覽後資料已變更，未執行統一",
                protected: "受保護的範圍變了，沒有統一",
            },
        )
    }

    // Answers with where the copies of the changed files are.
    fn carry_out(&mut self, token: &str, plan: Option<Plan>, words: Words) -> Result<Value, Failure> {
        let current = scope(&self.state());
        let plan = plan.filter(|plan| plan.refs == self.work.refs && plan.scope == current).ok_or(words.expired)?;
        let look = || -> Result<(), Failure> {
            for file in &plan.absent {
                if exists(file)? {
                    return Err(words.backups.into());
                }
            }
            plan.guards.iter().try_for_each(|guard| guard.check(words.changed))?;
            let mut seen = HashSet::new();
            for change in plan.changes.iter().filter(|change| seen.insert(&change.file.root)) {
                if is_protected(&change.file.root)? {
                    return Err(words.protected.into());
                }
            }
            Ok(())
        };
        look()?;
        let roots: Vec<PathBuf> = self.work.refs.iter().map(|item| item.root.clone()).collect();
        let recovery = self.recovery_for(token, &roots)?;
        apply(&plan.changes, &recovery, &self.user_data, &roots, look).map_err(|broken| broken.failure)?;
        self.scan();
        Ok(json!(recovery))
    }
}
