// Subtitle selection, drag-drop, parsing, import, and embedded MKV/WebM subtitles (R-661 / R-667).
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::content;
use crate::host::Failure;
use crate::ipc_shape::is_ref;
use crate::library::{self, Library};
use crate::search::locked;
use crate::subtitle_files;
use crate::subtitles_text::parse_subtitles;

use super::{as_int_i64, has_ext, opt_str, str_arg, ExplorerDispatcher, ExplorerHost};

const SUBTITLE_EXTENSIONS: &[&str] = &[".srt", ".vtt", ".ass", ".ssa"];

pub(super) struct ExternalSubtitle {
    pub(super) row_id: String,
    pub(super) file: PathBuf,
}

impl ExplorerDispatcher {
    pub(super) fn choose_subtitle(
        &self,
        row_id: &str,
        file_path: Option<&str>,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let lib = library::get(&self.library_store)?;
        lib.checked_row(row_id, false)?;
        let file = match file_path {
            Some(path) => path.to_string(),
            None => match host.choose("subtitle", None)? {
                Some(path) => path,
                None => return Ok(json!({ "cancelled": true })),
            },
        };
        let path = PathBuf::from(&file);
        if !path.is_absolute() || !has_ext(&path, SUBTITLE_EXTENSIONS) {
            return Err("僅支援 SRT／VTT／ASS／SSA".into());
        }
        let chosen = subtitle_files::chosen(&path)?;
        let real_file = PathBuf::from(chosen["file"].as_str().unwrap_or(""));
        if !has_ext(&real_file, SUBTITLE_EXTENSIONS) {
            return Err("僅支援 SRT／VTT／ASS／SSA".into());
        }
        let token = chosen["token"].as_str().unwrap_or("").to_string();
        let text = chosen["text"].as_str().unwrap_or("");
        let name = real_file
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        locked(&self.externals).insert(
            format!("{row_id}/{token}"),
            ExternalSubtitle { row_id: row_id.to_string(), file: real_file },
        );
        Ok(json!({
            "subtitle": {
                "token": token,
                "name": name,
                "text": text,
                "portable": false,
            }
        }))
    }

    /// Handles `explorer:subtitleDrop` with the OS path provided by the Rust shell (never from the renderer).
    pub fn dropped_subtitle(
        self: &Arc<Self>,
        row_id: &str,
        file_path: &str,
        host: &dyn ExplorerHost,
        on_idle: &dyn Fn(),
    ) -> Result<Value, Failure> {
        if !is_ref(&json!(row_id)) || !is_ref(&json!(file_path)) {
            return Err("無效的操作".into());
        }
        let _guard = self.activity.enter(false, on_idle);
        self.choose_subtitle(row_id, Some(file_path), host)
    }

    pub(super) fn dispatch_embedded(
        &self,
        action: &str,
        req: &Value,
        host: Arc<dyn ExplorerHost>,
    ) -> Result<Value, Failure> {
        let row_id = str_arg(req, "rowId").to_string();
        let file_id = str_arg(req, "fileId").to_string();
        let served = self.served_file(&row_id, &file_id)?;
        let file_path = PathBuf::from(served["file"].as_str().unwrap_or(""));
        let size = served["stat"]["size"].as_u64().unwrap_or(0);
        let mtime_ms = served["stat"]["mtimeMs"].as_f64().unwrap_or(0.0);
        let early = req["early"] == true;
        let host_cb = Arc::clone(&host);
        let on_prog: Arc<dyn Fn(Value) + Send + Sync> =
            Arc::new(move |progress| host_cb.on_subtitle_progress(progress));
        match action {
            "embeddedSubtitles" => {
                self.embedded.list(file_path, size, mtime_ms, row_id, file_id, early, on_prog)
            }
            "embeddedSubtitle" => self.embedded.text(
                file_path,
                size,
                mtime_ms,
                row_id,
                file_id,
                as_int_i64(&req["track"]).unwrap_or(0),
                early,
                req.get("time").and_then(Value::as_f64),
                on_prog,
            ),
            _ => self.embedded.pictures(
                file_path,
                size,
                mtime_ms,
                row_id,
                file_id,
                as_int_i64(&req["track"]).unwrap_or(0),
                early,
                req.get("time").and_then(Value::as_f64).unwrap_or(0.0),
                on_prog,
            ),
        }
    }

    pub(super) fn dispatch_subtitle(&self, req: &Value, lib: &Arc<Library>) -> Result<Value, Failure> {
        let noop = |_: Value| {};
        let row_id = str_arg(req, "rowId");
        let mut portable = false;
        let mut token = opt_str(req, "fileId")
            .or_else(|| opt_str(req, "externalToken"))
            .unwrap_or("")
            .to_string();
        let file_path = if let Some(fid) = opt_str(req, "fileId") {
            let served = self.served_file(row_id, fid)?;
            let path = PathBuf::from(served["file"].as_str().unwrap_or(""));
            if !has_ext(&path, SUBTITLE_EXTENSIONS) {
                return Err("字幕格式未支援".into());
            }
            portable = true;
            path
        } else {
            let ext = locked(&self.externals)
                .get(&format!("{row_id}/{token}"))
                .map(|e| (e.row_id.clone(), e.file.clone()));
            let Some((ext_row, path)) = ext.filter(|(r, _)| r == row_id) else {
                return Err("外部字幕未授權".into());
            };
            let _ = ext_row;
            path
        };
        let encoding = opt_str(req, "encoding").unwrap_or("utf-8");
        let decoded = subtitle_files::text(&file_path, encoding)?;
        let text = decoded["text"].as_str().unwrap_or("").to_string();
        let checked = decoded["checked"].as_str().unwrap_or("").to_string();
        parse_subtitles(&text)?;
        if req["import"] == true && !portable {
            let imported = lib.run_op(
                "importSubtitle",
                &json!({ "rowId": row_id, "file": file_path, "checked": checked }),
                &noop,
            )?;
            token = imported.as_str().unwrap_or("").to_string();
            portable = true;
            let _ = content::request(&json!({ "store": self.library_store, "rowId": row_id }));
        }
        let name = file_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok(json!({
            "subtitle": { "token": token, "name": name, "text": text, "portable": portable },
            "snapshot": lib.snapshot(),
        }))
    }
}
