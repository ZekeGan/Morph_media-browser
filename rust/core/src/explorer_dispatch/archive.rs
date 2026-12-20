// Archive & novel-book reading dispatch for ExplorerDispatcher (R-661 / R-667).
use std::path::PathBuf;

use serde_json::{json, Map, Value};

use crate::content;
use crate::foreign;
use crate::host::{Failure, Reply};
use crate::novel;
use crate::search::locked;
use crate::zip;

use super::{get_for_library, has_ext, str_arg, ExplorerDispatcher};

pub(super) struct CachedArchive {
    pub(super) token: String,
    pub(super) file: PathBuf,
    pub(super) index: Value,
}

fn sort_archive_images(index: &mut Value) {
    if let Some(images) = index["images"].as_array_mut() {
        images.sort_by(|a, b| {
            let na = a["name"].as_str().unwrap_or("");
            let nb = b["name"].as_str().unwrap_or("");
            content::by_name(na, nb)
        });
    }
}

impl ExplorerDispatcher {
    pub(super) fn remember_archive(&self, token: String, file: PathBuf, index: Value) {
        let mut archives = locked(&self.archives);
        if index["memory"].is_string() {
            archives.retain(|kept| {
                if let Some(mem) = kept.index["memory"].as_str() {
                    foreign::close(mem);
                    false
                } else {
                    true
                }
            });
        }
        while archives.len() >= 4 {
            if let Some(oldest) = archives.pop_front() {
                if let Some(mem) = oldest.index["memory"].as_str() {
                    foreign::close(mem);
                }
            }
        }
        archives.push_back(CachedArchive { token, file, index });
    }

    /// Reads one page from a remembered archive (used by media_server and test host op).
    pub fn read_archive_entry(
        &self,
        row_id: &str,
        file_id: &str,
        token: &str,
        number: &str,
    ) -> Result<(String, Vec<u8>), Failure> {
        let served = self.served_file(row_id, file_id)?;
        let mime = served["mime"].as_str().unwrap_or("");
        if !matches!(
            mime,
            "application/zip"
                | "application/epub+zip"
                | "application/vnd.comicbook-rar"
                | "application/x-7z-compressed"
        ) {
            return Err("找不到壓縮檔裡的這一頁".into());
        }
        if number.is_empty() || number.len() > 5 || !number.bytes().all(|b| b.is_ascii_digit()) {
            return Err("找不到壓縮檔裡的這一頁".into());
        }
        let idx: usize = number.parse().map_err(|_| Failure::from("找不到壓縮檔裡的這一頁"))?;
        let served_path = PathBuf::from(served["file"].as_str().unwrap_or(""));

        let (entry, brief_index, is_foreign) = {
            let archives = locked(&self.archives);
            let cached = archives
                .iter()
                .find(|c| c.token == token)
                .ok_or_else(|| Failure::from("找不到壓縮檔裡的這一頁"))?;
            if cached.file != served_path {
                return Err("找不到壓縮檔裡的這一頁".into());
            }
            let entry = cached.index["images"]
                .as_array()
                .and_then(|imgs| imgs.get(idx))
                .cloned()
                .ok_or_else(|| Failure::from("壓縮頁面不存在"))?;
            let mut brief = cached.index.as_object().cloned().unwrap_or_default();
            brief.remove("images");
            brief.remove("texts");
            let is_foreign = brief.get("memory").is_some_and(Value::is_string);
            (entry, Value::Object(brief), is_foreign)
        };

        let bytes = if is_foreign {
            foreign::entry(&served_path, &brief_index, &entry)?
        } else {
            zip::entry(&served_path, &brief_index, &entry)?
        };
        let entry_mime = entry["mime"].as_str().unwrap_or("application/octet-stream").to_string();
        Ok((entry_mime, bytes))
    }

    pub(super) fn dispatch_archive(&self, req: &Value, media_base: &str) -> Result<Value, Failure> {
        let row_id = str_arg(req, "rowId");
        let file_id = str_arg(req, "fileId");
        let served = self.served_file(row_id, file_id)?;
        let mime = served["mime"].as_str().unwrap_or("");
        if !matches!(
            mime,
            "application/zip" | "application/vnd.comicbook-rar" | "application/x-7z-compressed"
        ) {
            return Err("不是漫畫壓縮檔（ZIP／CBZ、RAR／CBR、7z／CB7）".into());
        }
        let file_path = PathBuf::from(served["file"].as_str().unwrap_or(""));
        let mut index = foreign::open(&file_path)?;
        sort_archive_images(&mut index);
        let token = uuid::Uuid::new_v4().to_string();
        let modified = index["modified"].clone();
        let entries: Vec<Value> = index["images"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .map(|(i, entry)| {
                json!({
                    "id": format!("{token}-{i}"),
                    "name": entry["name"],
                    "kind": "image",
                    "mime": entry["mime"],
                    "size": entry["size"],
                    "modified": modified,
                    "url": format!("{media_base}archive/{row_id}/{file_id}/{token}/{i}"),
                })
            })
            .collect();
        self.remember_archive(token, file_path, index);
        Ok(json!({ "content": { "entries": entries, "notices": [] } }))
    }

    pub(super) fn dispatch_novel(&self, req: &Value, media_base: &str) -> Result<Value, Failure> {
        let row_id = str_arg(req, "rowId");
        let file_id = str_arg(req, "fileId");
        let served = self.served_file(row_id, file_id)?;
        let file_path = PathBuf::from(served["file"].as_str().unwrap_or(""));
        if !has_ext(&file_path, &[".txt", ".epub", ".md"]) {
            return Err("不是文字書（TXT／EPUB／MD）".into());
        }
        let token = uuid::Uuid::new_v4().to_string();
        let mut book = novel::read(&file_path)?;
        let cover_name = book.as_object_mut().and_then(|o| o.remove("cover"));
        let image_names = book.as_object_mut().and_then(|o| o.remove("images"));
        if let Some(names) = image_names.and_then(|v| v.as_array().cloned()) {
            let mut sorted: Vec<String> = names
                .into_iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            sorted.sort_by(|a, b| content::by_name(a, b));
            let mut img_map = Map::new();
            for (number, name) in sorted.into_iter().enumerate() {
                img_map.insert(name, json!(format!("{media_base}archive/{row_id}/{file_id}/{token}/{number}")));
            }
            if let Some(cname) = cover_name.and_then(|v| v.as_str().map(String::from)) {
                if let Some(curl) = img_map.get(&cname).cloned() {
                    book["cover"] = curl;
                }
            }
            book["images"] = Value::Object(img_map);
        }
        let summary = req["summary"] == true;
        let is_epub = book["format"].as_str() == Some("epub");
        let has_cover = book.get("cover").is_some_and(Value::is_string);
        if is_epub && (!summary || has_cover) {
            let mut idx = zip::index(&file_path, true)?;
            sort_archive_images(&mut idx);
            self.remember_archive(token, file_path, idx);
        }
        if summary {
            if let Some(obj) = book.as_object_mut() {
                if let Some(chapters) = obj.get("chapters").and_then(Value::as_array) {
                    let brief: Vec<Value> = chapters
                        .iter()
                        .map(|ch| json!({ "title": ch["title"] }))
                        .collect();
                    obj.insert("chapters".into(), json!(brief));
                }
                obj.remove("images");
            }
        }
        Ok(json!({ "novel": book }))
    }
}

/// Host op `archiveRead` for unit tests: reads a page from a Rust-opened archive.
pub fn host_archive_read(args: &Value) -> Result<Reply, Failure> {
    let store = args["store"].as_str().unwrap_or("");
    let explorer = get_for_library(store).ok_or_else(|| Failure::from("找不到壓縮檔裡的這一頁"))?;
    let (mime, bytes) = explorer.read_archive_entry(
        str_arg(args, "rowId"),
        str_arg(args, "fileId"),
        str_arg(args, "token"),
        str_arg(args, "number"),
    )?;
    Ok(Reply::Both(json!({ "mime": mime }), bytes))
}
