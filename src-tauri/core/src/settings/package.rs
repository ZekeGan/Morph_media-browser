// The settings package: the part of the settings that another computer may take over.
use serde_json::{json, Map, Value};

use crate::format::{upgrade, PACKAGE, WORKSPACE};
use crate::host::Failure;
use crate::json;
use crate::shape::whole;
use crate::sources::values::length;

type Object = Map<String, Value>;

// Only these: a path of this computer, a key or a field nobody knows yet does not travel just because it is in the settings.
const PORTABLE: [&str; 12] = [
    "sidebarWidth",
    "sidebarHidden",
    "collapsed",
    "sections",
    "projectOrder",
    "groups",
    "projects",
    "theme",
    "locale",
    "sourceLanguages",
    "videoAudio",
    "playOrder",
];
pub const MAX_BYTES: u64 = 4 * 1024 * 1024;

/// The settings of a first start; src/shared/workspace.ts has the same for the window.
pub fn defaults() -> Object {
    let all = json!({
        "schemaVersion": WORKSPACE.version,
        "revision": 0,
        "nextOrder": 1,
        "sidebarWidth": 240,
        "sidebarHidden": false,
        "collapsed": { "favorites": false, "recent": false, "unclassified": false },
        "sections": ["favorites", "unclassified"],
        "projectOrder": {},
        "groups": [],
        "projects": {},
    });
    match all {
        Value::Object(all) => all,
        _ => Object::new(),
    }
}

pub fn portable(prefs: &Object) -> Object {
    PORTABLE.iter().filter_map(|key| Some((key.to_string(), prefs.get(*key)?.clone()))).collect()
}

pub fn export(prefs: &Object) -> Value {
    json!({
        "kind": "media-viewer.settings",
        "schemaVersion": PACKAGE.version,
        "exportedAt": super::now(),
        "prefs": portable(prefs),
    })
}

/// The whole settings a package stands for. They still have to be checked (valid::settings).
pub fn import(value: &Value) -> Result<Object, Failure> {
    if !value.is_object() {
        return Err("設定包格式不合法".into());
    }
    let (mut item, _) = upgrade(&PACKAGE, value.clone())?;
    if item["kind"] != "media-viewer.settings"
        || item["schemaVersion"].as_f64() != Some(PACKAGE.version)
        || !item["prefs"].is_object()
    {
        return Err("設定包版本或格式不支援".into());
    }
    if length(&json::compact(value)) as u64 > MAX_BYTES {
        return Err("設定包過大".into());
    }
    let Value::Object(prefs) = item["prefs"].take() else { return Err("設定包格式不合法".into()) };
    if prefs.keys().any(|key| !PORTABLE.contains(&key.as_str())) {
        return Err("設定包含不可匯入的欄位".into());
    }
    let mut next = defaults();
    next.extend(prefs);
    let projects = next["projects"].as_object().filter(|projects| projects.len() <= 50_000);
    let projects = projects.ok_or("設定包專案偏好不合法")?;
    let mut order = 1.0_f64;
    for project in projects.values() {
        if !whole(&project["addedOrder"], -9_007_199_254_740_991.0, 9_007_199_254_740_991.0) {
            return Err("設定包順序不合法".into());
        }
        order = order.max(project["addedOrder"].as_f64().unwrap_or(0.0) + 1.0);
    }
    next["nextOrder"] = json!(order);
    Ok(next)
}

/// `current` with the package in its place, or with what `current` does not have yet.
pub fn combine(current: &Object, incoming: &Object, replace: bool) -> Object {
    let mut next = current.clone();
    if replace {
        next.extend(portable(incoming));
        next.insert("nextOrder".into(), incoming["nextOrder"].clone());
        return next;
    }
    let name = |group: &Value| group["name"].as_str().unwrap_or("").to_lowercase();
    // Where a project's group went: the same group, or one of the same name.
    let mut moved = Object::new();
    let mut groups = next["groups"].as_array().cloned().unwrap_or_default();
    for group in incoming["groups"].as_array().into_iter().flatten() {
        let same = groups.iter().find(|one| one["id"] == group["id"] || name(one) == name(group));
        let id = same.unwrap_or(group)["id"].clone();
        if same.is_none() {
            groups.push(group.clone());
        }
        moved.insert(group["id"].as_str().unwrap_or("").into(), id);
    }
    let mut order = next["nextOrder"].as_f64().unwrap_or(1.0);
    for (id, project) in incoming["projects"].as_object().into_iter().flatten() {
        if next["projects"].get(id).is_some() {
            continue;
        }
        let mut project = project.clone();
        let group = project["groupId"].as_str().and_then(|group| moved.get(group));
        project["groupId"] = group.cloned().unwrap_or_default();
        project["addedOrder"] = json!(order);
        next["projects"][id.as_str()] = project;
        order += 1.0;
    }
    next["nextOrder"] = json!(order);
    for key in ["theme", "locale", "sourceLanguages", "videoAudio", "playOrder"] {
        if let (None, Some(value)) = (next.get(key), incoming.get(key)) {
            next.insert(key.into(), value.clone());
        }
    }
    let before = next.get("sections").and_then(Value::as_array).cloned();
    let mut sections = before.clone().unwrap_or_else(|| vec![json!("favorites"), json!("unclassified")]);
    let added = groups.iter().map(|group| group["id"].clone());
    sections.extend(added.filter(|id| !before.as_ref().is_some_and(|before| before.contains(id))));
    next["groups"] = json!(groups);
    next.insert("sections".into(), json!(sections));
    next
}
