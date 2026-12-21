// What a folder's and a project's record may hold (tests/support/modelValidation.ts has the same rules, compared by tests/record-rules.test.ts). A record that does not pass is never
// used and never written over. What is not known here stays as it is.
use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use serde_json::Value;

use super::cells::{self, LAYOUTS, PANELS};
use super::export::{picture, subtitle};
use super::{array, fields, truthy};
use crate::folder::ends;
use crate::format::{not_newer, DETAILS, FOLDER, PROJECT};
use crate::host::Failure;
use crate::json;
use crate::query;
use crate::shape::{different, entries, folder_kind, is_key, key, one_of, text_up_to, whole, ANY};
use crate::sources::values::{length, trim};

// The type a field component shows.
const FIELD_CELLS: [(&str, &str); 8] = [
    ("field-text", "string"),
    ("field-tags", "tags"),
    ("field-number", "number"),
    ("field-date", "datetime"),
    ("field-boolean", "boolean"),
    ("field-enum", "enum"),
    ("field-url", "url"),
    ("field-date-only", "date"),
];
const OTHER_CELLS: [&str; 14] = [
    "name",
    "path",
    "static-text",
    "spacer",
    "system-info",
    "image",
    "divider",
    "open-folder",
    "game-launch",
    "video-play",
    "book-continue",
    "album-play",
    "album-shuffle",
    "game-extra",
];
const SYSTEM_INFO: [&str; 18] = [
    "category",
    "files",
    "size",
    "playTime",
    "lastPlayed",
    "readProgress",
    "lastRead",
    "engine",
    "albumName",
    "albumArtist",
    "albumYear",
    "trackCount",
    "totalLength",
    "videoCount",
    "bookTitle",
    "bookAuthor",
    "pages",
    "readPage",
];
// The components that may grow with what they hold (src/shared/cardGrid.ts).
const GROWING: [&str; 5] = ["field-text", "field-tags", "static-text", "name", "path"];
const MAX_GROWTH: f64 = 20.0;
const TARGETS: [&str; 6] = ["exe", "folder", "file-app", "url", "shortcut", "file"];
const PICTURE_TYPES: [&str; 7] =
    ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/x-icon"];
const MAX_FALLBACKS: usize = 5;
const MAX_MORE_CONDITIONS: usize = 4;
const MAX_TEXT_RULES: usize = 10;
const MAX_GROUP_MEMBERS: usize = 20;
const MAX_PATH: usize = 10_000;

// The member is missing, or it is right. JavaScript's undefined is a missing member; null is a value.
fn may(value: &Value, key: &str, right: impl Fn(&Value) -> bool) -> bool {
    value.get(key).is_none_or(right)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

fn only(value: &Value, known: &[&str]) -> bool {
    value.as_object().is_some_and(|object| object.keys().all(|key| known.contains(&key.as_str())))
}

fn size(value: &Value) -> usize {
    value.as_object().map_or(0, |object| object.len())
}

fn between(value: &Value, least: f64, most: f64) -> bool {
    value.as_f64().is_some_and(|float| (least..=most).contains(&float))
}

fn list(value: &Value, least: usize, most: usize, right: impl Fn(&Value) -> bool) -> bool {
    value.as_array().is_some_and(|list| (least..=most).contains(&list.len()) && list.iter().all(right))
}

// Text of at most so many characters that is more than white space.
fn words(value: &Value, most: usize) -> bool {
    text_up_to(value, most) && value.as_str().is_some_and(|text| !trim(text).is_empty())
}

fn color(value: &Value) -> bool {
    let digits = value.as_str().and_then(|text| text.strip_prefix('#'));
    digits.is_some_and(|digits| digits.len() == 6 && digits.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn time(value: &Value) -> bool {
    value.as_str().is_some_and(fields::time)
}

// A path below a folder, with / between its parts.
fn inside(value: &Value) -> bool {
    text_up_to(value, MAX_PATH)
        && value.as_str().is_some_and(|path| {
            !path.starts_with('/') && !path.contains(['\\', ':']) && path.split('/').all(|part| part != "..")
        })
}

fn file_name(name: &str) -> bool {
    length(name) <= 255 && !name.contains(['\\', '/', '\0'])
}

// A Locale Emulator profile (R-319): the only form given to LEProc.exe.
fn locale_profile(text: &str) -> bool {
    text.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && text.bytes().all(|byte| byte == b'-' || byte.is_ascii_hexdigit())
}

fn distinct<T: Hash + Eq>(mut values: impl Iterator<Item = T>) -> bool {
    let mut seen = HashSet::new();
    values.all(|value| seen.insert(value))
}

fn distinct_by(list: &Value, key: &str) -> bool {
    distinct(array(list).iter().map(|item| text(item, key)))
}

fn attribute(item: &Value) -> bool {
    let kind = text(item, "type");
    let source = |source: &Value| {
        is_key(&source["provider"])
            && text_up_to(&source["url"], 2048)
            && text(source, "url").starts_with("https://")
            && text_up_to(&source["fetchedAt"], 40)
            && time(&source["fetchedAt"])
            && may(source, "originalValue", |value| fields::valid_value(kind, value))
    };
    is_key(&item["attributeId"])
        && text_up_to(&item["key"], 100)
        && text_up_to(&item["type"], 40)
        && text_up_to(&item["source"], 100)
        && item.get("value").is_some_and(|value| {
            !["boolean", "enum", "url", "date"].contains(&kind) || fields::valid_value(kind, value)
        })
        && may(item, "sourceRecord", source)
}

fn asset(asset: &Value) -> bool {
    is_key(&asset["assetId"])
        && text(asset, "relativePath").strip_prefix("assets/").is_some_and(picture)
        && text_up_to(&asset["relativePath"], MAX_PATH)
        && text_up_to(&asset["originalName"], 255)
        && one_of(&asset["mediaType"], &PICTURE_TYPES)
        && may(asset, "role", |role| one_of(role, &["screenshot", "hero", "logo", "icon"]))
}

/// A folder's record.
pub fn folder(record: &Value) -> Result<(), Failure> {
    not_newer(&FOLDER, record)?;
    let right = record["kind"] == "media-viewer.folder"
        && record["schemaVersion"].as_f64() == Some(FOLDER.version)
        && is_key(&record["folderId"])
        && whole(&record["revision"], 1.0, ANY)
        && list(&record["attributes"], 0, usize::MAX, attribute)
        && distinct_by(&record["attributes"], "attributeId")
        && entries(&record["projectOverrides"], |id, own| key(id) && list(own, 0, usize::MAX, attribute))
        && list(&record["assets"], 0, usize::MAX, asset);
    if !right {
        return Err("記錄損壞、版本不支援或不屬於本程式；原檔保留".into());
    }
    record.get("details").map_or(Ok(()), details)
}

fn boundary(boundary: &Value) -> bool {
    one_of(&boundary["state"], &["root", "not-game", "candidate"])
        && list(&boundary["engines"], 0, usize::MAX, |engine| text_up_to(engine, 100))
        && list(&boundary["evidence"], 0, usize::MAX, |sign| text_up_to(sign, 500))
        && may(boundary, "role", |role| role == "tool" && boundary["state"] == "root")
}

fn reading(reading: &Value) -> bool {
    reading.is_object()
        && may(reading, "mode", |mode| one_of(mode, &["image", "manga"]))
        && may(reading, "page", |page| whole(page, 0.0, 1e6))
        && may(reading, "fit", |fit| one_of(fit, &["width", "height", "original"]))
        && may(reading, "webtoonWidth", |width| whole(width, 10.0, 100.0))
        && ["spread", "rtl", "firstSingle", "webtoon", "webtoonAsked"]
            .iter()
            .all(|flag| may(reading, flag, Value::is_boolean))
}

fn target(id: &str, target: &Value) -> bool {
    let path = text(target, "path");
    let kind = text(target, "kind");
    let relative = target["relative"] == true;
    let plain = array(&target["args"]).is_empty();
    let shape = match kind {
        "url" => plain && fields::http_url(path) && !relative,
        // A shortcut carries its own arguments and lies in the game's folder, so the record only keeps its name.
        "shortcut" => {
            let name = path.rsplit_once('.').map_or("", |(name, _)| name);
            plain && relative && !name.is_empty() && !path.contains(['\\', '/']) && ends(path, &[".lnk", ".url"])
        }
        // A bundled file opens with its default application (R-306). Documents only: opening a program or script this way
        // would run it.
        "file" => plain && relative && ends(path, &[".pdf", ".htm", ".html", ".txt", ".md", ".rtf"]),
        _ => true,
    };
    let application = |app: &Value| {
        text_up_to(&app["path"], MAX_PATH)
            && ends(text(app, "path"), &[".exe"])
            && app["relative"].is_boolean()
            && (app["relative"] == false || inside(&app["path"]))
    };
    key(id)
        && one_of(&target["kind"], &TARGETS)
        && text_up_to(&target["path"], MAX_PATH)
        && target["relative"].is_boolean()
        && (!relative || inside(&target["path"]))
        && list(&target["args"], 0, 100, |arg| {
            text_up_to(arg, 10_000) && arg.as_str().is_some_and(|arg| !arg.contains('\0'))
        })
        && shape
        && may(target, "localeEmulator", |profile| {
            kind == "exe" && (profile.is_boolean() || profile.as_str().is_some_and(locale_profile))
        })
        && if kind == "file-app" { application(&target["application"]) } else { target.get("application").is_none() }
}

// R-407: the page of a comic archive, under its file name.
fn volume(name: &str, entry: &Value) -> bool {
    file_name(name)
        && only(entry, &["page", "total", "updated"])
        && whole(&entry["total"], 1.0, 1e6)
        && whole(&entry["page"], 0.0, 1e6)
        && entry["page"].as_f64() < entry["total"].as_f64()
        && time(&entry["updated"])
}

// R-282: the place in a text book, under its file name.
fn novel(name: &str, entry: &Value) -> bool {
    let bookmark = |mark: &Value| {
        size(mark) == 3
            && whole(&mark["chapter"], 0.0, 1e5)
            && between(&mark["position"], 0.0, 1.0)
            && text_up_to(&mark["label"], 200)
    };
    file_name(name)
        && only(entry, &["chapter", "position", "percent", "updated", "bookmarks"])
        && whole(&entry["chapter"], 0.0, 1e5)
        && between(&entry["position"], 0.0, 1.0)
        && between(&entry["percent"], 0.0, 1.0)
        && time(&entry["updated"])
        && may(entry, "bookmarks", |marks| list(marks, 0, 500, bookmark))
}

fn playback(id: &str, entry: &Value) -> bool {
    let subtitles = |settings: &Value| {
        between(&settings["offset"], -86_400.0, 86_400.0)
            && whole(&settings["size"], 10.0, 80.0)
            && between(&settings["bottom"], 0.0, 80.0)
            && color(&settings["color"])
            && color(&settings["background"])
            && one_of(&settings["encoding"], &["utf-8", "big5", "shift_jis"])
    };
    key(id)
        && entry["time"].as_f64().is_some_and(|time| (0.0..1e9).contains(&time))
        && (!truthy(&entry["subtitle"]) || text_up_to(&entry["subtitle"], 200))
        && (!truthy(&entry["settings"]) || entries(&entry["settings"], |_, one| subtitles(one)))
}

fn save_folder(folder: &Value) -> bool {
    let path = text(folder, "path").as_bytes();
    // Outside the game it must be on a local drive; a network share would be contacted when it is opened.
    let local = matches!(path, [drive, b':', b'\\' | b'/', ..] if drive.is_ascii_alphabetic());
    text_up_to(&folder["path"], MAX_PATH)
        && folder["relative"].is_boolean()
        && if folder["relative"] == true { inside(&folder["path"]) } else { local }
}

// R-432: the embedded subtitle track to prefer: a name, a language or both.
fn subtitle_track(track: &Value) -> bool {
    let short = |value: &Value, most: usize| text_up_to(value, most) && value != "";
    only(track, &["name", "language"])
        && size(track) > 0
        && may(track, "name", |name| short(name, 200))
        && may(track, "language", |language| short(language, 35))
}

/// What a folder's record says of its content.
pub fn details(details: &Value) -> Result<(), Failure> {
    not_newer(&DETAILS, details)?;
    let frame = details.is_object() && details["schemaVersion"].as_f64() == Some(DETAILS.version);
    if !frame || length(&json::compact(details)) > 2_000_000 {
        return Err("內容設定不合法".into());
    }
    let check = |problem: &str, right: bool| if right { Ok(()) } else { Err(Failure::from(problem)) };
    let may = |key: &str, right: &dyn Fn(&Value) -> bool| may(details, key, right);
    // Older records have null where nothing was set.
    let set = |key: &str, right: &dyn Fn(&Value) -> bool| !truthy(&details[key]) || right(&details[key]);
    let named =
        |value: &Value, most: usize, right: fn(&str, &Value) -> bool| size(value) <= most && entries(value, right);
    check("遊戲保護設定不正確", set("boundary", &boundary))?;
    let hidden = |ids: &Value| list(ids, 0, 100, is_key) && different(array(ids));
    check("遊戲操作顯示設定不合法", may("hiddenActions", &hidden))?;
    let extra = |extra: &Value| one_of(extra, &["steam", "store", "save"]);
    let shown = |extras: &Value| list(extras, 0, 3, extra) && different(array(extras));
    check("遊戲操作顯示設定不合法", may("shownExtras", &shown))?;
    check("資料夾類型不合法", may("kind", &folder_kind))?;
    check("瀏覽方式不合法", may("browseAs", &|way| one_of(way, &["work", "collection"])))?;
    check("封面身分不合法", may("bannerAssetId", &is_key))?;
    let picture = |slot: &str, asset: &Value| key(slot) && is_key(asset);
    check("圖片組件設定不合法", may("cellImages", &|images| named(images, 1000, picture)))?;
    check("閱讀設定不合法", set("reading", &reading))?;
    check("任務設定不合法", set("targets", &|targets| entries(targets, target)))?;
    check("小說閱讀紀錄不合法", may("novels", &|novels| named(novels, 10_000, novel)))?;
    check("漫畫壓縮檔閱讀紀錄不合法", may("volumes", &|volumes| named(volumes, 10_000, volume)))?;
    check("存檔資料夾設定不合法", may("saveFolder", &save_folder))?;
    let subtitle = |one: &Value| {
        is_key(&one["id"])
            && text_up_to(&one["name"], 255)
            && text_up_to(&one["relativePath"], MAX_PATH)
            && text(one, "relativePath").strip_prefix("subtitles/").is_some_and(subtitle)
    };
    check("字幕記錄不合法", set("subtitles", &|all| list(all, 0, usize::MAX, subtitle)))?;
    check("播放設定不合法", set("playback", &|files| named(files, 10_000, playback)))?;
    check("字幕軌偏好不合法", may("subtitleTrack", &subtitle_track))
}

fn condition(condition: &Value) -> bool {
    let value = &condition["value"];
    is_key(&condition["attributeId"])
        && match text(condition, "operator") {
            "set" | "unset" => condition.get("value").is_none(),
            "within" | "older" => whole(value, 1.0, 36_500.0),
            "equals" | "not-equals" | "gt" | "lt" => {
                value.is_boolean() || value.is_number() || text_up_to(value, 10_000)
            }
            _ => false,
        }
}

fn binding(binding: &Value) -> bool {
    let kind = text(binding, "type");
    let label = |label: &Value| kind == "boolean" && words(label, 20);
    let lower = |key: &str| binding.get(key).map(|label| trim(label.as_str().unwrap_or("")).to_lowercase());
    let options = &binding["options"];
    text_up_to(&binding["alias"], 100)
        && is_key(&binding["attributeId"])
        && text_up_to(&binding["type"], 40)
        && (kind != "enum" || (list(options, 1, 100, |option| words(option, 100)) && different(array(options))))
        && may(binding, "trueLabel", label)
        && may(binding, "falseLabel", label)
        // Yes and no must read differently, or neither the card nor a search could tell them apart.
        && (binding.get("trueLabel").is_none() || lower("trueLabel") != lower("falseLabel"))
        && may(binding, "optionColors", |colors| {
            let known = |option: &str| array(options).iter().any(|one| one == option);
            kind == "enum" && entries(colors, |option, one| known(option) && color(one))
        })
}

// What a component falls back to when its own value is empty: others than its own, none twice.
fn fallbacks(cell: &Value, main: &str, ids: &Value) -> bool {
    list(ids, 1, MAX_FALLBACKS, is_key) && different(array(ids)) && !array(ids).contains(&cell[main])
}

fn style(style: &Value) -> bool {
    let one = |key: &str, known: &[&str]| may(style, key, |value| one_of(value, known));
    color(&style["textColor"])
        && (style["backgroundColor"] == "transparent" || color(&style["backgroundColor"]))
        && one("fontSize", &["xsmall", "small", "medium", "large", "xlarge"])
        && one("align", &["left", "center", "right"])
        && one("valign", &["top", "center", "bottom"])
        && one("weight", &["light", "normal", "bold"])
        && ["italic", "underline", "strike"].iter().all(|flag| may(style, flag, Value::is_boolean))
        && one("lineHeight", &["tight", "loose"])
        && one("letterSpacing", &["wide"])
        && one("padding", &["none", "compact", "roomy"])
        && one("radius", &["small", "large"])
        && may(style, "borderColor", color)
        && one("borderWidth", &["thin", "thick"])
        && one("opacity", &["soft", "faint"])
}

// Left, top, right and bottom, in columns and rows.
fn area(cell: &Value) -> [f64; 4] {
    let at = |key: &str| cell["grid"][key].as_f64().unwrap_or(0.0);
    [at("x"), at("y"), at("x") + at("w"), at("y") + at("h")]
}

fn cell(cell: &Value) -> bool {
    let kind = text(cell, "kind");
    let field = FIELD_CELLS.iter().any(|(known, _)| *known == kind);
    let has = |key: &str| cell.get(key).is_some();
    let grid = &cell["grid"];
    let [_, _, right, bottom] = area(cell);
    let basics = is_key(&cell["cellId"])
        && (field || OTHER_CELLS.contains(&kind))
        && (!field || is_key(&cell["attributeId"]))
        && (kind != "image" || may(cell, "attributeId", is_key))
        && whole(&grid["x"], 0.0, 11.0)
        && whole(&grid["y"], 0.0, 99.0)
        && whole(&grid["w"], 1.0, 12.0)
        && whole(&grid["h"], 1.0, 100.0)
        && right <= 12.0
        && bottom <= 100.0
        && style(&cell["style"]);
    // A setting only means something on some kinds of component.
    let on = |key: &str, kinds: &[&str], right: &dyn Fn(&Value) -> bool| {
        may(cell, key, |value| kinds.contains(&kind) && right(value))
    };
    let number = |key: &str, right: &dyn Fn(&Value) -> bool| on(key, &["field-number"], right);
    let shown = may(cell, "text", |text| text_up_to(text, 10_000))
        && may(cell, "iconOnly", Value::is_boolean)
        && may(cell, "systemInfo", |info| one_of(info, &SYSTEM_INFO))
        && may(cell, "presentation", |way| match kind {
            "field-enum" | "field-boolean" => way == "badge",
            "field-number" => one_of(way, &["rating", "progress"]),
            _ => false,
        })
        && on("scroll", &["field-text", "field-tags", "static-text"], &Value::is_boolean)
        && on("growMax", &GROWING, &|rows| whole(rows, 1.0, MAX_GROWTH) && cell["scroll"] != true)
        && on("wrap", &["field-text", "name", "path"], &Value::is_boolean)
        && may(cell, "copyValue", |copy| field && copy.is_boolean())
        && on("tagColors", &["field-tags"], &|way| way == "namespace")
        && on("tagPrefix", &["field-tags"], &Value::is_boolean)
        && number("unit", &|unit| text_up_to(unit, 20))
        && number("unitPosition", &|place| one_of(place, &["prefix", "suffix"]))
        && number("decimals", &|digits| whole(digits, 0.0, 6.0))
        && number("maximum", &|most| most.as_f64().is_some_and(|most| most > 0.0 && most <= 1e9));
    let sources = may(cell, "fallbackIds", |ids| field && fallbacks(cell, "attributeId", ids))
        && may(cell, "groupId", |id| field && is_key(id) && !has("fallbackIds"))
        && on("actionId", &["game-launch"], &is_key)
        && on("fallbackActionIds", &["game-launch"], &|ids| fallbacks(cell, "actionId", ids))
        && on("gameExtra", &["game-extra"], &|extra| one_of(extra, &["save", "steam", "store"]));
    let pictures = on("imageFit", &["image"], &|fit| one_of(fit, &["contain", "cover", "blur"]))
        && on("imageBleed", &["image"], &Value::is_boolean)
        && on("imageIndex", &["image"], &|at| whole(at, 1.0, 999.0))
        && on("imageCover", &["image"], &|cover| cover == true && !has("imageIndex"))
        && on("imageRole", &["image"], &|role| {
            one_of(role, &["hero", "logo", "icon"]) && !has("imageIndex") && !has("imageCover")
        });
    let rule = |rule: &Value| condition(&rule["when"]) && text_up_to(&rule["text"], 1000);
    let conditions = may(cell, "condition", condition)
        && may(cell, "moreConditions", |more| has("condition") && list(more, 1, MAX_MORE_CONDITIONS, condition))
        && may(cell, "conditionMode", |mode| mode == "any" && has("moreConditions"))
        && on("textRules", &["static-text"], &|rules| list(rules, 1, MAX_TEXT_RULES, rule));
    basics && shown && sources && pictures && conditions
}

// R-413: { card?, panel? }, each { types?, levels?, folders? } of layout ids; a level left unset is ''.
fn layout_rules(rules: &Value) -> bool {
    let kind = |kind: &str, layout: &Value| folder_kind(&kind.into()) && is_key(layout);
    let folder = |folder: &str, layout: &Value| key(folder) && is_key(layout);
    let rule = |rule: &Value| {
        only(rule, &["types", "levels", "folders"])
            && may(rule, "types", |types| entries(types, kind))
            && may(rule, "levels", |levels| list(levels, 0, 100, |layout| layout == "" || is_key(layout)))
            && may(rule, "folders", |folders| size(folders) <= 50_000 && entries(folders, folder))
    };
    only(rules, &["card", "panel"]) && may(rules, "card", rule) && may(rules, "panel", rule)
}

// The type of each field.
struct Fields<'a>(HashMap<&'a str, &'a str>);

impl<'a> Fields<'a> {
    fn of(bindings: &'a Value) -> Self {
        // The first counts when a field is bound twice.
        let field = |field: &'a Value| (text(field, "attributeId"), text(field, "type"));
        Fields(array(bindings).iter().rev().map(field).collect())
    }

    fn kind(&self, id: &Value) -> Option<&'a str> {
        self.0.get(id.as_str()?).copied()
    }

    // Whether a condition asks something that can be said of its field.
    fn holds(&self, condition: &Value) -> bool {
        let Some(kind) = self.kind(&condition["attributeId"]) else { return false };
        let right = || fields::valid_value(kind, &condition["value"]);
        match text(condition, "operator") {
            "within" | "older" => matches!(kind, "date" | "datetime"),
            "gt" | "lt" => matches!(kind, "number" | "date" | "datetime") && right(),
            "equals" | "not-equals" => {
                matches!(kind, "string" | "enum" | "url" | "date" | "datetime" | "number" | "boolean") && right()
            }
            _ => true,
        }
    }
}

// The saved layouts, each with an identity and a name of its own.
fn presets(value: &Value, most: usize) -> bool {
    list(value, 1, most, |preset| is_key(&preset["id"]) && words(&preset["name"], 100))
        && distinct_by(value, "id")
        && distinct(array(value).iter().map(|preset| text(preset, "name").to_lowercase()))
}

/// A project's record.
pub fn project(project: &Value) -> Result<(), Failure> {
    with_cells(project, &project["cells"], true)
}

// The project with this list as its card. Each saved layout is checked in this way too, then without the other layouts and
// the rules, which are checked once.
fn with_cells(project: &Value, cells: &Value, whole_project: bool) -> Result<(), Failure> {
    let wrong = |problem: &str| Err(problem.into());
    let held = |key: &str| project.get(key).filter(|_| whole_project);
    not_newer(&PROJECT, project)?;
    let view = |view: &Value| {
        one_of(&view["mode"], &["multi", "single"])
            && may(view, "works", Value::is_boolean)
            && (whole(&view["level"], 1.0, ANY) || (view["mode"] == "multi" && view["level"] == "all"))
    };
    if !may(project, "scanAll", Value::is_boolean) || !may(project, "cardView", view) {
        return wrong("CARD 顯示範圍不合法");
    }
    let bindings = &project["fieldBindings"];
    let right = project["kind"] == "media-viewer.project"
        && project["schemaVersion"].as_f64() == Some(PROJECT.version)
        && is_key(&project["projectId"])
        && is_key(&project["rootFolderId"])
        && whole(&project["revision"], 1.0, ANY)
        && words(&project["name"], 100)
        && one_of(&project["depth"]["mode"], &["through", "exact"])
        && whole(&project["depth"]["level"], 1.0, 50.0)
        && whole(&project["list"]["itemsPerRow"], 1.0, 6.0)
        && whole(&project["list"]["pageSize"], 1.0, 500.0)
        && list(&project["excludedRelativePaths"], 0, usize::MAX, inside)
        && list(bindings, 0, usize::MAX, binding)
        && list(cells, 0, 50, cell);
    if !right {
        return wrong("專案設定不合法或版本不支援");
    }
    let alias = array(bindings).iter().map(|field| text(field, "alias").to_lowercase());
    if !distinct_by(cells, "cellId") || !distinct(alias) {
        return wrong("組件 ID 或欄位別名重複");
    }
    let (known, cells) = (Fields::of(bindings), array(cells));
    for cell in cells.iter().filter(|cell| cell.get("fallbackIds").is_some()) {
        let kind = known.kind(&cell["attributeId"]);
        let shown = match text(cell, "kind") {
            "field-text" => Some("string"),
            "field-tags" => Some("tags"),
            _ => kind,
        };
        let fits = |id: &Value| fields::compatible(shown, known.kind(id));
        if !fits(&cell["attributeId"]) || !array(&cell["fallbackIds"]).iter().all(fits) {
            return wrong("備用欄位不存在，或格式不合");
        }
    }
    if whole_project {
        groups(project, &known)?;
    }
    grouped(project, cells, &known, whole_project)?;
    if !cells.iter().flat_map(cells::conditions).all(|condition| known.holds(condition)) {
        return wrong("組件顯示條件不合法");
    }
    if held("layoutRules").is_some_and(|rules| !layout_rules(rules)) {
        return wrong("版面配置規則不合法");
    }
    let look = |preset: &Value| is_key(&preset["id"]) && words(&preset["name"], 40) && style(&preset["style"]);
    if !may(project, "stylePresets", |saved| {
        list(saved, 0, 20, look)
            && distinct_by(saved, "id")
            && distinct(array(saved).iter().map(|preset| trim(text(preset, "name")).to_lowercase()))
    }) {
        return wrong("自訂樣式不合法或名稱重複");
    }
    let among = |saved: &Value, id: &Value| array(saved).iter().any(|preset| preset["id"] == *id);
    let each = |saved: &Value| array(saved).iter().try_for_each(|preset| with_cells(project, &preset["cells"], false));
    let active = held("activeLayoutId");
    if let Some(saved) = held(LAYOUTS) {
        if !presets(saved, 30) {
            return wrong("卡片外觀不正確或名稱重複");
        }
        if !active.is_some_and(|id| among(saved, id)) {
            return wrong("使用中的外觀不存在");
        }
        each(saved)?;
    } else if active.is_some() {
        return wrong("外觀清單不存在");
    }
    let usual = held("panelPresetId");
    if let Some(saved) = held(PANELS) {
        if !presets(saved, 40) {
            return wrong("詳情版面不合法或名稱重複");
        }
        if usual.is_some_and(|id| !among(saved, id)) {
            return wrong("詳情預設版面不存在");
        }
        each(saved)?;
    } else if usual.is_some() {
        return wrong("詳情版面清單不存在");
    }
    if !may(project, "traversal", |flags| entries(flags, |id, flag| key(id) && flag.is_boolean())) {
        return wrong("遍歷偏好不合法");
    }
    let template = |one: &Value| {
        is_key(&one["id"]) && text_up_to(&one["label"], 100) && one_of(&one["kind"], &TARGETS) && color(&one["color"])
    };
    if !may(project, "actionTemplates", |all| list(all, 0, 30, template) && distinct_by(all, "id")) {
        return wrong("任務版型不合法");
    }
    let search = |saved: &Value| {
        is_key(&saved["id"])
            && text_up_to(&saved["name"], 100)
            && may(saved, "queryAst", query::valid)
            && text_up_to(&saved["query"], 2000)
    };
    if !may(project, "savedSearches", |saved| list(saved, 0, 100, search)) {
        return wrong("常用搜尋不合法");
    }
    let areas: Vec<_> = cells.iter().map(area).collect();
    let meet = |a: &[f64; 4], b: &[f64; 4]| a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    if areas.iter().enumerate().any(|(at, one)| areas[at + 1..].iter().any(|other| meet(one, other))) {
        return wrong("組件不能重疊");
    }
    Ok(())
}

// The field groups themselves, once for a project.
fn groups(project: &Value, known: &Fields) -> Result<(), Failure> {
    let Some(groups) = project.get("fieldGroups") else {
        return if project.get("groupSources").is_none() { Ok(()) } else { Err("欄位群組不存在".into()) };
    };
    let lower = |name: &Value| trim(name.as_str().unwrap_or("")).to_lowercase();
    let aliases: HashSet<String> =
        array(&project["fieldBindings"]).iter().map(|field| lower(&field["alias"])).collect();
    let group = |group: &Value| {
        let members = &group["memberIds"];
        let first = known.kind(&members[0]);
        is_key(&group["groupId"])
            && words(&group["name"], 100)
            && !aliases.contains(&lower(&group["name"]))
            && list(members, 1, MAX_GROUP_MEMBERS, |id| is_key(id) && fields::compatible(first, known.kind(id)))
    };
    let right = list(groups, 0, 100, group)
        && distinct_by(groups, "groupId")
        && distinct(array(groups).iter().map(|group| lower(&group["name"])))
        && distinct(array(groups).iter().flat_map(|group| array(&group["memberIds"])).filter_map(Value::as_str));
    if !right {
        return Err("欄位群組不正確：成員要存在、格式相容、只屬於一個群組，名稱不能重複".into());
    }
    Ok(())
}

// What names a group: the components of a list, and the folders' own choices.
fn grouped(project: &Value, cells: &[Value], known: &Fields, whole_project: bool) -> Result<(), Failure> {
    let mut shown = cells.iter().filter(|cell| cell.get("groupId").is_some());
    if project.get("fieldGroups").is_none() {
        return if shown.next().is_none() { Ok(()) } else { Err("欄位群組不存在".into()) };
    }
    let groups = array(&project["fieldGroups"]);
    let member = |group: &Value, id: &Value| array(&group["memberIds"]).contains(id);
    let fits = |cell: &Value| {
        let display = FIELD_CELLS.iter().find(|(kind, _)| cell["kind"] == *kind).map(|(_, kind)| *kind);
        groups.iter().find(|group| group["groupId"] == cell["groupId"]).is_some_and(|group| {
            member(group, &cell["attributeId"]) && fields::compatible(display, known.kind(&group["memberIds"][0]))
        })
    };
    if !shown.all(fits) {
        return Err("組件顯示的欄位群組不存在或格式不相容".into());
    }
    let choice = |id: &str, field: &Value| groups.iter().any(|group| group["groupId"] == id && member(group, field));
    let sources = |sources: &Value| {
        size(sources) <= 50_000 && entries(sources, |folder, chosen| key(folder) && entries(chosen, choice))
    };
    if whole_project && !may(project, "groupSources", sources) {
        return Err("資料夾指定的群組來源不合法".into());
    }
    Ok(())
}
