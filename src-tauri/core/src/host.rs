// One request of a unit test (tests/support/core.ts): {"id","op","args"}. Its answer is one JSON line, {"id","ok","value"} or
// {"id","ok":false,"error"}; an answer with "bytes" (it may have a value too) is followed by that many raw bytes. Long work may send
// {"id","event"} lines before its answer.
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;

use serde_json::{json, Value};

use crate::{
    app_data, audio, backup, content, explorer_dispatch, facts, folder, foreign, game, game_extras, hidden, keys,
    library, library_dispatch, mkv, novel, probe, records, requests, scan, search, settings, sources, stream,
    subtitle_files, thumb_cache, thumbnail, zip,
};

pub enum Reply {
    Json(Value),
    Bytes(Vec<u8>),
    /// A value, and the bytes it speaks of.
    Both(Value, Vec<u8>),
}

/// What went wrong. `system`: the computer said it (a busy disk, a locked file), not the file's content, so the same
/// request may work later. `gone`: there is no such file or folder.
#[derive(Clone, Debug)]
pub struct Failure {
    pub message: String,
    pub system: bool,
    pub gone: bool,
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Failure { message, system: false, gone: false }
    }
}

impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Failure { message: error.to_string(), system: true, gone: folder::gone(&error) }
    }
}

/// A sentence with a value in it, marked as src/shared/message.ts does; the window translates it and fills it in.
pub fn sentence(sentence: &str, value: &str) -> Failure {
    words(sentence, &[value])
}

/// The same with {0}, {1}…
pub fn words(sentence: &str, values: &[&str]) -> Failure {
    format!("\u{1e}{sentence}\u{1f}{}\u{1d}", json!(values)).into()
}

pub type Answer = Result<Reply, Failure>;

pub fn path_arg(args: &Value, key: &str) -> Result<PathBuf, Failure> {
    let path = PathBuf::from(args[key].as_str().unwrap_or(""));
    if !path.is_absolute() {
        return Err("invalid path".into());
    }
    Ok(path)
}

/// The request of one line, if it is one. Half of a character in a name must not lose it: the backend would wait for ever.
pub fn request(line: &str) -> Option<Value> {
    crate::json::parse(line.strip_prefix("MORPH_HOST ")?).ok()
}

/// Runs a request and sends its answer. `own` answers the operations not known here.
pub fn answer(request: &Value, own: impl Fn(&str, &Value) -> Answer, send: &dyn Fn(&Value, &[u8])) {
    let (id, op, args) = (&request["id"], request["op"].as_str().unwrap_or(""), &request["args"]);
    let event = |event: Value| send(&json!({ "id": id, "event": event }), &[]);
    // A panic (a decoder's bug on a strange file) is an error for the backend too, or it would wait for ever.
    let work = || match run(op, args, &event) {
        Ok(None) => own(op, args),
        Ok(Some(reply)) => Ok(reply),
        Err(failure) => Err(failure),
    };
    let result = catch_unwind(AssertUnwindSafe(work)).unwrap_or_else(|_| Err(format!("{op} failed").into()));
    match result {
        Ok(Reply::Json(value)) => {
            let mut message = json!({ "id": id, "ok": true });
            // Moved in: json! would copy it, and the subtitles of a film are large.
            message["value"] = value;
            send(&message, &[])
        }
        Ok(Reply::Both(value, bytes)) => {
            let mut message = json!({ "id": id, "ok": true, "bytes": bytes.len() });
            message["value"] = value;
            send(&message, &bytes)
        }
        Ok(Reply::Bytes(bytes)) => send(&json!({ "id": id, "ok": true, "bytes": bytes.len() }), &bytes),
        Err(failure) => {
            let mut message = json!({ "id": id, "ok": false, "error": failure.message, "system": failure.system });
            if failure.gone {
                message["gone"] = true.into();
            }
            send(&message, &[])
        }
    }
}

// A local index, which can be thrown away and made anew.
fn index_arg(args: &Value) -> Result<PathBuf, Failure> {
    path_arg(args, "index").and_then(|path| match path.extension() {
        Some(kind) if kind == "sqlite" => Ok(path),
        _ => Err("invalid path".into()),
    })
}

// Two things are written: the collection's records with their pictures, only by library/ (R-645), and the app's own files
// (R-644): its settings and keys in the app's data folder, the backups there, the copy of a backup in a folder the
// user chose, and the thumbnails kept there (R-646: only <root>/thumbnails/<64 hex>.jpg). For everything else the backend has checked the path and keeps the results.
fn run(op: &str, args: &Value, event: &dyn Fn(Value)) -> Result<Option<Reply>, Failure> {
    Ok(Some(match op {
        "pictureThumbnail" => {
            let edge = args["edge"].as_u64().filter(|edge| (16..=4096).contains(edge)).ok_or("invalid size")?;
            Reply::Bytes(thumbnail::thumbnail(&path_arg(args, "path")?, edge as u32)?)
        }
        "audioTags" => Reply::Json(audio::tags(&path_arg(args, "path")?)),
        "audioCover" => match audio::cover(&path_arg(args, "path")?) {
            Ok((kind, bytes)) => Reply::Both(json!({ "mime": kind }), bytes),
            Err(status) => Reply::Json(json!({ "status": status })),
        },
        "fileRange" => Reply::Json(stream::range(&path_arg(args, "path")?, args["range"].as_str())?),
        "fileRead" => {
            let (start, length, identity) =
                (args["start"].as_u64(), args["length"].as_u64(), args["identity"].as_str());
            let (Some(start), Some(length), Some(identity)) = (start, length, identity) else {
                return Err("invalid range".into());
            };
            Reply::Bytes(stream::read(&path_arg(args, "path")?, start, length, identity)?)
        }
        "thumbRead" => thumb_cache::read(&path_arg(args, "root")?, args)?,
        "thumbWrite" => Reply::Json(thumb_cache::write(&path_arg(args, "root")?, args)?),
        "thumbTrim" => Reply::Json(thumb_cache::trim(&path_arg(args, "root")?, args)?),
        "thumbCount" => Reply::Json(thumb_cache::count(&path_arg(args, "root")?)?),
        "zipIndex" => Reply::Json(zip::index(&path_arg(args, "path")?, args["texts"] == true)?),
        "novelRead" => Reply::Json(novel::read(&path_arg(args, "path")?)?),
        "zipEntry" => Reply::Bytes(zip::entry(&path_arg(args, "path")?, &args["index"], &args["entry"])?),
        "archiveOpen" => Reply::Json(foreign::open(&path_arg(args, "path")?)?),
        "archiveEntry" => Reply::Bytes(foreign::entry(&path_arg(args, "path")?, &args["index"], &args["entry"])?),
        "archiveClose" => {
            foreign::close(args["memory"].as_str().unwrap_or(""));
            Reply::Json(Value::Null)
        }
        "mkvSubtitles" => Reply::Json(mkv::read(&path_arg(args, "path")?, args, event)?),
        "mkvControl" => {
            mkv::control(args);
            Reply::Json(Value::Null)
        }
        "mkvPictures" => Reply::Json(mkv::pictures(&path_arg(args, "path")?, args)?),
        "detectGame" => Reply::Json(game::detect_game(&path_arg(args, "path")?, args["sources"] == true)?),
        "scanFolder" => Reply::Json(scan::folder(&path_arg(args, "path")?, args)?),
        "steamApp" => Reply::Json(json!(game_extras::steam_app(&path_arg(args, "path")?))),
        "engineSave" => Reply::Json(game_extras::engine_save(&path_arg(args, "path")?, args, &path_arg(args, "home")?)),
        "bundledFiles" => Reply::Json(game_extras::bundled(&path_arg(args, "path")?)),
        "localeProfiles" => Reply::Json(game_extras::locale_profiles(&path_arg(args, "path")?)),
        "hiddenNames" => Reply::Json(hidden::names(&path_arg(args, "path")?)?),
        "folderContent" => Reply::Json(content::request(args)?),
        "folderFiles" => Reply::Json(content::files(&path_arg(args, "path")?)?),
        "overview" => Reply::Json(content::overview(args)?),
        // R-646: a listed file as it is now, and one the backend picked itself; subtitle files; a file's real type.
        "servedFile" => Reply::Json(library::served_file(args)?),
        "serveFile" => Reply::Json(library::serve_file(args)?),
        "subtitleChosen" => Reply::Json(subtitle_files::chosen(&path_arg(args, "path")?)?),
        "subtitleText" => {
            Reply::Json(subtitle_files::text(&path_arg(args, "path")?, args["encoding"].as_str().unwrap_or("utf-8"))?)
        }
        "subtitleCacheRead" => {
            Reply::Json(subtitle_files::cache_read(&path_arg(args, "root")?, args["key"].as_str().unwrap_or(""))?)
        }
        "subtitleCacheWrite" => subtitle_files::cache_write(
            &path_arg(args, "root")?,
            args["key"].as_str().unwrap_or(""),
            args["content"].as_str().unwrap_or(""),
        )?,
        "probeFile" => Reply::Json(json!(probe::probe(&path_arg(args, "path")?)?)),
        "isFile" => Reply::Json(json!(probe::is_file(&PathBuf::from(args["path"].as_str().unwrap_or(""))))),
        "searchOpen" => Reply::Json(json!(search::open(&index_arg(args)?)?)),
        "searchSync" => Reply::Json(json!(library::sync_index(&index_arg(args)?, args)?)),
        "search" => Reply::Json(search::search(&index_arg(args)?, args)?),
        "searchClose" => Reply::Json(json!(search::close(&index_arg(args)?))),
        "factsOpen" => Reply::Json(json!(facts::open(&index_arg(args)?, args)?)),
        "facts" => Reply::Json(facts::read(&index_arg(args)?, &path_arg(args, "path")?)?),
        "factsClose" => Reply::Json(json!(facts::close(&index_arg(args)?))),
        "appData" => Reply::Json(app_data::find(&path_arg(args, "path")?)),
        "settingsOpen" => Reply::Json(settings::open(&path_arg(args, "path")?, args)?),
        "settings" => Reply::Json(settings::request(args)?),
        "keys" => Reply::Json(keys::request(&path_arg(args, "path")?, args)?),
        "libraryOpen" => Reply::Json(library::open(&path_arg(args, "path")?, args)),
        "library" => Reply::Json(library::request(args, event)?),
        "recordFile" => Reply::Json(library::record_file(&path_arg(args, "path")?, args)?),
        // R-646: a program chosen for the app settings; a relative path is refused there with its own words.
        "programPath" => Reply::Json(library::program(
            &PathBuf::from(args["path"].as_str().unwrap_or("")),
            args["kind"].as_str().unwrap_or(""),
        )?),
        "backupStart" => Reply::Json(backup::start(&path_arg(args, "path")?, args)?),
        "backupFinish" => Reply::Json(backup::finish(&path_arg(args, "path")?, args)?),
        "backupOpen" => Reply::Json(backup::open(&path_arg(args, "path")?, args)?),
        "backupList" => Reply::Json(json!(backup::list(&path_arg(args, "path")?))),
        "backupFind" => Reply::Json(json!(backup::find(&path_arg(args, "path")?, args)?)),
        "backupDelete" => Reply::Json(json!(backup::delete(&path_arg(args, "path")?, args)?)),
        "backupExport" => Reply::Json(json!(backup::export(&path_arg(args, "path")?, args)?)),
        "backupCreate" => {
            let parent = args["path"].as_str().map(PathBuf::from);
            let lib = args["libraryStore"].as_str().unwrap_or("");
            let settings_store = args["settingsStore"].as_str().unwrap_or("");
            let version = args["appVersion"].as_str().unwrap_or("0.0.0");
            let val = match parent {
                Some(dir) if dir.is_absolute() => backup::create_backup(lib, settings_store, &dir, version)?,
                None => backup::create_kept_backup(lib, settings_store, version)?,
                _ => return Err("invalid path".into()),
            };
            Reply::Json(val)
        }
        "backupPreview" => Reply::Json(backup::preview_backup(
            args["libraryStore"].as_str().unwrap_or(""),
            args["settingsStore"].as_str().unwrap_or(""),
            &path_arg(args, "path")?,
        )?),
        "backupLocate" => Reply::Json(backup::locate_backup_project(
            args["libraryStore"].as_str().unwrap_or(""),
            args["token"].as_str().unwrap_or(""),
            args["projectId"].as_str().unwrap_or(""),
            &path_arg(args, "root")?,
        )?),
        "backupApply" => {
            let projects: Vec<String> = args["projects"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            Reply::Json(backup::apply_backup(
                args["libraryStore"].as_str().unwrap_or(""),
                args["settingsStore"].as_str().unwrap_or(""),
                args["token"].as_str().unwrap_or(""),
                args["settings"] == true,
                &projects,
            )?)
        }
        "libraryDispatch" => Reply::Json(library_dispatch::host_dispatch(args, event)?),
        "explorerDispatch" => Reply::Json(explorer_dispatch::host_dispatch(args, event)?),
        "archiveRead" => explorer_dispatch::host_archive_read(args)?,
        "checkLibraryRequest" => {
            Reply::Json(json!(requests::read::<requests::LibraryRequest>(&args["request"]).is_ok()))
        }
        "checkExplorerRequest" => {
            Reply::Json(json!(requests::read::<requests::ExplorerRequest>(&args["request"]).is_ok()))
        }
        "checkWorkspaceCommand" => {
            Reply::Json(json!(requests::read::<requests::WorkspaceCommand>(&args["request"]).is_ok()))
        }
        "sourcePreview" => sources::preview(args)?,
        // R-646: the same, kept for the import that may follow.
        "sourceHold" => library::hold_preview(args)?,
        "pictureHold" => library::hold_picture(args)?,
        "sourceSearch" => sources::search(args)?,
        "webPicture" => sources::picture(args)?,
        // For the tests that hold the rules of the records here and in the window to the same answers.
        "recordRules" => Reply::Json(records::rules(args)?),
        _ => return Ok(None),
    }))
}
