// What a game's page shows beside the game (R-305–R-310): its Steam App ID, where the engine keeps saves, the programs and
// manuals that came with it. Everything is read-only.
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::folder::{self, ends, starts, Kind};
use crate::renpy;

/// R-307: the number in steam_appid.txt at the top of the game.
pub fn steam_app(root: &Path) -> Option<String> {
    let text = folder::small_text(root, "steam_appid.txt", 64)?;
    let id = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let plain = !id.starts_with('0') && !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit());
    (plain && id.parse::<u32>().is_ok()).then(|| id.to_string())
}

// A name taken from a game file must stay one plain folder name before it is joined to a user folder.
fn plain(name: &str) -> Option<&str> {
    let fits = !name.is_empty() && name.encode_utf16().count() <= 200;
    let refused = name.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|', '\0']);
    (fits && !refused && !name.bytes().all(|byte| byte == b'.')).then_some(name)
}

enum Saves {
    Found(PathBuf),
    /// A place the engine is known to use that does not exist yet (the game has not saved).
    Pending,
    Unknown,
}

// R-305, R-384: where the engine keeps saves. All names must stay one plain folder name.
// - Unity: *_Data/app.info names the company and product (AppData\LocalLow).
// - Ren'Py: config.save_directory in game/options.rpy, else in options.rpyc (loose or inside an .rpa)
//   (AppData\Roaming\RenPy).
// - Godot: project.godot next to the game (an exported game keeps its settings inside the .pck, which is not read):
//   AppData\Roaming\Godot\app_userdata\<config/name>, or <custom_user_dir_name> under AppData\Roaming.
// - RPG Maker 2000/2003: Save01.lsd… next to RPG_RT.exe, so the game folder itself.
// - NW.js (nw.pak next to the game) and Electron (resources\app): package.json `name`. NW.js keeps its profile in
//   AppData\Local\<name>; Electron in AppData\Roaming\<productName or name>. TyranoScript games and unidentified
//   packaged apps only; Electron's app.asar is not opened.
// - RPG Maker MV/MZ: save or www/save inside the game; WOLF: Save; RPG Maker XP–Ace: Save (R-416 shelved).
fn saves(root: &Path, engines: &[&str], home: &Path) -> Saves {
    let is = |engine: &str| engines.contains(&engine);
    let user = home.join("AppData");
    let mut pending = false;
    let mut places = Vec::new();
    if is("Unity") {
        for entry in folder::list(root).into_iter().flatten().map_while(Result::ok) {
            if entry.kind == Kind::Folder && ends(&entry.name, &["_Data"]) {
                let info = folder::small_text(root, &format!("{}/app.info", entry.name), 4096).unwrap_or_default();
                let mut lines = info.split('\n').map(str::trim);
                let (company, product) = (lines.next().and_then(plain), lines.next().and_then(plain));
                if let (Some(company), Some(product)) = (company, product) {
                    places.push(user.join("LocalLow").join(company).join(product));
                }
            }
        }
    }
    if is("Ren’Py") {
        let name = match folder::small_text(root, "game/options.rpy", 64 * 1024) {
            Some(options) => renpy::setting(&options),
            None => renpy::save_folder(root),
        };
        if let Some(name) = name.as_deref().and_then(plain) {
            places.push(user.join("Roaming").join("RenPy").join(name));
        }
    }
    if is("Godot") {
        if let Some(project) = folder::small_text(root, "project.godot", 64 * 1024) {
            places.extend(godot(&project).map(|below| user.join("Roaming").join(below)));
        }
    }
    let is_folder = |path: &Path| std::fs::metadata(folder::exact(path)).is_ok_and(|meta| meta.is_dir());
    for place in places {
        if is_folder(&place) {
            return Saves::Found(place);
        }
        pending = true;
    }
    if is("RPG Maker 2000/2003") {
        let saved = |name: &str| {
            name.len() == 10
                && starts(name, &["save"])
                && ends(name, &[".lsd"])
                && name.as_bytes()[4..6].iter().all(u8::is_ascii_digit)
        };
        if folder::list(root).into_iter().flatten().map_while(Result::ok).any(|entry| saved(&entry.name)) {
            return Saves::Found(root.to_path_buf());
        }
        pending = true;
    }
    if is("TyranoScript") || engines.is_empty() {
        if let Some(place) = packaged_app(root, &user) {
            if is_folder(&place) {
                return Saves::Found(place);
            }
            pending = true;
        }
    }
    let maker = is("RPG Maker MV") || is("RPG Maker MZ");
    let mut inside = Vec::new();
    if maker {
        inside.extend(["www/save", "save"]);
    }
    if is("RPG Maker XP/VX/Ace") || is("WOLF RPG") {
        inside.push("Save");
    }
    for below in inside {
        let place = below.split('/').fold(root.to_path_buf(), |place, part| place.join(part));
        if folder::safe_path(root, Path::new(below)).is_ok() && is_folder(&place) {
            return Saves::Found(place);
        }
    }
    // Engines that create their save folder on the first save are known, just empty so far.
    if pending || maker || is("WOLF RPG") {
        Saves::Pending
    } else {
        Saves::Unknown
    }
}

// The folder below AppData\Roaming that project.godot names.
fn godot(project: &str) -> Option<PathBuf> {
    let value = |key: &str| {
        project.lines().find_map(|line| line.strip_prefix(key)?.trim_start().strip_prefix('=')).map(str::trim_start)
    };
    let text = |key: &str| value(key)?.strip_prefix('"')?.split_once('"').map(|(text, _)| text);
    let custom = value("config/use_custom_user_dir").is_some_and(|value| value.starts_with("true"));
    if let Some(name) = text("config/custom_user_dir_name").filter(|_| custom).and_then(plain) {
        return Some(name.into());
    }
    let name = text("config/name").and_then(plain)?;
    Some(Path::new("Godot").join("app_userdata").join(name))
}

// NW.js and Electron keep their profile (local storage, and so many games' saves) under the app's package.json name.
fn packaged_app(root: &Path, user: &Path) -> Option<PathBuf> {
    let has = |name: &&str| {
        folder::safe_path(root, Path::new(name)).is_ok()
            && std::fs::metadata(folder::exact(&root.join(name))).is_ok_and(|meta| meta.is_file())
    };
    let nw = ["nw.pak", "nw_100_percent.pak", "nw_200_percent.pak"].iter().any(has);
    let file = if nw { "package.json" } else { "resources/app/package.json" };
    let manifest: Value = serde_json::from_str(&folder::small_text(root, file, 64 * 1024)?).ok()?;
    let name = manifest["name"].as_str();
    if nw {
        return Some(user.join("Local").join(plain(name?)?));
    }
    // A product name that cannot be a folder is not replaced by the other one.
    Some(user.join("Roaming").join(plain(manifest["productName"].as_str().or(name.and_then(plain))?)?))
}

pub fn engine_save(root: &Path, args: &Value, home: &Path) -> Value {
    let engines: Vec<&str> = args["engines"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    match saves(root, &engines, home) {
        Saves::Found(folder) => json!({ "state": "found", "folder": folder.to_string_lossy() }),
        Saves::Pending => json!({ "state": "pending" }),
        Saves::Unknown => json!({ "state": "unknown" }),
    }
}

/// R-306: settings tools and manuals at the top of the game folder. Installers, uninstallers and runtime redistributables
/// are left out; nothing is run or added until the user picks it.
pub fn bundled(root: &Path) -> Value {
    const INSTALLERS: [&str; 9] = [
        "unins", "vcredist", "vc_redist", "dxsetup", "dxwebsetup", "directx", "dotnet", "oalinst", "physx",
    ];
    const MANUALS: [&str; 9] = [
        "readme", "manual", "説明書", "マニュアル", "説明", "はじめに", "お読みください", "使用說明", "說明書", // i18n-ignore
    ];
    let mut found = Vec::new();
    for entry in folder::list(root).into_iter().flatten().map_while(Result::ok) {
        let name = entry.name.as_str();
        let runtime = starts(name, &["ndp"]) && name.as_bytes().get(3).is_some_and(u8::is_ascii_digit);
        if entry.kind != Kind::File || runtime || starts(name, &INSTALLERS) {
            continue;
        }
        let lower = name.to_lowercase();
        let tool = lower
            .strip_suffix(".exe")
            .is_some_and(|stem| stem == "setup" || stem.contains("config") || stem.starts_with("環境設定")); // i18n-ignore
        let role = if tool {
            "config"
        } else if ends(name, &[".pdf", ".htm", ".html"])
            || (starts(name, &MANUALS) && ends(name, &[".txt", ".md", ".rtf"]))
        {
            "manual"
        } else {
            continue;
        };
        found.push(json!({ "name": name, "role": role }));
    }
    json!(found)
}

/// R-319: the profiles made in Locale Emulator, from LEConfig.xml next to LEProc.exe. Only names and GUIDs are read (a small
/// file, forward attribute scanning, no XML parser); a missing or odd file just means no profiles.
pub fn locale_profiles(runner: &Path) -> Value {
    let text = runner.parent().and_then(|folder| folder::read_small(&folder.join("LEConfig.xml"), 512 * 1024));
    let text = String::from_utf8_lossy(&text.unwrap_or_default()).into_owned();
    let mut found: Vec<(String, String)> = Vec::new();
    for part in text.split("<Profile").skip(1) {
        let Some((tag, _)) = part.split_once('>') else { continue };
        if !tag.starts_with(char::is_whitespace) || tag.encode_utf16().count() > 2001 {
            continue;
        }
        let (Some(guid), Some(name)) = (attribute(tag, "Guid"), attribute(tag, "Name")) else { continue };
        let guid = guid.to_lowercase();
        if !name.is_empty() && is_guid(&guid) && !found.iter().any(|(known, _)| *known == guid) {
            found.push((guid, xml_text(name).chars().take(100).collect()));
        }
        if found.len() >= 50 {
            break;
        }
    }
    json!(found.iter().map(|(guid, name)| json!({ "guid": guid, "name": name })).collect::<Vec<_>>())
}

fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let start = format!("{name}=\"");
    tag.match_indices(&start)
        .filter(|(at, _)| tag[..*at].ends_with(char::is_whitespace))
        .filter_map(|(at, _)| tag[at + start.len()..].split_once('"'))
        .map(|(value, _)| value)
        .find(|value| value.encode_utf16().count() <= 200)
}

fn is_guid(text: &str) -> bool {
    let lengths = text.split('-').map(str::len);
    lengths.eq([8, 4, 4, 4, 12]) && text.bytes().all(|byte| byte == b'-' || byte.is_ascii_hexdigit())
}

fn xml_text(value: &str) -> String {
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}
