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

pub fn is_bool(v: &Value) -> bool {
    v.is_boolean()
}

pub fn is_object(v: &Value) -> bool {
    v.is_object()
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
