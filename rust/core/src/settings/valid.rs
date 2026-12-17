// What a settings file may hold. Whatever comes from a file, a settings package or the window passes here before it is kept; what
// is not known here stays as it is. The lists are those of src/shared, checked by tests/workspace.test.ts.
use std::collections::HashSet;

use serde_json::{Map, Value};

use super::format::{not_newer, Format};
use crate::folder::ends;
use crate::host::Failure;
use crate::sources::values::{length, trim};

const LOCALES: [&str; 5] = ["zh-TW", "ja", "zh-CN", "en", "es"];
const THEMES: [&str; 3] = ["dark", "glass", "paper"];
const PLAY_ORDERS: [&str; 4] = ["stop", "next", "all", "one"];
const FOLDER_KINDS: [&str; 5] = ["game", "book", "music", "video", "general"];
const SEARCH_SOURCES: [&str; 9] =
    ["vndb", "musicbrainz", "anilist", "bangumi", "steam", "tmdb", "dlsite", "fanza", "nhentai"];
const VIEWS: [&str; 3] = ["CARD", "TABLE", "TREE"];
const SCOPES: [&str; 2] = ["current", "descendants"];
const MAX_PROJECTS: usize = 50_000;

type Object = Map<String, Value>;

fn one_of(value: &Value, known: &[&str]) -> bool {
    value.as_str().is_some_and(|text| known.contains(&text))
}

pub fn locale(value: &Value) -> bool {
    one_of(value, &LOCALES)
}

pub fn theme(value: &Value) -> bool {
    one_of(value, &THEMES)
}

pub fn play_order(value: &Value) -> bool {
    one_of(value, &PLAY_ORDERS)
}

pub fn folder_kind(value: &Value) -> bool {
    one_of(value, &FOLDER_KINDS)
}

fn different(list: &[Value]) -> bool {
    let mut seen = HashSet::new();
    list.iter().all(|value| value.as_str().is_some_and(|text| seen.insert(text)))
}

fn known_list(value: &Value, known: &[&str], most: usize) -> bool {
    value.as_array().is_some_and(|list| {
        list.len() <= most && list.iter().all(|value| one_of(value, known)) && different(list)
    })
}

/// R-381: up to five different interface languages; none means "follow the interface".
pub fn languages(value: &Value) -> bool {
    known_list(value, &LOCALES, 5)
}

/// R-424: known search sources; none is kept too (the user ticked nothing).
pub fn search_sources(value: &Value) -> bool {
    known_list(value, &SEARCH_SOURCES, SEARCH_SOURCES.len())
}

/// The identity of a project, a group or a field.
pub fn key(text: &str) -> bool {
    (1..=100).contains(&text.len())
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && !["__proto__", "constructor", "prototype"].contains(&text)
}

fn is_key(value: &Value) -> bool {
    value.as_str().is_some_and(key)
}

/// A whole number between the two.
pub fn whole(value: &Value, least: f64, most: f64) -> bool {
    value.as_f64().is_some_and(|float| float.fract() == 0.0 && (least..=most).contains(&float))
}

const ANY: f64 = 9_007_199_254_740_991.0;

pub fn group_name(value: &Value) -> Result<&str, Failure> {
    let name = value.as_str().unwrap_or("");
    if trim(name).is_empty() || length(trim(name)) > 60 || name.chars().any(|c| c < ' ') {
        return Err("群組名稱需為 1～60 個字，不能含控制字元".into());
    }
    Ok(trim(name))
}

// As Windows understands a whole path: from a drive's or a share's start.
fn absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    let slash = |at: usize| matches!(bytes.get(at), Some(b'\\' | b'/'));
    slash(0) || (bytes.first().is_some_and(u8::is_ascii_alphabetic) && bytes.get(1) == Some(&b':') && slash(2))
}

fn program(value: &Value, right: impl Fn(&str) -> bool) -> bool {
    value.as_str().is_some_and(|path| absolute(path) && length(path) <= 4000 && right(path))
}

// The value is missing, or it is right. JavaScript's undefined is a missing key; null is a value.
fn may(object: &Object, key: &str, right: impl Fn(&Value) -> bool) -> bool {
    object.get(key).is_none_or(right)
}

fn entries(value: &Value, right: impl Fn(&str, &Value) -> bool) -> bool {
    value.as_object().is_some_and(|object| object.iter().all(|(key, value)| right(key, value)))
}

fn text_up_to(value: &Value, most: usize) -> bool {
    value.as_str().is_some_and(|text| length(text) <= most)
}

fn scroll(value: &Value) -> bool {
    value.as_f64().is_some_and(|float| (0.0..1e9).contains(&float))
}

fn keys(value: &Value, most: usize) -> bool {
    value.as_array().is_some_and(|list| list.len() <= most && different(list) && list.iter().all(is_key))
}

// A time as toISOString writes it: 2026-12-17T04:05:06.789Z.
fn time(value: &Value) -> bool {
    let Some(text) = value.as_str() else { return false };
    let shape = "0000-00-00T00:00:00.000Z";
    if text.len() != shape.len()
        || !text.bytes().zip(shape.bytes()).all(|(c, p)| if p == b'0' { c.is_ascii_digit() } else { c == p })
    {
        return false;
    }
    let part = |from: usize| text[from..from + 2].parse::<u32>().unwrap_or(0);
    (1..=12).contains(&part(5)) && (1..=31).contains(&part(8)) && part(11) < 24 && part(14) < 60 && part(17) < 60
}

fn media(value: &Value) -> bool {
    value.as_object().is_some_and(|media| {
        may(media, "scope", |v| one_of(v, &SCOPES))
            && may(media, "filter", |v| one_of(v, &["all", "video", "image", "audio", "other"]))
            && may(media, "view", |v| one_of(v, &["masonry", "tiles", "list"]))
            && may(media, "grouped", Value::is_boolean)
            && may(media, "sort", |sort| {
                one_of(&sort["field"], &["name", "kind", "size", "modified"]) && sort["asc"].is_boolean()
            })
    })
}

fn sort_keys(value: &Value) -> bool {
    value.as_array().is_some_and(|list| {
        list.len() <= 5
            && list.iter().all(|sort| {
                text_up_to(&sort["field"], 300) && sort["field"] != "" && sort["asc"].is_boolean()
            })
    })
}

fn browse_error(b: &Object) -> Option<&'static str> {
    let has = |key: &str, right: &dyn Fn(&Value) -> bool| b.get(key).is_some_and(right);
    let basics = has("mode", &|v| one_of(v, &VIEWS))
        && has("location", &|v| text_up_to(v, 10_000))
        && has("panelWidth", &|v| whole(v, 280.0, 1000.0))
        && has("widths", &|v| entries(v, |id, width| key(id) && whole(width, 80.0, 1000.0)))
        && may(b, "scroll", scroll)
        && may(b, "viewport", |v| {
            let number = |key: &str| v[key].as_f64();
            number("x").is_some()
                && number("y").is_some()
                && number("zoom").is_some_and(|zoom| (0.05..=4.0).contains(&zoom))
        });
    if !basics {
        return Some("瀏覽設定不合法");
    }
    let files = may(b, "contentMode", |v| one_of(v, &["folders", "files"]))
        && may(b, "filePresentation", |v| one_of(v, &["tiles", "groups", "list"]))
        && may(b, "fileScope", |v| one_of(v, &SCOPES))
        && may(b, "sortKeys", sort_keys)
        && ["foldersFirst", "treeCards", "cardMasonry"].iter().all(|key| may(b, key, Value::is_boolean))
        && may(b, "media", media);
    if !files {
        return Some("檔案總覽偏好不合法");
    }
    if !may(b, "scrolls", |v| entries(v, |view, value| VIEWS.contains(&view) && scroll(value))) {
        return Some("捲動位置不合法");
    }
    let panel = ["panelVisible", "panelAuto", "settingsDock"].iter().all(|key| may(b, key, Value::is_boolean))
        && may(b, "detailId", is_key)
        && may(b, "locations", |v| entries(v, |view, at| VIEWS.contains(&view) && text_up_to(at, 10_000)));
    if !panel {
        return Some("瀏覽位置或內容面板設定不合法");
    }
    if !may(b, "treeCollapsed", |v| keys(v, MAX_PROJECTS)) {
        return Some("樹狀收合設定不合法");
    }
    let name = |v: &Value| v.as_array().is_some_and(|list| list.iter().any(|column| column == "name"));
    if !may(b, "hiddenColumns", |v| keys(v, 1002) && !name(v)) {
        return Some("表格欄位顯示不合法");
    }
    (!may(b, "columnOrder", |v| keys(v, 1003))).then_some("表格欄位順序不合法")
}

/// Whole settings, as they are in workspace-ui.json.
pub fn settings(value: Value, format: &Format) -> Result<Object, Failure> {
    not_newer(format, &value)?;
    match value {
        Value::Object(prefs) => check(&prefs, format).map(|()| prefs),
        _ => Err("側欄設定格式不合法".into()),
    }
}

fn check(v: &Object, format: &Format) -> Result<(), Failure> {
    let at = |key: &str| v.get(key).unwrap_or(&Value::Null);
    let (groups, projects) = (at("groups").as_array(), at("projects").as_object());
    let frame = whole(at("schemaVersion"), format.version, format.version)
        && whole(at("revision"), 0.0, ANY)
        && whole(at("nextOrder"), 1.0, ANY)
        && whole(at("sidebarWidth"), 200.0, 360.0)
        && at("sidebarHidden").is_boolean()
        && at("collapsed")["favorites"].is_boolean()
        && at("collapsed")["recent"].is_boolean();
    let (Some(groups), Some(projects), true) = (groups, projects, frame) else {
        return Err("側欄設定格式不合法".into());
    };
    let mut group_ok = groups.len() <= 1000 && projects.len() <= MAX_PROJECTS;
    for group in groups {
        group_ok = group_ok
            && is_key(&group["id"])
            && group["name"].is_string()
            && group_name(&group["name"])? == group["name"]
            && group["collapsed"].is_boolean();
    }
    let wrong = |text: &str| Err(text.into());
    if !group_ok {
        return wrong("側欄設定格式不合法");
    }
    if !may(v, "theme", theme) {
        return wrong("主題設定不合法");
    }
    if !may(v, "locale", locale) {
        return wrong("語言設定不合法");
    }
    if !may(v, "sourceLanguages", languages) {
        return wrong("來源語言設定不合法");
    }
    if !may(v, "searchSources", |v| entries(v, |kind, list| FOLDER_KINDS.contains(&kind) && search_sources(list))) {
        return wrong("來源搜尋設定不合法");
    }
    if !may(v, "videoAudio", |v| {
        v["volume"].as_f64().is_some_and(|volume| (0.0..=1.0).contains(&volume)) && v["muted"].is_boolean()
    }) {
        return wrong("影片音量設定不合法");
    }
    if !may(v, "playOrder", play_order) {
        return wrong("播放順序設定不合法");
    }
    let name = |path: &str| {
        let path = path.trim_end_matches(['\\', '/']);
        path.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase()
    };
    if !may(v, "localeEmulator", |v| program(v, |path| name(path) == "leproc.exe")) {
        return wrong("Locale Emulator 路徑不合法");
    }
    if !may(v, "flashPlayer", |v| program(v, |path| ends(path, &[".exe"]))) {
        return wrong("Flash 播放器路徑不合法");
    }
    // A program on a network share is not taken from the saved settings.
    let share = |path: &str| path.starts_with(['\\', '/']) && path[1..].starts_with(['\\', '/']);
    if !may(v, "videoPlayer", |v| program(v, |path| ends(path, &[".exe"]) && !share(path))) {
        return wrong("外部影片播放器路徑不合法");
    }
    if !may(v, "playtime", |v| {
        entries(v, |id, played| {
            key(id) && whole(&played["total"], 0.0, ANY) && whole(&played["count"], 1.0, ANY) && time(&played["last"])
        }) && v.as_object().is_some_and(|all| all.len() <= 100_000)
    }) {
        return wrong("遊玩時間紀錄不合法");
    }
    let ids: HashSet<&str> = groups.iter().filter_map(|group| group["id"].as_str()).collect();
    let names: HashSet<String> =
        groups.iter().filter_map(|group| Some(group["name"].as_str()?.to_lowercase())).collect();
    let next = at("nextOrder").as_f64().unwrap_or(0.0);
    let placed = |id: &str, project: &Value| {
        let group = project.get("groupId");
        key(id)
            && group.is_some_and(|group| group.is_null() || group.as_str().is_some_and(|id| ids.contains(id)))
            && project["favorite"].is_boolean()
            && whole(&project["addedOrder"], 1.0, ANY)
            && project["addedOrder"].as_f64() < Some(next)
    };
    if ids.len() != groups.len()
        || names.len() != groups.len()
        || !projects.iter().all(|(id, project)| placed(id, project))
    {
        return wrong("側欄群組或專案的資料不正確");
    }
    if at("collapsed").get("unclassified").is_some_and(|v| !v.is_boolean()) {
        return wrong("未分類設定不合法");
    }
    let section = |id: &Value| {
        id.as_str().is_some_and(|id| id == "favorites" || id == "unclassified" || ids.contains(id))
    };
    if !may(v, "sections", |v| v.as_array().is_some_and(|list| different(list) && list.iter().all(section))) {
        return wrong("群組順序不合法");
    }
    if !may(v, "projectOrder", |v| entries(v, |id, list| key(id) && keys(list, MAX_PROJECTS))) {
        return wrong("專案順序不合法");
    }
    let Some(browse) = v.get("browse") else { return Ok(()) };
    let Some(browse) = browse.as_object() else { return wrong("瀏覽設定不合法") };
    for (id, one) in browse {
        let problem = match one.as_object() {
            Some(one) if key(id) => browse_error(one),
            _ => Some("瀏覽設定不合法"),
        };
        if let Some(problem) = problem {
            return wrong(problem);
        }
    }
    Ok(())
}
