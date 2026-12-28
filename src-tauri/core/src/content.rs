// What a folder holds directly, in batches (R-492), and the files of a folder and the folders below it in one list (the
// overview); explorer_dispatch gives each file its address.
// Only reads: nothing is followed through a link, the record's subtitles are only named.
use std::cmp::Ordering;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use icu_locale_core::locale;
use serde_json::{json, Value};

use crate::folder::{self, exact, Kind};
use crate::host::Failure;
use crate::library::{self, Reader, Row};
use crate::picture_type;
use crate::records::array;
use crate::records::export::is_data_dir;
use crate::scan::Inside;
use crate::search::locked;
use crate::shape::whole;
use crate::zip::modified_ms;

fn collator(strength: Strength) -> CollatorBorrowed<'static> {
    let mut preferences: CollatorPreferences = locale!("zh-Hant").into();
    preferences.numeric_ordering = Some(CollationNumericOrdering::True);
    let mut options = CollatorOptions::default();
    options.strength = Some(strength);
    Collator::try_new(preferences, options).expect("the collation data is built in")
}

// Names sort the way people read numbered files (2 before 10), as Intl.Collator('zh-Hant', { numeric: true }) does.
// Unlike it, digits of two widths next to each other (9１) are two numbers.
static NAMES: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| collator(Strength::Tertiary));
// The same without regard to case or accents, for the sorted list (sensitivity 'base' in src/shared/media.ts).
static BASE: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| collator(Strength::Primary));

/// How the app orders file names; names that are the same to people by their UTF-16 code units, as JavaScript's `<`.
pub fn by_name(a: &str, b: &str) -> Ordering {
    NAMES.compare(a, b).then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
}

/// What a file is shown as and served as, from its extension only.
fn media_type(name: &str) -> (&'static str, &'static str) {
    if let Some(mime) = picture_type::by_name(name) {
        return ("image", mime);
    }
    let extension = match name.rfind('.') {
        Some(at) if at > 0 => name[at..].to_lowercase(),
        _ => String::new(),
    };
    match extension.as_str() {
        ".mp3" => ("audio", "audio/mpeg"),
        ".m4a" => ("audio", "audio/mp4"),
        ".aac" => ("audio", "audio/aac"),
        ".wav" => ("audio", "audio/wav"),
        ".flac" => ("audio", "audio/flac"),
        ".ogg" | ".opus" => ("audio", "audio/ogg"),
        ".weba" => ("audio", "audio/webm"),
        ".pdf" => ("pdf", "application/pdf"),
        ".zip" | ".cbz" => ("archive", "application/zip"),
        ".cbr" => ("archive", "application/vnd.comicbook-rar"),
        ".cb7" => ("archive", "application/x-7z-compressed"),
        ".txt" => ("text", "text/plain; charset=utf-8"),
        ".epub" => ("text", "application/epub+zip"),
        ".md" => ("text", "text/markdown; charset=utf-8"),
        ".mp4" => ("video", "video/mp4"),
        ".webm" => ("video", "video/webm"),
        ".mkv" => ("video", "video/x-matroska"),
        ".avi" => ("video", "video/x-msvideo"),
        ".mov" => ("video", "video/quicktime"),
        ".srt" | ".ass" | ".ssa" => ("subtitle", "text/plain"),
        ".vtt" => ("subtitle", "text/vtt"),
        _ => ("other", "application/octet-stream"),
    }
}

/// A file's id in the addresses: the same for the same name.
pub fn id_of(name: &str) -> String {
    library::digest(name.as_bytes())
}

const SORT_FIELDS: [&str; 4] = ["name", "kind", "size", "modified"];

fn sort_valid(sort: &Value) -> bool {
    sort["field"].as_str().is_some_and(|field| SORT_FIELDS.contains(&field)) && sort["asc"].is_boolean()
}

struct Listed {
    name: String,
    kind: &'static str,
    id: String,
    size: f64,
    modified: f64,
}

/// The order of a sorted list (sortMedia in src/shared/media.ts): files that tie on the field by name, then by id; an
/// empty size or date goes last.
fn sorted(files: &mut [Listed], sort: &Value) {
    let field = sort["field"].as_str().unwrap_or("");
    let up = sort["asc"] == true;
    let sign = |order: Ordering| if up { order } else { order.reverse() };
    files.sort_by(|a, b| {
        let by = match field {
            "name" => sign(BASE.compare(&a.name, &b.name)),
            "kind" => sign(a.kind.cmp(b.kind)),
            _ => {
                let (x, y) = if field == "size" { (a.size, b.size) } else { (a.modified, b.modified) };
                if (x == 0.0) != (y == 0.0) {
                    return if x == 0.0 { Ordering::Greater } else { Ordering::Less };
                }
                sign(x.total_cmp(&y))
            }
        };
        by.then_with(|| BASE.compare(&a.name, &b.name)).then_with(|| a.id.cmp(&b.id))
    });
}

// The rest of a listing that came in batches, for two minutes after its last batch; at most eight.
struct Page {
    row: String,
    path: PathBuf,
    folder_id: Value,
    names: Arc<Vec<String>>,
    hidden: Arc<HashSet<String>>,
    sample: Value,
    expires: Instant,
}

static PAGES: Mutex<Vec<(String, Page)>> = Mutex::new(Vec::new());
const PAGE_TIME: Duration = Duration::from_secs(120);

/// `name:offset` of a cursor, when it is one.
fn cursor_parts(cursor: &str) -> Option<(&str, usize)> {
    let (token, offset) = cursor.split_once(':')?;
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    if token.is_empty() || !token.chars().all(word) || offset.is_empty() || !offset.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    // At most a safe integer of JavaScript.
    offset.parse::<u64>().ok().filter(|offset| *offset < 1 << 53).map(|offset| (token, offset as usize))
}

/// The request "folderContent": {store, rowId, limit?, cursor?, sort?}.
pub fn request(args: &Value) -> Result<Value, Failure> {
    // Given, also as null: only a key that is left out counts as not given.
    let (limit, cursor, sort) = (args.get("limit"), args.get("cursor"), args.get("sort"));
    if limit.is_some_and(|limit| !whole(limit, 1.0, 500.0))
        || cursor.is_some_and(|cursor| {
            cursor.as_str().is_none_or(|text| text.encode_utf16().count() > 150) || limit.is_none()
        })
        || sort.is_some_and(|sort| !sort_valid(sort))
    {
        return Err("內容分批設定不合法".into());
    }
    let reader = Reader::open(args)?;
    let limit = limit.and_then(Value::as_f64).map(|limit| limit as usize);
    // An empty cursor asks for the listing from its start, as before.
    let cursor = cursor.and_then(Value::as_str).filter(|cursor| !cursor.is_empty());
    content(&reader, args["rowId"].as_str().unwrap_or(""), limit, cursor, sort)
}

fn content(
    reader: &Reader,
    id: &str,
    limit: Option<usize>,
    cursor: Option<&str>,
    sort: Option<&Value>,
) -> Result<Value, Failure> {
    let row = reader.readable_row(id)?;
    let folder_id = row.record()["folderId"].clone();
    let mut notices: Vec<String> = Vec::new();
    let now = Instant::now();
    locked(&PAGES).retain(|(_, page)| page.expires >= now);
    let (names, hidden, sample, offset, token) = match cursor {
        Some(cursor) => {
            let mut pages = locked(&PAGES);
            let parts = cursor_parts(cursor);
            let page = parts.and_then(|(token, _)| pages.iter_mut().find(|(known, _)| known == token));
            let offset = parts.map_or(0, |(_, offset)| offset);
            let Some((token, page)) = page.filter(|(_, page)| {
                page.row == id && page.path == row.path && page.folder_id == folder_id && offset < page.names.len()
            }) else {
                return Err("資料夾內容已過期，請重新開啟資料夾".into());
            };
            page.expires = Instant::now() + PAGE_TIME;
            (page.names.clone(), page.hidden.clone(), page.sample.clone(), offset, token.clone())
        }
        None => {
            let (names, hidden, sample) = listing(&row, sort)?;
            let mut token = String::new();
            if limit.is_some_and(|limit| names.len() > limit) {
                token = uuid::Uuid::new_v4().to_string();
                let mut pages = locked(&PAGES);
                while pages.len() >= 8 {
                    pages.remove(0);
                }
                let page = Page {
                    row: id.into(),
                    path: row.path.clone(),
                    folder_id: folder_id.clone(),
                    names: names.clone(),
                    hidden: hidden.clone(),
                    sample: sample.clone(),
                    expires: Instant::now() + PAGE_TIME,
                };
                pages.push((token.clone(), page));
            }
            (names, hidden, sample, 0, token)
        }
    };
    let end = limit.map_or(names.len(), |limit| (offset + limit).min(names.len()));
    let mut entries = Vec::new();
    // Once for the batch; every name is still looked at by itself.
    if offset < end {
        folder::not_linked(&row.path)?;
    }
    for name in &names[offset..end] {
        match entry(&row.path, name, hidden.contains(name)) {
            Ok(Some(entry)) => entries.push(entry),
            Ok(None) => {}
            Err(failure) => notices.push(format!("{name}: {}", failure.message)),
        }
    }
    let complete = end >= names.len();
    if complete && !token.is_empty() {
        locked(&PAGES).retain(|(known, _)| *known != token);
    }
    let subtitles = array(&row.record()["details"]["subtitles"]);
    if complete && !subtitles.is_empty() {
        let data = library::used_dir(&row.path)?;
        for subtitle in subtitles {
            let below = subtitle["relativePath"].as_str().unwrap_or("").replace('/', "\\");
            entries.push(json!({
                "id": subtitle["id"],
                "name": subtitle["name"],
                "kind": "subtitle",
                "mime": "text/vtt",
                "size": 0,
                "modified": 0,
                "file": data.join(below),
                "portable": true,
            }));
        }
    }
    // R-646: what was listed may be asked for by its id (checked again then).
    entries.iter().for_each(|entry| reader.serve_listed(id, entry));
    let mut answer = json!({ "entries": entries, "notices": notices, "sample": sample });
    if limit.is_some() {
        answer["total"] = json!(names.len() + subtitles.len());
        if !complete {
            answer["nextCursor"] = json!(format!("{token}:{end}"));
        }
    }
    Ok(answer)
}

type Listing = (Arc<Vec<String>>, Arc<HashSet<String>>, Value);

/// The names directly in a folder in the order the list shows them, the hidden ones, and what kind of folder it looks
/// like.
fn listing(row: &Row, sort: Option<&Value>) -> Result<Listing, Failure> {
    let mut hidden = HashSet::new();
    let mut listed = Vec::new();
    for entry in folder::list(&row.path)? {
        let entry = entry?;
        if entry.hidden {
            hidden.insert(entry.name.clone());
        }
        if entry.kind == Kind::Link || is_data_dir(&entry.name) {
            continue;
        }
        let kind = if entry.kind == Kind::Folder { "folder" } else { media_type(&entry.name).0 };
        // R-504: size and date as the listing gives them, so sorting by them reads no file.
        let (size, modified) = (entry.size as f64, entry.modified);
        listed.push(Listed { name: entry.name, kind, id: String::new(), size, modified });
    }
    listed.sort_by(|a, b| by_name(&a.name, &b.name));
    // R-494: judged from the whole listing, as the scan does, so it does not change while the batches come in.
    let mut inside = Inside::default();
    listed.iter().filter(|file| file.kind != "folder").for_each(|file| inside.count(&file.name));
    // R-601: the subfolders first, so they always come in the first batch above the files.
    let (folders, mut files): (Vec<_>, Vec<_>) = listed.into_iter().partition(|file| file.kind == "folder");
    let mut names: Vec<String> = folders.into_iter().map(|folder| folder.name).collect();
    if let Some(sort) = sort {
        files.iter_mut().for_each(|file| file.id = id_of(&file.name));
        sorted(&mut files, sort);
    }
    names.extend(files.into_iter().map(|file| file.name));
    Ok((Arc::new(names), Arc::new(hidden), inside.contents()))
}

/// One name of a batch as it is now; None when it is neither a file nor a folder any more. `dir` was found not to be
/// behind a link.
fn entry(dir: &Path, name: &str, hidden: bool) -> Result<Option<Value>, Failure> {
    folder::safe_below(dir, Path::new(name))?;
    let file = dir.join(name);
    let meta = std::fs::metadata(exact(&file))?;
    if !meta.is_file() && !meta.is_dir() {
        return Ok(None);
    }
    let (kind, mime) = if meta.is_dir() { ("folder", "application/octet-stream") } else { media_type(name) };
    let mut entry = json!({ "id": id_of(name), "name": name, "kind": kind, "mime": mime });
    if hidden {
        entry["hidden"] = true.into();
    }
    // A folder's own size is that of its index on the disk; Node says 0, and so does the list.
    entry["size"] = if meta.is_dir() { 0 } else { meta.len() }.into();
    entry["modified"] = modified_ms(&meta)?.into();
    entry["file"] = json!(file);
    Ok(Some(entry))
}

/// The request "folderFiles": the files directly in a folder in reading order; not hidden, not links. The backend has
/// checked the folder.
pub fn files(dir: &Path) -> Result<Value, Failure> {
    let mut names = Vec::new();
    for entry in folder::list(dir)? {
        let entry = entry?;
        if entry.kind == Kind::File && !entry.hidden {
            names.push(entry.name);
        }
    }
    names.sort_by(|a, b| by_name(a, b));
    Ok(json!(names))
}

// Where an overview has come to, for two minutes; at most ten.
struct Plan {
    root: String,
    folder_id: Value,
    scope: String,
    folders: Vec<String>,
    folder: usize,
    content_cursor: Option<String>,
    sort: Option<Value>,
    expires: Instant,
}

static PLANS: Mutex<Vec<(String, Plan)>> = Mutex::new(Vec::new());

/// Whether a value is truthy in JavaScript.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(number) => number.as_f64().is_some_and(|number| number != 0.0),
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

/// The request "overview": {store, rowId, scope, limit?, cursor?, sort?}. The files of a folder, or of it and the folders
/// below it, in batches of up to `limit` (96).
pub fn overview(args: &Value) -> Result<Value, Failure> {
    let limit = Some(&args["limit"]).filter(|limit| !limit.is_null());
    let scope = args["scope"].as_str().unwrap_or("");
    let sort = args.get("sort");
    if limit.is_some_and(|limit| !whole(limit, 1.0, 200.0))
        || !["current", "descendants"].contains(&scope)
        || sort.is_some_and(|sort| !sort_valid(sort))
    {
        return Err("檔案總覽範圍不合法".into());
    }
    let limit = limit.and_then(Value::as_f64).unwrap_or(96.0) as usize;
    let reader = Reader::open(args)?;
    let root = reader.readable_row(args["rowId"].as_str().unwrap_or(""))?;
    let structure = reader.structure();
    let mut notices: Vec<String> = Vec::new();
    let mut entries: Vec<Value> = Vec::new();
    let now = Instant::now();
    locked(&PLANS).retain(|(_, plan)| plan.expires >= now);
    let mut plan = if truthy(&args["cursor"]) {
        let mut plans = locked(&PLANS);
        // A plan is taken only when it belongs to this request: another one leaves it as it is.
        let fits =
            |plan: &Plan| plan.root == root.id && plan.folder_id == root.record()["folderId"] && plan.scope == scope;
        let cursor = args["cursor"].as_str();
        let at = plans.iter().position(|(token, plan)| Some(token.as_str()) == cursor && fits(plan));
        at.map(|at| plans.remove(at).1).ok_or("檔案總覽已過期，請重新整理")?
    } else {
        let base = root.path.to_string_lossy().replace('\\', "/");
        let base = base.trim_end_matches('/').to_lowercase() + "/";
        let below = |row: &Row| row.path.to_string_lossy().replace('\\', "/").to_lowercase().starts_with(&base);
        let candidates: Vec<&Arc<Row>> = structure
            .iter()
            .filter(|row| row.project == root.project && (row.id == root.id || (scope == "descendants" && below(row))))
            .collect();
        let mut allowed: Vec<&Arc<Row>> =
            candidates.iter().copied().filter(|row| row.usable() && !row.duplicate).collect();
        if candidates.len() != allowed.len() {
            notices.push("只列出目前已納入且允許瀏覽的範圍；缺失記錄或保護區域未列入".into());
        }
        allowed.sort_by(|a, b| by_name(&a.path.to_string_lossy(), &b.path.to_string_lossy()).then(a.id.cmp(&b.id)));
        Plan {
            root: root.id.clone(),
            folder_id: root.record()["folderId"].clone(),
            scope: scope.into(),
            folders: allowed.iter().map(|row| row.id.clone()).collect(),
            folder: 0,
            content_cursor: None,
            sort: sort.cloned(),
            expires: Instant::now(),
        }
    };
    let mut batches = 0;
    while plan.folder < plan.folders.len() && entries.len() < limit && batches < 8 {
        batches += 1;
        let id = plan.folders[plan.folder].clone();
        let row = structure.iter().find(|row| row.id == id);
        let result = match row {
            None => Err("資料夾已離開允許範圍".into()),
            Some(_) => {
                content(&reader, &id, Some(limit - entries.len()), plan.content_cursor.as_deref(), plan.sort.as_ref())
            }
        };
        match result {
            Ok(mut result) => {
                let more = result["notices"].as_array_mut().map(std::mem::take).unwrap_or_default();
                notices.extend(more.into_iter().filter_map(|notice| notice.as_str().map(String::from)));
                let row = row.expect("found above");
                let found = result["entries"].as_array_mut().map(std::mem::take).unwrap_or_default();
                for mut entry in found.into_iter().filter(|entry| entry["kind"] != "folder") {
                    entry["rowId"] = json!(id);
                    entry["folderName"] = json!(row.name);
                    entry["sourcePath"] = json!(row.path);
                    entries.push(entry);
                }
                plan.content_cursor = result["nextCursor"].as_str().map(String::from);
                if plan.content_cursor.is_none() {
                    plan.folder += 1;
                }
            }
            Err(failure) => {
                let name = row.map_or(id.as_str(), |row| row.name.as_str());
                notices.push(format!("{name}: {}", failure.message));
                plan.content_cursor = None;
                plan.folder += 1;
            }
        }
    }
    let complete = plan.folder >= plan.folders.len();
    let mut answer = json!({
        "entries": entries,
        "notices": notices,
        "complete": complete,
        "foldersVisited": plan.folder,
        "foldersTotal": plan.folders.len(),
    });
    if !complete {
        let token = uuid::Uuid::new_v4().to_string();
        plan.expires = Instant::now() + PAGE_TIME;
        let mut plans = locked(&PLANS);
        while plans.len() >= 10 {
            plans.remove(0);
        }
        plans.push((token.clone(), plan));
        answer["nextCursor"] = json!(token);
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_sort_by_their_numbers_and_ties_by_code_units() {
        // 第10話, 第2話: written as escapes, or the check of the messages would take them for sentences.
        let (ten, two) = ("\u{7b2c}10\u{8a71}", "\u{7b2c}2\u{8a71}");
        let mut names = [ten, two, "10.png", "2.png", "B.txt", "a.txt", "A.txt", "001.png", "1.png"];
        names.sort_by(|a, b| by_name(a, b));
        // Han before Latin, as in Chinese.
        assert_eq!(names, ["001.png", "1.png", "2.png", "10.png", two, ten, "a.txt", "A.txt", "B.txt"]);
    }

    #[test]
    fn a_cursor_is_a_token_and_an_offset() {
        assert_eq!(cursor_parts("ab-1_c:40"), Some(("ab-1_c", 40)));
        for bad in ["ab:", ":40", "a b:40", "ab:4x", "ab:-1", "ab:9007199254740992"] {
            assert_eq!(cursor_parts(bad), None, "{bad}");
        }
    }

    // cargo test --release -p morph-core content::tests::timing -- --ignored --nocapture
    #[test]
    #[ignore]
    fn timing() {
        let dir = std::env::temp_dir().join("morph-content-timing");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..5000 {
            std::fs::write(dir.join(format!("file {i}.{}", ["jpg", "png", "mp4", "txt", "bin"][i % 5])), "y").unwrap();
        }
        let row = Row { path: dir.clone(), ..Row::default() };
        for sort in [None, Some(json!({ "field": "size", "asc": false }))] {
            let started = Instant::now();
            let (names, hidden, _) = listing(&row, sort.as_ref()).unwrap();
            let listed = started.elapsed();
            for name in &names[..96] {
                entry(&dir, name, hidden.contains(name)).unwrap();
            }
            println!("{sort:?}: listing {listed:?}, with the first 96 {:?}", started.elapsed());
        }
        let mut names: Vec<String> = (0..5000).map(|i| format!("file {i}.jpg")).collect();
        let started = Instant::now();
        names.sort_by(|a, b| by_name(a, b));
        println!("sorting 5,000 names {:?}", started.elapsed());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_sizes_go_last_and_ties_go_by_name() {
        let file =
            |name: &str, size: f64| Listed { name: name.into(), kind: "image", id: id_of(name), size, modified: 0.0 };
        let mut files = [file("b", 2.0), file("a", 2.0), file("none", 0.0), file("c", 9.0)];
        sorted(&mut files, &json!({ "field": "size", "asc": false }));
        let names: Vec<&str> = files.iter().map(|file| file.name.as_str()).collect();
        assert_eq!(names, ["c", "a", "b", "none"]);
    }
}
