// Runtime shape checks for IPC requests from the window (mirrors src/backend/ipc-requests.ts).
// Every channel checks that the action is known and each field has the expected primitive type before work starts.
use serde_json::{Map, Value};

use crate::sources::values::length;

pub fn is_ref(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        let len = length(s);
        len > 0 && len <= 1000 && !s.contains('\0')
    })
}

pub fn is_text(v: &Value) -> bool {
    v.as_str().is_some_and(|s| length(s) <= 100_000 && !s.contains('\0'))
}

pub fn is_int(v: &Value) -> bool {
    const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
    v.as_f64().is_some_and(|n| n.is_finite() && n.fract() == 0.0 && n.abs() <= MAX_SAFE)
}

pub fn is_num(v: &Value) -> bool {
    v.as_f64().is_some_and(f64::is_finite)
}

pub fn is_uuid(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        let b = s.as_bytes();
        b.len() == 36
            && b[8] == b'-'
            && b[13] == b'-'
            && b[18] == b'-'
            && b[23] == b'-'
            && b.iter()
                .enumerate()
                .all(|(i, c)| matches!(i, 8 | 13 | 18 | 23) || c.is_ascii_hexdigit())
    })
}

pub fn is_bool(v: &Value) -> bool {
    v.is_boolean()
}

pub fn is_object(v: &Value) -> bool {
    v.is_object()
}

fn is_any(_v: &Value) -> bool {
    true
}

fn nullable(v: &Value, check: impl Fn(&Value) -> bool) -> bool {
    v.is_null() || check(v)
}

const MEDIA_SORT_FIELDS: &[&str] = &["name", "kind", "size", "modified"];
const SEARCHABLE_SOURCES: &[&str] = &[
    "vndb",
    "musicbrainz",
    "anilist",
    "bangumi",
    "steam",
    "tmdb",
    "dlsite",
    "fanza",
    "nhentai",
];
const FOLDER_KINDS: &[&str] = &["game", "book", "music", "video", "general"];

fn is_media_sort(v: &Value) -> bool {
    let Some(obj) = v.as_object() else { return false };
    req(obj, "field", |f| is_one_of(f, MEDIA_SORT_FIELDS)) && req(obj, "asc", is_bool)
}

fn is_rows(v: &Value) -> bool {
    is_list(v, 1000, |item| item.as_object().is_some_and(is_revision_row))
}

fn is_search_source(v: &Value) -> bool {
    is_one_of(v, SEARCHABLE_SOURCES)
}

fn opt(obj: &Map<String, Value>, key: &str, check: impl Fn(&Value) -> bool) -> bool {
    match obj.get(key) {
        None => true,
        Some(v) => check(v),
    }
}

fn req(obj: &Map<String, Value>, key: &str, check: impl Fn(&Value) -> bool) -> bool {
    obj.get(key).is_some_and(check)
}

fn is_list(v: &Value, max: usize, check: impl Fn(&Value) -> bool) -> bool {
    v.as_array().is_some_and(|arr| arr.len() <= max && arr.iter().all(check))
}

fn is_record(v: &Value, max: usize, check: impl Fn(&Value) -> bool) -> bool {
    v.as_object().is_some_and(|map| map.len() <= max && map.values().all(check))
}

fn is_one_of(v: &Value, allowed: &[&str]) -> bool {
    v.as_str().is_some_and(|s| allowed.contains(&s))
}

fn is_revision_row(obj: &Map<String, Value>) -> bool {
    req(obj, "rowId", is_ref) && req(obj, "revision", is_int)
}

/// Checks whether a value has the shape of a valid `library:request`.
pub fn is_library_request(value: &Value) -> bool {
    let Some(obj) = value.as_object() else { return false };
    let Some(action) = obj.get("action").and_then(Value::as_str) else { return false };
    match action {
        "snapshot" | "scan" | "cancelScan" | "chooseRoot" | "createBackup" | "listBackups" => true,
        "link" => opt(obj, "rootToken", is_ref),
        "create" => {
            opt(obj, "rootToken", is_ref)
                && req(obj, "input", |input| {
                    let Some(inp) = input.as_object() else { return false };
                    req(inp, "name", is_text)
                        && opt(inp, "scanAll", is_bool)
                        && req(inp, "depth", |depth| {
                            let Some(d) = depth.as_object() else { return false };
                            req(d, "mode", |m| is_one_of(m, &["through", "exact"])) && req(d, "level", is_int)
                        })
                })
        }
        "saveProject" => req(obj, "project", is_object),
        "unlink" | "removeProjectPreview" | "fullRemovalPreview" | "restoreProject" => {
            req(obj, "projectId", is_ref)
        }
        "removeProject" | "fullRemoval" | "deleteField" | "unifyField" => req(obj, "token", is_ref),
        "deleteFieldPreview" | "unifyFieldPreview" => {
            req(obj, "projectId", is_ref) && req(obj, "attributeId", is_ref)
        }
        "copyFieldValue" => req(obj, "rowId", is_ref) && req(obj, "attributeId", is_ref),
        "copyPath" | "open" | "restore" | "copyIdentity" | "resume" => req(obj, "rowId", is_ref),
        "saveFolder" => is_revision_row(obj) && req(obj, "values", |v| is_record(v, 10_000, is_text)),
        "image" => is_revision_row(obj) && opt(obj, "cellId", is_ref),
        "cleanupPreview" => {
            req(obj, "rowId", is_ref) && req(obj, "scope", |v| is_one_of(v, &["folder", "private", "tree"]))
        }
        "cleanup" => req(obj, "token", is_ref) && req(obj, "restart", is_bool),
        "deleteBackup" | "exportBackup" => req(obj, "id", is_ref),
        "previewBackup" => opt(obj, "id", is_ref),
        "locateBackup" => req(obj, "token", is_ref) && req(obj, "projectId", is_ref),
        "restoreBackup" => {
            req(obj, "token", is_ref)
                && req(obj, "settings", is_bool)
                && req(obj, "projects", |v| is_list(v, 10_000, is_ref))
        }
        _ => false,
    }
}

/// Checks whether a value has the shape of a valid `explorer:request`.
pub fn is_explorer_request(value: &Value) -> bool {
    let Some(obj) = value.as_object() else { return false };
    let Some(action) = obj.get("action").and_then(Value::as_str) else { return false };
    match action {
        "keyStatus" | "rebuildIndex" => true,
        "archive" | "fileProbe" | "openFile" | "revealFile" => req(obj, "rowId", is_ref) && req(obj, "fileId", is_ref),
        "overview" => {
            req(obj, "rowId", is_ref)
                && req(obj, "scope", |v| is_one_of(v, &["current", "descendants"]))
                && opt(obj, "limit", is_int)
                && opt(obj, "cursor", is_ref)
                && opt(obj, "sort", is_media_sort)
        }
        "openExternal" => req(obj, "url", is_text),
        "search" => {
            req(obj, "query", is_text)
                && opt(obj, "queryAst", is_object)
                && opt(obj, "projectId", is_text)
                && opt(obj, "offset", is_int)
                && opt(obj, "limit", is_int)
        }
        "content" => {
            req(obj, "rowId", is_ref)
                && opt(obj, "limit", is_int)
                && opt(obj, "cursor", is_ref)
                && opt(obj, "sort", is_media_sort)
        }
        "visit" | "listShortcuts" | "gameExtras" | "chooseSubtitle" => req(obj, "rowId", is_ref),
        "warmThumbnails" => req(obj, "rowIds", |v| is_list(v, 100, is_ref)),
        "attributes" => {
            is_revision_row(obj)
                && req(obj, "values", |v| is_list(v, 10_000, is_object))
                && req(obj, "private", is_bool)
        }
        "restoreAttribute" => is_revision_row(obj) && req(obj, "attributeId", is_ref),
        "batch" => {
            req(obj, "rows", is_rows)
                && req(obj, "attributeId", is_ref)
                && opt(obj, "value", is_any)
                && req(obj, "mode", |v| is_one_of(v, &["replace", "add", "remove"]))
        }
        "reading" => req(obj, "rowId", is_ref) && req(obj, "prefs", is_object),
        "folderKind" => is_revision_row(obj) && req(obj, "kind", |v| nullable(v, is_ref)),
        "folderKinds" => req(obj, "rows", is_rows) && req(obj, "kind", |v| nullable(v, is_ref)),
        "playback" => {
            is_revision_row(obj)
                && req(obj, "fileId", is_ref)
                && req(obj, "time", is_num)
                && opt(obj, "subtitle", is_text)
                && opt(obj, "settings", is_object)
        }
        "boundary" => {
            is_revision_row(obj)
                && req(obj, "state", |v| is_one_of(v, &["root", "not-game", "candidate"]))
                && opt(obj, "tool", is_bool)
        }
        "banner" | "deleteImage" => is_revision_row(obj) && req(obj, "assetId", is_ref),
        "cellImage" => {
            is_revision_row(obj) && req(obj, "cellId", is_ref) && req(obj, "assetId", |v| nullable(v, is_ref))
        }
        "bindTarget" => {
            is_revision_row(obj)
                && req(obj, "templateId", is_ref)
                && req(obj, "args", |v| is_list(v, 100, is_text))
                && opt(obj, "url", is_text)
                && opt(obj, "shortcut", is_ref)
                && opt(obj, "localeEmulator", is_bool)
        }
        "actionVisible" => is_revision_row(obj) && req(obj, "templateId", is_ref) && req(obj, "visible", is_bool),
        "runTarget" => req(obj, "rowId", is_ref) && req(obj, "templateId", is_ref),
        "gameAvailability" | "folderFacts" => req(obj, "rowIds", |v| is_list(v, 60, is_ref)),
        "runExtra" => req(obj, "rowId", is_ref) && req(obj, "extra", |v| is_one_of(v, &["steam", "store", "save"])),
        "chooseSaveFolder" => is_revision_row(obj) && opt(obj, "clear", is_bool),
        "addSuggestion" => is_revision_row(obj) && req(obj, "name", is_text),
        "chooseLocaleEmulator" | "chooseFlashPlayer" | "chooseVideoPlayer" => opt(obj, "clear", is_bool),
        "openExternalPlayer" => req(obj, "rowId", is_ref) && req(obj, "fileId", is_ref) && opt(obj, "time", is_num),
        "subtitleTrack" => is_revision_row(obj) && opt(obj, "name", is_text) && opt(obj, "language", is_text),
        "removeSource" => is_revision_row(obj) && req(obj, "provider", is_ref),
        "targetLocale" => {
            is_revision_row(obj)
                && req(obj, "templateId", is_ref)
                && req(obj, "value", |v| is_bool(v) || is_uuid(v))
        }
        "targetArgs" => {
            is_revision_row(obj) && req(obj, "templateId", is_ref) && req(obj, "args", |v| is_list(v, 100, is_text))
        }
        "unbindTarget" => is_revision_row(obj) && req(obj, "templateId", is_ref),
        "novel" => req(obj, "rowId", is_ref) && req(obj, "fileId", is_ref) && opt(obj, "summary", is_bool),
        "audioTags" => req(obj, "rowId", is_ref) && req(obj, "fileIds", |v| is_list(v, 24, is_ref)),
        "setKey" => req(obj, "site", is_ref) && req(obj, "values", |v| is_record(v, 10_000, is_text)),
        "clearKey" | "testKey" => req(obj, "site", is_ref),
        "novelProgress" => req(obj, "rowId", is_ref) && req(obj, "fileId", is_ref) && req(obj, "progress", is_object),
        "volumeProgress" => {
            req(obj, "rowId", is_ref)
                && req(obj, "fileId", is_ref)
                && req(obj, "page", is_int)
                && req(obj, "total", is_int)
                && opt(obj, "prefs", is_object)
        }
        "subtitle" => {
            req(obj, "rowId", is_ref)
                && opt(obj, "fileId", is_ref)
                && opt(obj, "externalToken", is_ref)
                && opt(obj, "import", is_bool)
                && opt(obj, "encoding", is_text)
        }
        "embeddedSubtitles" => req(obj, "rowId", is_ref) && req(obj, "fileId", is_ref) && opt(obj, "early", is_bool),
        "embeddedSubtitle" | "embeddedPictures" => {
            req(obj, "rowId", is_ref)
                && req(obj, "fileId", is_ref)
                && req(obj, "track", is_int)
                && opt(obj, "early", is_bool)
                && opt(obj, "time", is_num)
        }
        "imageUrlPreview" => req(obj, "url", is_text),
        "imageUrlApply" => is_revision_row(obj) && req(obj, "token", is_ref) && req(obj, "cover", is_bool),
        "metadataPreview" => {
            req(obj, "source", is_text)
                && opt(obj, "provider", is_ref)
                && opt(obj, "release", |v| nullable(v, is_uuid))
                && opt(obj, "trackCount", |v| {
                    is_int(v) && v.as_f64().is_some_and(|n| (0.0..=100_000.0).contains(&n))
                })
        }
        "metadataSearch" => {
            req(obj, "query", is_text)
                && opt(obj, "sources", |v| is_list(v, SEARCHABLE_SOURCES.len(), is_search_source))
        }
        "metadataApply" => {
            is_revision_row(obj)
                && req(obj, "token", is_ref)
                && req(obj, "keys", |v| is_list(v, 10_000, is_ref))
                && req(obj, "image", is_bool)
                && opt(obj, "mode", |v| is_one_of(v, &["fill", "replace"]))
                && opt(obj, "images", |v| is_list(v, 15, is_int))
                && opt(obj, "albumImage", is_bool)
        }
        _ => false,
    }
}

/// Checks whether a value has the shape of a valid `workspace:update` command.
pub fn is_workspace_command(value: &Value) -> bool {
    let Some(obj) = value.as_object() else { return false };
    let Some(action) = obj.get("action").and_then(Value::as_str) else { return false };
    match action {
        "exportPackage" | "listBackups" => true,
        "previewPackage" => opt(obj, "value", is_any),
        "applyPackage" => req(obj, "token", is_ref) && req(obj, "mode", |v| is_one_of(v, &["merge", "replace"])),
        "restorePackage" => req(obj, "backupId", is_ref),
        "videoAudio" => req(obj, "value", is_object),
        "playOrder" => req(obj, "value", |v| is_one_of(v, &["stop", "next", "all", "one"])),
        "appearance" => req(obj, "theme", is_ref) && req(obj, "locale", is_ref),
        "sourceLanguages" => req(obj, "value", |v| is_list(v, 10, is_ref)),
        "searchSources" => {
            req(obj, "kind", |v| is_one_of(v, FOLDER_KINDS))
                && req(obj, "value", |v| is_list(v, SEARCHABLE_SOURCES.len(), is_search_source))
        }
        "createGroup" => req(obj, "name", is_text),
        "renameGroup" => req(obj, "id", is_ref) && req(obj, "name", is_text),
        "removeGroup" => req(obj, "id", is_ref),
        "collapseGroup" => req(obj, "id", is_ref) && req(obj, "value", is_bool),
        "moveProject" => {
            req(obj, "projectId", is_ref)
                && req(obj, "groupId", |v| nullable(v, is_ref))
                && opt(obj, "beforeId", is_ref)
        }
        "reorderSections" => req(obj, "ids", |v| is_list(v, 10_000, is_ref)),
        "reorderProject" => {
            req(obj, "projectId", is_ref) && req(obj, "sectionId", is_ref) && opt(obj, "beforeId", is_ref)
        }
        "favorite" => req(obj, "projectId", is_ref) && req(obj, "value", is_bool),
        "collapseSection" => {
            req(obj, "section", |v| is_one_of(v, &["favorites", "unclassified"])) && req(obj, "value", is_bool)
        }
        "layout" => opt(obj, "sidebarWidth", is_num) && opt(obj, "sidebarHidden", is_bool),
        "browse" => req(obj, "projectId", is_ref) && req(obj, "value", is_object),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn valid_library_requests_pass() {
        for ok in [
            json!({ "action": "snapshot" }),
            json!({ "action": "link" }),
            json!({ "action": "link", "rootToken": "abc" }),
            json!({ "action": "create", "input": { "name": "A", "depth": { "mode": "exact", "level": 1 } } }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": 3, "values": { "a": "x" } }),
            json!({ "action": "restoreBackup", "token": "t", "settings": true, "projects": ["p"] }),
        ] {
            assert!(is_library_request(&ok), "{ok}");
        }
    }

    #[test]
    fn invalid_library_requests_are_refused() {
        for bad in [
            json!(null),
            json!("snapshot"),
            json!([]),
            json!({}),
            json!({ "action": "toString" }),
            json!({ "action": "__proto__" }),
            json!({ "action": "deleteEverything" }),
            json!({ "action": "unlink" }),
            json!({ "action": "unlink", "projectId": "" }),
            json!({ "action": "unlink", "projectId": 5 }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": "3", "values": {} }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": 1.5, "values": {} }),
            json!({ "action": "saveFolder", "rowId": "r", "revision": 1, "values": { "a": 1 } }),
            json!({ "action": "cleanupPreview", "rowId": "r", "scope": "everything" }),
            json!({ "action": "cleanup", "token": "t", "restart": "yes" }),
            json!({ "action": "create", "input": { "name": "A", "depth": 1 } }),
            json!({ "action": "restoreBackup", "token": "t", "settings": true, "projects": [1] }),
            json!({ "action": "open", "rowId": "a\0b" }),
            json!({ "action": "link", "rootToken": null }),
        ] {
            assert!(!is_library_request(&bad), "{bad}");
        }
    }
}
