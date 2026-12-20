// R-660: dispatches `library:request` directly in Rust (replaces src/backend/library-dispatch.ts and the
// library:request branch of src/backend/backend.ts).
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::backup;
use crate::folder::exact;
use crate::host::Failure;
use crate::ipc_shape::is_library_request;
use crate::library::{self, Row};
use crate::native_text::{completion_notice, fmt, text as native_text};
use crate::search::locked;
use crate::settings;

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "ico"];
const CHOICE_TTL: Duration = Duration::from_secs(3600);

/// What only the window host (or a test harness) provides to library dispatch.
pub trait LibraryHost {
    fn version(&self) -> String;
    fn locale(&self) -> String;
    fn choose_folder(&self, title: Option<&str>, create: bool) -> Result<Option<String>, Failure>;
    fn choose_file(&self, filter_name: &str, extensions: &[&str]) -> Result<Option<String>, Failure>;
    fn write_clipboard(&self, text: &str) -> Result<(), Failure>;
    fn open_path(&self, path: &str) -> Result<String, Failure>;
}

struct RootChoice {
    token: String,
    path: String,
    expires: Instant,
}

#[derive(Default)]
struct Activity {
    pending_requests: usize,
    pending_scans: usize,
    close_when_idle: bool,
}

/// Shared busy/scan counter for `window:close` across both LibraryDispatcher and ExplorerDispatcher (R-618).
#[derive(Default)]
pub struct ActivityTracker {
    state: Mutex<Activity>,
}

pub struct ActivityGuard<'a> {
    tracker: &'a ActivityTracker,
    is_scan: bool,
    on_idle: &'a dyn Fn(),
}

impl Drop for ActivityGuard<'_> {
    fn drop(&mut self) {
        let notify = {
            let mut activity = locked(&self.tracker.state);
            if self.is_scan {
                activity.pending_scans = activity.pending_scans.saturating_sub(1);
            }
            activity.pending_requests = activity.pending_requests.saturating_sub(1);
            activity.pending_requests == 0 && activity.close_when_idle
        };
        if notify {
            (self.on_idle)();
        }
    }
}

impl ActivityTracker {
    pub fn enter<'a>(&'a self, is_scan: bool, on_idle: &'a dyn Fn()) -> Option<ActivityGuard<'a>> {
        let mut activity = locked(&self.state);
        if is_scan && activity.close_when_idle {
            return None;
        }
        activity.pending_requests += 1;
        if is_scan {
            activity.pending_scans += 1;
        }
        Some(ActivityGuard { tracker: self, is_scan, on_idle })
    }

    pub fn is_closing(&self) -> bool {
        locked(&self.state).close_when_idle
    }

    pub fn close_request(&self, library_store: &str) -> &'static str {
        let mut activity = locked(&self.state);
        if activity.pending_requests == 0 {
            activity.close_when_idle = false;
            return "close";
        }
        if activity.close_when_idle {
            return "wait";
        }
        if activity.pending_scans > 0 {
            activity.close_when_idle = true;
            drop(activity);
            if let Ok(lib) = library::get(library_store) {
                lib.cancel_scan();
            }
            return "wait";
        }
        "busy"
    }
}

pub struct LibraryDispatcher {
    library_store: String,
    settings_store: String,
    startup_error: Mutex<Option<String>>,
    recovered: Mutex<Vec<String>>,
    root_choices: Mutex<VecDeque<RootChoice>>,
    // Serializes library requests (except cancelScan and startup/recovered snapshot fast-paths), matching library.run().
    queue: Mutex<()>,
    activity: Arc<ActivityTracker>,
}

fn str_arg<'a>(request: &'a Value, key: &str) -> &'a str {
    request[key].as_str().unwrap_or("")
}

fn opt_str<'a>(request: &'a Value, key: &str) -> Option<&'a str> {
    request.get(key).and_then(Value::as_str)
}

/// Mirrors src/shared/modelCells.ts `fieldValue`.
fn field_value<'a>(row: &'a Row, attribute_id: &str) -> Option<&'a Value> {
    let record = row.record.as_deref()?;
    let override_val = record["projectOverrides"][&row.project]
        .as_array()
        .and_then(|list| list.iter().find(|a| a["attributeId"].as_str() == Some(attribute_id)))
        .and_then(|a| a.get("value"));
    if override_val.is_some() {
        return override_val;
    }
    record["attributes"]
        .as_array()
        .and_then(|list| list.iter().find(|a| a["attributeId"].as_str() == Some(attribute_id)))
        .and_then(|a| a.get("value"))
}

/// Mirrors src/shared/cells.ts `copyableValue`.
pub fn copyable_value(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Some(u.to_string())
            } else if let Some(f) = n.as_f64().filter(|f| f.is_finite()) {
                if f == 0.0 {
                    Some("0".into())
                } else if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
                    Some(format!("{}", f as i64))
                } else {
                    Some(n.to_string())
                }
            } else {
                None
            }
        }
        Value::Array(items) if !items.is_empty() && items.iter().all(Value::is_string) => {
            let parts: Vec<&str> = items.iter().filter_map(Value::as_str).collect();
            Some(parts.join(", "))
        }
        _ => None,
    }
}

impl LibraryDispatcher {
    pub fn new(library_store: String, settings_store: String) -> Self {
        Self::with_activity(library_store, settings_store, Arc::new(ActivityTracker::default()))
    }

    pub fn with_activity(
        library_store: String,
        settings_store: String,
        activity: Arc<ActivityTracker>,
    ) -> Self {
        Self {
            library_store,
            settings_store,
            startup_error: Mutex::new(None),
            recovered: Mutex::new(Vec::new()),
            root_choices: Mutex::new(VecDeque::new()),
            queue: Mutex::new(()),
            activity,
        }
    }

    pub fn activity(&self) -> Arc<ActivityTracker> {
        self.activity.clone()
    }

    pub fn library_store(&self) -> &str {
        &self.library_store
    }

    pub fn settings_store(&self) -> &str {
        &self.settings_store
    }

    pub fn set_startup_error(&self, error: String) {
        *locked(&self.startup_error) = if error.is_empty() { None } else { Some(error) };
    }

    pub fn set_recovered(&self, messages: Vec<String>) {
        *locked(&self.recovered) = messages;
    }

    /// R-618: mirrors Backend::closeRequest() for requests running directly in Rust.
    pub fn close_request(&self) -> &'static str {
        self.activity.close_request(&self.library_store)
    }

    fn remember_choice(&self, path: String) -> (String, String) {
        let now = Instant::now();
        let mut choices = locked(&self.root_choices);
        choices.retain(|item| item.expires >= now);
        while choices.len() >= 10 {
            choices.pop_front();
        }
        let token = uuid::Uuid::new_v4().to_string();
        choices.push_back(RootChoice {
            token: token.clone(),
            path: path.clone(),
            expires: now + CHOICE_TTL,
        });
        (token, path)
    }

    fn take_or_choose_root(
        &self,
        root_token: Option<&str>,
        host: &dyn LibraryHost,
    ) -> Result<Option<String>, Failure> {
        if let Some(token) = root_token {
            let now = Instant::now();
            let choices = locked(&self.root_choices);
            let found = choices.iter().find(|item| item.token == token && item.expires >= now);
            let Some(choice) = found else {
                return Err("資料夾選擇已過期，請重新選擇".into());
            };
            return Ok(Some(choice.path.clone()));
        }
        host.choose_folder(None, false)
    }

    fn forget_choice(&self, root_token: Option<&str>) {
        if let Some(token) = root_token {
            locked(&self.root_choices).retain(|item| item.token != token);
        }
    }

    /// R-666: runs the initial background scan after startup has opened the home screen,
    /// holding the same ActivityTracker (is_scan = true) and write-serialization queue as a user scan.
    pub fn run_startup_scan(&self, turn: u64, on_progress: &dyn Fn(Value), on_idle: &dyn Fn()) {
        let Ok(lib) = library::get(&self.library_store) else {
            return;
        };
        let Some(_guard) = self.activity.enter(true, on_idle) else {
            return;
        };
        let _lock = locked(&self.queue);
        if self.activity.is_closing() {
            return;
        }
        let _ = lib.run_op_with_turn("scan", turn, &json!({}), on_progress);
    }

    /// Runs one `library:request` from the window (or test harness).
    pub fn dispatch(
        &self,
        request: &Value,
        host: &dyn LibraryHost,
        on_progress: &dyn Fn(Value),
        on_idle: &dyn Fn(),
    ) -> Result<Value, Failure> {
        if !is_library_request(request) {
            return Err("無效的操作".into());
        }
        let lib = library::get(&self.library_store)?;
        let action = str_arg(request, "action");

        if action == "cancelScan" {
            lib.cancel_scan();
            return Ok(json!({ "snapshot": lib.snapshot() }));
        }
        if action == "snapshot" {
            if let Some(error) = locked(&self.startup_error).clone() {
                return Ok(json!({
                    "snapshot": lib.snapshot(),
                    "notice": { "level": "error", "message": error },
                }));
            }
            let recovered = std::mem::take(&mut *locked(&self.recovered));
            if !recovered.is_empty() {
                return Ok(json!({
                    "snapshot": lib.snapshot(),
                    "notice": { "level": "warning", "message": recovered.join("\n") },
                }));
            }
            // R-666: snapshot reads the immutable Arc<State> without waiting on self.queue so the home screen
            // renders immediately while a background startup or refresh scan is running.
            return Ok(json!({ "snapshot": lib.snapshot() }));
        }
        let is_scan = action == "scan";
        let Some(_guard) = self.activity.enter(is_scan, on_idle) else {
            return Ok(json!({ "snapshot": lib.snapshot() }));
        };

        let _lock = locked(&self.queue);
        if is_scan && self.activity.is_closing() {
            return Ok(json!({ "snapshot": lib.snapshot() }));
        }

        let locale = host.locale();
        let nt = |source: &'static str| native_text(source, &locale);
        let mut extra = Map::new();

        match action {
            "copyPath" => {
                let row = lib.readable_row(str_arg(request, "rowId"))?;
                let _ = host.write_clipboard(&row.path.to_string_lossy());
            }
            "copyFieldValue" => {
                let row = lib.readable_row(str_arg(request, "rowId"))?;
                let attr_id = str_arg(request, "attributeId");
                let state = lib.current_state();
                let has_field = state
                    .projects
                    .iter()
                    .find(|linked| linked.id == row.project)
                    .and_then(|linked| linked.project.as_ref())
                    .and_then(|proj| proj["fieldBindings"].as_array())
                    .is_some_and(|bindings| {
                        bindings.iter().any(|field| field["attributeId"].as_str() == Some(attr_id))
                    });
                if !has_field {
                    return Err("欄位不存在，無法複製".into());
                }
                let Some(value) = copyable_value(field_value(&row, attr_id)) else {
                    return Err("此欄位沒有可複製的值".into());
                };
                let _ = host.write_clipboard(&value);
            }
            "scan" => {
                lib.run_op("scan", &json!({}), on_progress)?;
            }
            "chooseRoot" => {
                if let Some(root) = host.choose_folder(None, false)? {
                    let (token, path) = self.remember_choice(root.clone());
                    let existing = lib.run_op("projectsAt", &json!({ "root": PathBuf::from(&root) }), on_progress)?;
                    extra.insert(
                        "rootSelection".into(),
                        json!({ "token": token, "path": path, "existing": existing }),
                    );
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "create" => {
                let root_token = opt_str(request, "rootToken");
                if let Some(root) = self.take_or_choose_root(root_token, host)? {
                    let input_str = serde_json::to_string(&request["input"]).unwrap_or_default();
                    lib.run_op("create", &json!({ "root": PathBuf::from(&root), "input": input_str }), on_progress)?;
                    self.forget_choice(root_token);
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "link" => {
                let root_token = opt_str(request, "rootToken");
                if let Some(root) = self.take_or_choose_root(root_token, host)? {
                    lib.run_op("link", &json!({ "root": PathBuf::from(&root) }), on_progress)?;
                    self.forget_choice(root_token);
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "unlink" => {
                lib.run_op("unlink", &json!({ "projectId": str_arg(request, "projectId") }), on_progress)?;
            }
            "removeProjectPreview" => {
                let val = lib.run_op(
                    "removalPreview",
                    &json!({ "projectId": str_arg(request, "projectId") }),
                    on_progress,
                )?;
                extra.insert("removalPreview".into(), val);
            }
            "removeProject" => {
                let val = lib.run_op("removal", &json!({ "token": str_arg(request, "token") }), on_progress)?;
                extra.insert("removal".into(), val);
            }
            "fullRemovalPreview" => {
                let val = lib.run_op(
                    "fullRemovalPreview",
                    &json!({ "projectId": str_arg(request, "projectId") }),
                    on_progress,
                )?;
                extra.insert("fullRemovalPreview".into(), val);
            }
            "fullRemoval" => {
                let val = lib.run_op("fullRemoval", &json!({ "token": str_arg(request, "token") }), on_progress)?;
                extra.insert("removal".into(), val);
            }
            "deleteFieldPreview" => {
                let val = lib.run_op(
                    "fieldRemovalPreview",
                    &json!({
                        "projectId": str_arg(request, "projectId"),
                        "attributeId": str_arg(request, "attributeId"),
                    }),
                    on_progress,
                )?;
                extra.insert("fieldDeletionPreview".into(), val);
            }
            "deleteField" => {
                let val = lib.run_op("fieldRemoval", &json!({ "token": str_arg(request, "token") }), on_progress)?;
                extra.insert("recoveryPath".into(), val);
            }
            "unifyFieldPreview" => {
                let val = lib.run_op(
                    "fieldDatesPreview",
                    &json!({
                        "projectId": str_arg(request, "projectId"),
                        "attributeId": str_arg(request, "attributeId"),
                    }),
                    on_progress,
                )?;
                extra.insert("fieldUnifyPreview".into(), val);
            }
            "unifyField" => {
                let val = lib.run_op("fieldDates", &json!({ "token": str_arg(request, "token") }), on_progress)?;
                extra.insert("recoveryPath".into(), val);
            }
            "saveProject" => {
                let project_str = serde_json::to_string(&request["project"]).unwrap_or_default();
                lib.run_op("saveProject", &json!({ "project": project_str }), on_progress)?;
            }
            "saveFolder" => {
                let values_str = serde_json::to_string(&request["values"]).unwrap_or_default();
                lib.run_op(
                    "saveValues",
                    &json!({
                        "rowId": str_arg(request, "rowId"),
                        "revision": request["revision"],
                        "values": values_str,
                    }),
                    on_progress,
                )?;
            }
            "image" => {
                if let Some(selected) = host.choose_file(nt("圖片"), IMAGE_EXTENSIONS)? {
                    let mut args = json!({
                        "rowId": str_arg(request, "rowId"),
                        "revision": request["revision"],
                        "source": PathBuf::from(selected),
                    });
                    if let Some(cell_id) = opt_str(request, "cellId") {
                        args["cellId"] = json!(cell_id);
                    }
                    lib.run_op("addImage", &args, on_progress)?;
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "open" => {
                let row = lib.checked_row(str_arg(request, "rowId"), false)?;
                if !std::fs::symlink_metadata(exact(&row.path)).is_ok_and(|meta| meta.is_dir()) {
                    return Err("目前位置已是另一資料夾，請重新掃描".into());
                }
                let error = host.open_path(&row.path.to_string_lossy())?;
                if !error.is_empty() {
                    return Err(error.into());
                }
            }
            "restore" => {
                lib.run_op("restore", &json!({ "rowId": str_arg(request, "rowId") }), on_progress)?;
            }
            "restoreProject" => {
                lib.run_op("restoreProject", &json!({ "projectId": str_arg(request, "projectId") }), on_progress)?;
            }
            "copyIdentity" => {
                lib.run_op("copyIdentity", &json!({ "rowId": str_arg(request, "rowId") }), on_progress)?;
            }
            "resume" => {
                lib.run_op("resume", &json!({ "rowId": str_arg(request, "rowId") }), on_progress)?;
            }
            "cleanupPreview" => {
                let val = lib.run_op(
                    "cleanupPreview",
                    &json!({ "rowId": str_arg(request, "rowId"), "scope": str_arg(request, "scope") }),
                    on_progress,
                )?;
                extra.insert("preview".into(), val);
            }
            "cleanup" => {
                let val = lib.run_op(
                    "cleanup",
                    &json!({ "token": str_arg(request, "token"), "restart": request["restart"] == true }),
                    on_progress,
                )?;
                extra.insert("cleanup".into(), val);
            }
            "createBackup" => {
                let result = backup::create_kept_backup(&self.library_store, &self.settings_store, &host.version())?;
                let projects_count = result["projects"].as_u64().unwrap_or(0) as usize;
                let skipped: Vec<&str> = result["skipped"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                let mut msg = String::from("已建立備份");
                if !skipped.is_empty() {
                    let joined = skipped.join("、");
                    msg.push('\n');
                    msg.push_str(&fmt("未備份：{0}", &[&joined]));
                }
                extra.insert("notice".into(), completion_notice(projects_count, skipped.len(), msg));
                extra.insert("backups".into(), json!(backup::list(lib.user_data())));
            }
            "listBackups" => {
                extra.insert("backups".into(), json!(backup::list(lib.user_data())));
            }
            "deleteBackup" => {
                backup::delete(lib.user_data(), &json!({ "id": str_arg(request, "id") }))?;
                extra.insert("backups".into(), json!(backup::list(lib.user_data())));
            }
            "exportBackup" => {
                if let Some(chosen) = host.choose_folder(Some(nt("選擇備份位置")), true)? {
                    let roots = lib.project_roots();
                    let target = backup::export(
                        lib.user_data(),
                        &json!({ "id": str_arg(request, "id"), "to": PathBuf::from(chosen), "roots": roots }),
                    )?;
                    let target_str = target.to_string_lossy();
                    extra.insert(
                        "notice".into(),
                        completion_notice(1, 0, fmt("已匯出備份：{0}", &[&target_str])),
                    );
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "previewBackup" => {
                let dir = if let Some(id) = opt_str(request, "id") {
                    Some(backup::find(lib.user_data(), &json!({ "id": id }))?)
                } else {
                    host.choose_folder(Some(nt("選擇備份資料夾")), false)?.map(PathBuf::from)
                };
                if let Some(dir) = dir {
                    let preview = backup::preview_backup(&self.library_store, &self.settings_store, &dir)?;
                    extra.insert("backup".into(), preview);
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "locateBackup" => {
                if let Some(root) = host.choose_folder(None, false)? {
                    let preview = backup::locate_backup_project(
                        &self.library_store,
                        str_arg(request, "token"),
                        str_arg(request, "projectId"),
                        &PathBuf::from(root),
                    )?;
                    extra.insert("backup".into(), preview);
                } else {
                    extra.insert("cancelled".into(), json!(true));
                }
            }
            "restoreBackup" => {
                let projects: Vec<String> = request["projects"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect();
                let result = backup::apply_backup(
                    &self.library_store,
                    &self.settings_store,
                    str_arg(request, "token"),
                    request["settings"] == true,
                    &projects,
                )?;
                let restored_projects: Vec<&str> = result["projects"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                let failed: Vec<&str> = result["failed"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                let settings_done = result["settings"] == true;
                let done = restored_projects.len() + usize::from(settings_done);
                let mut parts: Vec<String> = Vec::new();
                if settings_done {
                    parts.push(fmt("設定", &[]));
                }
                parts.extend(restored_projects.iter().map(|s| s.to_string()));
                let summary = if parts.is_empty() { fmt("無", &[]) } else { parts.join("、") };
                let mut msg = fmt("已還原：{0}", &[&summary]);
                if !failed.is_empty() {
                    let joined = failed.join("\n");
                    msg.push('\n');
                    msg.push_str(&fmt("未還原：{0}", &[&joined]));
                }
                let failed_count = failed.len();
                let notice = completion_notice(done, failed_count, msg);
                extra.insert("restored".into(), result);
                extra.insert("backups".into(), json!(backup::list(lib.user_data())));
                extra.insert("notice".into(), notice);
            }
            _ => return Err("不支援的操作".into()),
        }

        if let Some(cleanup) = extra.get("cleanup").or_else(|| extra.get("removal")).cloned() {
            let failed: Vec<&str> = cleanup["failed"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            if !failed.is_empty() {
                let removed = cleanup["removed"].as_u64().unwrap_or(0) as usize;
                let msg = format!("{}{}", nt("部分資料清理失敗："), failed.join("\n"));
                extra.insert("notice".into(), completion_notice(removed, failed.len(), msg));
            }
        }

        let mut response = Map::new();
        response.insert("snapshot".into(), lib.snapshot());
        for (k, v) in extra {
            response.insert(k, v);
        }
        Ok(Value::Object(response))
    }
}

/// Host op `libraryDispatch` for unit tests and `compare:old`: runs one `library:request` against an open
/// library & settings store with mock host answers.
pub fn host_dispatch(args: &Value, event: &dyn Fn(Value)) -> Result<Value, Failure> {
    struct MockHost {
        version: String,
        locale: String,
        folder: Option<String>,
        file: Option<String>,
        open_error: String,
        clipboard: Mutex<Vec<String>>,
        opened: Mutex<Vec<String>>,
    }

    impl LibraryHost for MockHost {
        fn version(&self) -> String {
            self.version.clone()
        }
        fn locale(&self) -> String {
            self.locale.clone()
        }
        fn choose_folder(&self, _title: Option<&str>, _create: bool) -> Result<Option<String>, Failure> {
            Ok(self.folder.clone())
        }
        fn choose_file(&self, _filter_name: &str, _extensions: &[&str]) -> Result<Option<String>, Failure> {
            Ok(self.file.clone())
        }
        fn write_clipboard(&self, text: &str) -> Result<(), Failure> {
            locked(&self.clipboard).push(text.to_string());
            Ok(())
        }
        fn open_path(&self, path: &str) -> Result<String, Failure> {
            locked(&self.opened).push(path.to_string());
            Ok(self.open_error.clone())
        }
    }

    use std::collections::HashMap;
    use std::sync::LazyLock;
    static DISPATCHERS: LazyLock<Mutex<HashMap<String, Arc<LibraryDispatcher>>>> = LazyLock::new(Mutex::default);

    let lib_store = args["libraryStore"].as_str().unwrap_or("");
    let settings_store = args["settingsStore"].as_str().unwrap_or("");
    let key = format!("{lib_store}:{settings_store}");
    let dispatcher = {
        let mut map = locked(&DISPATCHERS);
        map.entry(key)
            .or_insert_with(|| Arc::new(LibraryDispatcher::new(lib_store.into(), settings_store.into())))
            .clone()
    };
    let host_args = &args["host"];
    let locale = host_args["locale"]
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| settings::locale(settings_store));
    let mock = MockHost {
        version: host_args["version"].as_str().unwrap_or("0.0.0").into(),
        locale,
        folder: host_args["chooseFolder"].as_str().map(String::from),
        file: host_args["chooseFile"].as_str().map(String::from),
        open_error: host_args["openError"].as_str().unwrap_or("").into(),
        clipboard: Mutex::new(Vec::new()),
        opened: Mutex::new(Vec::new()),
    };
    let noop = || {};
    let response = dispatcher.dispatch(&args["request"], &mock, event, &noop)?;
    let clipboard = locked(&mock.clipboard).clone();
    let opened = locked(&mock.opened).clone();
    Ok(json!({
        "response": response,
        "clipboard": clipboard,
        "opened": opened,
    }))
}
