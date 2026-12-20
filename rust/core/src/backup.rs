// Backups (R-644): a folder with the settings package, an export of every linked project and backup.json, which is written
// last, so a folder without it is no backup. The exports themselves are made and read by library/export.rs.
// The app keeps its backups in <app data>\backups; `root` is the app data folder here.
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::files;
use crate::folder::{self, exact, real, relative, safe_path, within, Kind};
use crate::host::{sentence, Failure};
use crate::json;
use crate::library;
use crate::native_text::fmt;
use crate::search::locked;
use crate::settings::{self, MAX_BYTES};
use crate::sources::values::length;

const LIST: &str = "backup.json";
const SETTINGS: &str = "settings.json";
const PROJECTS: &str = "projects";
const KIND: &str = "morph.backup";

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

// M-orph-backup-20261217T040506, with -2 and so on for more in one second.
fn is_id(id: &str) -> bool {
    let Some((stamp, rest)) = id.strip_prefix("M-orph-backup-").and_then(|id| id.split_at_checked(15)) else {
        return false;
    };
    let number = rest.strip_prefix('-').unwrap_or("0");
    stamp.bytes().all(|b| b.is_ascii_digit() || b == b'T')
        && (rest.is_empty() || rest.starts_with('-'))
        && (1..=3).contains(&number.len())
        && number.bytes().all(|b| b.is_ascii_digit())
}

// A place inside the backup: no drive, no start at the root, no way up.
fn inside(value: &Value) -> bool {
    value.as_str().is_some_and(|path| {
        (1..300).contains(&length(path))
            && !path.split(['\\', '/']).any(|part| part.is_empty() || part == "..")
            && Path::new(path).components().all(|part| matches!(part, Component::Normal(_)))
    })
}

fn is_list(v: &Value) -> bool {
    let empty = Vec::new();
    let projects = v["projects"].as_array();
    let ids: HashSet<&str> = projects.unwrap_or(&empty).iter().map(|project| text(project, "projectId")).collect();
    let key = |id: &str| {
        (1..=80).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    };
    let short = |value: &Value, most: usize| value.as_str().is_some_and(|text| length(text) <= most);
    v["kind"] == KIND
        && v["schemaVersion"].as_f64() == Some(1.0)
        && v["createdAt"].is_string()
        && v["appVersion"].is_string()
        && v.get("label").is_none_or(|label| label == "manual" || label == "auto")
        && v.get("settings").is_none_or(inside)
        && projects.is_some_and(|projects| {
            projects.len() <= 500
                && ids.len() == projects.len()
                && projects.iter().all(|project| {
                    key(text(project, "projectId"))
                        && short(&project["name"], 200)
                        && short(&project["root"], 1000)
                        && inside(&project["dir"])
                })
        })
}

fn read_list(backup: &Path) -> Result<Value, Failure> {
    safe_path(backup, Path::new(LIST))?;
    let file = backup.join(LIST);
    let Some(meta) = std::fs::metadata(exact(&file)).ok().filter(|meta| meta.is_file()) else {
        return Err("這個資料夾不是 M:orph 備份（找不到 backup.json）".into());
    };
    if meta.len() > MAX_BYTES {
        return Err("備份清單過大".into());
    }
    let bytes = files::read(&file)?.unwrap_or_default();
    files::json(&bytes).ok().filter(is_list).ok_or_else(|| "不是有效的 M:orph 備份".into())
}

fn remove(folder: &Path) -> std::io::Result<()> {
    std::fs::remove_dir_all(exact(folder))
}

// The linked project folder that holds a place, if one does.
fn project_around<'a>(args: &'a Value, place: &Path) -> Option<&'a str> {
    let mut roots = args["roots"].as_array().into_iter().flatten().filter_map(Value::as_str);
    roots.find(|root| within(Path::new(root), place))
}

/// Makes the folder of a new backup in `parent` with the settings in it, and says where the projects go. `settings`: whether
/// they could be saved; damaged settings must not stop a backup of the projects.
pub fn start(parent: &Path, args: &Value) -> Result<Value, Failure> {
    std::fs::create_dir_all(exact(parent))?;
    let parent = real(parent)?;
    // Inside a project's folder the copied records would be scanned as that project's folders.
    if let Some(root) = project_around(args, &parent) {
        return Err(sentence("備份位置不能放在專案資料夾裡，請選擇其他位置：{0}", root));
    }
    let stamp: String = settings::now().replace(['-', ':'], "").chars().take(15).collect();
    let name = |n: u32| if n == 1 { String::new() } else { format!("-{n}") };
    let mut n = 1;
    let backup = loop {
        let backup = parent.join(format!("M-orph-backup-{stamp}{}", name(n)));
        match std::fs::create_dir(exact(&backup)) {
            Ok(()) => break backup,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && n < 100 => n += 1,
            Err(error) => return Err(error.into()),
        }
    };
    let projects = backup.join(PROJECTS);
    if let Err(error) = std::fs::create_dir(exact(&projects)) {
        let _ = remove(&backup);
        return Err(error.into());
    }
    let saved = settings::store(args)
        .and_then(|store| locked(&store).export(&settings::ids(args)))
        .and_then(|package| Ok(files::write_new(&backup.join(SETTINGS), json::pretty(&package).as_bytes())?));
    let skipped = saved.as_ref().err().map(|failure| sentence("設定：{0}", &failure.message).message);
    Ok(json!({
        "dir": backup,
        "projects": projects,
        "settings": saved.is_ok(),
        "skipped": skipped.into_iter().collect::<Vec<_>>(),
    }))
}

/// Writes backup.json into the folder that `start` made. When that fails, the folder goes: without it, it is no backup.
pub fn finish(backup: &Path, args: &Value) -> Result<Value, Failure> {
    let id = backup.file_name().unwrap_or_default().to_string_lossy().into_owned();
    if !is_id(&id) || exact(&backup.join(LIST)).exists() {
        return Err("invalid path".into());
    }
    let mut list = json!({
        "kind": KIND,
        "schemaVersion": 1,
        "createdAt": settings::now(),
        "appVersion": args["appVersion"],
        "label": "manual",
    });
    if args["settings"] == true {
        list["settings"] = json!(SETTINGS);
    }
    list["projects"] = args["projects"].clone();
    if let Err(error) = files::write_new(&backup.join(LIST), json::pretty(&list).as_bytes()) {
        let _ = remove(backup);
        return Err(error.into());
    }
    Ok(json!({ "dir": backup, "id": id }))
}

/// What is in a backup folder the user chose: its list, and what its settings would change. Settings that cannot be read
/// leave only the projects to restore.
pub fn open(chosen: &Path, args: &Value) -> Result<Value, Failure> {
    let backup = real(chosen)?;
    let list = read_list(&backup)?;
    let mut answer = json!({ "dir": backup });
    if let Some(file) = list["settings"].as_str() {
        safe_path(&backup, Path::new(file))?;
        let preview = || -> Result<Value, Failure> {
            let bytes = folder::read_small(&backup.join(file), MAX_BYTES).ok_or("no settings")?;
            let store = settings::store(args)?;
            let preview = locked(&store).preview(&files::json(&bytes)?, &settings::ids(args));
            preview
        };
        if let Ok(preview) = preview() {
            answer["settings"] = json!({
                "token": preview["token"],
                "changes": preview["changes"].as_array().map_or(0, Vec::len),
            });
        }
    }
    answer["manifest"] = list;
    Ok(answer)
}

fn kept(root: &Path) -> PathBuf {
    root.join("backups")
}

/// A kept backup by its id. The id comes from the window, so it must look like one and stay inside the folder.
pub fn find(root: &Path, args: &Value) -> Result<PathBuf, Failure> {
    let (id, kept) = (text(args, "id"), kept(root));
    if !is_id(id) {
        return Err("備份不存在".into());
    }
    safe_path(&kept, Path::new(id))?;
    if !exact(&kept.join(id).join(LIST)).exists() {
        return Err("備份不存在".into());
    }
    Ok(kept.join(id))
}

fn size(folder: &Path) -> std::io::Result<u64> {
    let mut total = 0;
    for entry in folder::list(folder)? {
        let entry = entry?;
        total += match entry.kind {
            Kind::File => entry.size,
            Kind::Folder => size(&folder.join(entry.name))?,
            Kind::Link => 0,
        };
    }
    Ok(total)
}

/// The kept backups, the newest first. A damaged or foreign folder is not listed and not touched.
pub fn list(root: &Path) -> Vec<Value> {
    let entry = |id: &str| -> Option<Value> {
        let backup = find(root, &json!({ "id": id })).ok()?;
        let list = read_list(&backup).ok()?;
        Some(json!({
            "id": id,
            "createdAt": list["createdAt"],
            "label": list.get("label").cloned().unwrap_or(json!("manual")),
            "size": size(&backup).ok()?,
            "projects": list["projects"].as_array().map_or(0, Vec::len),
        }))
    };
    let entries = folder::list(&kept(root)).into_iter().flatten().flatten();
    let mut backups: Vec<Value> = entries.filter_map(|found| entry(&found.name)).collect();
    backups.sort_by(|a, b| text(b, "createdAt").cmp(text(a, "createdAt")));
    backups
}

pub fn delete(root: &Path, args: &Value) -> Result<(), Failure> {
    let _step = library::write_step()?;
    Ok(remove(&find(root, args)?)?)
}

// Everything but `last`.
fn copy(from: &Path, to: &Path, last: &str) -> Result<(), Failure> {
    for entry in folder::list(from)? {
        let entry = entry?;
        if entry.name == last {
            continue;
        }
        let (from, to) = (from.join(&entry.name), to.join(&entry.name));
        match entry.kind {
            Kind::File => std::fs::copy(exact(&from), exact(&to)).map(drop)?,
            Kind::Folder => {
                std::fs::create_dir(exact(&to))?;
                copy(&from, &to, "")?
            }
            Kind::Link => return Err("不跟隨符號連結或 junction".into()),
        }
    }
    Ok(())
}

/// Copies a kept backup to another place: another disk, another computer.
pub fn export(root: &Path, args: &Value) -> Result<PathBuf, Failure> {
    let _step = library::write_step()?;
    let source = find(root, args)?;
    let place = real(&crate::host::path_arg(args, "to")?)?;
    if let Some(root) = project_around(args, &place) {
        return Err(sentence("匯出位置不能放在專案資料夾裡，請選擇其他位置：{0}", root));
    }
    if within(&real(&kept(root))?, &place) {
        return Err("請選擇程式備份資料夾以外的位置".into());
    }
    let target = place.join(text(args, "id"));
    if std::fs::symlink_metadata(exact(&target)).is_ok() {
        return Err(sentence("這個位置已經有同名的備份：{0}", &target.to_string_lossy()));
    }
    std::fs::create_dir(exact(&target))?;
    // The list last: until it is there, an incomplete copy is no backup.
    let copied = copy(&source, &target, LIST)
        .and_then(|()| Ok(std::fs::copy(exact(&source.join(LIST)), exact(&target.join(LIST))).map(drop)?));
    if let Err(failure) = copied {
        let _ = remove(&target);
        return Err(failure);
    }
    Ok(target)
}

// --- Full backup orchestration (R-660, mirrors src/backend/backup.ts) ---

struct BackupPlan {
    dir: PathBuf,
    manifest: Value,
    settings_token: Option<String>,
    imports: HashMap<String, Value>,
    projects: Vec<Value>,
    expires: Instant,
}

static PLANS: LazyLock<Mutex<HashMap<String, BackupPlan>>> = LazyLock::new(Mutex::default);

const PLAN_TTL: Duration = Duration::from_secs(3600);

fn is_directory(dir: &Path) -> bool {
    std::fs::metadata(exact(dir)).is_ok_and(|meta| meta.is_dir())
}

fn is_unc_or_device(root: &str) -> bool {
    root.starts_with("\\\\") || root.starts_with("//") || root.starts_with("\\/") || root.starts_with("/\\")
}

fn preview_project(
    lib: &library::Library,
    plan: &mut BackupPlan,
    index: usize,
    root: &str,
    chosen: bool,
) -> Result<Value, Failure> {
    let entry = plan.manifest["projects"][index].clone();
    let project_id = entry["projectId"].as_str().unwrap_or("").to_string();
    let name = entry["name"].as_str().unwrap_or("").to_string();
    let dir_str = entry["dir"].as_str().unwrap_or("");
    let mut bundle = plan.dir.clone();
    for part in dir_str.split('/') {
        if !part.is_empty() {
            bundle.push(part);
        }
    }
    let rel_bundle = PathBuf::from(dir_str.replace('/', "\\"));
    safe_path(&plan.dir, &rel_bundle)?;
    plan.imports.remove(&project_id);

    let root_path = Path::new(root);
    if !chosen {
        if !root_path.is_absolute() || is_unc_or_device(root) || !is_directory(root_path) {
            return Ok(json!({ "projectId": project_id, "name": name, "root": root, "state": "missing" }));
        }
        let has_def = library::project_file(root_path, &project_id)
            .and_then(|definition| library::file_exists(&definition))
            .unwrap_or(false);
        if !has_def {
            return Ok(json!({ "projectId": project_id, "name": name, "root": root, "state": "missing" }));
        }
    } else if !is_directory(root_path) {
        return Ok(json!({ "projectId": project_id, "name": name, "root": root, "state": "missing" }));
    }

    let noop = |_: Value| {};
    match lib.run_op("importPreview", &json!({ "from": bundle, "root": root_path }), &noop) {
        Ok(preview) => {
            plan.imports.insert(project_id.clone(), preview.clone());
            let blocker = preview["blocker"].as_str();
            let warnings: Vec<&str> = preview["warnings"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let state = if blocker.is_some() { "blocked" } else { "ready" };
            let message = blocker.map(String::from).unwrap_or_else(|| warnings.join(" "));
            Ok(json!({
                "projectId": project_id,
                "name": name,
                "root": preview["root"],
                "state": state,
                "message": message,
                "folders": preview["folders"],
            }))
        }
        Err(error) => Ok(json!({
            "projectId": project_id,
            "name": name,
            "root": root,
            "state": "blocked",
            "message": error.message,
        })),
    }
}

fn plan_view(token: &str, plan: &BackupPlan, changes: Option<usize>) -> Value {
    let mut out = json!({
        "token": token,
        "createdAt": plan.manifest["createdAt"],
        "projects": plan.projects,
    });
    if let Some(changes) = changes {
        out["settings"] = json!({ "changes": changes });
    }
    out
}

pub fn create_backup(
    library_store: &str,
    settings_store: &str,
    parent: &Path,
    app_version: &str,
) -> Result<Value, Failure> {
    let _step = library::write_step()?;
    let lib = library::get(library_store)?;
    let ids = lib.project_ids();
    let roots = lib.project_roots();
    let started = start(
        parent,
        &json!({ "store": settings_store, "ids": ids, "roots": roots }),
    )?;
    let started_dir = PathBuf::from(started["dir"].as_str().unwrap_or(""));
    let started_projects = PathBuf::from(started["projects"].as_str().unwrap_or(""));
    let settings_ok = started["settings"] == true;
    let mut skipped: Vec<String> = started["skipped"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(String::from))
        .collect();

    let mut projects: Vec<Value> = Vec::new();
    let state = lib.current_state();
    let noop = |_: Value| {};
    for linked in &state.projects {
        let name = linked
            .project
            .as_ref()
            .and_then(|p| p["name"].as_str())
            .map(String::from)
            .unwrap_or_else(|| linked.root.to_string_lossy().into_owned());
        if linked.project.is_none() || linked.error.is_some() {
            skipped.push(name);
            continue;
        }
        match lib.run_op(
            "export",
            &json!({
                "projectId": linked.id,
                "to": started_projects,
                "appVersion": app_version,
            }),
            &noop,
        ) {
            Ok(result) => {
                let exported_dir = PathBuf::from(result["dir"].as_str().unwrap_or(""));
                let rel_dir = relative(&started_dir, &exported_dir);
                projects.push(json!({
                    "projectId": linked.id,
                    "name": name,
                    "root": linked.root,
                    "dir": rel_dir,
                }));
            }
            Err(error) => {
                skipped.push(format!("{name}：{}", error.message));
            }
        }
    }

    let finished = match finish(
        &started_dir,
        &json!({
            "appVersion": app_version,
            "settings": settings_ok,
            "projects": projects,
        }),
    ) {
        Ok(val) => val,
        Err(error) => {
            if !exact(&started_dir.join(LIST)).exists() {
                let _ = remove(&started_dir);
            }
            return Err(error);
        }
    };
    Ok(json!({
        "dir": finished["dir"],
        "id": finished["id"],
        "projects": projects.len(),
        "skipped": skipped,
    }))
}

pub fn create_kept_backup(
    library_store: &str,
    settings_store: &str,
    app_version: &str,
) -> Result<Value, Failure> {
    let lib = library::get(library_store)?;
    let parent = kept(lib.user_data());
    create_backup(library_store, settings_store, &parent, app_version)
}

pub fn preview_backup(
    library_store: &str,
    settings_store: &str,
    chosen: &Path,
) -> Result<Value, Failure> {
    let lib = library::get(library_store)?;
    let ids = lib.project_ids();
    let opened = open(chosen, &json!({ "store": settings_store, "ids": ids }))?;
    let dir = PathBuf::from(opened["dir"].as_str().unwrap_or(""));
    let manifest = opened["manifest"].clone();
    let settings_token = opened["settings"]["token"].as_str().map(String::from);
    let changes = opened["settings"]["changes"].as_u64().map(|n| n as usize);

    let mut plan = BackupPlan {
        dir,
        manifest: manifest.clone(),
        settings_token,
        imports: HashMap::new(),
        projects: Vec::new(),
        expires: Instant::now() + PLAN_TTL,
    };

    let count = manifest["projects"].as_array().map_or(0, Vec::len);
    for index in 0..count {
        let root = manifest["projects"][index]["root"].as_str().unwrap_or("").to_string();
        let entry = preview_project(&lib, &mut plan, index, &root, false)?;
        plan.projects.push(entry);
    }

    let token = uuid::Uuid::new_v4().to_string();
    let out = plan_view(&token, &plan, changes);
    let now = Instant::now();
    let mut plans = locked(&PLANS);
    plans.retain(|_, old| old.expires >= now);
    while plans.len() >= 10 {
        let Some(oldest) = plans.iter().min_by_key(|(_, p)| p.expires).map(|(k, _)| k.clone()) else {
            break;
        };
        plans.remove(&oldest);
    }
    plans.insert(token, plan);
    Ok(out)
}

pub fn locate_backup_project(
    library_store: &str,
    token: &str,
    project_id: &str,
    root: &Path,
) -> Result<Value, Failure> {
    let lib = library::get(library_store)?;
    let now = Instant::now();
    let mut plans = locked(&PLANS);
    let plan = plans
        .get_mut(token)
        .filter(|plan| plan.expires >= now)
        .ok_or_else(|| Failure::from("還原預覽已過期，請重新選擇備份"))?;
    let index = plan.manifest["projects"]
        .as_array()
        .and_then(|list| list.iter().position(|p| p["projectId"].as_str() == Some(project_id)))
        .ok_or_else(|| Failure::from("備份裡沒有這個專案"))?;
    let root_str = root.to_string_lossy().into_owned();
    let updated = preview_project(&lib, plan, index, &root_str, true)?;
    plan.projects[index] = updated;
    let changes = plan.settings_token.as_ref().map(|_| 0);
    Ok(plan_view(token, plan, changes))
}

pub fn apply_backup(
    library_store: &str,
    settings_store: &str,
    token: &str,
    apply_settings: bool,
    project_ids: &[String],
) -> Result<Value, Failure> {
    let _step = library::write_step()?;
    let lib = library::get(library_store)?;
    let now = Instant::now();
    let plan = {
        let mut plans = locked(&PLANS);
        match plans.remove(token) {
            Some(plan) if plan.expires >= now => plan,
            _ => return Err("還原預覽已過期，請重新選擇備份".into()),
        }
    };

    let mut restored: Vec<String> = Vec::new();
    let mut failed: Vec<String> = Vec::new();
    let noop = |_: Value| {};

    for project_id in project_ids {
        let entry = plan.projects.iter().find(|p| p["projectId"].as_str() == Some(project_id.as_str()));
        let preview = plan.imports.get(project_id);
        let ready = entry.is_some_and(|e| e["state"].as_str() == Some("ready"));
        let (Some(entry), Some(preview), true) = (entry, preview, ready) else {
            let label = entry.and_then(|e| e["name"].as_str()).unwrap_or(project_id.as_str());
            failed.push(fmt("{0}：找不到可還原的位置", &[label]));
            continue;
        };
        let name = entry["name"].as_str().unwrap_or(project_id.as_str()).to_string();
        let import_token = preview["token"].as_str().unwrap_or("");
        match lib.run_op("import", &json!({ "token": import_token, "overwrite": false }), &noop) {
            Ok(_) => restored.push(name),
            Err(error) => failed.push(format!("{name}：{}", error.message)),
        }
    }

    let mut settings_undo: Option<String> = None;
    if apply_settings {
        if let Some(settings_token) = plan.settings_token.as_deref() {
            let current_ids = lib.project_ids();
            let id_refs: Vec<&str> = current_ids.iter().map(String::as_str).collect();
            match settings::apply_package(settings_store, &id_refs, settings_token) {
                Ok(state) => {
                    settings_undo = state["backupId"].as_str().map(String::from);
                }
                Err(error) => {
                    failed.push(fmt("設定：{0}", &[&error.message]));
                }
            }
        }
    }

    let mut result = json!({
        "projects": restored,
        "failed": failed,
        "settings": settings_undo.is_some(),
    });
    if let Some(undo) = settings_undo {
        result["settingsUndo"] = json!(undo);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_names_of_backups_are_backups() {
        for id in ["M-orph-backup-20261217T040506", "M-orph-backup-20261217T040506-2"] {
            assert!(is_id(id), "{id}");
        }
        for id in ["", "..", "M-orph-backup-", "M-orph-backup-20261217T040506-", "M-orph-backup-20261217T040506x",
            "M-orph-backup-20261217T040506-1234", "M-orph-backup-20261217T04050/", "M-orph-backup-20261217T040506-2/.."]
        {
            assert!(!is_id(id), "{id}");
        }
    }

    #[test]
    fn a_place_in_a_backup_stays_in_it() {
        for path in ["settings.json", "projects/a", "projects\\a"] {
            assert!(inside(&json!(path)), "{path}");
        }
        for path in ["", "..", "a/../b", "a\\..\\b", "/a", "\\a", "C:a", "c:/a", "a//b", "\\\\host\\share"] {
            assert!(!inside(&json!(path)), "{path}");
        }
    }
}
