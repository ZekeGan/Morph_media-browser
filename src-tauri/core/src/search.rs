// The search index: every folder's searchable values in a local SQLite file. It is thrown away and made anew at every
// start and can always be rebuilt from the folders' records. Which values a folder is found by: library/index.rs.
use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::types::Value as Sql;
use rusqlite::{params_from_iter, Connection};
use serde_json::{json, Value};

use crate::host::Failure;
use crate::query::{self, normalize, Field, Term};

impl From<rusqlite::Error> for Failure {
    fn from(error: rusqlite::Error) -> Self {
        Failure { message: error.to_string(), system: true, gone: false }
    }
}

pub fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|broken| broken.into_inner())
}

/// What a search needs to know about the linked projects.
#[derive(Default)]
pub struct Context {
    pub projects: Vec<Project>,
    pub fields: Vec<Field>,
    /// A field and the others that are searched with it: a group's members, and the fallback fields its cells list.
    pub chains: HashMap<String, Vec<String>>,
    pub groups: HashMap<String, Vec<String>>,
    /// The own words of yes/no fields (R-234).
    pub words: Vec<Words>,
}

pub struct Project {
    pub id: String,
    pub root: String,
    /// Its folders are not all known.
    pub unread: bool,
}

pub struct Words {
    pub project_id: String,
    pub attribute_id: String,
    pub yes: Option<String>,
    pub no: Option<String>,
}

pub struct Row {
    pub id: String,
    pub project: String,
    pub name: String,
    pub path: String,
    pub values: Vec<Entry>,
}

pub struct Entry {
    pub field: String,
    pub key: String,
    pub kind: String,
    pub value: Value,
}

impl Row {
    // Everything a search reads of it.
    fn signature(&self) -> u64 {
        let mut hasher = DefaultHasher::new();
        (&self.project, &self.name, &self.path).hash(&mut hasher);
        for entry in &self.values {
            (&entry.field, &entry.key, &entry.kind, crate::json::compact(&entry.value)).hash(&mut hasher);
        }
        hasher.finish()
    }
}

struct Index {
    db: Connection,
    context: Context,
    /// The folders in it, each with the signature of what was written.
    known: HashMap<String, u64>,
}

type Indexes = HashMap<PathBuf, Arc<Mutex<Index>>>;
static INDEXES: LazyLock<Mutex<Indexes>> = LazyLock::new(Mutex::default);

pub fn beside(path: &Path, ending: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(ending);
    name.into()
}

fn checked(path: &Path) -> Result<Connection, rusqlite::Error> {
    let db = Connection::open(path)?;
    db.query_row("PRAGMA quick_check", [], |_| Ok(()))?;
    Ok(db)
}

pub fn open(path: &Path) -> Result<(), Failure> {
    let mut indexes = locked(&INDEXES);
    indexes.remove(path);
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // The last index is thrown away whole; emptying it row by row took seconds. When another program holds the file for
    // a moment, its tables are dropped below.
    for ending in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(beside(path, ending));
    }
    let db = checked(path).or_else(|_| {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
        let _ = std::fs::rename(path, beside(path, &format!(".damaged-{now}")));
        Connection::open(path)
    })?;
    // foreign_keys comes after the DROPs, which would go through every row with it. Nothing here needs to survive a
    // power cut, so writes do not wait for the disk.
    db.execute_batch(
        "PRAGMA foreign_keys=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF;
        DROP TABLE IF EXISTS grams; DROP TABLE IF EXISTS vals; DROP TABLE IF EXISTS docs;
        PRAGMA foreign_keys=ON;
        CREATE TABLE docs(id TEXT PRIMARY KEY,project TEXT,name TEXT,path TEXT);
        CREATE TABLE vals(doc TEXT REFERENCES docs(id) ON DELETE CASCADE,field TEXT,key TEXT,type TEXT,text TEXT);
        CREATE INDEX by_project ON docs(project); CREATE INDEX by_field ON vals(field,doc);
        CREATE INDEX by_doc ON vals(doc,field);
        CREATE TABLE grams(gram TEXT,doc TEXT REFERENCES docs(id) ON DELETE CASCADE,field TEXT,
            PRIMARY KEY(gram,doc,field)) WITHOUT ROWID;
        CREATE INDEX grams_doc ON grams(doc);",
    )?;
    indexes.insert(
        path.to_path_buf(),
        Arc::new(Mutex::new(Index { db, context: Context::default(), known: HashMap::new() })),
    );
    Ok(())
}

pub fn close(path: &Path) {
    locked(&INDEXES).remove(path);
}

fn index_at(path: &Path) -> Result<Arc<Mutex<Index>>, Failure> {
    locked(&INDEXES).get(path).cloned().ok_or_else(|| "the search index is not open".into())
}

/// Makes the index hold these folders. Only what changed since the last time is written, all of it or nothing; `force`
/// writes everything again.
pub fn sync(path: &Path, context: Context, rows: &[Row], force: bool) -> Result<(), Failure> {
    let index = index_at(path)?;
    let mut index = locked(&index);
    let present: HashSet<&str> = rows.iter().map(|row| row.id.as_str()).collect();
    let removed: Vec<String> = index.known.keys().filter(|id| !present.contains(id.as_str())).cloned().collect();
    let changed: Vec<(&Row, u64)> = rows
        .iter()
        .map(|row| (row, row.signature()))
        .filter(|(row, signature)| force || index.known.get(&row.id) != Some(signature))
        .collect();
    if !removed.is_empty() || !changed.is_empty() {
        let change = index.db.transaction()?;
        {
            let mut remove = change.prepare("DELETE FROM docs WHERE id=?")?;
            let mut doc = change.prepare("INSERT INTO docs VALUES(?,?,?,?)")?;
            let mut val = change.prepare("INSERT INTO vals VALUES(?,?,?,?,?)")?;
            let mut gram = change.prepare("INSERT INTO grams VALUES(?,?,?)")?;
            for id in &removed {
                remove.execute([id])?;
            }
            for (row, _) in &changed {
                remove.execute([&row.id])?;
                doc.execute([&row.id, &row.project, &row.name, &row.path])?;
                for entry in &row.values {
                    let text = normalize(&entry.value, &entry.kind);
                    val.execute([&row.id, &entry.field, &entry.key, &entry.kind, &text])?;
                    for part in grams(&text).into_iter().collect::<HashSet<_>>() {
                        gram.execute([part, &row.id, &entry.field])?;
                    }
                }
            }
        }
        change.commit()?;
        for id in &removed {
            index.known.remove(id);
        }
        index.known.extend(changed.into_iter().map(|(row, signature)| (row.id.clone(), signature)));
    }
    index.context = context;
    Ok(())
}

// Every three characters in a row.
fn grams(text: &str) -> Vec<&str> {
    let starts: Vec<usize> = text.char_indices().map(|(at, _)| at).chain([text.len()]).collect();
    starts.windows(4).map(|part| &text[part[0]..part[3]]).collect()
}

/// `query`, or a saved search in `saved`; in one project or all; a page of the folders found.
pub fn search(path: &Path, args: &Value) -> Result<Value, Failure> {
    let offset = args["offset"].as_u64().filter(|offset| *offset < 1 << 53);
    let limit = args["limit"].as_u64().filter(|limit| (1..=500).contains(limit));
    let (Some(offset), Some(limit)) = (offset, limit) else { return Err("查詢分頁不合法".into()) };
    let index = index_at(path)?;
    let index = locked(&index);
    let project = args["projectId"].as_str().filter(|project| !project.is_empty());
    let wanted = |id: &str| project.is_none_or(|project| project == id);
    let context = &index.context;
    if project.is_some() && !context.projects.iter().any(|linked| wanted(&linked.id)) {
        return Err("搜尋專案未連結".into());
    }
    let fields: Vec<&Field> = context.fields.iter().filter(|field| wanted(&field.project_id)).collect();
    let saved = &args["saved"];
    let groups = match saved {
        Value::Null => query::parse(args["query"].as_str().unwrap_or(""))?,
        saved => query::restore(saved, &fields)?,
    };
    let mut conditions = Conditions { context, project, fields: &fields, values: Vec::new() };
    let mut found = String::new();
    if let Some(project) = project {
        found.push_str("d.project=? AND ");
        conditions.values.push(Sql::Text(project.into()));
    }
    found.push_str(&conditions.groups(&groups)?);
    let (total, hits) = page(&index.db, &found, conditions.values, &groups, offset, limit)?;
    let unread = context.projects.iter().filter(|linked| linked.unread && wanted(&linked.id));
    let mut result = json!({
        "hits": hits,
        "total": total,
        "fields": fields,
        "incomplete": unread.map(|linked| &linked.root).collect::<Vec<_>>(),
        "parsed": query::describe(&groups),
        "index": "SQLite · 三字索引／短字範圍掃描",
    });
    if !saved.is_null() {
        result["resolvedQuery"] = json!(query::text(&groups));
    }
    Ok(result)
}

// How many folders are found, and those of one page. The same folder (same path) in several projects is one result
// that lists every project (R-477).
fn page(
    db: &Connection,
    found: &str,
    mut values: Vec<Sql>,
    groups: &[Vec<Term>],
    offset: u64,
    limit: u64,
) -> Result<(i64, Vec<Value>), Failure> {
    let total = db.query_row(
        &format!("SELECT count(DISTINCT path COLLATE NOCASE) FROM docs d WHERE {found}"),
        params_from_iter(&values),
        |row| row.get(0),
    )?;
    values.extend([Sql::Integer(limit as i64), Sql::Integer(offset as i64)]);
    let mut select = db.prepare(&format!(
        "SELECT min(id),project,name,path,group_concat(project || char(31) || id, char(30)) FROM docs d
        WHERE {found} GROUP BY path COLLATE NOCASE ORDER BY name COLLATE NOCASE,min(id) LIMIT ? OFFSET ?"
    ))?;
    let mut held = db.prepare("SELECT key,text FROM vals WHERE doc=?")?;
    let mut rows = select.query(params_from_iter(&values))?;
    let mut hits = Vec::new();
    while let Some(row) = rows.next()? {
        let (id, shared): (String, String) = (row.get(0)?, row.get(4)?);
        let mut projects: Vec<(&str, &str)> =
            shared.split('\u{1e}').filter_map(|one| one.split_once('\u{1f}')).collect();
        // The listed row first (group_concat keeps no order), the others by id so the order is stable.
        projects.sort_by_key(|&(_, row)| (row != id, row));
        let projects = projects.iter().map(|(project, row)| json!({ "projectId": project, "rowId": row }));
        let mut matched = Vec::new();
        let mut values = held.query([&id])?;
        while let Some(value) = values.next()? {
            let text: String = value.get(1)?;
            if groups.iter().flatten().any(|term| !term.exclude && text.contains(&term.value)) {
                matched.push(value.get::<_, String>(0)?);
            }
        }
        hits.push(json!({
            "projectId": row.get::<_, String>(1)?,
            "name": row.get::<_, String>(2)?,
            "path": row.get::<_, String>(3)?,
            "projects": projects.collect::<Vec<_>>(),
            "matched": matched,
            "rowId": id,
        }));
    }
    Ok((total, hits))
}

// The terms as SQL; `values` are its parameters, in the order of their question marks.
struct Conditions<'a> {
    context: &'a Context,
    project: Option<&'a str>,
    fields: &'a [&'a Field],
    values: Vec<Sql>,
}

impl Conditions<'_> {
    fn groups(&mut self, groups: &[Vec<Term>]) -> Result<String, Failure> {
        let mut any = Vec::new();
        for group in groups {
            let all = group.iter().map(|term| self.term(term)).collect::<Result<Vec<_>, _>>()?;
            any.push(if all.is_empty() { "1".into() } else { format!("({})", all.join(" AND ")) });
        }
        Ok(format!("({})", any.join(" OR ")))
    }

    fn term(&mut self, term: &Term) -> Result<String, Failure> {
        let (field, kind) = match (&term.field_id, &term.key) {
            (Some(id), _) => (Some(id.clone()), term.expected_type.clone().unwrap_or_default()),
            (None, Some(key)) => {
                let (field, kind) = query::field(key, self.fields)?;
                (Some(field), kind)
            }
            (None, None) => (None, "string".into()),
        };
        let compared = match &field {
            Some(field) if matches!(kind.as_str(), "number" | "date" | "datetime") => {
                self.comparison(field, &kind, &term.value)?
            }
            _ => None,
        };
        let condition = match compared {
            Some(condition) => condition,
            None => self.contains(field.as_ref(), &kind, &term.value),
        };
        let not = if term.exclude { "NOT " } else { "" };
        Ok(format!("{not}EXISTS(SELECT 1 FROM vals v WHERE v.doc=d.id{condition})"))
    }

    fn contains(&mut self, field: Option<&String>, kind: &str, text: &str) -> String {
        let mut condition = String::new();
        let mut text = text;
        if let Some(field) = field {
            // A field that a cell lists first with fallback fields also finds what is stored in those fallbacks (one
            // value that may come from several source sites).
            let context = self.context;
            let mut searched = vec![field];
            searched.extend(context.chains.get(field).into_iter().flatten());
            if kind == "boolean" {
                text = self.yes_no(text, &searched);
            }
            condition = self.one_of(&searched);
        }
        let value = normalize(&json!(text), kind);
        if let Some(gram) = grams(&value).first() {
            condition += " AND EXISTS(SELECT 1 FROM grams g WHERE g.gram=? AND g.doc=v.doc AND g.field=v.field)";
            self.values.push(Sql::Text(gram.to_string()));
        }
        condition += " AND instr(v.text,?)>0";
        self.values.push(Sql::Text(value));
        condition
    }

    // score:>=4; None when the text has no such sign.
    fn comparison(&mut self, field: &String, kind: &str, text: &str) -> Result<Option<String>, Failure> {
        let sign = [">=", "<=", ">", "<", "="].into_iter().find(|sign| text.starts_with(sign) && text != *sign);
        // ">=" alone is ">" with the value "=".
        let Some(sign) = sign else { return Ok(None) };
        let value = normalize(&json!(text[sign.len()..]), kind);
        let (column, value) = if kind == "number" {
            let number = value.trim().parse::<f64>().ok().filter(|number| number.is_finite());
            ("CAST(v.text AS REAL)", Sql::Real(number.ok_or("數值比較條件不合法")?))
        } else {
            if !date(&value) && (kind == "date" || !date_and_time(&value)) {
                return Err("日期比較條件不合法".into());
            }
            (if value.len() == 10 { "substr(v.text,1,10)" } else { "v.text" }, Sql::Text(value))
        };
        let context = self.context;
        let compared = context.groups.get(field).map_or(vec![field], |members| members.iter().collect());
        let fields = self.one_of(&compared);
        self.values.push(value);
        Ok(Some(format!("{fields} AND v.text<>'' AND {column} {sign} ?")))
    }

    fn one_of(&mut self, fields: &[&String]) -> String {
        self.values.extend(fields.iter().map(|field| Sql::Text(field.to_string())));
        format!(" AND v.field IN ({})", vec!["?"; fields.len()].join(","))
    }

    // Only the searched project's wording counts (the same field ID can carry other words elsewhere).
    fn yes_no<'t>(&self, text: &'t str, searched: &[&String]) -> &'t str {
        let word = text.trim().to_lowercase();
        let is = |own: &Option<String>| own.as_ref().is_some_and(|own| own.trim().to_lowercase() == word);
        let words = self.context.words.iter().filter(|words| {
            self.project.is_none_or(|project| project == words.project_id) && searched.contains(&&words.attribute_id)
        });
        for words in words {
            if is(&words.yes) {
                return "true";
            }
            if is(&words.no) {
                return "false";
            }
        }
        text
    }
}

// Digits where the pattern has 0, the same character elsewhere.
fn shaped(text: &str, pattern: &str) -> bool {
    let same = |(c, p): (u8, u8)| if p == b'0' { c.is_ascii_digit() } else { c == p };
    text.len() == pattern.len() && text.bytes().zip(pattern.bytes()).all(same)
}

// A day of the calendar: 2024-02-29, not 2025-02-29.
fn date(text: &str) -> bool {
    if !shaped(text, "0000-00-00") {
        return false;
    }
    let part = |from: usize, to: usize| text[from..to].parse::<u32>().unwrap_or(0);
    let (year, month, day) = (part(0, 4), part(5, 7), part(8, 10));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 => 28 + u32::from(leap),
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    (1..=days).contains(&day)
}

// Values are in small letters here, the T too.
fn date_and_time(text: &str) -> bool {
    let Some((day, time)) = text.split_once('t') else { return false };
    date(day)
        && (shaped(time, "00:00") || shaped(time, "00:00:00"))
        && &time[..2] < "24"
        && time.split(':').skip(1).all(|part| part < "60")
}
