// Backups (R-644): a folder with the settings package, an export of every linked project and backup.json, which is written
// last, so a folder without it is no backup. The exports themselves are made and read by the backend (library-export.ts)
// until R-645. The app keeps its backups in <app data>\backups; `root` is the app data folder here.
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use crate::files;
use crate::folder::{self, exact, real, safe_path, within, Kind};
use crate::host::{sentence, Failure};
use crate::json;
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
