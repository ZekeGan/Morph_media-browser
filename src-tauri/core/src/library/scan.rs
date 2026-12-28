// Walking through the linked projects: every folder down to the project's depth gets a record if it has none, except in a
// game, in an app, behind a link and where the user stopped it. And opening one folder, which only looks.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::Arc;

use serde_json::{json, Value};

use super::maintenance::{about, at, part, shown};
use super::record_files::{
    data_dir, ensure_folder, exists, known_folder, legacy_data_dir, project_file, read_folder, read_project, used_dir,
};
use super::stamps::{self, Stamp, Stamps};
use super::state::{name_of, Linked, Progress, Row};
use super::{boundary, in_app_bundle, is_protected, Job, ENDED, TOO_MANY};
use crate::files;
use crate::folder::{check, key, within};
use crate::format::is_newer;
use crate::game::Stop;
use crate::hidden;
use crate::host::{words, Failure};
use crate::records::array;
use crate::scan::{look, Looked};
use crate::search::locked;

/// Folders looked at at the same time. Making a record is mostly waiting for the disk, so many go together (R-689: with 32
/// instead of 8 a first scan takes half the time on an SSD and three quarters on a hard disk).
const TOGETHER: usize = 32;

struct Place {
    dir: PathBuf,
    depth: u64,
    /// Below an app bundle.
    readonly: bool,
}

/// A folder's record, or why it has none.
#[derive(Clone, Default)]
struct Known {
    record: Option<Arc<Value>>,
    error: Option<String>,
}

/// A folder's place and how it was looked at: detecting, with sources, listing.
type Look = (String, bool, bool, bool);

/// What came of one folder.
struct Walked {
    row: Row,
    inside: Vec<Place>,
    problems: Vec<String>,
    errors: u64,
    /// It was looked at now, not for another project before.
    visited: bool,
    created: bool,
    /// To remember for the next project that has this folder.
    known: Option<Known>,
    looked: Option<(Look, Looked)>,
    stamps: Vec<Stamp>,
}

struct Walk<'a> {
    cancelled: &'a (dyn Fn() -> bool + Sync),
    linked: &'a Linked,
    stopped: &'a HashSet<String>,
    known: &'a HashMap<String, Known>,
    /// What was seen for the projects before.
    looks: &'a HashMap<Look, Looked>,
}

fn depth_of(project: &Value) -> (bool, u64) {
    (project["depth"]["mode"] == "exact", project["depth"]["level"].as_u64().unwrap_or(0))
}

/// What a folder is, from its record and from a look at it: the part of a row that protects it. `saved`: what the record
/// says it is.
fn judged(saved: Option<&Value>, looked: &Looked) -> Option<Value> {
    let mut found = looked.found.clone().or_else(|| saved.cloned())?;
    let root = saved.is_some_and(|saved| saved["state"] == "root");
    found["state"] = json!(if root { "root" } else { "candidate" });
    Some(found)
}

fn too_many() -> Value {
    json!({ "state": "candidate", "engines": [], "evidence": [TOO_MANY] })
}

impl Walk<'_> {
    fn one(&self, place: &Place) -> Walked {
        let dir = &place.dir;
        let project = self.linked.definition();
        let (exact, level) = depth_of(project);
        let all = project["scanAll"] == true;
        let place_key = key(dir);
        let stopped = self.stopped.contains(&place_key);
        let bundle = in_app_bundle(dir);
        let readonly = place.readonly || bundle;
        let mut walked = Walked {
            row: Row {
                id: Row::id_of(&self.linked.id, dir),
                project: self.linked.id.clone(),
                path: dir.clone(),
                name: name_of(dir),
                depth: place.depth,
                stopped,
                readonly,
                structural: Some(exact && place.depth != level),
                ..Row::default()
            },
            inside: Vec::new(),
            problems: Vec::new(),
            errors: 0,
            visited: false,
            created: false,
            known: None,
            looked: None,
            stamps: stamps::of_folder(dir),
        };
        walked.row.listed = walked.row.structural == Some(false);
        let mut looked = Looked::default();
        let known = self.known.get(&place_key).filter(|_| !readonly);
        // The folder's record as it was read here, so it is read once.
        let mut read: Option<Arc<Value>> = None;
        let mut judge = || -> Result<(Looked, Option<Value>), Stop> {
            check(&self.linked.root, dir)?;
            let record = match known.and_then(|known| known.record.clone()) {
                Some(record) => Some(record),
                None => known_folder(dir)?.map(Arc::new),
            };
            read = record.clone();
            let saved = record.as_deref().and_then(boundary);
            let state = |state: &str| saved.is_some_and(|saved| saved["state"] == state);
            let open = state("not-game") && !bundle;
            let detecting = !open && !state("root");
            // Both at once, so each folder is listed once. Where the record says it is a game, the scan stops here even
            // when nothing is left that shows it.
            let listing = (open || saved.is_none()) && !bundle && (all || place.depth < level);
            let mut looked = Looked::default();
            if detecting || listing {
                let sources = place_key != key(&self.linked.root);
                let how = (place_key.clone(), detecting, sources, listing);
                looked = match self.looks.get(&how) {
                    Some(looked) => looked.clone(),
                    None => {
                        let looked = look(dir, detecting, sources, listing)?;
                        walked.looked = Some((how, looked.clone()));
                        looked
                    }
                };
            }
            let found = if open { None } else { judged(saved, &looked) };
            Ok((looked, found))
        };
        match judge() {
            Ok((found, boundary)) => {
                looked = found;
                walked.row.boundary = boundary;
            }
            Err(Stop::Limit) => walked.row.boundary = Some(too_many()),
            Err(Stop::Failed(failure)) => {
                // A folder of a newer version stays as it is, with everything in it, until the app is updated.
                walked.problems.push(if is_newer(&failure) {
                    about("{0}: 含較新版本的資料，唯讀且不深入", dir)
                } else {
                    let text = "{0}：無法確認是不是遊戲，這裡先不往下掃：{1}";
                    words(text, &[&shown(dir), &failure.message]).message
                });
                walked.row.error = Some(failure.message);
                walked.errors = 1;
                walked.visited = true;
                return walked;
            }
        }
        let known = known.cloned().unwrap_or_else(|| self.record_of(dir, stopped || readonly, read, &mut walked));
        walked.row.record = known.record;
        walked.row.error = known.error;
        if bundle {
            walked.problems.push(about("{0}：在 App 裡面，受保護，不往下讀", dir));
            return walked;
        }
        if let Some(boundary) = &walked.row.boundary {
            let engines: Vec<&str> = array(&boundary["engines"]).iter().filter_map(Value::as_str).collect();
            let state = part(if boundary["state"] == "root" { "遊戲根" } else { "疑似遊戲" });
            let more = if walked.row.listed { String::new() } else { part("；未達顯示深度") };
            let values: &[&str] = &[&shown(dir), &engines.join("/"), &state, &more];
            // R-510: the inside of a game or tool is never scanned.
            walked.problems.push(words("{0}: {1} {2}，內部不寫入{3}", values).message);
            return walked;
        }
        if (!all && place.depth >= level) || (self.cancelled)() {
            return walked;
        }
        if let Some(why) = looked.unread {
            walked.problems.push(at(dir, &why));
            walked.errors += 1;
        }
        let Some(inside) = looked.inside else { return walked };
        walked.row.contents = Some(inside.contents());
        walked.problems.extend(inside.links.iter().map(|name| about("{0}: 略過連結", &dir.join(name))));
        let below = |name: String| Place { dir: dir.join(name), depth: place.depth + 1, readonly };
        walked.inside = inside.folders.into_iter().map(below).collect();
        walked
    }

    // The folder's record that was just `read`, or a new one where it has none; `only_read`: not here.
    fn record_of(&self, dir: &Path, only_read: bool, read: Option<Arc<Value>>, walked: &mut Walked) -> Known {
        let found = || -> Result<Option<Arc<Value>>, Failure> {
            if read.is_some() || only_read {
                return Ok(read);
            }
            check(&self.linked.root, dir)?;
            let (record, created) = ensure_folder(dir, false)?;
            walked.created = created;
            Ok(Some(Arc::new(record)))
        };
        let known = match found() {
            Ok(record) => Known { record, error: None },
            Err(failure) => {
                walked.errors += 1;
                walked.problems.push(at(dir, &failure.message));
                Known { record: None, error: Some(failure.message) }
            }
        };
        let there = |path: PathBuf| exists(&path).unwrap_or(false);
        if known.record.is_some() && there(data_dir(dir)) && there(legacy_data_dir(dir)) {
            walked
                .problems
                .push(about("{0}：同時存在 .morph 與舊版 .media-viewer，目前以 .morph 為準，舊資料夾保留未刪", dir));
        }
        walked.visited = true;
        if !walked.row.readonly {
            walked.known = Some(known.clone());
        }
        known
    }
}

impl Job<'_> {
    /// Reads the definition of every linked project.
    pub(super) fn read_projects(&self, problems: &mut Vec<String>) -> Vec<Linked> {
        let read = |item: &super::Ref| {
            let mut linked = Linked { id: item.id.clone(), root: item.root.clone(), project: None, error: None };
            let mut look = || -> Result<(), Failure> {
                let project = linked.project.insert(read_project(&item.root, &item.id)?);
                if is_protected(&item.root)? {
                    return Err("專案在受保護的遊戲或 App 裡面；資料保留，請改用外層的專案".into());
                }
                if read_folder(&item.root)?["folderId"] != project["rootFolderId"] {
                    return Err("根資料夾身分已改變，請重新連結".into());
                }
                Ok(())
            };
            if let Err(failure) = look() {
                problems.push(at(&item.root, &failure.message));
                linked.error = Some(failure.message);
            }
            linked
        };
        self.work.refs.iter().map(read).collect()
    }

    /// The folders where the user stopped keeping records. One that is gone is forgotten.
    fn stopped_folders(&self, projects: &mut [Linked], problems: &mut Vec<String>) -> HashSet<String> {
        let mut stopped = HashSet::new();
        for linked in projects.iter_mut().filter(|linked| linked.error.is_none()) {
            let Some(project) = &mut linked.project else { continue };
            let all = array(&project["excludedRelativePaths"]).to_vec();
            let mut keep = all.clone();
            keep.retain(|below| {
                let target = linked.root.join(below.as_str().unwrap_or("").replace('/', "\\"));
                let there = exists(&target).unwrap_or(true);
                if there {
                    stopped.insert(key(&target));
                }
                there
            });
            if keep.len() == all.len() {
                continue;
            }
            let mut next = project.clone();
            next["excludedRelativePaths"] = keep.into();
            let revision = super::record_files::next_revision(&mut next);
            let saved =
                project_file(&linked.root, &linked.id).and_then(|file| files::save(&file, &next, Some(revision)));
            match saved {
                Ok(()) => *project = next,
                Err(failure) => problems.push(failure.message),
            }
        }
        stopped
    }

    /// Whether the last scan would find the same again, as far as the disk's times tell.
    pub fn unchanged(&self) -> bool {
        locked(&self.stamps).as_ref().is_some_and(Stamps::unchanged)
    }

    pub fn scan(&mut self) {
        let (library, turn) = (self.library, self.turn);
        *locked(&library.stamps) = None;
        let mut stamps = Stamps::default();
        for item in &self.work.refs {
            stamps.add(project_file(&item.root, &item.id).map(stamps::of));
            // The record of a folder above can protect the project. The folder itself is left out: something new beside
            // a project (in Downloads, say) is common, and every write asks again whether it is inside a game.
            item.root.ancestors().skip(1).for_each(|above| stamps.add(stamps::of_record(above)));
        }
        let (only_scans, before) = (self.only_scans, library.cancels.load(Relaxed));
        let cancelled = move || {
            let until = library.cancelled.load(Relaxed);
            until >= turn && (only_scans || until == ENDED || library.cancels.load(Relaxed) > before)
        };
        let mut progress = Progress { active: true, ..Progress::default() };
        (self.event)(progress.json());
        let mut problems = Vec::new();
        let mut projects = self.read_projects(&mut problems);
        let stopped = self.stopped_folders(&mut projects, &mut problems);
        let mut known: HashMap<String, Known> = HashMap::new();
        let mut looks: HashMap<Look, Looked> = HashMap::new();
        let mut rows: Vec<Row> = Vec::new();
        for linked in projects.iter().filter(|linked| linked.error.is_none()) {
            let mut pending = vec![Place { dir: linked.root.clone(), depth: 1, readonly: false }];
            while !pending.is_empty() && !cancelled() {
                let next: Vec<Place> = pending.drain(..pending.len().min(TOGETHER)).collect();
                let walk = Walk { cancelled: &cancelled, linked, stopped: &stopped, known: &known, looks: &looks };
                // What is under way is finished when the scan is stopped, so no record is left half made.
                let done: Vec<Walked> = std::thread::scope(|scope| {
                    let walk = &walk;
                    let running: Vec<_> = next.iter().map(|place| scope.spawn(move || walk.one(place))).collect();
                    let end = |running: std::thread::ScopedJoinHandle<Walked>| {
                        running.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))
                    };
                    running.into_iter().map(end).collect()
                });
                for walked in done {
                    let place = key(&walked.row.path);
                    progress.errors += walked.errors;
                    progress.created += u64::from(walked.created);
                    if walked.created {
                        self.work.hidden.remove(&place);
                    }
                    known.extend(walked.known.map(|found| (place, found)));
                    looks.extend(walked.looked);
                    stamps.add(walked.stamps);
                    problems.extend(walked.problems);
                    pending.extend(walked.inside);
                    rows.push(walked.row);
                    if walked.visited {
                        progress.visited += 1;
                        if progress.visited.is_multiple_of(20) {
                            (self.event)(progress.json());
                        }
                    }
                }
            }
        }
        if self.hide && self.cancelled.load(Relaxed) != ENDED {
            self.hide_folders(&rows, &known, &mut problems, &mut progress);
        }
        mark_duplicates(&mut rows, &known);
        progress.active = false;
        progress.cancelled = cancelled();
        let done_progress = progress.json();
        // After an error or a stop the next look must be a scan again.
        let complete = !progress.cancelled
            && progress.errors == 0
            && projects.iter().all(|linked| linked.error.is_none() && stamps::keeps_times(&linked.root));
        self.change(|state| {
            state.take(projects, rows, problems);
            state.progress = progress;
        });
        *locked(&library.stamps) = complete.then_some(stamps);
        // Emit the final progress event only after state is updated so listeners reading snapshot immediately
        // observe the newly scanned folders (R-666).
        (self.event)(done_progress);
    }

    fn hide_folders(
        &mut self,
        rows: &[Row],
        known: &HashMap<String, Known>,
        problems: &mut Vec<String>,
        progress: &mut Progress,
    ) {
        for row in rows {
            let place = key(&row.path);
            if known.get(&place).is_none_or(|known| known.record.is_none()) || self.work.hidden.contains(&place) {
                continue;
            }
            let hide = || {
                let data = used_dir(&row.path)?;
                check(&row.path, &data)?;
                hidden::hide_one(&data)
            };
            match hide() {
                Ok(()) => drop(self.work.hidden.insert(place)),
                Err(failure) => {
                    let values: &[&str] = &[&shown(&row.path), &failure.message];
                    problems.push(words("{0}: 設定隱藏屬性失敗，下次掃描重試：{1}", values).message);
                    progress.errors += 1;
                }
            }
        }
    }

    /// Opens one folder: reads its record and looks what is inside. Nothing is made or changed, also where a record is
    /// missing.
    pub fn visit(&mut self, id: &str) -> Result<(), Failure> {
        let state = self.state();
        let row = state.row(id)?.clone();
        let root = self.linked(&row.project)?.root.clone();
        check(&root, &row.path)?;
        let in_game = |other: &Row| {
            other.project == row.project
                && other.path != row.path
                && other.boundary.is_some()
                && within(&other.path, &row.path)
        };
        if row.readonly || is_protected(&row.path)? || state.structure.iter().any(|other| in_game(other)) {
            return Err("這是遊戲裡面的資料夾，受保護，不能加資訊".into());
        }
        if row.stopped {
            return Err("此資料夾尚未建立資料或已停止記錄".into());
        }
        let note = |found: Vec<Stamp>| {
            if let Some(stamps) = locked(&self.library.stamps).as_mut() {
                stamps.add(found);
            }
        };
        note(stamps::of_folder(&row.path));
        let record = known_folder(&row.path)?.ok_or("此資料夾尚未建立資料，請先明確重新掃描或建立記錄")?;
        if row.record.is_some() && record["folderId"] != row.record()["folderId"] {
            return Err("目前位置已是另一資料夾，請重新掃描".into());
        }
        if row.error.is_some() || row.duplicate {
            return Err(row.error.clone().unwrap_or_else(|| "記錄需要復原".into()).into());
        }
        self.expect_boundary(&row, &record);
        let record = Arc::new(record);
        self.change(|state| state.change_rows(|other| other.id == row.id, |row| row.record = Some(record.clone())));
        let saved = boundary(&record);
        let is = |state: &str| saved.is_some_and(|saved| saved["state"] == state);
        let open = is("not-game");
        let mut looked = Looked::default();
        // After an error the row keeps the protection it had.
        let mut found = None;
        let sources = key(&row.path) != key(&root);
        match if is("root") { Ok(Looked::default()) } else { look(&row.path, !open, sources, open || saved.is_none()) }
        {
            Ok(seen) => {
                looked = seen;
                if !open {
                    found = judged(saved, &looked);
                }
            }
            Err(Stop::Limit) => found = Some(too_many()),
            Err(Stop::Failed(failure)) => return Err(failure),
        }
        let is_game = found.is_some();
        self.change(|state| state.change_rows(|other| other.id == row.id, |row| row.boundary = found.clone()));
        if is_game {
            // As a scan: nothing inside a game is listed, also not what an earlier scan found there.
            let inside = |other: &Row| {
                other.project == row.project && key(&other.path) != key(&row.path) && within(&row.path, &other.path)
            };
            self.change(|state| state.structure.retain(|other| !inside(other)));
            return Ok(());
        }
        if let Some(why) = looked.unread {
            return Err(why.into());
        }
        let mut structure = self.state().structure.clone();
        let listed: HashSet<String> =
            structure.iter().filter(|other| other.project == row.project).map(|other| key(&other.path)).collect();
        for name in looked.inside.map(|inside| inside.folders).unwrap_or_default() {
            let dir = row.path.join(&name);
            if listed.contains(&key(&dir)) {
                continue;
            }
            check(&root, &dir)?;
            note(stamps::of_record(&dir));
            let (record, mut error) = match known_folder(&dir) {
                Ok(record) => (record, None),
                Err(failure) => (None, Some(failure.message)),
            };
            let same = |other: &Row| {
                record.as_ref().is_some_and(|record| other.record()["folderId"] == record["folderId"])
                    && key(&other.path) != key(&dir)
            };
            let duplicate = structure.iter().any(|other| same(other));
            if duplicate {
                error = Some("重複 ID：請先處理副本".into());
            }
            structure.push(Arc::new(Row {
                id: Row::id_of(&row.project, &dir),
                project: row.project.clone(),
                path: dir,
                name,
                depth: row.depth + 1,
                record: record.map(Arc::new),
                error,
                duplicate,
                ..Row::default()
            }));
        }
        self.change(|state| state.structure = structure);
        Ok(())
    }
}

// A copied folder has the id of the one it was copied from. Neither is written until the user says which is which.
fn mark_duplicates(rows: &mut [Row], known: &HashMap<String, Known>) {
    let mut places: HashMap<&str, usize> = HashMap::new();
    for record in known.values().filter_map(|known| known.record.as_ref()) {
        *places.entry(record["folderId"].as_str().unwrap_or("")).or_default() += 1;
    }
    for row in rows {
        if row.record()["folderId"].as_str().is_some_and(|id| places.get(id).is_some_and(|count| *count > 1)) {
            row.duplicate = true;
            row.error = Some("重複 ID：暫停寫入，確認搬移或將副本分配新 ID".into());
        }
    }
}
