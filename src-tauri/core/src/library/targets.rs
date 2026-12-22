// Game buttons and the places they open (R-646): which file or folder a button may be bound to, what starting it runs, the
// game page's own buttons (Steam, store, saves) and the bundled tools it suggests. Nothing here runs a program or shows a
// dialog: the backend is told which dialog to show, and what to open or start, and does that.
use std::cmp::Ordering;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use icu_locale_core::locale;
use serde_json::{json, Value};

use super::edits::{inner, locale_profile, program_args, project_of, templates};
use super::record_files::{read_folder, save_folder};
use super::state::Row;
use super::{detect, Job, Library};
use crate::folder::{self, check, real, relative, within, Kind};
use crate::game_extras;
use crate::host::Failure;
use crate::records::{array, check as rules, fields, truthy};

/// R-306: what a bound document may be.
fn document(name: &str) -> bool {
    folder::ends(name, &[".pdf", ".html", ".htm", ".txt", ".md", ".rtf"])
}

fn ending(path: &Path) -> String {
    path.extension().map(|end| format!(".{}", end.to_string_lossy().to_lowercase())).unwrap_or_default()
}

// The bundled suggestions in the order `localeCompare` gives them on this computer (Traditional Chinese, no number order).
static TEXT: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| {
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Tertiary);
    let preferences: CollatorPreferences = locale!("zh-Hant").into();
    Collator::try_new(preferences, options).expect("the collation data is built in")
});

fn by_text(a: &str, b: &str) -> Ordering {
    TEXT.compare(a, b)
}

/// R-306: settings tools and manuals at the top of the game, at most 20.
fn suggestions(root: &Path) -> Vec<Value> {
    let mut found = array(&game_extras::bundled(root)).to_vec();
    let text = |item: &Value, key: &str| item[key].as_str().unwrap_or("").to_string();
    found.sort_by(|a, b| {
        by_text(&text(a, "role"), &text(b, "role")).then_with(|| by_text(&text(a, "name"), &text(b, "name")))
    });
    found.truncate(20);
    found
}

/// A file or folder chosen for a button, checked: an absolute path without links on the way, of the kind wanted. Inside
/// the folder it is kept relative to it.
pub fn target_path(root: &Path, file: &str, kind: &str) -> Result<Value, Failure> {
    let given = Path::new(file);
    if !given.is_absolute() || file.contains('\0') {
        return Err("目標路徑不合法".into());
    }
    let drive: PathBuf =
        given.components().take_while(|part| matches!(part, Component::Prefix(_) | Component::RootDir)).collect();
    check(&drive, given)?;
    let target = real(given)?;
    let meta = std::fs::metadata(folder::exact(&target))?;
    let end = ending(&target);
    let right = match kind {
        "folder" => meta.is_dir(),
        "exe" => meta.is_file() && end == ".exe",
        "game" => meta.is_file() && (end == ".exe" || end == ".swf"),
        _ => meta.is_file(),
    };
    if !right {
        return Err("目標類型不符".into());
    }
    let inside = within(root, &target);
    let path = if inside { json!(relative(root, &target)) } else { json!(target) };
    Ok(json!({ "path": path, "relative": inside }))
}

/// Where a bound target is now, checked again.
pub fn resolved(root: &Path, target: &Value, kind: &str) -> Result<PathBuf, Failure> {
    let path = target["path"].as_str().unwrap_or("");
    let file = if target["relative"] == true { root.join(path.replace('/', "\\")) } else { PathBuf::from(path) };
    if target["relative"] == true {
        check(root, &file)?;
    }
    target_path(root, &file.to_string_lossy(), kind)?;
    Ok(file)
}

/// R-307: the Steam App ID from steam_appid.txt at the top of the game, or from a Steam import on the folder.
fn steam_id(root: &Path, record: &Value) -> Option<String> {
    if let Some(found) = game_extras::steam_app(root) {
        return Some(found);
    }
    let value = array(&record["attributes"]).iter().find(|known| known["attributeId"] == "steam-app_id")?;
    let id = match &value["value"] {
        Value::String(text) => text.clone(),
        Value::Number(number) => crate::sources::values::text(&Value::Number(number.clone())),
        _ => return None,
    };
    let digits =
        id.len() <= 10 && id.starts_with(|c: char| ('1'..='9').contains(&c)) && id.bytes().all(|b| b.is_ascii_digit());
    (digits && id.parse::<u64>().is_ok_and(|number| number <= 4_294_967_295)).then_some(id)
}

/// R-310, R-316: the work's page on a store, from what a website import saved. HTTPS only.
fn store(record: &Value) -> Option<(String, &'static str)> {
    const SITES: [(&str, &str); 4] = [("steam", "Steam"), ("dlsite", "DLsite"), ("fanza", "FANZA"), ("booth", "BOOTH")];
    let site_of = |id: &str| {
        SITES
            .iter()
            .find(|(site, _)| id.split_once('-').is_some_and(|(prefix, _)| prefix == *site))
            .map(|(_, name)| *name)
    };
    let order = |id: &str| {
        if id == "steam-store_url" {
            0
        } else if id.ends_with("-store_url") {
            1
        } else {
            2
        }
    };
    let mut found: Vec<&Value> = array(&record["attributes"])
        .iter()
        .filter(|known| {
            let id = known["attributeId"].as_str().unwrap_or("");
            (id.ends_with("-store_url") || id.ends_with("-source_url")) && site_of(id).is_some()
        })
        .collect();
    found.sort_by_key(|known| order(known["attributeId"].as_str().unwrap_or("")));
    let found = found.into_iter().find(|known| {
        known["value"].as_str().is_some_and(|url| fields::http_url(url) && url.starts_with("https://"))
    })?;
    Some((found["value"].as_str()?.to_string(), site_of(found["attributeId"].as_str()?)?))
}

/// The engines of a game: what the scan found, else what detection finds now.
fn engines(row: &Row) -> Value {
    match row.boundary.as_ref().map(|boundary| &boundary["engines"]).filter(|engines| !engines.is_null()) {
        Some(engines) => engines.clone(),
        None => detect(&row.path, false).ok().flatten().map_or(json!([]), |found| found["engines"].clone()),
    }
}

fn saves(row: &Row, engines: &Value, home: &Path) -> Value {
    game_extras::engine_save(&row.path, &json!({ "engines": engines }), home)
}

/// src/shared/media.ts isGameFolder
fn is_game(row: &Row) -> bool {
    let state = row.record.as_ref().map(|record| &record["details"]["boundary"]);
    let mark = state.map_or(&Value::Null, |boundary| &boundary["state"]);
    let tool = mark == "root" && state.is_some_and(|boundary| boundary["role"] == "tool");
    mark != "not-game" && !tool && (row.boundary.is_some() || mark == "root" || mark == "candidate")
}

/// A program chosen in the app settings (R-309 LEProc.exe, R-320 the Flash player, R-431 the video player), checked. Answers
/// where it really is.
pub fn program(path: &Path, kind: &str) -> Result<Value, Failure> {
    let (wanted, said) = match kind {
        "localeEmulator" => ("leproc.exe", "請選擇 Locale Emulator 的 LEProc.exe"),
        "flashPlayer" => ("", "請選擇播放 Flash 的程式（.exe）"),
        _ => ("", "請選擇播放影片的程式（.exe）"),
    };
    let named = |file: &Path| {
        let name = file.file_name().map(|name| name.to_string_lossy().to_lowercase()).unwrap_or_default();
        if wanted.is_empty() {
            ending(file) == ".exe"
        } else {
            name == wanted
        }
    };
    if !path.is_absolute() || (!wanted.is_empty() && !named(path)) {
        return Err(said.into());
    }
    let file = real(path)?;
    if !named(&file) || !std::fs::metadata(folder::exact(&file))?.is_file() {
        return Err(said.into());
    }
    Ok(json!(file))
}

impl Library {
    /// What a game button starts or opens: `{external}` an address, `{open}` a file or folder, `{launch, args}` a program,
    /// with `played` the folder whose play time it counts. `programs`: the Flash player and Locale Emulator from the app
    /// settings.
    pub fn launch(&self, id: &str, template: &str, programs: &Value) -> Result<Value, Failure> {
        let row = self.checked_row(id, false)?;
        let record = read_folder(&row.path)?;
        let project = self.linked(&row.project)?;
        let known = templates(Some(project.definition())).into_iter().find(|known| known["id"] == template);
        let target = record["details"]["targets"].get(template).filter(|target| !target.is_null());
        let (Some(known), Some(target)) = (known, target) else {
            return Err("任務還沒設定；請重新指定".into());
        };
        if known["kind"] != target["kind"] {
            return Err("任務還沒設定；請重新指定".into());
        }
        let root = &row.path;
        let args = array(&target["args"]).to_vec();
        Ok(match target["kind"].as_str().unwrap_or("") {
            "url" => {
                let url = target["path"].as_str().filter(|url| fields::http_url(url)).ok_or("網址無法開啟")?;
                json!({ "external": url })
            }
            "shortcut" => {
                if !folder::ends(target["path"].as_str().unwrap_or(""), &[".lnk", ".url"]) {
                    return Err("捷徑類型不符".into());
                }
                json!({ "open": resolved(root, target, "file")? })
            }
            kind => {
                let wanted = match kind {
                    "folder" => "folder",
                    "exe" => "game",
                    _ => "file",
                };
                let file = resolved(root, target, wanted)?;
                if kind == "file" && !document(&file.to_string_lossy()) {
                    return Err("目標類型不符".into());
                }
                let played = &record["folderId"];
                match kind {
                    "folder" | "file" => json!({ "open": file }),
                    // The extension is read from the real file, the same one the type check looked at.
                    "exe" if ending(&real(&file)?) == ".swf" => {
                        // R-320: an .swf game opens in the Flash player chosen in the app settings (never run by M:orph).
                        let player =
                            programs["flashPlayer"].as_str().ok_or("尚未設定 Flash 播放器；請到應用程式設定指定")?;
                        let mut all = vec![json!(file)];
                        all.extend(args);
                        json!({ "launch": player, "args": all, "played": played })
                    }
                    "exe" if truthy(&target["localeEmulator"]) => {
                        // R-309: LEProc.exe starts the game in the chosen locale and exits at once, so this session is not
                        // timed. R-319: a profile GUID runs with that profile, otherwise LE's default (Japanese).
                        let runner = programs["localeEmulator"]
                            .as_str()
                            .ok_or("尚未設定 Locale Emulator（LEProc.exe）；請到應用程式設定指定")?;
                        let mut all = if locale_profile(&target["localeEmulator"]) {
                            vec![json!("-runas"), target["localeEmulator"].clone()]
                        } else {
                            vec![json!("-run")]
                        };
                        all.push(json!(file));
                        all.extend(args);
                        json!({ "launch": runner, "args": all })
                    }
                    "exe" => json!({ "launch": file, "args": args, "played": played }),
                    _ => {
                        if !truthy(&target["application"]) {
                            return Err("還沒選應用程式".into());
                        }
                        let application = resolved(root, &target["application"], "exe")?;
                        let mut all = args;
                        all.push(json!(file));
                        json!({ "launch": application, "args": all })
                    }
                }
            }
        })
    }

    /// The game page's own buttons (Steam, store, saves) and what it suggests. `programs`: whether Steam is installed, the
    /// Locale Emulator and whether a Flash player is set; `home`: the user's folder, where engines keep saves.
    pub fn extras(&self, id: &str, programs: &Value, home: &Path) -> Result<Value, Failure> {
        let row = self.checked_row(id, false)?;
        let record = read_folder(&row.path).unwrap_or(Value::Null);
        let engines = engines(&row);
        let mut extras = json!({});
        if let Some(steam) = steam_id(&row.path, &record) {
            extras["steamAppId"] = json!(steam);
        }
        extras["steamReady"] = json!(programs["steamReady"] == true);
        if let Some((url, site)) = store(&record) {
            extras["storeUrl"] = json!(url);
            extras["storeSite"] = json!(site);
        }
        let user = truthy(&record["details"]["saveFolder"]);
        let guess = (!user).then(|| saves(&row, &engines, home));
        let state = guess.as_ref().map_or("", |guess| guess["state"].as_str().unwrap_or(""));
        extras["save"] = json!(match state {
            _ if user => "user",
            "found" => "engine",
            "pending" => "pending",
            _ => "none",
        });
        if guess.is_some() && state != "unknown" {
            let names: Vec<&str> = array(&engines).iter().filter_map(Value::as_str).collect();
            extras["saveEngine"] = json!(names.join("／"));
        }
        let bound: Vec<String> = record["details"]["targets"]
            .as_object()
            .into_iter()
            .flat_map(|targets| targets.values())
            .filter(|target| truthy(&target["relative"]))
            .filter_map(|target| target["path"].as_str().map(str::to_lowercase))
            .collect();
        let offered: Vec<Value> = suggestions(&row.path)
            .into_iter()
            .filter(|item| !bound.contains(&item["name"].as_str().unwrap_or("").to_lowercase()))
            .collect();
        extras["suggestions"] = json!(offered);
        let runner = programs["localeEmulator"].as_str();
        extras["localeEmulator"] = json!(runner.is_some());
        extras["localeProfiles"] = runner.map_or(json!([]), |runner| game_extras::locale_profiles(Path::new(runner)));
        extras["flashPlayer"] = json!(programs["flashPlayer"] == true);
        Ok(extras)
    }

    /// R-409: whether the extra buttons of several games can be used, for the cards on screen. Light: no detection beyond
    /// what the scan found; a folder that cannot be read is left out.
    pub fn availability(&self, ids: &Value, steam_ready: bool, home: &Path) -> Value {
        let mut out = json!({});
        let mut seen: Vec<&str> = Vec::new();
        for id in array(ids).iter().filter_map(Value::as_str) {
            if seen.contains(&id) {
                continue;
            }
            seen.push(id);
            let Ok(row) = self.checked_row(id, false) else { continue };
            if !is_game(&row) {
                continue;
            }
            let record = read_folder(&row.path).unwrap_or(Value::Null);
            let steam = match steam_id(&row.path, &record) {
                None => json!({ "ok": false, "reason": "沒有 Steam App ID" }),
                Some(_) if steam_ready => json!({ "ok": true }),
                Some(_) => json!({ "ok": false, "reason": "這台電腦沒有安裝 Steam" }),
            };
            let shop = match store(&record) {
                Some((_, site)) => json!({ "ok": true, "site": site }),
                None => json!({ "ok": false, "reason": "沒有商店網址" }),
            };
            let user = truthy(&record["details"]["saveFolder"]);
            let found = if user {
                Value::Null
            } else {
                let engines = row.boundary.as_ref().map_or(json!([]), |boundary| or_list(&boundary["engines"]));
                saves(&row, &engines, home)
            };
            let save = if user || found["state"] == "found" {
                json!({ "ok": true })
            } else if found["state"] == "pending" {
                json!({ "ok": false, "reason": "還沒有存檔" })
            } else {
                json!({ "ok": false, "reason": "找不到存檔資料夾" })
            };
            out[id] = json!({ "steam": steam, "store": shop, "save": save });
        }
        out
    }

    /// What the game page's own button opens: the game in Steam, its store page, or its saves.
    pub fn extra(&self, id: &str, extra: &str, steam_ready: bool, home: &Path) -> Result<Value, Failure> {
        let row = self.checked_row(id, false)?;
        let record = read_folder(&row.path)?;
        match extra {
            "steam" => {
                let steam = steam_id(&row.path, &record).ok_or("找不到這個遊戲的 Steam App ID")?;
                if !steam_ready {
                    return Err("這台電腦沒有安裝 Steam，無法用 Steam 啟動".into());
                }
                Ok(json!({ "external": format!("steam://run/{steam}") }))
            }
            "store" => Ok(json!({ "external": store(&record).ok_or("這個資料夾沒有商店網址")?.0 })),
            _ => {
                let user = &record["details"]["saveFolder"];
                if truthy(user) {
                    return Ok(json!({ "open": resolved(&row.path, user, "folder")? }));
                }
                let guess = saves(&row, &engines(&row), home);
                if guess["state"] == "pending" {
                    return Err("還沒有存檔；遊戲存檔之後才會出現這個資料夾".into());
                }
                let folder = guess["folder"].as_str().filter(|_| guess["state"] == "found");
                Ok(json!({ "open": folder.ok_or("找不到存檔資料夾；可以在遊戲操作裡自己指定")? }))
            }
        }
    }

    /// The shortcuts (.lnk, .url) directly in a folder, by name.
    pub fn shortcuts(&self, id: &str) -> Result<Value, Failure> {
        let row = self.checked_row(id, false)?;
        let mut found: Vec<String> = folder::list(&row.path)?
            .map_while(Result::ok)
            .filter(|entry| entry.kind == Kind::File && folder::ends(&entry.name, &[".lnk", ".url"]))
            .map(|entry| entry.name)
            .collect();
        found.sort_by(|a, b| crate::content::by_name(a, b));
        Ok(json!(found))
    }
}

/// `a ?? []`
fn or_list(value: &Value) -> Value {
    if value.is_null() {
        json!([])
    } else {
        value.clone()
    }
}

impl Job<'_> {
    /// Binds a game button, or sets the folder of a game's saves. A target picked in a dialog comes in `chosen`, one path
    /// for each dialog so far; while one is missing the answer is the dialog to show (`{choose, at}`), so every check that
    /// can be made comes before it. Null once it is written.
    pub fn pick(&mut self, id: &str, revision: f64, request: &Value, chosen: &Value) -> Result<Value, Failure> {
        let chosen: Vec<&str> = array(chosen).iter().filter_map(Value::as_str).collect();
        if request["action"] == "chooseSaveFolder" {
            let row = self.checked_row(id, true)?;
            let Some(picked) = chosen.first() else {
                return Ok(json!({ "choose": "folder", "at": row.path }));
            };
            let folder = target_path(&row.path, picked, "folder")?;
            let change = json!({ "action": "saveFolder", "folder": folder });
            self.edit(id, revision, &change, "")?;
            return Ok(Value::Null);
        }
        let (row, mut record) = self.record(id, revision)?;
        let project = project_of(self, &row);
        let template = templates(project.as_ref()).into_iter().find(|known| known["id"] == request["templateId"]);
        let template = template.filter(|_| project.is_some()).ok_or("任務版型不存在")?;
        let kind = template["kind"].as_str().unwrap_or("");
        let args = program_args(&request["args"]);
        let bad_locale = request.get("localeEmulator").is_some_and(|locale| !locale.is_boolean());
        if args.is_none()
            || (matches!(kind, "url" | "folder" | "shortcut" | "file") && !args.is_some_and(Vec::is_empty))
            || bad_locale
        {
            return Err("參數不合法".into());
        }
        let root = row.path.clone();
        let target = match kind {
            "url" => {
                let url = request["url"].as_str().filter(|url| fields::http_url(url)).ok_or("網址無法開啟")?;
                json!({ "kind": "url", "path": url, "relative": false, "args": [] })
            }
            "shortcut" => {
                // Picked from the folder's own list, never through a dialog that may resolve the shortcut to its target.
                let name = request["shortcut"].as_str().filter(|name| {
                    !name.is_empty()
                        && !name.contains(['\\', '/', '\0'])
                        && folder::ends(name, &[".lnk", ".url"])
                        && name.len() > 4
                });
                let name = name.ok_or("請選擇資料夾內的捷徑（.lnk／.url）")?;
                target_path(&root, &root.join(name).to_string_lossy(), "file")?;
                json!({ "kind": "shortcut", "path": name, "relative": true, "args": [] })
            }
            _ => {
                let dialog = match kind {
                    "file-app" => "exe",
                    "exe" => "game",
                    other => other,
                };
                let Some(first) = chosen.first() else {
                    return Ok(json!({ "choose": dialog, "at": root }));
                };
                let wanted = match kind {
                    "folder" => "folder",
                    "file" => "file",
                    "exe" => "game",
                    _ => "exe",
                };
                let selected = target_path(&root, first, wanted)?;
                // A bundled document is opened from inside the game folder only (R-306).
                if kind == "file"
                    && (selected["relative"] != true || !document(selected["path"].as_str().unwrap_or("")))
                {
                    return Err("請選擇遊戲資料夾內的說明文件（PDF、HTML、TXT、MD、RTF）".into());
                }
                if kind == "file-app" {
                    let Some(second) = chosen.get(1) else {
                        return Ok(json!({ "choose": "file", "at": root }));
                    };
                    let file = target_path(&root, second, "file")?;
                    json!({ "kind": kind, "path": file["path"], "relative": file["relative"], "args": request["args"], "application": selected })
                } else {
                    let existing = record["details"]["targets"].get(template["id"].as_str().unwrap_or(""));
                    let locale = if kind != "exe" {
                        Value::Null
                    } else {
                        match request.get("localeEmulator") {
                            Some(given) => {
                                if given == true {
                                    json!(true)
                                } else {
                                    Value::Null
                                }
                            }
                            None => existing
                                .filter(|known| known["kind"] == "exe")
                                .map_or(Value::Null, |known| known["localeEmulator"].clone()),
                        }
                    };
                    let args = if kind == "file" { json!([]) } else { request["args"].clone() };
                    let mut target = json!({ "kind": kind, "path": selected["path"], "relative": selected["relative"], "args": args });
                    if truthy(&locale) {
                        target["localeEmulator"] = locale;
                    }
                    target
                }
            }
        };
        let details = inner(&mut record, "details", json!({ "schemaVersion": 1 }))?;
        inner(details, "targets", json!({}))?[template["id"].as_str().unwrap_or("")] = target;
        rules::details(&record["details"])?;
        save_folder(&root, record, revision, self.hide, true)?;
        self.reread(id);
        Ok(Value::Null)
    }

    /// R-306: a bundled tool or manual the game page suggested, bound to a button: one of the same kind and name that this
    /// game has not used yet, or a new one.
    pub fn add_suggestion(&mut self, id: &str, revision: f64, name: &Value) -> Result<(), Failure> {
        let (row, mut record) = self.record(id, revision)?;
        let suggestion =
            suggestions(&row.path).into_iter().find(|item| item["name"] == *name).ok_or("這個檔案不在建議清單裡")?;
        let config = suggestion["role"] == "config";
        let kind = if config { "exe" } else { "file" };
        let file = row.path.join(suggestion["name"].as_str().unwrap_or(""));
        let target = target_path(&row.path, &file.to_string_lossy(), kind)?;
        if target["relative"] != true {
            return Err("目標路徑不合法".into());
        }
        let project = project_of(self, &row).ok_or("專案尚未連結")?;
        let base = if config { "設定程式" } else { "說明書" };
        let known = templates(Some(&project));
        let free = known.iter().find(|template| {
            let label = template["label"].as_str().unwrap_or("");
            template["kind"] == kind
                && (label == base || label.starts_with(&format!("{base} ")))
                && !record["details"]["targets"].get(template["id"].as_str().unwrap_or("")).is_some_and(truthy)
        });
        let template = match free {
            Some(template) => template.clone(),
            None => {
                if known.len() >= 30 {
                    return Err("遊戲操作按鈕已達上限（30 個）".into());
                }
                let used: Vec<&str> = known.iter().filter_map(|template| template["label"].as_str()).collect();
                let mut label = base.to_string();
                let mut n = 2;
                while used.contains(&label.as_str()) {
                    label = format!("{base} {n}");
                    n += 1;
                }
                let template = json!({ "id": super::token(), "label": label, "kind": kind, "color": "#868e96" });
                let mut next = project.clone();
                let mut all = known.clone();
                all.push(template.clone());
                next["actionTemplates"] = json!(all);
                self.save_project(next)?;
                template
            }
        };
        let details = inner(&mut record, "details", json!({ "schemaVersion": 1 }))?;
        let bound = json!({ "kind": kind, "path": target["path"], "relative": target["relative"], "args": [] });
        inner(details, "targets", json!({}))?[template["id"].as_str().unwrap_or("")] = bound;
        rules::details(&record["details"])?;
        save_folder(&row.path, record, revision, self.hide, true)?;
        self.library.refresh(id)
    }
}
