// One folder of the collection: whether it may be read or written, its values and pictures, and records that need a
// decision (a copy with the same id, a folder where recording was stopped).
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::edits::inner;
use super::record_files::{
    migrate, next_revision, project_file, read_folder, read_project, save_folder, used_dir, FOLDER_FILE,
};
use super::state::Row;
use super::{boundary, in_app_bundle, is_protected, stamps, token, Job, Library};
use crate::files;
use crate::folder::{check, exact, key, relative, within};
use crate::host::Failure;
use crate::picture_type;
use crate::records::{array, cells, fields};
use crate::search::locked;
use crate::sources::values::length;

const PROTECTED: &str = "這個資料夾在受保護的遊戲或 App 裡面";

/// A folder that was found readable for the request being answered. Made and dropped with it, never kept: the next
/// request asks the disk again, so a folder that became protected or another one meanwhile is refused.
pub struct Readable {
    pub(super) row: Arc<Row>,
    /// Its record as it was read for the check.
    record: Value,
}

impl Readable {
    pub fn row(&self) -> &Row {
        &self.row
    }

    /// Where a picture of the folder is.
    pub fn asset(&self, asset: &str) -> Result<Value, Failure> {
        asset_of(&self.row, &self.record, asset)
    }
}

pub(super) fn asset_of(row: &Row, record: &Value, asset: &str) -> Result<Value, Failure> {
    let asset = array(&record["assets"]).iter().find(|known| known["assetId"] == asset).ok_or("圖片不存在")?;
    let below = asset["relativePath"].as_str().unwrap_or("").replace('/', "\\");
    let file = used_dir(&row.path)?.join(below);
    check(&row.path, &file)?;
    Ok(json!({ "file": file, "mediaType": asset["mediaType"] }))
}

impl Library {
    /// The folder of a row, checked again on the disk. `writable`: its record is about to be changed.
    pub fn checked_row(&self, id: &str, writable: bool) -> Result<Arc<Row>, Failure> {
        Ok(self.checked(id, writable)?.0)
    }

    /// The same with the record as it is now.
    pub(super) fn checked_record(&self, id: &str, writable: bool) -> Result<(Arc<Row>, Value), Failure> {
        let (row, record) = self.checked(id, writable)?;
        let record = match record {
            Some(record) => record,
            None => read_folder(&row.path)?,
        };
        Ok((row, record))
    }

    // The record was read only for a folder that had one.
    fn checked(&self, id: &str, writable: bool) -> Result<(Arc<Row>, Option<Value>), Failure> {
        let state = self.state();
        let row = state.row(id)?.clone();
        if writable && !(row.usable() && !row.duplicate) {
            return Err("此項目前不可寫入，請先處理問題或重新啟用".into());
        }
        check(&self.linked(&row.project)?.root, &row.path)?;
        if writable && (in_app_bundle(&row.path) || is_protected(&row.path)?) {
            return Err("這裡在受保護的遊戲或 App 裡面，不能寫入".into());
        }
        let record = row.record.is_some().then(|| read_folder(&row.path)).transpose()?;
        if record.as_ref().is_some_and(|record| record["folderId"] != row.record()["folderId"]) {
            return Err("目前位置已是另一資料夾，請重新掃描".into());
        }
        Ok((row, record))
    }

    /// A row whose values may be shown and whose files may be opened.
    pub fn readable_row(&self, id: &str) -> Result<Arc<Row>, Failure> {
        Ok(self.readable(id)?.row)
    }

    /// The same, for a request that takes several files of the folder.
    pub fn readable(&self, id: &str) -> Result<Readable, Failure> {
        let (row, record) = self.checked(id, false)?;
        match record {
            Some(record) if row.usable() && !row.duplicate && !is_protected(&row.path)? => Ok(Readable { row, record }),
            _ => Err("這個資料夾還沒有資訊，或在受保護的遊戲裡面".into()),
        }
    }

    /// Where a picture of a folder is.
    pub fn asset(&self, id: &str, asset: &str) -> Result<Value, Failure> {
        let (row, record) = self.checked_record(id, false)?;
        asset_of(&row, &record, asset)
    }

    /// Another program changed what the record says about the folder's protection: only a scan takes that in, so the
    /// next return to the window scans whatever the times say.
    pub(super) fn expect_boundary(&self, row: &Row, record: &Value) {
        if boundary(record) != boundary(row.record()) {
            *locked(&self.stamps) = None;
        }
    }

    /// Reads a folder's record again, for every project that has the folder.
    pub fn refresh(&self, id: &str) -> Result<(), Failure> {
        let (place, record) = self.reread_record(id)?;
        self.take_records(&HashMap::from([(place, record)]));
        Ok(())
    }

    /// The same for many folders, taken in together; one that cannot be read stays as it was.
    pub(super) fn refresh_all<'a>(&self, ids: impl Iterator<Item = &'a str>) {
        self.take_records(&ids.filter_map(|id| self.reread_record(id).ok()).collect());
    }

    fn reread_record(&self, id: &str) -> Result<(String, Arc<Value>), Failure> {
        let row = self.state().row(id)?.clone();
        // Its times before the record: what is written in between counts as changed at the next look.
        let seen = stamps::of_record(&row.path);
        let (row, record) = self.checked_record(id, false)?;
        self.expect_boundary(&row, &record);
        if let Some(stamps) = locked(&self.stamps).as_mut() {
            stamps.renew(seen);
        }
        Ok((key(&row.path), Arc::new(record)))
    }

    fn take_records(&self, records: &HashMap<String, Arc<Value>>) {
        self.change(|state| {
            state.change_rows(
                |row| records.contains_key(&key(&row.path)),
                |row| row.record = records.get(&key(&row.path)).cloned(),
            );
        });
    }
}

/// Adds an item to a list of a record.
fn push(record: &mut Value, key: &str, item: Value) {
    if let Some(list) = record[key].as_array_mut() {
        list.push(item);
    }
}

impl Job<'_> {
    /// Takes in a record that was just written. The change is saved, so failing to read it (another program holds the
    /// file for a moment) is no failure of the change.
    pub(super) fn reread(&mut self, id: &str) {
        if self.library.refresh(id).is_err() {
            self.scan();
        }
    }

    /// Saves values of text fields. `values`: the text for each field's id.
    pub fn save_values(&mut self, id: &str, revision: f64, values: &Value) -> Result<(), Failure> {
        let (row, mut record) = self.checked_record(id, true)?;
        let linked = self.linked(&row.project)?;
        let bindings = array(&linked.definition()["fieldBindings"]);
        let before = record["attributes"].clone();
        for (field, value) in values.as_object().into_iter().flatten() {
            let field = field.as_str();
            // A number, a date or any other type is never stored as text here (R-247).
            let is = |item: &&Value| item["attributeId"] == field;
            let bound = |text: bool| bindings.iter().find(|item| is(item) && (item["type"] == "string") == text);
            if bound(false).is_some() {
                return Err("欄位格式不符，不自動轉換".into());
            }
            let of_record = array(&before).iter().rfind(|item| is(item) && item["type"] == "string");
            let name = of_record.map(|item| &item["key"]).or_else(|| bound(true).map(|item| &item["alias"]));
            let right = value.as_str().filter(|text| length(text) <= 10_000);
            let (Some(name), Some(text)) = (name, right) else {
                return Err("文字欄位不合法或超過 10,000 字".into());
            };
            match array(&record["attributes"]).iter().find(is) {
                // A date saved before the field became text is replaced by the text (R-240); other types are never
                // converted.
                Some(old) if !fields::date_or_text(old["type"].as_str().unwrap_or(""), "string") => {
                    return Err("欄位格式不符，不自動轉換".into());
                }
                None if text.is_empty() => continue,
                _ => {}
            }
            let new = json!({ "attributeId": field, "key": name, "type": "string", "value": text, "source": "manual" });
            if let Some(attributes) = record["attributes"].as_array_mut() {
                attributes.retain(|item| item["attributeId"] != field);
            }
            push(&mut record, "attributes", new);
        }
        save_folder(&row.path, record, revision, self.hide, true)?;
        self.reread(id);
        Ok(())
    }

    /// Copies a picture into a folder's record; `cell`: the layout component it is for.
    pub fn add_image(&mut self, id: &str, revision: f64, source: &Path, cell: Option<&str>) -> Result<(), Failure> {
        let (row, mut record) = self.checked_record(id, true)?;
        let bytes = super::record_files::bytes(source)?;
        let linked = self.linked(&row.project)?;
        // The field the component shows, or the component itself.
        let place = match cell {
            None => None,
            Some(cell) => {
                let pictures = cells::pictures(linked.definition());
                let found = pictures.into_iter().find(|known| known["cellId"] == cell);
                let found = found.ok_or("圖片組件不存在，請先保存版面")?;
                Some(found["attributeId"].as_str().unwrap_or(cell).to_string())
            }
        };
        let media =
            picture_type::by_content(&bytes).ok_or("圖片格式未支援，請使用 PNG、JPEG、GIF、WebP、BMP、AVIF 或 ICO")?;
        if record["revision"].as_f64() != Some(revision) {
            return Err("版本衝突，請重新載入後再選圖".into());
        }
        let data = migrate(&row.path, self.hide)?;
        let asset = token();
        let below = format!("assets/{asset}.{}", picture_type::ending(media));
        let target = data.join(below.replace('/', "\\"));
        check(&row.path, &target)?;
        std::fs::create_dir_all(exact(&data.join("assets")))?;
        let name = source.file_name().unwrap_or_default().to_string_lossy();
        let new = json!({ "assetId": asset, "relativePath": below, "originalName": name, "mediaType": media });
        push(&mut record, "assets", new);
        if let Some(place) = place {
            let details = inner(&mut record, "details", json!({ "schemaVersion": 1 }))?;
            inner(details, "cellImages", json!({}))?[place] = json!(asset);
        }
        // Written once the record is known to take it, so nothing is left behind when it does not.
        files::write_new(&target, &bytes)?;
        save_folder(&row.path, record, revision, self.hide, true)
            .inspect_err(|_| drop(std::fs::remove_file(exact(&target))))?;
        self.reread(id);
        Ok(())
    }

    /// Keeps a record again in a folder where that was stopped.
    pub fn resume(&mut self, id: &str) -> Result<(), Failure> {
        let state = self.state();
        let row = state.row(id)?;
        if row.readonly || is_protected(&row.path)? {
            return Err(PROTECTED.into());
        }
        for linked in state.projects.iter().filter(|linked| linked.project.is_some() && linked.error.is_none()) {
            if !within(&linked.root, &row.path) {
                continue;
            }
            let mut project = read_project(&linked.root, &linked.id)?;
            let below = relative(&linked.root, &row.path);
            migrate(&linked.root, self.hide)?;
            if let Some(stopped) = project["excludedRelativePaths"].as_array_mut() {
                stopped.retain(|path| *path != below);
            }
            let revision = next_revision(&mut project);
            files::save(&project_file(&linked.root, &linked.id)?, &project, Some(revision))?;
        }
        self.scan();
        Ok(())
    }

    /// Gives a copied folder an id of its own.
    pub fn copy_identity(&mut self, id: &str) -> Result<(), Failure> {
        let (row, mut record) = self.checked_record(id, false)?;
        if row.readonly || is_protected(&row.path)? {
            return Err(PROTECTED.into());
        }
        if !row.duplicate {
            return Err("此項不是重複 ID".into());
        }
        if self.work.refs.iter().any(|item| key(&item.root) == key(&row.path)) {
            return Err("副本本身是專案根；先取消此根專案連結，再於父專案處理副本".into());
        }
        let file = migrate(&row.path, self.hide)?.join(FOLDER_FILE);
        record["folderId"] = json!(token());
        let revision = next_revision(&mut record);
        files::save(&file, &record, Some(revision))?;
        // Once more, so the backup has the new id too (R-655).
        let revision = next_revision(&mut record);
        files::save(&file, &record, Some(revision))?;
        self.scan();
        Ok(())
    }
}
