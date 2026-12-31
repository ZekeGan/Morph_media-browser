// The collection (R-645): which projects are linked, what their folders' records say, and every change of those records.
// library_dispatch.rs gives the window its copy of the state and asks one change after the other; what
// only reads a record may be asked at any time, also while a scan runs.
//
// The records are the data; nothing here is kept anywhere else. A record is never made by looking at a folder, only by a
// scan, and nothing is written inside a game, through a link or over a record of a newer version.
mod cleanup;
mod copies;
mod edits;
mod export;
mod fields;
mod imports;
mod index;
mod maintenance;
mod project;
mod record_files;
mod removal;
mod row;
mod scan;
mod served;
mod stamps;
mod state;
mod targets;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, RwLock, TryLockError};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::files;
use crate::folder::{check, ends, real};
use crate::game::{self, Probe, Stop};
use crate::host::{path_arg, Failure};
use crate::json;
use crate::records::export::word;
use crate::search::locked;

pub use index::sync as sync_index;
pub use record_files::digest;
pub use state::Row;
use state::{Linked, State};

/// A project in the local list of linked ones. `value` is its entry as it is kept.
#[derive(Clone, PartialEq)]
struct Ref {
    id: String,
    root: PathBuf,
    value: Value,
}

impl Ref {
    fn new(root: &Path, id: &str) -> Self {
        Ref { id: id.into(), root: root.into(), value: json!({ "root": root, "projectId": id }) }
    }

    fn read(value: &Value) -> Option<Self> {
        let id = value["projectId"].as_str().filter(|id| word(id))?;
        let root = value["root"].as_str().map(PathBuf::from).filter(|root| root.is_absolute())?;
        Some(Ref { id: id.into(), root, value: value.clone() })
    }
}

/// What only a change needs. Held while one is made.
#[derive(Default)]
struct Work {
    refs: Vec<Ref>,
    /// The data folders that were hidden, or found hidden, since the start.
    hidden: HashSet<String>,
    // What was shown before it is done, by its token. Only the last preview of each kind counts.
    cleanup: Option<(String, cleanup::Plan)>,
    removal: Option<(String, removal::Plan)>,
    full_removal: Option<(String, removal::FullPlan)>,
    field_removal: Option<(String, fields::Plan)>,
    field_dates: Option<(String, fields::Plan)>,
    imports: HashMap<String, export::Plan>,
}

/// The plan of a preview, once.
fn take<T>(plan: &mut Option<(String, T)>, token: &str) -> Option<T> {
    plan.take_if(|(known, _)| known == token).map(|(_, plan)| plan)
}

pub struct Library {
    user_data: PathBuf,
    /// Whether data folders get the hidden attribute.
    hide: bool,
    /// Scans that were asked for up to this turn stop. Every change has a turn of its own, so a request to stop that
    /// comes first in time still finds its scan, and a later scan runs.
    cancelled: AtomicU64,
    /// How often it was asked to stop: the scan at the end of another change only minds what comes while it runs.
    cancels: AtomicU64,
    /// Monotonic turn counter for the requests of the window.
    turn: AtomicU64,
    /// Monotonic snapshot generation (R-448).
    generation: AtomicU64,
    state: Mutex<Arc<State>>,
    /// The state the window was last told, to tell it only what is new after that.
    told: Mutex<Arc<State>>,
    /// What the last scan saw; None when a change after it could be missed.
    stamps: Mutex<Option<stamps::Stamps>>,
    work: Mutex<Work>,
    /// R-646: the files the window may ask for by id, by "rowId/id".
    served: Mutex<HashMap<String, served::Served>>,
}

type Event<'a> = &'a dyn Fn(Value);

/// Where an answer's snapshot goes. The dispatchers leave this; `with_snapshot` or `with_news` fills it.
pub const SNAPSHOT: Value = Value::Null;

/// One change of the collection.
struct Job<'a> {
    library: &'a Library,
    turn: u64,
    /// Asked for as a scan, not as a change that ends with one.
    only_scans: bool,
    work: MutexGuard<'a, Work>,
    event: Event<'a>,
}

impl std::ops::Deref for Job<'_> {
    type Target = Library;
    fn deref(&self) -> &Library {
        self.library
    }
}

fn token() -> String {
    uuid::Uuid::new_v4().to_string()
}

impl Library {
    pub fn user_data(&self) -> &Path {
        &self.user_data
    }

    pub fn next_generation(&self) -> u64 {
        self.generation.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }

    pub fn snapshot(&self) -> Value {
        let (state, generation) = {
            let state = locked(&self.state);
            (Arc::clone(&state), self.next_generation())
        };
        state.snapshot(generation)
    }

    /// An answer with the whole collection.
    pub fn with_snapshot(&self, mut answer: Value) -> Value {
        if let Some(place) = answer.get_mut("snapshot") {
            *place = self.snapshot();
        }
        answer
    }

    /// An answer with what is new after the version of the collection that the window holds (R-699); all of it when that
    /// is not the one it was last told. adapter.js puts the two together.
    pub fn with_news(&self, mut answer: Value, since: Option<u64>) -> Value {
        if let Some(place) = answer.get_mut("snapshot") {
            let mut told = locked(&self.told);
            let (state, generation) = {
                let state = locked(&self.state);
                (Arc::clone(&state), self.next_generation())
            };
            *place = state.after(Some(&**told).filter(|told| since == Some(told.version)));
            place["generation"] = json!(generation);
            *told = state;
        }
        answer
    }

    pub fn current_state(&self) -> Arc<State> {
        self.state()
    }

    pub fn project_ids(&self) -> Vec<String> {
        self.state().projects.iter().map(|linked| linked.id.clone()).collect()
    }

    pub fn project_roots(&self) -> Vec<String> {
        self.state().projects.iter().map(|linked| linked.root.to_string_lossy().into_owned()).collect()
    }

    pub fn cancel_scan(&self) {
        let turn = self.turn.load(std::sync::atomic::Ordering::SeqCst);
        self.cancelled.fetch_max(turn, Relaxed);
        self.cancels.fetch_add(1, Relaxed);
    }

    /// Reserves the next operation turn before work begins (e.g. so cancel_scan can cancel a startup scan
    /// even if clicked in the brief window right after backend_ready resolves, R-666).
    pub fn reserve_turn(&self) -> u64 {
        self.turn.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }

    pub fn run_op(&self, action: &str, args: &Value, event: Event) -> Result<Value, Failure> {
        let turn =
            if action == "cancel" { self.turn.load(std::sync::atomic::Ordering::SeqCst) } else { self.reserve_turn() };
        self.run_op_with_turn(action, turn, args, event)
    }

    pub fn run_op_with_turn(&self, action: &str, turn: u64, args: &Value, event: Event) -> Result<Value, Failure> {
        let mut payload = args.clone();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("do".into(), json!(action));
            obj.insert("turn".into(), json!(turn));
        } else {
            payload = json!({ "do": action, "turn": turn });
        }
        run(self, &payload, event)
    }

    fn registry(&self) -> PathBuf {
        self.user_data.join("poc-projects.json")
    }

    fn state(&self) -> Arc<State> {
        locked(&self.state).clone()
    }

    /// Replaces the state by a changed copy. Where nothing changed it keeps its version, so the window is told nothing
    /// new and the search index is not made again.
    fn change(&self, change: impl FnOnce(&mut State)) {
        let mut state = locked(&self.state);
        let mut next = State::clone(&state);
        change(&mut next);
        if next.is_still(&state) {
            return;
        }
        next.version += 1;
        *state = Arc::new(next);
    }

    /// A linked project whose definition could be read.
    fn linked(&self, id: &str) -> Result<Arc<Linked>, Failure> {
        let state = self.state();
        let linked = state.projects.iter().find(|linked| linked.id == id);
        linked
            .filter(|linked| linked.project.is_some() && linked.error.is_none())
            .cloned()
            .ok_or_else(|| "專案不可用，請重新連結或重新掃描".into())
    }
}

impl Job<'_> {
    fn save_refs(&self) -> Result<(), Failure> {
        let refs: Vec<&Value> = self.work.refs.iter().map(|item| &item.value).collect();
        files::save(&self.registry(), &json!(refs), None)
    }

    /// Reads the list of linked projects and puts back interrupted batch changes without scanning subfolders (R-666).
    fn prepare(&mut self) -> Result<Value, Failure> {
        std::fs::create_dir_all(crate::folder::exact(&self.user_data))?;
        let told = maintenance::recover(&self.user_data);
        match self.read_refs() {
            Ok(refs) => self.work.refs = refs,
            Err(failure) => {
                let all = told.into_iter().chain([failure.message]).collect::<Vec<_>>().join("\n");
                return Err(Failure { message: all, ..failure });
            }
        }
        let mut problems = Vec::new();
        let projects = self.read_projects(&mut problems);
        let has_projects = projects.iter().any(|linked| linked.error.is_none());
        self.change(|state| {
            state.projects = projects.into_iter().map(Arc::new).collect();
            state.structure = Vec::new();
            state.problems = Arc::new(problems);
            state.progress = state::Progress { active: has_projects, ..state::Progress::default() };
        });
        Ok(json!({ "recovered": told, "needsScan": has_projects }))
    }

    /// Reads the list of linked projects, puts back what a change that was cut off left half done, and scans.
    fn start(&mut self) -> Result<Value, Failure> {
        std::fs::create_dir_all(crate::folder::exact(&self.user_data))?;
        let told = maintenance::recover(&self.user_data);
        match self.read_refs() {
            Ok(refs) => self.work.refs = refs,
            Err(failure) => {
                let all = told.into_iter().chain([failure.message]).collect::<Vec<_>>().join("\n");
                return Err(Failure { message: all, ..failure });
            }
        }
        self.scan();
        Ok(json!(told))
    }

    fn read_refs(&self) -> Result<Vec<Ref>, Failure> {
        if !record_files::exists(&self.registry())? {
            return Ok(Vec::new());
        }
        let value = record_files::read(&self.registry())?;
        let refs = value.as_array().and_then(|refs| refs.iter().map(Ref::read).collect());
        refs.ok_or_else(|| "本機專案清單損壞；原檔保留，可從專案根重新連結".into())
    }
}

const ENDED: u64 = u64::MAX;

const TOO_MANY: &str = "檔案太多，判斷不完；請確認主資料夾";

/// Whether a folder is a game: its detection. `sources`: source code counts as a sign.
fn detect(dir: &Path, sources: bool) -> Result<Option<Value>, Failure> {
    match game::detect(&mut Probe::new(dir), sources) {
        Ok(found) => Ok(found.map(|found| found.json())),
        Err(Stop::Limit) => Err(TOO_MANY.into()),
        Err(Stop::Failed(failure)) => Err(failure),
    }
}

fn in_app_bundle(dir: &Path) -> bool {
    dir.to_string_lossy().split(['\\', '/']).any(|part| ends(part, &[".app"]))
}

/// What a folder's record says it is: {"state": "root" | "candidate" | "not-game", …}.
fn boundary(record: &Value) -> Option<&Value> {
    Some(&record["details"]["boundary"]).filter(|boundary| !boundary.is_null())
}

/// The game or app a folder is inside of, if any: nothing in there is written.
fn protector(dir: &Path) -> Result<Option<PathBuf>, Failure> {
    if in_app_bundle(dir) {
        return Ok(Some(dir.into()));
    }
    for parent in dir.ancestors().skip(1).filter(|parent| parent.parent().is_some()) {
        check(parent, parent)?;
        // What a record says always applies, also that of another project; a game that nobody confirmed counts as well.
        let record = record_files::known_folder(parent)?;
        let saved = record.as_ref().and_then(boundary);
        if saved.is_some_and(|saved| saved["state"] == "not-game") {
            continue;
        }
        if saved.is_some() || detect(parent, false)?.is_some() {
            return Ok(Some(parent.into()));
        }
    }
    Ok(None)
}

fn is_protected(dir: &Path) -> Result<bool, Failure> {
    Ok(protector(dir)?.is_some())
}

// Held by each single step of the backend (`record_file`) while it is done.
static STEPS: RwLock<()> = RwLock::new(());

// The program is about to end: nothing that writes begins any more.
static ENDING: AtomicBool = AtomicBool::new(false);

fn not_ending() -> Result<(), Failure> {
    if ENDING.load(Relaxed) {
        return Err("視窗已關閉".into());
    }
    Ok(())
}

/// Guards a non-dialog disk write so `finish()` waits for it on shutdown and refuses new writes once exiting.
pub fn write_step() -> Result<std::sync::RwLockReadGuard<'static, ()>, Failure> {
    let guard = STEPS.read().unwrap_or_else(|e| e.into_inner());
    not_ending()?;
    Ok(guard)
}

/// Before the program ends: stops the scans, waits for the changes under way and lets no other one begin. After `limit`
/// it gives up; what is cut off then is put back at the next start, as after a power cut.
pub fn finish(limit: Duration) {
    ENDING.store(true, Relaxed);
    let until = Instant::now() + limit;
    let libraries: Vec<Arc<Library>> = locked(&OPEN).values().cloned().collect();
    libraries.iter().for_each(|library| library.cancelled.store(ENDED, Relaxed));
    let busy = || {
        libraries.iter().any(|library| matches!(library.work.try_lock(), Err(TryLockError::WouldBlock)))
            || matches!(STEPS.try_write(), Err(TryLockError::WouldBlock))
    };
    while busy() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(20));
    }
}

// The collections that are open, by the name `open` gave them.
static OPEN: LazyLock<Mutex<HashMap<String, Arc<Library>>>> = LazyLock::new(Mutex::default);

pub fn get(store: &str) -> Result<Arc<Library>, Failure> {
    locked(&OPEN).get(store).cloned().ok_or_else(|| "the collection is not open".into())
}

fn opened(args: &Value) -> Result<Arc<Library>, Failure> {
    get(args["store"].as_str().unwrap_or(""))
}

/// The request "libraryOpen": a collection with nothing in it until it is asked to "start".
pub fn open(user_data: &Path, args: &Value) -> Value {
    let library = Library {
        user_data: user_data.into(),
        hide: args["hide"] == true,
        cancelled: AtomicU64::new(0),
        cancels: AtomicU64::new(0),
        turn: AtomicU64::new(0),
        generation: AtomicU64::new(0),
        state: Mutex::default(),
        told: Mutex::default(),
        stamps: Mutex::default(),
        work: Mutex::default(),
        served: Mutex::default(),
    };
    let store = token();
    locked(&OPEN).insert(store.clone(), Arc::new(library));
    json!(store)
}

/// The request "library": {store, do, since, …}. Its answer is {value} or {failed}, and {state} when that is another than
/// the one of `since`: a change may have failed half way, so a failure can come with a new state.
pub fn request(args: &Value, event: Event) -> Result<Value, Failure> {
    let library = opened(args)?;
    if let Some(turn) = args["turn"].as_u64() {
        library.turn.fetch_max(turn, std::sync::atomic::Ordering::SeqCst);
    }
    let done = run(&library, args, event);
    let mut answer = match done {
        Ok(value) => json!({ "value": value }),
        Err(failure) => {
            json!({ "failed": { "error": failure.message, "system": failure.system, "gone": failure.gone } })
        }
    };
    let state = library.state();
    let since = args["since"].as_u64();
    if since != Some(state.version) {
        let told = std::mem::replace(&mut *locked(&library.told), state.clone());
        answer["state"] = state.after(Some(&*told).filter(|told| since == Some(told.version)));
    }
    answer["generation"] = json!(library.next_generation());
    Ok(answer)
}

fn text<'a>(args: &'a Value, key: &str) -> &'a str {
    args[key].as_str().unwrap_or("")
}

// JSON that came as text: what a record holds could spoil the request itself.
fn value(args: &Value, key: &str) -> Result<Value, Failure> {
    json::parse(text(args, key)).map_err(|error| error.to_string().into())
}

fn run(library: &Library, args: &Value, event: Event) -> Result<Value, Failure> {
    let text = |key: &str| text(args, key);
    let turn = args["turn"].as_u64().unwrap_or(1);
    // What does not wait for the change that is being made.
    match text("do") {
        "state" => return Ok(Value::Null),
        "cancel" => {
            library.cancelled.fetch_max(turn, Relaxed);
            library.cancels.fetch_add(1, Relaxed);
            return Ok(Value::Null);
        }
        // The window is gone: no scan starts any more.
        "end" => {
            library.cancelled.store(ENDED, Relaxed);
            return Ok(Value::Null);
        }
        "checkRow" => return library.checked_row(text("rowId"), args["writable"] == true).map(|_| Value::Null),
        "readableRow" => return library.readable_row(text("rowId")).map(|_| Value::Null),
        "asset" => return library.asset(text("rowId"), text("assetId")),
        "refresh" => return library.refresh(text("rowId")).map(|()| Value::Null),
        // R-646: what game buttons open or start, and the game page's own buttons; nothing is written.
        "launch" => return library.launch(text("rowId"), text("templateId"), args),
        "extra" => {
            return library.extra(text("rowId"), text("extra"), args["steamReady"] == true, &path_arg(args, "home")?)
        }
        "extras" => return library.extras(text("rowId"), args, &path_arg(args, "home")?),
        "availability" => {
            return Ok(library.availability(
                &value(args, "rowIds")?,
                args["steamReady"] == true,
                &path_arg(args, "home")?,
            ))
        }
        "shortcuts" => return library.shortcuts(text("rowId")),
        _ => {}
    }
    let only_scans = matches!(text("do"), "scan" | "start" | "prepare");
    let mut job = Job { library, turn, only_scans, work: locked(&library.work), event };
    not_ending()?;
    let revision = || args["revision"].as_f64().unwrap_or(-1.0);
    let done = match text("do") {
        "prepare" => return job.prepare(),
        "start" => return job.start(),
        "scan" => {
            if args["onlyChanged"] != true || !job.unchanged() {
                job.scan();
            }
            Ok(())
        }
        "visit" => job.visit(text("rowId")),
        "create" => job.create(&path_arg(args, "root")?, value(args, "input")?),
        "projectsAt" => return Ok(job.projects_at(&path_arg(args, "root")?).unwrap_or_default().into()),
        "link" => job.link(&path_arg(args, "root")?),
        "unlink" => job.unlink(text("projectId")),
        "saveProject" => job.save_project(value(args, "project")?),
        "saveValues" => job.save_values(text("rowId"), revision(), &value(args, "values")?),
        "edit" => job.edit(text("rowId"), revision(), &value(args, "request")?, text("file")),
        "editNow" => job.edit_now(text("rowId"), &value(args, "request")?, text("file")),
        "editMany" => return job.edit_many(&value(args, "request")?),
        "pick" => return job.pick(text("rowId"), revision(), &value(args, "request")?, &value(args, "chosen")?),
        // R-646: what a record gets from outside, and a picture taken away.
        "importSource" => job.import_source(text("rowId"), revision(), &value(args, "request")?),
        "importPicture" => job.import_picture(text("rowId"), revision(), &value(args, "request")?),
        "deleteImage" => job.delete_image(text("rowId"), revision(), &value(args, "assetId")?),
        "importSubtitle" => return job.import_subtitle(text("rowId"), &path_arg(args, "file")?, text("checked")),
        "addSuggestion" => job.add_suggestion(text("rowId"), revision(), &value(args, "name")?),
        "addImage" => job.add_image(text("rowId"), revision(), &path_arg(args, "source")?, args["cellId"].as_str()),
        "resume" => job.resume(text("rowId")),
        "copyIdentity" => job.copy_identity(text("rowId")),
        "restore" => job.restore(text("rowId")),
        "restoreProject" => job.restore_project(text("projectId")),
        "cleanupPreview" => return job.preview_cleanup(args["rowId"].as_str(), text("scope")),
        "cleanup" => return job.cleanup(text("token"), args["restart"] == true),
        "removalPreview" => return job.preview_removal(text("projectId")),
        "removal" => return job.remove_project(text("token")),
        "fullRemovalPreview" => return job.preview_full_removal(text("projectId")),
        "fullRemoval" => return job.remove_fully(text("token")),
        "fieldRemovalPreview" => return job.preview_field_removal(text("projectId"), text("attributeId")),
        "fieldRemoval" => return job.remove_field(text("token")),
        "fieldDatesPreview" => return job.preview_field_dates(text("projectId"), text("attributeId")),
        "fieldDates" => return job.make_field_dates(text("token")),
        "export" => return job.export(text("projectId"), &real(&path_arg(args, "to")?)?, text("appVersion")),
        "importPreview" => {
            return job.preview_import(&real(&path_arg(args, "from")?)?, &real(&path_arg(args, "root")?)?)
        }
        "import" => return job.import(text("token"), args["overwrite"] == true),
        _ => Err("unknown request".into()),
    };
    done.map(|()| Value::Null)
}

/// The open collection, for what only looks at its folders (R-646: the folder listing and the overview).
pub struct Reader(Arc<Library>);

impl Reader {
    pub fn open(args: &Value) -> Result<Self, Failure> {
        opened(args).map(Reader)
    }

    /// A folder whose files may be listed and opened.
    pub fn readable_row(&self, id: &str) -> Result<Arc<Row>, Failure> {
        self.0.readable_row(id)
    }

    /// Every folder that was looked at.
    pub fn structure(&self) -> Vec<Arc<Row>> {
        self.0.state().structure.clone()
    }
}

pub use imports::{hold_picture, hold_preview};
pub use row::Readable;
pub use served::{serve_file, served_file};
pub use targets::program;

/// Where a folder keeps its own files: .morph, or the old one where that is all there is.
pub fn used_dir(dir: &Path) -> Result<PathBuf, Failure> {
    record_files::used_dir(dir)
}

pub fn project_file(root: &Path, id: &str) -> Result<PathBuf, Failure> {
    record_files::project_file(root, id)
}

pub fn file_exists(file: &Path) -> Result<bool, Failure> {
    record_files::exists(file)
}

/// The request "recordFile", for what the backend still does with a folder's record itself (R-646): read, save, migrate
/// and, for the tests, ensure.
pub fn record_file(dir: &Path, args: &Value) -> Result<Value, Failure> {
    let hide = args["hide"] == true;
    let _step = STEPS.read();
    not_ending()?;
    match text(args, "do") {
        "read" => record_files::read_folder(dir),
        "save" => {
            let revision = args["revision"].as_f64().unwrap_or(-1.0);
            record_files::save_folder(dir, value(args, "record")?, revision, hide, args["migrate"] != false)?;
            Ok(Value::Null)
        }
        "migrate" => record_files::migrate(dir, hide).map(|data| json!(data)),
        "ensure" => {
            let (record, created) = record_files::ensure_folder(dir, hide)?;
            Ok(json!({ "record": record, "created": created }))
        }
        _ => Err("unknown request".into()),
    }
}
