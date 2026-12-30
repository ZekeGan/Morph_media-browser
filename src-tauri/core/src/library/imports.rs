// What a folder's record gets from outside (R-646): a website's values and pictures, a picture from an address, a subtitle
// file; and a picture taken away again. A preview is kept here until it is taken or too old, so the window only ever names
// what it wants by a token and by position, never by an address or a path.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::edits::{inner, project_of};
use super::record_files::{migrate, read_folder, save_folder, used_dir};
use super::row::asset_of;
use super::state::Row;
use super::{token, Job};
use crate::files;
use crate::folder::{check, exact};
use crate::host::{Answer, Failure, Reply};
use crate::records::{array, check as rules, fields};
use crate::search::locked;
use crate::sources::address::{family, provider_of};

const KEPT: Duration = Duration::from_secs(15 * 60);

/// A picture of a preview: its bytes and what they are.
#[derive(Clone)]
struct Picture {
    bytes: Vec<u8>,
    mime: String,
    ext: String,
    /// R-422: screenshot, hero, logo or icon, and its number among the screenshots.
    role: Value,
    n: Value,
}

/// A website's preview as the window saw it.
struct Preview {
    preview: Value,
    cover: Option<Picture>,
    album_cover: Option<Picture>,
    /// Let go once taken, or when three newer previews keep theirs (up to 60 MiB a preview).
    images: Option<Vec<Picture>>,
    until: Instant,
    made: u64,
}

struct Remote {
    picture: Picture,
    name: String,
    until: Instant,
    made: u64,
}

static PREVIEWS: LazyLock<Mutex<HashMap<String, Preview>>> = LazyLock::new(Mutex::default);
static PICTURES: LazyLock<Mutex<HashMap<String, Remote>>> = LazyLock::new(Mutex::default);
static MADE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn made() -> u64 {
    MADE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

/// The pictures of a reply, one after the other in its bytes, in the order of `named`.
fn take(bytes: &[u8], at: &mut usize, named: &Value) -> Option<Picture> {
    let size = named["size"].as_u64()? as usize;
    let part = bytes.get(*at..*at + size)?.to_vec();
    *at += size;
    let text = |key: &str| named[key].as_str().unwrap_or("").to_string();
    Some(Picture {
        bytes: part,
        mime: text("mime"),
        ext: text("ext"),
        role: named["role"].clone(),
        n: named["n"].clone(),
    })
}

/// A website's preview (crate::sources::preview), kept under a token for the import that may follow.
pub fn hold_preview(args: &Value) -> Answer {
    let (mut value, bytes) = match crate::sources::preview(args)? {
        Reply::Both(value, bytes) => (value, bytes),
        Reply::Json(value) => (value, Vec::new()),
        Reply::Bytes(bytes) => (Value::Null, bytes),
    };
    let mut at = 0;
    let cover = value.get("cover").and_then(|named| take(&bytes, &mut at, named));
    let album_cover = value.get("albumCover").and_then(|named| take(&bytes, &mut at, named));
    let images: Option<Vec<Picture>> = value
        .get("images")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(|named| take(&bytes, &mut at, named)).collect());
    let key = token();
    value["token"] = json!(key);
    let now = Instant::now();
    let mut held = locked(&PREVIEWS);
    held.retain(|_, kept| kept.until > now);
    if held.len() >= 10 {
        if let Some(oldest) = held.iter().min_by_key(|(_, kept)| kept.made).map(|(key, _)| key.clone()) {
            held.remove(&oldest);
        }
    }
    let preview = value["preview"].clone();
    held.insert(key, Preview { preview, cover, album_cover, images, until: now + KEPT, made: made() });
    // Only the latest three previews keep their pictures.
    let mut with: Vec<(u64, String)> =
        held.iter().filter(|(_, kept)| kept.images.is_some()).map(|(key, kept)| (kept.made, key.clone())).collect();
    with.sort();
    for (_, key) in with.iter().take(with.len().saturating_sub(3)) {
        if let Some(kept) = held.get_mut(key) {
            kept.images = None;
        }
    }
    Ok(Reply::Both(value, bytes))
}

/// A picture from an address the user typed (crate::sources::picture), kept under a token.
pub fn hold_picture(args: &Value) -> Answer {
    let (mut value, bytes) = match crate::sources::picture(args)? {
        Reply::Both(value, bytes) => (value, bytes),
        _ => return Err("圖片格式未支援".into()),
    };
    let key = token();
    value["token"] = json!(key);
    let text = |key: &str| value[key].as_str().unwrap_or("").to_string();
    let picture =
        Picture { bytes: bytes.clone(), mime: text("mime"), ext: text("ext"), role: Value::Null, n: Value::Null };
    let now = Instant::now();
    let mut held = locked(&PICTURES);
    held.retain(|_, kept| kept.until > now);
    while held.len() >= 5 {
        let Some(oldest) = held.iter().min_by_key(|(_, kept)| kept.made).map(|(key, _)| key.clone()) else { break };
        held.remove(&oldest);
    }
    held.insert(key, Remote { picture, name: text("name"), until: now + KEPT, made: made() });
    Ok(Reply::Both(value, bytes))
}

/// "vndb-screenshot-2.jpg": the name an imported picture is kept under.
fn image_name(provider: &str, image: &Picture) -> String {
    let role = image.role.as_str().unwrap_or("");
    let number = match &image.n {
        Value::Number(n) if n.as_f64() != Some(0.0) => format!("-{}", crate::sources::values::text(&image.n)),
        _ => String::new(),
    };
    format!("{provider}-{role}{number}.{}", image.ext)
}

/// Writes a new picture into a folder's data folder; it is listed first, so one cut short is removed too.
fn write_asset(
    dir: &Path,
    data: &Path,
    ext: &str,
    bytes: &[u8],
    added: &mut Vec<PathBuf>,
) -> Result<(String, String), Failure> {
    let id = token();
    let below = format!("assets/{id}.{ext}");
    let target = data.join(below.replace('/', "\\"));
    check(dir, &target)?;
    std::fs::create_dir_all(exact(&data.join("assets")))?;
    added.push(target.clone());
    files::write_new(&target, bytes)?;
    Ok((id, below))
}

/// Whether a picture of the folder is made of these bytes; one that cannot be read is not.
fn holds(row: &Row, record: &Value, asset: &str, bytes: &[u8]) -> bool {
    let Ok(found) = asset_of(row, record, asset) else { return false };
    let file = exact(Path::new(found["file"].as_str().unwrap_or("")));
    std::fs::metadata(&file).is_ok_and(|meta| meta.is_file() && meta.len() == bytes.len() as u64)
        && std::fs::read(&file).is_ok_and(|kept| kept == bytes)
}

fn drop_added(added: &[PathBuf]) {
    for file in added {
        let _ = std::fs::remove_file(exact(file));
    }
}

impl Job<'_> {
    /// R-422 / R-449: the chosen values and pictures of a website's preview, into a folder's record. `keys`: the values
    /// wanted; `images`: pictures by their place in the preview; `mode`: fill only empty fields, or replace.
    pub fn import_source(&mut self, id: &str, revision: f64, request: &Value) -> Result<(), Failure> {
        let key = request["token"].as_str().unwrap_or("");
        let (preview, cover, album_cover, pool) = {
            let mut held = locked(&PREVIEWS);
            match held.get(key) {
                Some(kept) if kept.until > Instant::now() => (
                    kept.preview.clone(),
                    kept.cover.clone(),
                    kept.album_cover.clone(),
                    kept.images.clone().unwrap_or_default(),
                ),
                _ => {
                    // An expired preview's pictures are let go now, not at the next preview.
                    held.remove(key);
                    return Err("搜尋結果已過期，請重新搜尋".into());
                }
            }
        };
        let values = array(&preview["values"]);
        let keys = request["keys"]
            .as_array()
            .filter(|keys| keys.iter().all(|wanted| values.iter().any(|value| value["key"] == *wanted)));
        let keys = keys.ok_or("匯入欄位不合法")?;
        let picked: Vec<&Value> = match request.get("images") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(list)) => list.iter().collect(),
            Some(_) => return Err("匯入圖片不合法".into()),
        };
        let mut places: Vec<usize> = Vec::new();
        for place in &picked {
            let place = place.as_f64().filter(|n| n.fract() == 0.0 && *n >= 0.0 && (*n as usize) < pool.len());
            let Some(place) = place else { return Err("匯入圖片不合法".into()) };
            if places.contains(&(place as usize)) {
                return Err("匯入圖片不合法".into());
            }
            places.push(place as usize);
        }
        let (row, mut record) = self.record(id, revision)?;
        let bindings = project_of(self, &row).map(|project| project["fieldBindings"].clone()).unwrap_or(Value::Null);
        let mode = request.get("mode");
        if mode.is_some_and(|mode| mode != "fill" && mode != "replace") {
            return Err("來源匯入模式不合法".into());
        }
        let replace = mode.is_some_and(|mode| mode == "replace");
        let provider = preview["provider"].as_str().unwrap_or("eh").to_string();
        let now = crate::settings::now();
        // Notes about the preview (cover, language) are never written as data, whatever the window asks.
        for raw in values.iter().filter(|value| {
            keys.contains(&value["key"]) && !matches!(value["key"].as_str(), Some("COVER_STATUS" | "LANGUAGE_NOTICE"))
        }) {
            let lower = raw["key"].as_str().unwrap_or("").to_lowercase();
            let attribute = format!("{provider}-{lower}");
            let field_type = array(&bindings)
                .iter()
                .find(|field| field["attributeId"] == attribute.as_str())
                .and_then(|field| field["type"].as_str());
            let value = fields::imported_value(raw, field_type);
            // ExHentai data saved before the two sites shared fields lives under exh-…; it is taken over by eh-….
            let legacy = (provider == "eh").then(|| format!("exh-{lower}"));
            let attributes = array(&record["attributes"]);
            let old = attributes.iter().find(|known| known["attributeId"] == attribute.as_str()).or_else(|| {
                legacy
                    .as_ref()
                    .and_then(|legacy| attributes.iter().find(|known| known["attributeId"] == legacy.as_str()))
            });
            if let Some(old) = old {
                let from = old["source"].as_str().and_then(provider_of);
                if family(from) != family(Some(&provider)) {
                    // A field the user edited by hand stays as it is, whether empty fields are filled (R-246) or
                    // imported ones replaced (R-731); the other chosen fields are still imported.
                    if old["source"] == "manual" {
                        continue;
                    }
                    return Err("既有欄位來源衝突".into());
                }
            }
            let filled = old.is_some_and(|old| match old.get("value") {
                None | Some(Value::Null) => false,
                Some(Value::String(text)) => !text.is_empty(),
                Some(Value::Array(list)) => !list.is_empty(),
                Some(_) => true,
            });
            if !replace && filled {
                continue;
            }
            let mut new = value;
            new["attributeId"] = json!(attribute);
            new["source"] = preview["source"].clone();
            new["sourceRecord"] = json!({ "provider": provider, "url": preview["source"], "fetchedAt": now });
            Job::check_value(&new, &record)?;
            if let Some(list) = record["attributes"].as_array_mut() {
                // An exh-… value edited by hand beside an eh-… one is the user's own, so it is not taken over.
                list.retain(|known| {
                    known["attributeId"] != attribute.as_str()
                        && (known["source"] == "manual"
                            || legacy.as_ref().is_none_or(|legacy| known["attributeId"] != legacy.as_str()))
                });
                list.push(new);
            }
        }
        let mut added = Vec::new();
        let done = (|| -> Result<(), Failure> {
            let data = migrate(&row.path, self.hide)?;
            // The website's cover, or (R-449, MusicBrainz) the album's own one: it becomes the folder's cover, and the
            // same picture imported before is used again (R-830).
            let chosen = [
                (&request["image"], &cover, format!("{provider}-cover.")),
                (&request["albumImage"], &album_cover, format!("{provider}-album-cover.")),
            ]
            .into_iter()
            .filter(|(wanted, ..)| crate::records::truthy(wanted))
            .find_map(|(_, picture, name)| picture.as_ref().map(|picture| (picture, name)));
            if let Some((picture, name)) = chosen {
                // An album's cover comes as either of the two, depending on the version chosen.
                let names = [format!("{provider}-cover."), format!("{provider}-album-cover.")];
                let known = array(&record["assets"])
                    .iter()
                    .filter(|asset| {
                        asset["originalName"]
                            .as_str()
                            .is_some_and(|known| names.iter().any(|name| known.starts_with(name)))
                    })
                    .filter_map(|asset| asset["assetId"].as_str())
                    .find(|asset| holds(&row, &record, asset, &picture.bytes))
                    .map(str::to_string);
                let asset = match known {
                    Some(asset) => asset,
                    None => {
                        let (asset, below) = write_asset(&row.path, &data, &picture.ext, &picture.bytes, &mut added)?;
                        let entry = json!({ "assetId": asset, "relativePath": below, "originalName": format!("{name}{}", picture.ext), "mediaType": picture.mime });
                        push(&mut record, entry);
                        asset
                    }
                };
                inner(&mut record, "details", json!({ "schemaVersion": 1 }))?["bannerAssetId"] = json!(asset);
                rules::details(&record["details"])?;
            }
            // R-422: the chosen pictures, each with its role; one imported before (same name) is not added twice.
            for place in &places {
                let image = &pool[*place];
                let name = image_name(&provider, image);
                if array(&record["assets"]).iter().any(|asset| asset["originalName"] == name.as_str()) {
                    continue;
                }
                let (asset, below) = write_asset(&row.path, &data, &image.ext, &image.bytes, &mut added)?;
                push(
                    &mut record,
                    json!({ "assetId": asset, "relativePath": below, "originalName": name, "mediaType": image.mime, "role": image.role }),
                );
            }
            save_folder(&row.path, record.clone(), revision, self.hide, true)
        })();
        if let Err(failure) = done {
            drop_added(&added);
            return Err(failure);
        }
        if let Some(kept) = locked(&PREVIEWS).get_mut(key) {
            kept.images = None;
        }
        self.reread(id);
        Ok(())
    }

    /// A picture from an address, as a picture of the folder; `cover`: also its banner.
    pub fn import_picture(&mut self, id: &str, revision: f64, request: &Value) -> Result<(), Failure> {
        let key = request["token"].as_str().unwrap_or("");
        let (picture, name) = {
            let held = locked(&PICTURES);
            let kept = held.get(key).filter(|kept| kept.until > Instant::now()).ok_or("圖片預覽已過期，請重新取得")?;
            (kept.picture.clone(), kept.name.clone())
        };
        let (row, mut record) = self.record(id, revision)?;
        let data = migrate(&row.path, self.hide)?;
        let mut added = Vec::new();
        let done = (|| -> Result<(), Failure> {
            let (asset, below) = write_asset(&row.path, &data, &picture.ext, &picture.bytes, &mut added)?;
            push(
                &mut record,
                json!({ "assetId": asset, "relativePath": below, "originalName": name, "mediaType": picture.mime }),
            );
            if crate::records::truthy(&request["cover"]) {
                inner(&mut record, "details", json!({ "schemaVersion": 1 }))?["bannerAssetId"] = json!(asset);
                rules::details(&record["details"])?;
            }
            save_folder(&row.path, record.clone(), revision, self.hide, true)
        })();
        if let Err(failure) = done {
            drop_added(&added);
            return Err(failure);
        }
        locked(&PICTURES).remove(key);
        self.reread(id);
        Ok(())
    }

    /// Takes a picture away: one record write drops it and every reference to it; the file goes only after that, and
    /// only a file of this folder that no other entry shares.
    pub fn delete_image(&mut self, id: &str, revision: f64, asset: &Value) -> Result<(), Failure> {
        let (row, mut record) = self.record(id, revision)?;
        let found = array(&record["assets"]).iter().find(|known| known["assetId"] == *asset).cloned();
        let found = found.filter(|_| asset.is_string()).ok_or("圖片不存在")?;
        let below = found["relativePath"].as_str().unwrap_or("").replace('/', "\\");
        check(&row.path, &used_dir(&row.path)?.join(&below))?;
        if let Some(list) = record["assets"].as_array_mut() {
            list.retain(|known| known["assetId"] != *asset);
        }
        // Looked up without making what is not there (indexing for change would add details or cellImages as null).
        let pictures = record.get_mut("details").and_then(|details| details.get_mut("cellImages"));
        if let Some(pictures) = pictures.and_then(Value::as_object_mut) {
            pictures.retain(|_, shown| shown != asset);
        }
        if record["details"]["bannerAssetId"] == *asset {
            if let Some(details) = record["details"].as_object_mut() {
                details.shift_remove("bannerAssetId");
            }
        }
        if record["details"].is_object() {
            rules::details(&record["details"])?;
        }
        save_folder(&row.path, record.clone(), revision, self.hide, true)?;
        let shared = array(&record["assets"]).iter().any(|known| known["relativePath"] == found["relativePath"]);
        if !shared {
            let file = super::record_files::data_dir(&row.path).join(&below);
            // The record is already consistent; a leftover or missing file is harmless.
            if check(&row.path, &file).is_ok()
                && std::fs::symlink_metadata(exact(&file)).is_ok_and(|meta| meta.is_file())
            {
                let _ = std::fs::remove_file(exact(&file));
            }
        }
        self.reread(id);
        Ok(())
    }

    /// A subtitle file from elsewhere, copied into the folder's data and listed in its record. Answers its id.
    /// `checked`: the SHA-256 of the bytes the backend read and checked as a subtitle; others are not copied.
    pub fn import_subtitle(&mut self, id: &str, file: &Path, checked: &str) -> Result<Value, Failure> {
        let row = self.checked_row(id, true)?;
        let mut record = read_folder(&row.path)?;
        let revision = record["revision"].as_f64().unwrap_or(-1.0);
        let bytes = crate::folder::read_small(file, 5 * 1024 * 1024).ok_or("字幕過大或不是檔案")?;
        if super::record_files::digest(&bytes) != checked {
            return Err("字幕檔在讀取後被更換；請重新選擇".into());
        }
        let data = migrate(&row.path, self.hide)?;
        let subtitle = token();
        let end = file.extension().map(|end| format!(".{}", end.to_string_lossy().to_lowercase())).unwrap_or_default();
        let below = format!("subtitles/{subtitle}{end}");
        let target = data.join(below.replace('/', "\\"));
        check(&row.path, &target)?;
        let name = file.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let details = inner(&mut record, "details", json!({ "schemaVersion": 1 }))?;
        let list = inner(details, "subtitles", json!([]))?;
        if let Some(list) = list.as_array_mut() {
            list.push(json!({ "id": subtitle, "name": name, "relativePath": below }));
        }
        std::fs::create_dir_all(exact(&data.join("subtitles")))?;
        files::write_new(&target, &bytes)?;
        if let Err(failure) = save_folder(&row.path, record, revision, self.hide, true) {
            let _ = std::fs::remove_file(exact(&target));
            return Err(failure);
        }
        self.reread(id);
        Ok(json!(subtitle))
    }
}

fn push(record: &mut Value, entry: Value) {
    if let Some(list) = record["assets"].as_array_mut() {
        list.push(entry);
    }
}
