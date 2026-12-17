// One request of the Node backend: {"id","op","args"}. Its answer is one JSON line, {"id","ok","value"} or
// {"id","ok":false,"error"}; an answer with "bytes" (it may have a value too) is followed by that many raw bytes. Long work may send
// {"id","event"} lines before its answer.
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;

use serde_json::{json, Value};

use crate::{facts, foreign, game, game_extras, hidden, mkv, scan, search, sources, thumbnail, zip};

pub enum Reply {
    Json(Value),
    Bytes(Vec<u8>),
    /// A value, and the bytes it speaks of.
    Both(Value, Vec<u8>),
}

/// What went wrong. `system`: the computer said it (a busy disk, a locked file), not the file's content, so the same
/// request may work later.
#[derive(Clone, Debug)]
pub struct Failure {
    pub message: String,
    pub system: bool,
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Failure { message, system: false }
    }
}

impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Failure { message: error.to_string(), system: true }
    }
}

/// A sentence with a value in it, marked as src/shared/message.ts does; the window translates it and fills it in.
pub fn sentence(sentence: &str, value: &str) -> Failure {
    format!("\u{1e}{sentence}\u{1f}{}\u{1d}", json!([value])).into()
}

pub type Answer = Result<Reply, Failure>;

pub fn path_arg(args: &Value, key: &str) -> Result<PathBuf, Failure> {
    let path = PathBuf::from(args[key].as_str().unwrap_or(""));
    if !path.is_absolute() {
        return Err("invalid path".into());
    }
    Ok(path)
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
    let result = catch_unwind(AssertUnwindSafe(work))
        .unwrap_or_else(|_| Err(format!("{op} failed").into()));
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
            send(&json!({ "id": id, "ok": false, "error": failure.message, "system": failure.system }), &[])
        }
    }
}

// A local index, which can be thrown away and made anew: the only files written here.
fn index_arg(args: &Value) -> Result<PathBuf, Failure> {
    path_arg(args, "index").and_then(|path| match path.extension() {
        Some(kind) if kind == "sqlite" => Ok(path),
        _ => Err("invalid path".into()),
    })
}

// The backend has checked every path and keeps the results. Nothing here writes a file of the collection; the only
// change made to it is the hidden attribute of record folders.
fn run(op: &str, args: &Value, event: &dyn Fn(Value)) -> Result<Option<Reply>, Failure> {
    Ok(Some(match op {
        "pictureThumbnail" => {
            let edge = args["edge"].as_u64().filter(|edge| (16..=4096).contains(edge)).ok_or("invalid size")?;
            Reply::Bytes(thumbnail::thumbnail(&path_arg(args, "path")?, edge as u32)?)
        }
        "zipIndex" => Reply::Json(zip::index(&path_arg(args, "path")?, args["texts"] == true)?),
        "zipEntry" => {
            Reply::Bytes(zip::entry(&path_arg(args, "path")?, &args["index"], &args["entry"])?)
        }
        "archiveOpen" => Reply::Json(foreign::open(&path_arg(args, "path")?)?),
        "archiveEntry" => {
            Reply::Bytes(foreign::entry(&path_arg(args, "path")?, &args["index"], &args["entry"])?)
        }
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
        "engineSave" => {
            Reply::Json(game_extras::engine_save(&path_arg(args, "path")?, args, &path_arg(args, "home")?))
        }
        "bundledFiles" => Reply::Json(game_extras::bundled(&path_arg(args, "path")?)),
        "localeProfiles" => Reply::Json(game_extras::locale_profiles(&path_arg(args, "path")?)),
        "hiddenNames" => Reply::Json(hidden::names(&path_arg(args, "path")?)?),
        "hideFolders" => Reply::Json(hidden::hide(args)),
        "searchOpen" => Reply::Json(json!(search::open(&index_arg(args)?)?)),
        "searchSync" => Reply::Json(json!(search::sync(&index_arg(args)?, args)?)),
        "search" => Reply::Json(search::search(&index_arg(args)?, args)?),
        "searchClose" => Reply::Json(json!(search::close(&index_arg(args)?))),
        "factsOpen" => Reply::Json(json!(facts::open(&index_arg(args)?, args)?)),
        "facts" => Reply::Json(facts::read(&index_arg(args)?, &path_arg(args, "path")?)?),
        "factsClose" => Reply::Json(json!(facts::close(&index_arg(args)?))),
        "sourcePreview" => sources::preview(args)?,
        "sourceSearch" => sources::search(args)?,
        "webPicture" => sources::picture(args)?,
        _ => return Ok(None),
    }))
}
