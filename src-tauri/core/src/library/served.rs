// The files the window may ask for by id (R-646): what a listing named, and the pictures or tracks the backend picked
// itself (a folder's cover, its n-th picture). An id stands for one name in one folder; the file is checked again every
// time it is opened, so a name that became a link, or a subtitle no longer in the record, is refused then.
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use super::record_files::{legacy_data_dir, used_dir};
use super::row::Readable;
use super::{Library, Reader};
use crate::folder::{check, exact, safe_path};
use crate::host::Failure;
use crate::records::array;
use crate::zip::modified_ms;

/// A file the window may ask for.
pub struct Served {
    name: String,
    file: PathBuf,
    mime: String,
    /// A subtitle of the record, below the folder's data folder.
    portable: bool,
}

fn key(row: &str, id: &str) -> String {
    format!("{row}/{id}")
}

impl Library {
    fn serve(&self, row: &str, id: &str, served: Served) {
        crate::search::locked(&self.served).insert(key(row, id), served);
    }

    /// Lets the window ask for a file directly in a folder that the backend picked itself; its id is the one the listing
    /// gives it.
    pub fn serve_name(&self, folder: &Readable, name: &str, mime: &str) -> Result<String, Failure> {
        let row = folder.row();
        safe_path(&row.path, Path::new(name))?;
        let id = crate::content::id_of(name);
        let served = Served { name: name.into(), file: row.path.join(name), mime: mime.into(), portable: false };
        self.serve(&row.id, &id, served);
        Ok(id)
    }

    /// A served file as it is now: where it is, its size and time. `rowId`, `name` and `mime` as listed.
    pub fn served_in(&self, folder: &Readable, id: &str) -> Result<Value, Failure> {
        let row = folder.row();
        let row_id = &row.id;
        let (name, file, mime, portable) = {
            let table = crate::search::locked(&self.served);
            let entry = table.get(&key(row_id, id)).ok_or("媒體不存在或需重新載入")?;
            (entry.name.clone(), entry.file.clone(), entry.mime.clone(), entry.portable)
        };
        let resolved = if portable {
            let data = used_dir(&row.path)?;
            let legacy = legacy_data_dir(&row.path);
            let subtitles = array(&row.record()["details"]["subtitles"]);
            let matched = subtitles.iter().find_map(|subtitle| {
                let below = subtitle["relativePath"].as_str()?.replace('/', "\\");
                (normal(&data.join(&below)) == file || normal(&legacy.join(&below)) == file).then_some(below)
            });
            let below = matched.ok_or("字幕不屬於此記錄")?;
            let resolved = data.join(below);
            check(&row.path, &resolved)?;
            resolved
        } else {
            check(&row.path, &file)?;
            if file.parent() != Some(row.path.as_path()) {
                return Err("媒體超出直接內容範圍".into());
            }
            file
        };
        let meta = std::fs::metadata(exact(&resolved))?;
        if !meta.is_file() {
            return Err("不是檔案".into());
        }
        let mut answer = json!({
            "rowId": row_id,
            "name": name,
            "file": resolved,
            "mime": mime,
            "stat": { "size": meta.len(), "mtimeMs": modified_ms(&meta)? },
        });
        if portable {
            answer["portable"] = json!(true);
        }
        Ok(answer)
    }
}

/// A path as Node's path.normalize writes it, so a subtitle named below the data folder is found again.
fn normal(path: &Path) -> PathBuf {
    path.components().collect()
}

impl Reader {
    /// What a listing named: an entry with `id`, `name`, `mime`, `file` and maybe `portable`.
    pub fn serve_listed(&self, row: &str, entry: &Value) {
        let text = |key: &str| entry[key].as_str().unwrap_or("").to_string();
        let file = PathBuf::from(text("file"));
        let portable = entry["portable"] == true;
        let file = if portable { normal(&file) } else { file };
        self.0.serve(row, &text("id"), Served { name: text("name"), file, mime: text("mime"), portable });
    }
}

/// The request "serveFile": a file directly in a folder that the backend picked itself; answers its id (the one the
/// listing gives it).
pub fn serve_file(args: &Value) -> Result<Value, Failure> {
    let reader = Reader::open(args)?;
    let text = |key: &str| args[key].as_str().unwrap_or("");
    let folder = reader.0.readable(text("rowId"))?;
    Ok(json!(reader.0.serve_name(&folder, text("name"), text("mime"))?))
}

/// The request "servedFile": {store, rowId, fileId}.
pub fn served_file(args: &Value) -> Result<Value, Failure> {
    let reader = Reader::open(args)?;
    let folder = reader.0.readable(args["rowId"].as_str().unwrap_or(""))?;
    reader.0.served_in(&folder, args["fileId"].as_str().unwrap_or(""))
}
