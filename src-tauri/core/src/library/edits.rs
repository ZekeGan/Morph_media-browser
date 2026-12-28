// Changes of one folder's record that the window asks for (R-646): reading places, the folder's type, the game page's
// buttons, its pictures and the values of its fields. Each reads the record as it is now, checks the change, writes
// it and reads the folder again. The request comes as the window sent
// it; what only the backend knows (a file's name) comes beside it.
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::record_files::save_folder;
use super::state::Row;
use super::Job;
use crate::host::{words, Failure};
use crate::records::export::word;
use crate::records::{array, cells, check, fields, truthy};
use crate::sources::values::{cut, length, trim};

const CONFLICT: &str = "版本衝突；還沒保存的修改保留，重新載入後比較";
/// src/shared/kind.ts
const KINDS: [&str; 5] = ["game", "book", "music", "video", "general"];
/// The game page's own buttons (src/shared/explorer.ts).
const EXTRAS: [&str; 3] = ["steam", "store", "save"];
/// The websites a record's values can come from (src/shared/sources.ts); "fanza" stays so old records can still remove its fields (R-672).
const SOURCES: [&str; 29] = [
    "eh",
    "exh",
    "hitomi",
    "nhentai",
    "bangumi",
    "anilist",
    "dlsite",
    "steam",
    "vndb",
    "itch",
    "musicbrainz",
    "openlibrary",
    "pixiv",
    "commons",
    "wikidata",
    "mangadex",
    "kitsu",
    "mangaupdates",
    "narou",
    "itunes",
    "deezer",
    "danbooru",
    "googlebooks",
    "booth",
    "kakuyomu",
    "tmdb",
    "steamgriddb",
    "fanza",
    "web",
];

/// What the window sees after a change: the folder read again, or a scan, when the change alters what it shows.
#[derive(PartialEq)]
enum Then {
    Refresh,
    Scan,
    Nothing,
}

/// The object (or list) a key holds; made when there is none (also for null, as `??=`). A record that holds something
/// else there is refused, as JavaScript's assignment into it failed.
pub(super) fn inner<'a>(value: &'a mut Value, key: &str, new: Value) -> Result<&'a mut Value, Failure> {
    if !value.is_object() {
        return Err("記錄格式不正確".into());
    }
    if value.get(key).is_none_or(Value::is_null) {
        value[key] = new.clone();
    }
    let found = &mut value[key];
    if found.is_object() != new.is_object() || found.is_array() != new.is_array() {
        return Err("記錄格式不正確".into());
    }
    Ok(found)
}

/// Takes a key away and keeps the order of the others, as `delete` does.
fn drop_key(value: &mut Value, key: &str) {
    if let Some(object) = value.as_object_mut() {
        object.shift_remove(key);
    }
}

/// Sets a key, or takes it away when the window left it out (a value JSON cannot hold).
fn put(value: &mut Value, key: &str, new: Option<&Value>) {
    match new {
        Some(new) => value[key] = new.clone(),
        None => drop_key(value, key),
    }
}

/// `a ?? b`
fn or<'a>(a: &'a Value, b: &'a Value) -> &'a Value {
    if a.is_null() {
        b
    } else {
        a
    }
}

/// A value used as the name of a key, as JavaScript turns it into one.
fn key_of(value: &Value) -> String {
    value.as_str().map_or_else(|| value.to_string(), str::to_string)
}

/// The game buttons of a project (gameActionTemplates).
pub(super) fn templates(project: Option<&Value>) -> Vec<Value> {
    match project.and_then(|project| project.get("actionTemplates")).filter(|known| !known.is_null()) {
        Some(known) => array(known).to_vec(),
        None => vec![json!({ "id": "default-launch-game", "label": "啟動遊戲", "kind": "exe", "color": "#168c77" })],
    }
}

/// The id of a Locale Emulator profile.
pub(super) fn locale_profile(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        text.split('-').map(str::len).eq([8, 4, 4, 4, 12])
            && text.bytes().all(|byte| byte == b'-' || byte.is_ascii_hexdigit())
    })
}

/// Arguments for a program: at most 100 texts of 10,000 characters, without a NUL.
pub(super) fn program_args(args: &Value) -> Option<&Vec<Value>> {
    args.as_array().filter(|list| {
        list.len() <= 100
            && list.iter().all(|arg| arg.as_str().is_some_and(|arg| length(arg) <= 10_000 && !arg.contains('\0')))
    })
}

/// The rows of a change of many folders: 1 to 1,000, each once.
fn rows_of(request: &Value) -> Result<&Vec<Value>, Failure> {
    let rows = request["rows"].as_array().filter(|rows| (1..=1000).contains(&rows.len()));
    let rows = rows.ok_or("批次範圍不合法")?;
    let mut ids: Vec<&Value> = rows.iter().map(|row| &row["rowId"]).collect();
    ids.sort_by_key(|id| id.to_string());
    ids.dedup();
    if ids.len() != rows.len() {
        return Err("批次範圍不合法".into());
    }
    Ok(rows)
}

/// A folder type, or null for "detect it".
fn folder_kind(request: &Value) -> Result<Option<&str>, Failure> {
    match request.get("kind") {
        Some(Value::Null) => Ok(None),
        Some(Value::String(kind)) if KINDS.contains(&kind.as_str()) => Ok(Some(kind)),
        _ => Err("資料夾類型不合法".into()),
    }
}

/// The values of a change of fields, at most 200 and each field once, and whether they are only this project's.
fn field_values<'a>(values: &'a Value, private: &Value) -> Result<(&'a [Value], bool), Failure> {
    let values = values.as_array().filter(|values| values.len() <= 200).ok_or("欄位更新不合法")?;
    let mut ids: Vec<String> = values.iter().map(|value| value["attributeId"].to_string()).collect();
    ids.sort();
    ids.dedup();
    match private {
        Value::Bool(private) if ids.len() == values.len() => Ok((values, *private)),
        _ => Err("欄位更新不合法".into()),
    }
}

fn set_kind(details: &mut Value, kind: Option<&str>) {
    match kind {
        Some(kind) => details["kind"] = json!(kind),
        None => drop_key(details, "kind"),
    }
}

/// The definition of a row's project, when it could be read.
pub(super) fn project_of(job: &Job, row: &Row) -> Option<Value> {
    let state = job.state();
    state.projects.iter().find(|linked| linked.id == row.project).and_then(|linked| linked.project.clone())
}

impl Job<'_> {
    /// One change of a folder's record. `revision`: the one the window saw. `file`: the name of the file the change is
    /// about, from the folder's file list.
    pub fn edit(&mut self, id: &str, revision: f64, request: &Value, file: &str) -> Result<(), Failure> {
        let then = match request["action"].as_str().unwrap_or("") {
            "attributes" => {
                // Checked before the folder is looked at.
                let (values, private) = field_values(&request["values"], &request["private"])?;
                let (row, record) = self.record(id, revision)?;
                self.attributes(&row, record, revision, values, private)?;
                Then::Refresh
            }
            "restoreAttribute" => self.restore_attribute(id, revision, request)?,
            "removeSource" => self.remove_source(id, revision, request)?,
            "cellImage" => self.cell_image(id, revision, request)?,
            _ => self.details(id, Some(revision), request, file)?,
        };
        match then {
            Then::Scan => self.scan(),
            Then::Refresh => self.reread(id),
            Then::Nothing => {}
        }
        Ok(())
    }

    /// A reading place, saved onto the record as it is now: leaving the reader twice in quick succession sends the second
    /// place before the window knows the revision the first one made (R-648).
    pub fn edit_now(&mut self, id: &str, request: &Value, file: &str) -> Result<(), Failure> {
        if self.details(id, None, request, file)? == Then::Scan {
            self.scan();
        } else {
            self.reread(id);
        }
        Ok(())
    }

    /// The same change of many folders, each on its own: one that cannot be written is told and the rest still change.
    /// Answers how many were saved and, for each that failed, its id and why.
    pub fn edit_many(&mut self, request: &Value) -> Result<Value, Failure> {
        let action = request["action"].as_str().unwrap_or("");
        if action == "folderKinds" {
            folder_kind(request)?;
        }
        let rows = rows_of(request)?;
        if action != "folderKinds"
            && !(action == "batch" && matches!(request["mode"].as_str(), Some("replace" | "add" | "remove")))
        {
            return Err("批次範圍不合法".into());
        }
        let (mut saved, mut failed) = (0, Vec::new());
        for item in rows {
            let id = item["rowId"].as_str().unwrap_or("");
            let revision = item["revision"].as_f64().unwrap_or(-1.0);
            let done = if action == "batch" {
                self.batch_value(id, revision, request)
            } else {
                self.details(id, Some(revision), request, "").map(|_| ())
            };
            match done {
                Ok(()) => saved += 1,
                Err(failure) => failed.push(json!([item["rowId"], failure.message])),
            }
        }
        // Taken in together: one after the other, each would go through the whole collection.
        self.library.refresh_all(rows.iter().filter_map(|item| item["rowId"].as_str()));
        Ok(json!({ "saved": saved, "failed": failed }))
    }

    /// A folder's record whose revision is still the one the window saw, about to be changed.
    pub(super) fn record(&self, id: &str, revision: f64) -> Result<(Arc<Row>, Value), Failure> {
        let (row, record) = self.checked_record(id, true)?;
        if record["revision"].as_f64() != Some(revision) {
            return Err(CONFLICT.into());
        }
        Ok((row, record))
    }

    /// A change of the folder's details. Nothing is written when it changes nothing (R-474: the reader saving the place it
    /// opened at). `revision`: none for the record as it is now.
    fn details(&mut self, id: &str, revision: Option<f64>, request: &Value, file: &str) -> Result<Then, Failure> {
        let action = request["action"].as_str().unwrap_or("");
        // What is checked before the record is read.
        let mut then = Then::Refresh;
        match action {
            "folderKind" | "folderKinds" => {
                folder_kind(request)?;
            }
            "boundary" => {
                let state = request["state"].as_str().unwrap_or("");
                let tool = request.get("tool");
                if !matches!(state, "root" | "candidate" | "not-game") || tool.is_some_and(|tool| !tool.is_boolean()) {
                    return Err("遊戲保護設定不正確".into());
                }
                then = Then::Scan;
            }
            "actionVisible" if !request["visible"].is_boolean() => return Err("任務版型不存在".into()),
            "volumeProgress" => {
                let lower = file.to_lowercase();
                if ![".cbz", ".cbr", ".cb7", ".zip"].iter().any(|end| lower.ends_with(end)) {
                    return Err("不是漫畫壓縮檔".into());
                }
                let whole = |value: &Value| value.as_f64().filter(|number| number.fract() == 0.0);
                match (whole(&request["page"]), whole(&request["total"])) {
                    (Some(_), Some(total)) if total >= 1.0 => {}
                    _ => return Err("閱讀頁碼不合法".into()),
                }
            }
            "targetArgs" if program_args(&request["args"]).is_none() => return Err("參數不合法".into()),
            _ => {}
        }
        let (row, mut record) = self.checked_record(id, true)?;
        let revision = revision.unwrap_or_else(|| record["revision"].as_f64().unwrap_or(-1.0));
        if record["revision"].as_f64() != Some(revision) {
            return Err(CONFLICT.into());
        }
        let before = record.clone();
        let assets = record["assets"].clone();
        let project = matches!(action, "actionVisible").then(|| project_of(self, &row)).flatten();
        let d = inner(&mut record, "details", json!({ "schemaVersion": 1 }))?;
        if !d.is_object() {
            return Err("資料夾詳細資料格式不正確".into());
        }
        match action {
            "subtitleTrack" => {
                // R-432: the name and language are kept as text with size caps; the record check rejects anything else.
                let text = |key: &str, max: usize| {
                    request[key].as_str().map(|text| cut(trim(text), max).to_string()).filter(|text| !text.is_empty())
                };
                let (name, language) = (text("name", 200), text("language", 35));
                if name.is_some() || language.is_some() {
                    let mut track = json!({});
                    if let Some(name) = name {
                        track["name"] = json!(name);
                    }
                    if let Some(language) = language {
                        track["language"] = json!(language);
                    }
                    d["subtitleTrack"] = track;
                } else {
                    drop_key(d, "subtitleTrack");
                }
            }
            "reading" => put(d, "reading", request.get("prefs")),
            "folderKind" | "folderKinds" => {
                let kind = folder_kind(request)?;
                set_kind(d, kind);
                // R-380: a folder made a game by hand is a game main folder too, so this one choice brings up the game
                // page. It writes what "mark as game main folder" writes and keeps what detection found. Several
                // folders at once only get the type, so a wide selection cannot turn a whole shelf into main folders.
                if action == "folderKind" && kind == Some("game") {
                    if d["boundary"]["state"] != "root" {
                        let detected = row.boundary.clone().unwrap_or(Value::Null);
                        d["boundary"] = json!({
                            "state": "root",
                            "engines": or(&d["boundary"]["engines"], or(&detected["engines"], &json!([]))),
                            "evidence": or(&d["boundary"]["evidence"], or(&detected["evidence"], &json!(["使用者指定"]))),
                        });
                        // A new main folder changes what the scan shows of it and inside it.
                        then = Then::Scan;
                    }
                    // R-457: a tool chosen as a game becomes a game (still the same protected ROOT).
                    if d["boundary"]["role"] == "tool" {
                        drop_key(&mut d["boundary"], "role");
                    }
                }
            }
            "playback" => {
                let place = key_of(&request["fileId"]);
                let mut entry = match d.get("playback").and_then(|known| known.get(&place)) {
                    Some(known) if !known.is_null() => known.clone(),
                    _ => json!({ "time": 0 }),
                };
                if !entry.is_object() {
                    return Err("播放位置不合法".into());
                }
                put(&mut entry, "time", request.get("time"));
                if let Some(subtitle) = request.get("subtitle") {
                    entry["subtitle"] = subtitle.clone();
                }
                if truthy(&request["settings"]) {
                    if !truthy(&request["subtitle"]) {
                        return Err("字幕來源未指定".into());
                    }
                    let settings = inner(&mut entry, "settings", json!({}))?;
                    let subtitle = key_of(&request["subtitle"]);
                    // A record whose settings are not an object is refused, as before; __proto__ was never written.
                    if !settings.is_object() {
                        return Err("字幕設定不合法".into());
                    }
                    if subtitle != "__proto__" {
                        settings[subtitle] = request["settings"].clone();
                    }
                }
                let playback = inner(d, "playback", json!({}))?;
                if !playback.is_object() {
                    return Err("播放位置不合法".into());
                }
                playback[place] = entry;
            }
            "boundary" => {
                let detected = row.boundary.clone().unwrap_or(Value::Null);
                let mut boundary = json!({
                    "state": request["state"],
                    "engines": or(&d["boundary"]["engines"], or(&detected["engines"], &json!([]))),
                    "evidence": or(&d["boundary"]["evidence"], or(&detected["evidence"], &json!(["使用者指定"]))),
                });
                // R-457: only a ROOT can be a tool; confirming it as a game or not-game drops the role.
                if request["state"] == "root" && request["tool"] == true {
                    boundary["role"] = json!("tool");
                }
                d["boundary"] = boundary;
            }
            "banner" => {
                if !array(&assets).iter().any(|asset| asset["assetId"] == request["assetId"]) {
                    return Err("圖片不屬於此資料夾".into());
                }
                put(d, "bannerAssetId", request.get("assetId"));
            }
            "actionVisible" => {
                let id = request["templateId"].as_str();
                let visible = request["visible"] == true;
                // R-315: the game page's own buttons are opt-in, kept as the list of extras shown.
                if let Some(extra) = EXTRAS.iter().find(|name| id == Some(&format!("extra-{name}"))) {
                    let mut shown: Vec<Value> = Vec::new();
                    for name in array(&d["shownExtras"]) {
                        if !shown.contains(name) {
                            shown.push(name.clone());
                        }
                    }
                    shown.retain(|name| visible || name != extra);
                    if visible && !shown.contains(&json!(extra)) {
                        shown.push(json!(extra));
                    }
                    let shown: Vec<&str> = EXTRAS.into_iter().filter(|name| shown.contains(&json!(name))).collect();
                    if shown.is_empty() {
                        drop_key(d, "shownExtras");
                    } else {
                        d["shownExtras"] = json!(shown);
                    }
                } else {
                    if project.is_none()
                        || !templates(project.as_ref()).iter().any(|known| known["id"] == request["templateId"])
                    {
                        return Err("任務版型不存在".into());
                    }
                    let mut hidden: Vec<Value> = Vec::new();
                    for known in array(&d["hiddenActions"]) {
                        if !hidden.contains(known) {
                            hidden.push(known.clone());
                        }
                    }
                    if visible {
                        hidden.retain(|known| *known != request["templateId"]);
                    } else if !hidden.contains(&request["templateId"]) {
                        hidden.push(request["templateId"].clone());
                    }
                    if hidden.is_empty() {
                        drop_key(d, "hiddenActions");
                    } else {
                        d["hiddenActions"] = json!(hidden);
                    }
                }
            }
            "chooseSaveFolder" if request["clear"] == true => drop_key(d, "saveFolder"),
            // The folder the backend checked after it was chosen (a request it makes, not the window's).
            "saveFolder" => put(d, "saveFolder", request.get("folder")),
            "novelProgress" => {
                // Only the known fields are kept; anything else the window sent is dropped.
                let progress =
                    request.get("progress").filter(|progress| progress.is_object()).ok_or("閱讀進度不合法")?;
                let mut place = json!({});
                for key in ["chapter", "position", "percent", "updated"] {
                    put(&mut place, key, progress.get(key));
                }
                if let Some(marks) = progress["bookmarks"].as_array() {
                    let marks = marks.iter().map(|mark| {
                        let mut kept = json!({});
                        for key in ["chapter", "position", "label"] {
                            put(&mut kept, key, mark.get(key).filter(|_| mark.is_object()));
                        }
                        kept
                    });
                    place["bookmarks"] = json!(marks.collect::<Vec<_>>());
                }
                copied(d, "novels")[file] = place;
            }
            "volumeProgress" => {
                let total = request["total"].as_f64().unwrap_or(1.0);
                let page = request["page"].as_f64().unwrap_or(0.0).clamp(0.0, total - 1.0);
                copied(d, "volumes")[file] =
                    json!({ "page": page as i64, "total": total as i64, "updated": crate::settings::now() });
                // The settings are the folder's, shared by every archive in it; the page is this archive's own.
                if truthy(&request["prefs"]) {
                    let mut settings = match &request["prefs"] {
                        Value::Object(prefs) => prefs.clone(),
                        _ => Map::new(),
                    };
                    settings.shift_remove("page");
                    settings.shift_remove("mode");
                    for key in ["page", "mode"] {
                        if let Some(kept) = d.get("reading").and_then(|reading| reading.get(key)) {
                            settings.insert(key.into(), kept.clone());
                        }
                    }
                    d["reading"] = Value::Object(settings);
                }
            }
            "targetLocale" => {
                let target = d.get_mut("targets").and_then(|targets| targets.get_mut(key_of(&request["templateId"])));
                let target =
                    target.filter(|target| target["kind"] == "exe").ok_or("只有 EXE 操作可以用日文語系啟動")?;
                if request["value"] == true || locale_profile(&request["value"]) {
                    target["localeEmulator"] = request["value"].clone();
                } else {
                    drop_key(target, "localeEmulator");
                }
            }
            "targetArgs" => {
                let target = d.get_mut("targets").and_then(|targets| targets.get_mut(key_of(&request["templateId"])));
                let target = target.filter(|target| matches!(target["kind"].as_str(), Some("exe" | "file-app")));
                target.ok_or("只有程式操作可以設定啟動參數")?["args"] = request["args"].clone();
            }
            "unbindTarget" => {
                let id = key_of(&request["templateId"]);
                if let Some(targets) = d.get_mut("targets").and_then(Value::as_object_mut) {
                    if targets.shift_remove(&id).is_some() && targets.is_empty() {
                        drop_key(d, "targets");
                    }
                }
                if let Some(hidden) = d.get_mut("hiddenActions").and_then(Value::as_array_mut) {
                    hidden.retain(|known| *known != request["templateId"]);
                    if hidden.is_empty() {
                        drop_key(d, "hiddenActions");
                    }
                }
            }
            _ => return Err("不支援的操作".into()),
        }
        check::details(&record["details"])?;
        if record != before {
            save_folder(&row.path, record, revision, self.hide, true)?;
        }
        Ok(then)
    }

    /// A value of a field, checked as the window's form checks it.
    pub(super) fn check_value(value: &Value, record: &Value) -> Result<(), Failure> {
        let id = value["attributeId"].as_str().filter(|id| id.len() <= 100 && word(id));
        let name = value["key"].as_str().filter(|name| length(name) <= 100);
        if id.is_none() || name.is_none() {
            return Err("欄位身分不合法".into());
        }
        let kind = value["type"].as_str().unwrap_or("");
        if !value.get("value").is_some_and(|known| fields::valid_value(kind, known)) {
            let kind = value["type"].as_str().map_or_else(|| value["type"].to_string(), str::to_string);
            return Err(words("欄位 {0} 的值與格式 {1} 不符", &[name.unwrap_or(""), &kind]));
        }
        let old = array(&record["attributes"]).iter().find(|old| old["attributeId"] == value["attributeId"]);
        if old.is_some_and(|old| {
            old["type"] != value["type"] && !fields::date_or_text(old["type"].as_str().unwrap_or(""), kind)
        }) {
            return Err("不能改變既有欄位的格式".into());
        }
        Ok(())
    }

    /// Values of fields typed by hand, shared by every project or only this one's (`private`).
    fn attributes(
        &self,
        row: &Row,
        mut record: Value,
        revision: f64,
        values: &[Value],
        private: bool,
    ) -> Result<(), Failure> {
        let project = self.linked(&row.project)?;
        let bindings = array(&project.definition()["fieldBindings"]);
        let binding_of = |id: &Value| bindings.iter().find(|field| field["attributeId"] == *id);
        // A field of the project, or one the record has: the record's own name and type count.
        let allowed = |id: &Value| -> Option<(Value, Value)> {
            let own = array(&record["attributes"]).iter().rfind(|known| known["attributeId"] == *id);
            match own {
                Some(own) => Some((own["key"].clone(), own["type"].clone())),
                None => binding_of(id).map(|field| (field["alias"].clone(), field["type"].clone())),
            }
        };
        let mut target = if private {
            array(&record["projectOverrides"][&row.project]).to_vec()
        } else {
            array(&record["attributes"]).to_vec()
        };
        for value in values {
            Self::check_value(value, &record)?;
            let defined = binding_of(&value["attributeId"]);
            // A value is saved with the type it already has, or with the project's type for the field: a field switched
            // between text and date saves new values with its current type (R-240).
            let Some((name, kind)) = allowed(&value["attributeId"]) else {
                return Err("欄位不存在或格式不符".into());
            };
            if kind != value["type"] && defined.map(|field| &field["type"]) != Some(&value["type"]) {
                return Err("欄位不存在或格式不符".into());
            }
            if value["type"] == "enum" {
                let options = defined.and_then(|field| field["options"].as_array());
                let listed =
                    value["value"].is_null() || options.is_none_or(|options| options.contains(&value["value"]));
                if !listed {
                    return Err("單選值不在選項內".into());
                }
            }
            let old = target.iter().find(|old| old["attributeId"] == value["attributeId"]).cloned();
            if let Some(old) = &old {
                let (was, now) = (old["type"].as_str().unwrap_or(""), value["type"].as_str().unwrap_or(""));
                if old["type"] != value["type"] && !fields::date_or_text(was, now) {
                    return Err("只在這個專案的值格式不符".into());
                }
            }
            let mut new = value.clone();
            new["key"] = if name.is_null() { json!("") } else { name };
            new["source"] = json!("manual");
            drop_key(&mut new, "sourceRecord");
            // R-538: a shared value imported from a website keeps where it came from and its original value when it is
            // changed by hand, as long as that original value still fits the field's type.
            if let Some(origin) =
                old.as_ref().filter(|_| !private).and_then(|old| old.get("sourceRecord")).filter(|known| truthy(known))
            {
                let old = old.as_ref().unwrap();
                let kind = new["type"].as_str().unwrap_or("");
                if old["source"] != "manual" {
                    if let Some(was) = old.get("value").filter(|was| fields::valid_value(kind, was)) {
                        let mut origin = origin.clone();
                        origin["originalValue"] = was.clone();
                        new["sourceRecord"] = origin;
                    }
                } else if origin.get("originalValue").is_some_and(|original| fields::valid_value(kind, original)) {
                    new["sourceRecord"] = origin.clone();
                }
            }
            match target.iter().position(|known| known["attributeId"] == value["attributeId"]) {
                Some(at) => target[at] = new,
                None => target.push(new),
            }
        }
        if private {
            inner(&mut record, "projectOverrides", json!({}))?[&row.project] = json!(target);
        } else {
            record["attributes"] = json!(target);
        }
        save_folder(&row.path, record, revision, self.hide, true)
    }

    /// R-538: a website's value changed by hand goes back to what the website said.
    fn restore_attribute(&self, id: &str, revision: f64, request: &Value) -> Result<Then, Failure> {
        let (row, mut record) = self.record(id, revision)?;
        let at = array(&record["attributes"]).iter().position(|known| known["attributeId"] == request["attributeId"]);
        let Some(at) = at else {
            return Err("沒有可恢復的來源值".into());
        };
        let old = record["attributes"][at].clone();
        let mut origin = old["sourceRecord"].clone();
        if old["source"] != "manual" || !truthy(&origin) || origin.get("originalValue").is_none() {
            return Err("沒有可恢復的來源值".into());
        }
        let original = origin.as_object_mut().and_then(|origin| origin.shift_remove("originalValue"));
        let mut restored = old;
        put(&mut restored, "value", original.as_ref());
        restored["source"] = match origin["url"].as_str() {
            Some(url) if length(url) <= 100 => json!(url),
            _ => origin["provider"].clone(),
        };
        restored["sourceRecord"] = origin;
        Self::check_value(&restored, &record)?;
        record["attributes"][at] = restored;
        save_folder(&row.path, record, revision, self.hide, true)?;
        Ok(Then::Refresh)
    }

    /// R-339 / R-538: a known website's own fields (its id prefix) go, but not values changed by hand; those lose what the
    /// website said, so no copy of it stays behind.
    fn remove_source(&self, id: &str, revision: f64, request: &Value) -> Result<Then, Failure> {
        let provider =
            request["provider"].as_str().filter(|provider| SOURCES.contains(provider)).ok_or("來源不存在")?;
        let (row, mut record) = self.record(id, revision)?;
        let prefix = format!("{provider}-");
        let mut changed = false;
        let mut kept = Vec::new();
        for value in array(&record["attributes"]) {
            if !value["attributeId"].as_str().is_some_and(|id| id.starts_with(&prefix)) {
                kept.push(value.clone());
            } else if value["source"] == "manual" {
                let mut value = value.clone();
                if value.get("sourceRecord").is_some_and(truthy) {
                    drop_key(&mut value, "sourceRecord");
                    changed = true;
                }
                kept.push(value);
            } else {
                changed = true;
            }
        }
        if !changed {
            return Ok(Then::Nothing);
        }
        record["attributes"] = json!(kept);
        save_folder(&row.path, record, revision, self.hide, true)?;
        Ok(Then::Refresh)
    }

    /// The picture a picture component of the layout shows in this folder; null for none of its own.
    fn cell_image(&self, id: &str, revision: f64, request: &Value) -> Result<Then, Failure> {
        let (row, mut record) = self.record(id, revision)?;
        let project = self.linked(&row.project)?;
        let cell = cells::pictures(project.definition()).into_iter().find(|cell| cell["cellId"] == request["cellId"]);
        let asset = request.get("assetId");
        let known = |asset: &Value| array(&record["assets"]).iter().any(|known| known["assetId"] == *asset);
        let (Some(cell), Some(asset)) = (cell, asset.filter(|asset| asset.is_null() || known(asset))) else {
            return Err("圖片組件或圖片不存在".into());
        };
        let place = key_of(or(&cell["attributeId"], &cell["cellId"]));
        let details = inner(&mut record, "details", json!({ "schemaVersion": 1 }))?;
        let pictures = inner(details, "cellImages", json!({}))?;
        if asset.is_null() {
            drop_key(pictures, &place);
        } else {
            pictures[place] = asset.clone();
        }
        save_folder(&row.path, record, revision, self.hide, true)?;
        Ok(Then::Refresh)
    }

    /// One folder of a change of a field's value in many folders; tags may also be added or taken away.
    fn batch_value(&self, id: &str, revision: f64, request: &Value) -> Result<(), Failure> {
        let (row, record) = self.record(id, revision)?;
        let project = self.linked(&row.project)?;
        let field = array(&project.definition()["fieldBindings"])
            .iter()
            .find(|field| field["attributeId"] == request["attributeId"])
            .cloned()
            .ok_or("專案未配置欄位")?;
        let mode = request["mode"].as_str().unwrap_or("");
        let mut value = request.get("value").cloned();
        if field["type"] == "tags" && mode != "replace" {
            let given = request["value"].as_array().ok_or("標籤應為清單")?;
            let old = array(&record["attributes"]).iter().find(|known| known["attributeId"] == field["attributeId"]);
            let old = old.map_or(&Value::Null, |old| &old["value"]);
            let old = if old.is_null() { &[][..] } else { old.as_array().ok_or("格式衝突")? };
            let mut tags: Vec<Value> = Vec::new();
            if mode == "add" {
                for tag in old.iter().chain(given) {
                    if !tags.contains(tag) {
                        tags.push(tag.clone());
                    }
                }
            } else {
                tags = old.iter().filter(|tag| !given.contains(tag)).cloned().collect();
            }
            value = Some(json!(tags));
        } else if mode != "replace" {
            return Err("只有標籤支援新增／移除".into());
        }
        // In the order the window's form writes a value.
        let mut new = json!({ "attributeId": field["attributeId"], "key": field["alias"], "type": field["type"] });
        put(&mut new, "value", value.as_ref());
        new["source"] = json!("manual");
        put(&mut new, "key", field.get("alias"));
        self.attributes(&row, record, revision, &[new], false)
    }
}

/// A map of the details with one entry about to be replaced: the others are kept as they are.
fn copied<'a>(details: &'a mut Value, key: &str) -> &'a mut Value {
    if !details.get(key).is_some_and(Value::is_object) {
        details[key] = json!({});
    }
    &mut details[key]
}
