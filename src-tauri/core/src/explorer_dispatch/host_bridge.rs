// Unit-test harness bridge (`explorerDispatch` host op) for ExplorerDispatcher (R-661 / R-667).
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{json, Value};

use crate::host::Failure;
use crate::library;
use crate::library_dispatch::ActivityTracker;
use crate::search::locked;

use super::{get_for_library, str_arg, ExplorerDispatcher, ExplorerHost, EXPLORERS};

static TEST_PROGRESS: LazyLock<Mutex<HashMap<String, Vec<Value>>>> = LazyLock::new(Mutex::default);

/// Host op `explorerDispatch` for unit tests.
pub fn host_dispatch(args: &Value, event: &dyn Fn(Value)) -> Result<Value, Failure> {
    struct MockHost {
        store: String,
        version: String,
        locale: String,
        media_base: String,
        home: PathBuf,
        choices: Mutex<VecDeque<Option<String>>>,
        open_error: String,
        steam_ready: bool,
        opened: Mutex<Vec<String>>,
        revealed: Mutex<Vec<String>>,
        externals: Mutex<Vec<String>>,
        launched: Mutex<Vec<Value>>,
    }

    impl ExplorerHost for MockHost {
        fn version(&self) -> String {
            self.version.clone()
        }
        fn locale(&self) -> String {
            self.locale.clone()
        }
        fn media_base(&self) -> String {
            self.media_base.clone()
        }
        fn home_dir(&self) -> PathBuf {
            self.home.clone()
        }
        fn choose(&self, _kind: &str, _initial_path: Option<&str>) -> Result<Option<String>, Failure> {
            Ok(locked(&self.choices).pop_front().flatten())
        }
        fn open_path(&self, file: &str) -> Result<String, Failure> {
            locked(&self.opened).push(file.to_string());
            Ok(self.open_error.clone())
        }
        fn reveal(&self, file: &str) -> Result<(), Failure> {
            locked(&self.revealed).push(file.to_string());
            Ok(())
        }
        fn open_external(&self, url: &str) -> Result<(), Failure> {
            locked(&self.externals).push(url.to_string());
            Ok(())
        }
        fn launch(
            &self,
            file: &str,
            args: &[String],
            played_folder: Option<String>,
            _settings_store: String,
        ) -> Result<(), Failure> {
            locked(&self.launched).push(json!({ "file": file, "args": args, "played": played_folder }));
            Ok(())
        }
        fn protocol_ready(&self, scheme: &str) -> bool {
            scheme == "steam" && self.steam_ready
        }
        fn on_subtitle_progress(&self, progress: Value) {
            locked(&TEST_PROGRESS).entry(self.store.clone()).or_default().push(progress);
        }
    }

    let _ = event;
    let lib_store = args["libraryStore"].as_str().unwrap_or("");
    if args["close"] == true {
        locked(&TEST_PROGRESS).remove(lib_store);
        // Take it out first: close() locks EXPLORERS again, and the guard of an `if let` lasts through its body.
        let removed = locked(&EXPLORERS).remove(lib_store);
        if let Some(ex) = removed {
            ex.close();
        }
        return Ok(Value::Null);
    }
    if args["clearEmbedded"] == true {
        if let Some(ex) = get_for_library(lib_store) {
            ex.clear_embedded();
        }
        return Ok(Value::Null);
    }
    let settings_store = args["settingsStore"].as_str().unwrap_or("");
    let lib = library::get(lib_store)?;
    let explorer = get_for_library(lib_store).unwrap_or_else(|| {
        ExplorerDispatcher::new(
            lib_store.to_string(),
            settings_store.to_string(),
            lib.user_data().to_path_buf(),
            Arc::new(ActivityTracker::default()),
        )
    });
    let h = &args["host"];
    let default_home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\test"));
    let home = h["home"].as_str().filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or(default_home);
    let choices: VecDeque<Option<String>> = if let Some(arr) = h["choices"].as_array() {
        arr.iter().map(|v| v.as_str().map(String::from)).collect()
    } else {
        VecDeque::from([h["choose"].as_str().map(String::from)])
    };
    let mock = Arc::new(MockHost {
        store: lib_store.to_string(),
        version: h["version"].as_str().unwrap_or("0.0.0").into(),
        locale: h["locale"].as_str().unwrap_or("zh-TW").into(),
        media_base: h["mediaBase"].as_str().unwrap_or("media://").into(),
        home,
        choices: Mutex::new(choices),
        open_error: h["openError"].as_str().unwrap_or("").into(),
        steam_ready: h["steamReady"] == true,
        opened: Mutex::new(Vec::new()),
        revealed: Mutex::new(Vec::new()),
        externals: Mutex::new(Vec::new()),
        launched: Mutex::new(Vec::new()),
    });
    let noop = || {};
    let response = if let Some(drop_file) = args["dropFile"].as_str() {
        explorer.dropped_subtitle(str_arg(args, "rowId"), drop_file, mock.as_ref(), &noop)?
    } else {
        explorer.dispatch(&args["request"], mock.clone(), &noop)?
    };
    let response = lib.with_snapshot(response);
    let progress = locked(&TEST_PROGRESS).remove(lib_store).unwrap_or_default();
    Ok(json!({
        "response": response,
        "opened": locked(&mock.opened).clone(),
        "revealed": locked(&mock.revealed).clone(),
        "externals": locked(&mock.externals).clone(),
        "launched": locked(&mock.launched).clone(),
        "progress": progress,
    }))
}
