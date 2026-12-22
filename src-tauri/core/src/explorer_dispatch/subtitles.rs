// Subtitle selection, drag-drop, parsing, import, and embedded MKV/WebM subtitles (R-661 / R-667).
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::content;
use crate::embedded_subtitles::EmbeddedVideo;
use crate::host::Failure;
use crate::library::{self, Library};
use crate::requests::Ref;
use crate::search::locked;
use crate::subtitle_files;
use crate::subtitles_text::parse_subtitles;

use super::{has_ext, ExplorerDispatcher, ExplorerHost};

const SUBTITLE_EXTENSIONS: &[&str] = &[".srt", ".vtt", ".ass", ".ssa"];

pub(super) struct ExternalSubtitle {
    pub(super) row_id: String,
    pub(super) file: PathBuf,
}

/// Where a subtitle comes from: a file of the folder, or one the user chose elsewhere.
pub(super) enum SubtitleFrom<'a> {
    Folder(&'a Ref),
    Chosen(&'a Ref),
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
        let name = real_file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        locked(&self.externals)
            .insert(format!("{row_id}/{token}"), ExternalSubtitle { row_id: row_id.to_string(), file: real_file });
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
        if Ref::new(row_id).is_none() || Ref::new(file_path).is_none() {
            return Err("無效的操作".into());
        }
        let _guard = self.activity.enter(false, on_idle);
        self.choose_subtitle(row_id, Some(file_path), host)
    }

    pub(super) fn embedded_source(
        &self,
        row_id: &Ref,
        file_id: &Ref,
        early: Option<bool>,
        host: Arc<dyn ExplorerHost>,
    ) -> Result<EmbeddedVideo, Failure> {
        let served = self.served_file(row_id, file_id)?;
        Ok(EmbeddedVideo {
            file: PathBuf::from(served["file"].as_str().unwrap_or("")),
            size: served["stat"]["size"].as_u64().unwrap_or(0),
            mtime_ms: served["stat"]["mtimeMs"].as_f64().unwrap_or(0.0),
            row_id: row_id.to_string(),
            file_id: file_id.to_string(),
            early: early == Some(true),
            on_progress: Arc::new(move |progress| host.on_subtitle_progress(progress)),
        })
    }

    pub(super) fn read_subtitle(
        &self,
        lib: &Arc<Library>,
        row_id: &Ref,
        from: SubtitleFrom,
        import: bool,
        encoding: &str,
    ) -> Result<Value, Failure> {
        let noop = |_: Value| {};
        let (mut token, mut portable, file_path) = match from {
            SubtitleFrom::Folder(file_id) => {
                let served = self.served_file(row_id, file_id)?;
                let path = PathBuf::from(served["file"].as_str().unwrap_or(""));
                if !has_ext(&path, SUBTITLE_EXTENSIONS) {
                    return Err("字幕格式未支援".into());
                }
                (file_id.to_string(), true, path)
            }
            SubtitleFrom::Chosen(token) => {
                let externals = locked(&self.externals);
                let known = externals.get(&format!("{}/{}", &**row_id, &**token));
                let known = known.filter(|known| known.row_id == **row_id).ok_or("外部字幕未授權")?;
                (token.to_string(), false, known.file.clone())
            }
        };
        let decoded = subtitle_files::text(&file_path, encoding)?;
        let text = decoded["text"].as_str().unwrap_or("").to_string();
        let checked = decoded["checked"].as_str().unwrap_or("").to_string();
        parse_subtitles(&text)?;
        if import && !portable {
            let imported = lib.run_op(
                "importSubtitle",
                &json!({ "rowId": row_id, "file": file_path, "checked": checked }),
                &noop,
            )?;
            token = imported.as_str().unwrap_or("").to_string();
            portable = true;
            let _ = content::request(&json!({ "store": self.library_store, "rowId": row_id }));
        }
        let name = file_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        Ok(json!({
            "subtitle": { "token": token, "name": name, "text": text, "portable": portable },
            "snapshot": library::SNAPSHOT,
        }))
    }
}
