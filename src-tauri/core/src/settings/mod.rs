// The settings of this computer (workspace-ui.json): the sidebar, how each project was last shown, the chosen programs and
// play times (R-644). They are kept as the JSON they came as, so what this version does not know is written back unchanged.
// Every change is made on a copy, checked whole (`valid`), written, and only then the settings in memory.
mod package;
mod valid;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use crate::files;
use crate::folder::{self, exact, gone, safe_path};
use crate::format::{is_newer, upgrade, Format, WORKSPACE};
use crate::host::{words, Failure};
use crate::json;
use crate::search::locked;
use crate::shape::{folder_kind, key, whole};
use crate::sources::values::utc_ms;
pub use package::MAX_BYTES;

type Object = Map<String, Value>;

const FILE: &str = "workspace-ui.json";
const BACKUPS: &str = "workspace-backups";
// Restore points kept, and shown.
const KEPT: usize = 30;

pub struct Settings {
    root: PathBuf,
    format: &'static Format,
    prefs: Object,
    // The file cannot be used: it is left alone and nothing is saved.
    error: Option<String>,
    on_disk: bool,
    import: Option<Import>,
}

// A settings package that was shown before it is applied.
struct Import {
    token: String,
    revision: Value,
    prefs: Object,
}

fn ms(time: SystemTime) -> f64 {
    time.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as f64
}

/// 2026-12-17T04:05:06.789Z
pub fn now() -> String {
    utc_ms(ms(SystemTime::now())).unwrap_or_default()
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

// The name of a restore point without ".json".
fn is_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

fn restore_point(name: &str) -> Option<&str> {
    let (id, ending) = name.split_at_checked(36)?;
    (is_id(id) && ending.eq_ignore_ascii_case(".json")).then_some(id)
}

fn system_locale(languages: &[&str]) -> &'static str {
    for language in languages {
        let tag = language.to_ascii_lowercase().replace('_', "-");
        match tag.split('-').next() {
            Some("zh") if ["hant", "tw", "hk", "mo"].iter().any(|place| tag.contains(place)) => return "zh-TW",
            Some("zh") => return "zh-CN",
            Some("ja") => return "ja",
            Some("en") => return "en",
            Some("es") => return "es",
            _ => {}
        }
    }
    "en"
}

fn strings(value: &Value) -> Vec<&str> {
    value.as_array().into_iter().flatten().filter_map(Value::as_str).collect()
}

// The sidebar's sections in their order; those the settings do not name yet come last.
fn section_ids(prefs: &Object) -> Vec<String> {
    let groups = prefs["groups"].as_array().into_iter().flatten().map(|group| text(group, "id"));
    let all: Vec<&str> = ["favorites"].into_iter().chain(groups).chain(["unclassified"]).collect();
    let saved = prefs.get("sections").map(strings).unwrap_or_default();
    let known = saved.iter().filter(|id| all.contains(id));
    known.chain(all.iter().filter(|id| !saved.contains(id))).map(|id| id.to_string()).collect()
}

// Identities compared as the window's localeCompare does: without regard to case first, small letters before capitals.
fn by_identity(a: &str, b: &str) -> std::cmp::Ordering {
    let rank = |c: char| {
        (
            if c == '_' {
                0
            } else if c == '-' {
                1
            } else {
                2
            },
            c.to_ascii_lowercase(),
        )
    };
    let plain = a.chars().map(rank).cmp(b.chars().map(rank));
    plain.then_with(|| a.chars().map(|c| c.is_uppercase()).cmp(b.chars().map(|c| c.is_uppercase())))
}

// The linked projects of a section in the order shown.
fn section_projects<'a>(ids: &[&'a str], prefs: &Object, section: &str) -> Vec<&'a str> {
    let order = prefs.get("projectOrder").map(|order| strings(&order[section])).unwrap_or_default();
    let projects = &prefs["projects"];
    let inside = |id: &&&str| {
        let Some(project) = projects.get(**id) else { return false };
        match section {
            "favorites" => project["favorite"] == true,
            "unclassified" => project["groupId"].is_null(),
            group => project["groupId"] == group,
        }
    };
    let mut members: Vec<&str> = ids.iter().filter(inside).copied().collect();
    let place = |id: &str| order.iter().position(|one| *one == id).unwrap_or(usize::MAX);
    let added = |id: &str| projects[id]["addedOrder"].as_f64().unwrap_or(0.0);
    members.sort_by(|a, b| place(a).cmp(&place(b)).then(added(a).total_cmp(&added(b))).then_with(|| by_identity(a, b)));
    members
}

// Every linked project has a place, also one that was linked just now.
fn sync(next: &mut Object, ids: &[&str]) -> Result<(), Failure> {
    for id in ids {
        if !key(id) {
            return Err("專案身分不合法".into());
        }
        if next["projects"].get(*id).is_none() {
            let order = next["nextOrder"].as_f64().unwrap_or(1.0);
            next["projects"][*id] = json!({ "groupId": null, "favorite": false, "addedOrder": order });
            next["nextOrder"] = json!(order + 1.0);
        }
    }
    Ok(())
}

fn group<'a>(next: &'a mut Object, id: &Value) -> Result<&'a mut Value, Failure> {
    let groups = next["groups"].as_array_mut().into_iter().flatten();
    groups.into_iter().find(|group| id.is_string() && group["id"] == *id).ok_or_else(|| "群組不存在".into())
}

fn project<'a>(next: &'a mut Object, ids: &[&str], id: &str) -> Result<&'a mut Value, Failure> {
    let linked = ids.contains(&id);
    next["projects"].get_mut(id).filter(|_| linked).ok_or_else(|| "專案尚未連結".into())
}

fn flag(value: &Value) -> Result<Value, Failure> {
    if value.is_boolean() {
        Ok(value.clone())
    } else {
        Err("設定值必須為布林".into())
    }
}

// A name no other group has.
fn free_name(next: &Object, value: &Value, except: &Value) -> Result<Value, Failure> {
    let name = valid::group_name(value)?;
    let mut groups = next["groups"].as_array().into_iter().flatten();
    if groups.any(|group| group["id"] != *except && text(group, "name").to_lowercase() == name.to_lowercase()) {
        return Err("群組名稱已存在".into());
    }
    Ok(json!(name))
}

// Puts a project before another one of its section, or last.
fn order_project(
    next: &mut Object,
    ids: &[&str],
    id: &str,
    section: &str,
    before: Option<&Value>,
) -> Result<(), Failure> {
    project(next, ids, id)?;
    let members = section_projects(ids, next, section);
    let mut list: Vec<&str> = members.iter().copied().filter(|one| *one != id).collect();
    let at = match before {
        None => Some(list.len()),
        Some(before) => list.iter().position(|one| before == one),
    };
    let (Some(at), true) = (at, members.contains(&id)) else { return Err("排序目標不合法".into()) };
    list.insert(at, id);
    let list = json!(list);
    let order = next.entry("projectOrder").or_insert_with(|| json!({}));
    order[section] = list;
    Ok(())
}

// R-672: drop retired search source IDs when loading saved workspace settings, restore points, or exported packages,
// so existing users who previously ticked FANZA are not locked out of their settings.
const RETIRED_SEARCH_SOURCES: &[&str] = &["fanza"];

fn drop_retired_sources(value: &mut Value) {
    let Some(map) = value.get_mut("searchSources").and_then(Value::as_object_mut) else {
        return;
    };
    let mut empty_kinds = Vec::new();
    for (kind, list) in map.iter_mut() {
        if let Some(items) = list.as_array_mut() {
            let before = items.len();
            items.retain(|item| item.as_str().is_none_or(|id| !RETIRED_SEARCH_SOURCES.contains(&id)));
            if before > 0 && items.is_empty() {
                empty_kinds.push(kind.clone());
            }
        }
    }
    for kind in empty_kinds {
        map.shift_remove(&kind);
    }
}

// Widths come from the pointer, which can be between two pixels at Windows' display scaling.
fn round_widths(view: &mut Value) {
    let round = |width: &mut Value, least: f64| {
        if let Some(float) = width.as_f64().filter(|float| (least..=1000.0).contains(float)) {
            *width = json!((float + 0.5).floor());
        }
    };
    if let Some(width) = view.get_mut("panelWidth") {
        round(width, 280.0);
    }
    for (_, width) in view.get_mut("widths").and_then(Value::as_object_mut).into_iter().flatten() {
        round(width, 80.0);
    }
}

impl Settings {
    /// `languages`: the system's, for the first start; without them no language is chosen.
    pub fn open(root: &Path, languages: Option<&[&str]>) -> Result<Self, Failure> {
        Self::open_as(root, languages, &WORKSPACE)
    }

    /// `format`: for tests of the next version's upgrade.
    pub fn open_as(root: &Path, languages: Option<&[&str]>, format: &'static Format) -> Result<Self, Failure> {
        std::fs::create_dir_all(exact(root))?;
        let mut settings = Settings {
            root: root.into(),
            format,
            prefs: package::defaults(),
            error: None,
            on_disk: false,
            import: None,
        };
        settings.error = settings.load().err().map(|failure| {
            if is_newer(&failure) {
                return failure.message;
            }
            let sentence = "側欄設定無法讀取，原檔保留；暫用預設且停止保存。{0}";
            words(sentence, &[&failure.message]).message
        });
        if let (None, Some(languages), false) =
            (&settings.error, languages, settings.prefs.get("locale").is_some_and(|locale| locale != ""))
        {
            let mut next = settings.prefs.clone();
            next.insert("locale".into(), json!(system_locale(languages)));
            settings.commit(next)?;
        }
        Ok(settings)
    }

    fn load(&mut self) -> Result<(), Failure> {
        safe_path(&self.root, Path::new(FILE))?;
        let file = self.root.join(FILE);
        let Some(bytes) = files::read(&file)? else { return Ok(()) };
        let (mut value, older) = upgrade(self.format, files::json(&bytes)?)?;
        drop_retired_sources(&mut value);
        self.prefs = valid::settings(value, self.format)?;
        self.on_disk = true;
        if older {
            // Once at start-up, after the file as the older version wrote it is kept.
            let folder = self.root.join(BACKUPS);
            std::fs::create_dir_all(exact(&folder))?;
            let copy = format!("before-upgrade-{}.json", ms(SystemTime::now()));
            safe_path(&self.root, &Path::new(BACKUPS).join(&copy))?;
            files::write_new(&folder.join(copy), &bytes)?;
            self.commit(self.prefs.clone())?;
        }
        Ok(())
    }

    /// What the window gets: the settings, and why they cannot be saved.
    pub fn state(&self) -> Value {
        let mut state = json!({ "prefs": self.prefs });
        if let Some(error) = &self.error {
            state["error"] = json!(error);
        }
        state
    }

    fn state_with(&self, key: &str, value: Value) -> Value {
        let mut state = self.state();
        state[key] = value;
        state
    }

    fn usable(&self) -> Result<(), Failure> {
        self.error.clone().map_or(Ok(()), |error| Err(error.into()))
    }

    fn commit(&mut self, mut next: Object) -> Result<(), Failure> {
        let _step = crate::library::write_step()?;
        let revision = self.prefs["revision"].as_f64().unwrap_or(0.0);
        next.insert("revision".into(), json!(revision + 1.0));
        let next = valid::settings(next.into(), self.format)?;
        safe_path(&self.root, Path::new(FILE))?;
        files::save(&self.root.join(FILE), &json!(next), self.on_disk.then_some(revision))?;
        self.prefs = next;
        self.on_disk = true;
        Ok(())
    }

    // A restore point before an import or a restore.
    fn backup(&self) -> Result<String, Failure> {
        let _step = crate::library::write_step()?;
        let id = id();
        let below = Path::new(BACKUPS).join(format!("{id}.json"));
        safe_path(&self.root, Path::new(BACKUPS))?;
        std::fs::create_dir_all(exact(&self.root.join(BACKUPS)))?;
        safe_path(&self.root, &below)?;
        let value = json!({
            "kind": "media-viewer.settings-backup",
            "schemaVersion": 1,
            "createdAt": now(),
            "prefs": self.prefs,
        });
        files::save(&self.root.join(below), &value, None)?;
        let _ = self.prune();
        Ok(id)
    }

    // The restore points and their times, in the order Windows lists them.
    fn restore_points(&self) -> Result<Vec<(String, f64)>, Failure> {
        safe_path(&self.root, Path::new(BACKUPS))?;
        let folder = self.root.join(BACKUPS);
        let entries = match folder::list(&folder) {
            Ok(entries) => entries,
            Err(error) if gone(&error) => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut points = Vec::new();
        for entry in entries {
            let name = entry?.name;
            if restore_point(&name).is_some() {
                safe_path(&self.root, &Path::new(BACKUPS).join(&name))?;
                points.push((ms(std::fs::metadata(exact(&folder.join(&name)))?.modified()?), name));
            }
        }
        points.sort_by(|(a, _), (b, _)| b.total_cmp(a));
        Ok(points.into_iter().map(|(time, name)| (name, time)).collect())
    }

    // Only files named like a restore point are ever removed.
    fn prune(&self) -> Result<(), Failure> {
        for (name, _) in self.restore_points()?.iter().skip(KEPT) {
            let _ = std::fs::remove_file(exact(&self.root.join(BACKUPS).join(name)));
        }
        Ok(())
    }

    pub fn read(&mut self, ids: &[&str]) -> Result<Value, Failure> {
        let mut next = self.prefs.clone();
        sync(&mut next, ids)?;
        if self.error.is_some() {
            self.prefs = next;
        } else if next["nextOrder"].as_f64() != self.prefs["nextOrder"].as_f64() {
            self.commit(next)?;
        }
        Ok(self.state())
    }

    /// R-308: one finished session of a game M:orph started; one shorter than a second is not counted.
    pub fn played(&mut self, folder: &str, started: f64, ended: f64) -> Result<(), Failure> {
        let seconds = ((ended - started) / 1000.0).floor();
        let (Some(last), true) = (utc_ms(ended), seconds >= 1.0) else { return Ok(()) };
        if self.error.is_some() || !key(folder) {
            return Ok(());
        }
        let mut next = self.prefs.clone();
        let all = next.entry("playtime").or_insert_with(|| json!({}));
        let before = |key: &str| all[folder][key].as_f64().unwrap_or(0.0);
        let (total, count) = (before("total") + seconds, before("count") + 1.0);
        all[folder] = json!({ "total": total, "count": count, "last": last });
        self.commit(next)
    }

    /// The program for Japanese games, Flash games or videos. It comes from a file dialog of the backend, never from
    /// the window. None: no longer set.
    pub fn program(&mut self, name: &str, file: Option<&str>) -> Result<Value, Failure> {
        self.usable()?;
        if !["localeEmulator", "flashPlayer", "videoPlayer"].contains(&name) {
            return Err("不支援的側欄操作".into());
        }
        let mut next = self.prefs.clone();
        match file.filter(|file| !file.is_empty()) {
            Some(file) => next.insert(name.into(), json!(file)),
            None => next.shift_remove(name),
        };
        self.commit(next)?;
        Ok(self.state())
    }

    /// The settings package of the settings as they are now.
    pub fn export(&self, ids: &[&str]) -> Result<Value, Failure> {
        self.usable()?;
        let mut now = self.prefs.clone();
        sync(&mut now, ids)?;
        Ok(package::export(&now))
    }

    /// What a package would change; the token applies it.
    pub fn preview(&mut self, package: &Value, ids: &[&str]) -> Result<Value, Failure> {
        self.usable()?;
        let mut now = self.prefs.clone();
        sync(&mut now, ids)?;
        let mut incoming_raw: Value = package::import(package)?.into();
        drop_retired_sources(&mut incoming_raw);
        let incoming = valid::settings(incoming_raw, self.format)?;
        let (current, value) = (package::portable(&now), package::portable(&incoming));
        let same =
            |key: &str, value: &Value| current.get(key).is_some_and(|now| json::compact(now) == json::compact(value));
        let changes: Vec<Value> = value
            .iter()
            .filter(|(key, value)| !same(key, value))
            .map(|(key, value)| {
                let mut change = json!({ "field": key, "incoming": value });
                if let Some(now) = current.get(key) {
                    change["current"] = now.clone();
                }
                change
            })
            .collect();
        let token = id();
        self.import = Some(Import { token: token.clone(), revision: self.prefs["revision"].clone(), prefs: incoming });
        Ok(json!({ "token": token, "changes": changes }))
    }

    fn apply(&mut self, next: &Object, token: &Value, mode: &str, ids: &[&str]) -> Result<Value, Failure> {
        let plan = self.import.as_ref().filter(|plan| {
            *token == plan.token && plan.revision == self.prefs["revision"] && ["merge", "replace"].contains(&mode)
        });
        let plan = plan.ok_or("設定匯入預覽已過期，請重新預覽")?;
        let imported = package::combine(next, &plan.prefs, mode == "replace");
        self.put_back(imported, ids)
    }

    // Other settings in the place of these, which stay as a restore point.
    fn put_back(&mut self, mut other: Object, ids: &[&str]) -> Result<Value, Failure> {
        sync(&mut other, ids)?;
        let other = valid::settings(other.into(), self.format)?;
        let backup = self.backup()?;
        self.commit(other)?;
        self.import = None;
        Ok(self.state_with("backupId", json!(backup)))
    }

    fn restore(&mut self, id: &Value, ids: &[&str]) -> Result<Value, Failure> {
        let id = id.as_str().filter(|id| is_id(id)).ok_or("復原身分不合法")?;
        let below = Path::new(BACKUPS).join(format!("{id}.json"));
        safe_path(&self.root, &below)?;
        let bytes = files::read(&self.root.join(below))?.ok_or("復原備份不合法")?;
        let mut saved = files::json(&bytes)?;
        if saved["kind"] != "media-viewer.settings-backup" || saved["schemaVersion"].as_f64() != Some(1.0) {
            return Err("復原備份不合法".into());
        }
        let (mut restored, _) = upgrade(self.format, saved["prefs"].take())?;
        drop_retired_sources(&mut restored);
        let restored = valid::settings(restored, self.format)?;
        self.put_back(restored, ids)
    }

    /// One command of the window (WorkspaceCommand in src/shared/workspace.ts).
    pub fn update(&mut self, command: &Value, ids: &[&str]) -> Result<Value, Failure> {
        self.usable()?;
        let mut next = self.prefs.clone();
        sync(&mut next, ids)?;
        let id = text(command, "projectId");
        let before = command.get("beforeId");
        match text(command, "action") {
            "exportPackage" => return Ok(self.state_with("settingsPackage", self.export(ids)?)),
            "previewPackage" => {
                let preview = self.preview(&command["value"], ids)?;
                return Ok(self.state_with("importPreview", preview));
            }
            "applyPackage" => return self.apply(&next, &command["token"], text(command, "mode"), ids),
            "restorePackage" => return self.restore(&command["backupId"], ids),
            "listBackups" => {
                let points = self.restore_points()?;
                let shown = points.iter().take(KEPT);
                let list = shown.map(|(name, time)| json!({ "id": restore_point(name), "createdAt": utc_ms(*time) }));
                return Ok(self.state_with("backups", list.collect()));
            }
            "videoAudio" if command["value"].is_object() => {
                next.insert("videoAudio".into(), command["value"].clone());
            }
            "videoAudio" => return Err("影片音量設定不合法".into()),
            "playOrder" if valid::play_order(&command["value"]) => {
                next.insert("playOrder".into(), command["value"].clone());
            }
            "playOrder" => return Err("播放順序設定不合法".into()),
            "playerSize" if valid::player_size(&command["player"], &command["value"]) => {
                let sizes = next.entry("playerSizes").or_insert_with(|| json!({}));
                if !sizes.is_object() {
                    *sizes = json!({});
                }
                sizes[text(command, "player")] = command["value"].clone();
            }
            "playerSize" => return Err("播放器大小設定不合法".into()),
            "sourceLanguages" => {
                if !valid::languages(&command["value"]) {
                    return Err("來源語言設定不合法".into());
                }
                // None goes back to following the interface language.
                if command["value"] == json!([]) {
                    next.shift_remove("sourceLanguages");
                } else {
                    next.insert("sourceLanguages".into(), command["value"].clone());
                }
            }
            "searchSources" => {
                if !folder_kind(&command["kind"]) || !valid::search_sources(&command["value"]) {
                    return Err("來源搜尋設定不合法".into());
                }
                let all = next.entry("searchSources").or_insert_with(|| json!({}));
                all[text(command, "kind")] = command["value"].clone();
            }
            "appearance" => {
                if !valid::theme(&command["theme"]) || !valid::locale(&command["locale"]) {
                    return Err("外觀設定不合法".into());
                }
                next.insert("theme".into(), command["theme"].clone());
                next.insert("locale".into(), command["locale"].clone());
            }
            "browse" => {
                project(&mut next, ids, id)?;
                let mut view = command["value"].clone();
                round_widths(&mut view);
                next.entry("browse").or_insert_with(|| json!({}))[id] = view;
            }
            "createGroup" => {
                let name = free_name(&next, &command["name"], &Value::Null)?;
                let mut sections = section_ids(&next);
                let group = self::id();
                let last = sections.iter().position(|id| id == "unclassified").unwrap_or(sections.len());
                sections.insert(last, group.clone());
                if let Some(groups) = next["groups"].as_array_mut() {
                    groups.push(json!({ "id": group, "name": name, "collapsed": false }));
                }
                next.insert("sections".into(), json!(sections));
            }
            "renameGroup" => {
                group(&mut next, &command["id"])?;
                let name = free_name(&next, &command["name"], &command["id"])?;
                group(&mut next, &command["id"])?["name"] = name;
            }
            "removeGroup" => {
                group(&mut next, &command["id"])?;
                if let Some(groups) = next["groups"].as_array_mut() {
                    groups.retain(|group| group["id"] != command["id"]);
                }
                let sections = section_ids(&next);
                next.insert("sections".into(), json!(sections));
                if let Some(order) = next.get_mut("projectOrder").and_then(Value::as_object_mut) {
                    order.shift_remove(text(command, "id"));
                }
                for (_, project) in next["projects"].as_object_mut().into_iter().flatten() {
                    if project["groupId"] == command["id"] {
                        project["groupId"] = Value::Null;
                    }
                }
            }
            "collapseGroup" => {
                let collapsed = flag(&command["value"]);
                group(&mut next, &command["id"])?["collapsed"] = collapsed?;
            }
            "moveProject" => {
                let to = command.get("groupId").ok_or("群組不存在")?;
                if !to.is_null() {
                    group(&mut next, to)?;
                }
                project(&mut next, ids, id)?["groupId"] = to.clone();
                order_project(&mut next, ids, id, to.as_str().unwrap_or("unclassified"), before)?;
            }
            "reorderSections" => {
                let (mut all, mut wanted) = (section_ids(&next), strings(&command["ids"]));
                all.sort_unstable();
                wanted.sort_unstable();
                if command["ids"].as_array().map(Vec::len) != Some(all.len()) || all != wanted {
                    return Err("群組排序需包含全部群組且不可重複".into());
                }
                next.insert("sections".into(), command["ids"].clone());
            }
            "reorderProject" => {
                let section = text(command, "sectionId");
                if !section_ids(&next).iter().any(|id| id == section) {
                    return Err("群組不存在".into());
                }
                order_project(&mut next, ids, id, section, before)?;
            }
            "favorite" => {
                let project = project(&mut next, ids, id)?;
                project["favorite"] = flag(&command["value"])?;
            }
            "collapseSection" => {
                let section = text(command, "section");
                if !["favorites", "unclassified"].contains(&section) {
                    return Err("未知區塊".into());
                }
                next["collapsed"][section] = flag(&command["value"])?;
            }
            "layout" => {
                if let Some(width) = command.get("sidebarWidth") {
                    if !whole(width, 200.0, 360.0) {
                        return Err("欄寬需為 200～360".into());
                    }
                    next.insert("sidebarWidth".into(), width.clone());
                }
                if let Some(hidden) = command.get("sidebarHidden") {
                    next.insert("sidebarHidden".into(), flag(hidden)?);
                }
            }
            _ => return Err("不支援的側欄操作".into()),
        }
        self.commit(next)?;
        Ok(self.state())
    }
}

// The settings that are open, by the name open() gave them.
type Open = HashMap<String, Arc<Mutex<Settings>>>;
static OPEN: LazyLock<Mutex<Open>> = LazyLock::new(Mutex::default);

pub fn store(args: &Value) -> Result<Arc<Mutex<Settings>>, Failure> {
    store_by_id(text(args, "store"))
}

pub fn store_by_id(id: &str) -> Result<Arc<Mutex<Settings>>, Failure> {
    locked(&OPEN).get(id).cloned().ok_or_else(|| "the settings are not open".into())
}

/// Current UI locale of an open settings store, defaulting to zh-TW.
pub fn locale(store_id: &str) -> String {
    store_by_id(store_id)
        .ok()
        .and_then(|s| locked(&s).prefs.get("locale").and_then(Value::as_str).map(String::from))
        .filter(|l| !l.is_empty())
        .unwrap_or_else(|| "zh-TW".into())
}

/// Reads current workspace settings synchronized with the given linked project ids.
pub fn read(store_id: &str, ids: &[&str]) -> Result<Value, Failure> {
    let store = store_by_id(store_id)?;
    let mut settings = locked(&store);
    settings.read(ids)
}

/// Applies a validated workspace command to an open settings store.
pub fn update(store_id: &str, command: &Value, ids: &[&str]) -> Result<Value, Failure> {
    let store = store_by_id(store_id)?;
    let mut settings = locked(&store);
    settings.update(command, ids)
}

/// Applies a previewed settings package in replace mode (used by backup restore).
pub fn apply_package(store_id: &str, ids: &[&str], token: &str) -> Result<Value, Failure> {
    let store = store_by_id(store_id)?;
    let mut settings = locked(&store);
    settings.update(&json!({ "action": "applyPackage", "token": token, "mode": "replace" }), ids)
}

/// Reads a configured external program path from an open settings store.
pub fn get_program(store_id: &str, name: &str) -> Option<String> {
    store_by_id(store_id)
        .ok()
        .and_then(|s| locked(&s).prefs.get(name).and_then(Value::as_str).filter(|p| !p.is_empty()).map(String::from))
}

/// Sets or clears a configured external program path in an open settings store.
pub fn set_program(store_id: &str, name: &str, file: Option<&str>) -> Result<Value, Failure> {
    let store = store_by_id(store_id)?;
    let mut settings = locked(&store);
    settings.program(name, file)
}

/// R-381: the preferred languages for external metadata sources, falling back to UI locale.
pub fn source_languages(store_id: &str) -> Vec<String> {
    if let Ok(store) = store_by_id(store_id) {
        let s = locked(&store);
        let langs: Vec<String> = s
            .prefs
            .get("sourceLanguages")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(String::from))
            .collect();
        if !langs.is_empty() {
            return langs;
        }
        if let Some(loc) = s.prefs.get("locale").and_then(Value::as_str).filter(|l| !l.is_empty()) {
            return vec![loc.to_string()];
        }
    }
    vec!["zh-TW".into()]
}

/// R-308: records a completed game play session in an open settings store.
pub fn record_play(store_id: &str, folder: &str, started: f64, ended: f64) {
    if let Ok(store) = store_by_id(store_id) {
        let mut settings = locked(&store);
        let _ = settings.played(folder, started, ended);
    }
}

/// The linked projects a request names.
pub fn ids(args: &Value) -> Vec<&str> {
    strings(&args["ids"])
}

pub fn open(root: &Path, args: &Value) -> Result<Value, Failure> {
    let languages = args["languages"].is_array().then(|| strings(&args["languages"]));
    let settings = Settings::open(root, languages.as_deref())?;
    let (store, state) = (id(), settings.state());
    locked(&OPEN).insert(store.clone(), Arc::new(Mutex::new(settings)));
    Ok(json!({ "store": store, "state": state }))
}

/// The request "settings": one of read, played, program and update.
pub fn request(args: &Value) -> Result<Value, Failure> {
    let store = store(args)?;
    let mut settings = locked(&store);
    let ids = ids(args);
    match text(args, "do") {
        "read" => settings.read(&ids),
        "played" => {
            let time = |key: &str| args[key].as_f64().unwrap_or(0.0);
            settings.played(text(args, "folder"), time("started"), time("ended"))?;
            Ok(settings.state())
        }
        "program" => settings.program(text(args, "name"), args["file"].as_str()),
        // A text of its own: it may hold a package of any file, and only this request fails when that cannot be read.
        "update" => settings.update(&files::json(text(args, "command").as_bytes())?, &ids),
        _ => Err("unknown settings request".into()),
    }
}
