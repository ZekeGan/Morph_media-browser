// A project export is a folder: manifest.json and files/<path below the project's root> with the project's records and
// pictures, and no media (src/shared/project-export.ts).
use std::collections::HashSet;

use serde_json::{Map, Value};

use super::{truthy, Object};
use crate::host::Failure;
use crate::shape::{whole, ANY};
use crate::sources::values::length;

pub const KIND: &str = "media-viewer.project-export";
pub const VERSION: i64 = 2;
pub const DATA_DIR: &str = ".morph";
pub const LEGACY_DATA_DIR: &str = ".media-viewer";

pub fn is_data_dir(name: &str) -> bool {
    let name = name.to_lowercase();
    name == DATA_DIR || name == LEGACY_DATA_DIR
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Folder,
    Project,
    /// A picture or a subtitle.
    Asset,
}

/// A name of letters, digits, _ and -.
pub fn word(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

pub fn picture(name: &str) -> bool {
    name.split_once('.').is_some_and(|(name, kind)| {
        word(name) && ["png", "jpg", "webp", "gif", "bmp", "avif", "ico"].contains(&kind)
    })
}

pub fn subtitle(name: &str) -> bool {
    name.split_once('.').is_some_and(|(name, kind)| word(name) && ["srt", "vtt"].contains(&kind))
}

/// What a path of an export is. Every one must stay inside a data folder and name a file the app itself makes.
pub fn role(path: &str) -> Option<Role> {
    if length(path) > 1024 || path.contains(['\\', ':']) {
        return None;
    }
    let parts: Vec<&str> = path.split('/').collect();
    if parts.iter().any(|part| matches!(*part, "" | "." | "..")) {
        return None;
    }
    let data = parts.iter().position(|part| is_data_dir(part))?;
    match parts[data + 1..] {
        ["folder.json"] => Some(Role::Folder),
        ["projects", name] if name.strip_suffix(".json").is_some_and(word) => Some(Role::Project),
        ["assets", name] if picture(name) => Some(Role::Asset),
        ["subtitles", name] if subtitle(name) => Some(Role::Asset),
        _ => None,
    }
}

/// The path with today's name of the data folder.
pub fn normal(path: &str) -> String {
    let mut parts: Vec<&str> = path.split('/').collect();
    if let Some(data) = parts.iter_mut().find(|part| is_data_dir(part)) {
        *data = DATA_DIR;
    }
    parts.join("/")
}

pub fn manifest(value: &Value) -> Result<(), Failure> {
    if value["kind"] != KIND {
        return Err("這不是專案匯出資料夾".into());
    }
    if !whole(&value["schemaVersion"], 1.0, VERSION as f64) {
        return Err("匯出資料的版本比這個程式新，請先更新程式".into());
    }
    if !value["projectId"].as_str().is_some_and(|id| word(id) && id.len() <= 100) {
        return Err("匯出資料的專案身分不合法".into());
    }
    let hash = |hash: &Value| {
        let digit = |byte: u8| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte);
        hash.as_str().is_some_and(|hash| hash.len() == 64 && hash.bytes().all(digit))
    };
    let right = |file: &Value| {
        file["path"].as_str().and_then(role).is_some() && hash(&file["sha256"]) && whole(&file["size"], 0.0, ANY)
    };
    let files = value["files"].as_array().filter(|files| files.len() <= 200_000 && files.iter().all(right));
    let files = files.ok_or("匯出資料的檔案清單不合法")?;
    let mut seen = HashSet::new();
    if !files.iter().all(|file| seen.insert(normal(file["path"].as_str().unwrap_or("")).to_lowercase())) {
        return Err("匯出資料的檔案清單有重複項目".into());
    }
    Ok(())
}

/// A record of an older export in the shape of VERSION. Its own format is upgraded after that.
pub fn upgrade(version: i64, value: Value, project: bool) -> Value {
    match value {
        Value::Object(record) if version < 2 && project => without_categories(record).into(),
        value => value,
    }
}

// 1 -> 2: project categories are gone; content templates are keyed by folder kind (manga -> book, the
// album/video/music/other family -> media) and folders carry their own kind.
fn without_categories(mut project: Object) -> Object {
    project.shift_remove("mediaCategory");
    let source = project.shift_remove("mediaSourceCategory");
    let Some(Value::Object(templates)) = project.shift_remove("contentCells").filter(truthy) else { return project };
    let mut next = Map::new();
    for (key, cells) in templates {
        let kind = match key.as_str() {
            "manga" => "book",
            "album" | "video" | "music" | "other" => "media",
            other => other,
        };
        // The category the project was converted from wins when several media templates exist.
        if !next.contains_key(kind) || source.as_ref().is_some_and(|source| *source == key.as_str()) {
            next.insert(kind.to_string(), cells);
        }
    }
    project.insert("contentCells".into(), next.into());
    project
}
