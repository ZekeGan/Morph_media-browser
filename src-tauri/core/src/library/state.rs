// What the last scan found, and how the backend's copy of it is kept up to date: an answer names the parts of the last
// copy that stay and holds the others whole.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use super::maintenance::shown;
use crate::folder::key;
use crate::host::Failure;

/// A linked project: its definition, and what is wrong with it.
#[derive(Clone, PartialEq)]
pub struct Linked {
    pub id: String,
    pub root: PathBuf,
    pub project: Option<Value>,
    pub error: Option<String>,
}

impl Linked {
    pub fn json(&self) -> Value {
        let mut value = json!({ "projectId": self.id, "root": self.root });
        put(&mut value, "project", self.project.clone());
        put(&mut value, "error", self.error.clone());
        value
    }

    /// The definition; null when it could not be read.
    pub fn definition(&self) -> &Value {
        self.project.as_ref().unwrap_or(&Value::Null)
    }

    pub fn name(&self) -> &str {
        self.definition()["name"].as_str().unwrap_or(&self.id)
    }
}

/// A folder as one project has it.
#[derive(Clone, Default, PartialEq)]
pub struct Row {
    pub id: String,
    pub project: String,
    pub path: PathBuf,
    pub name: String,
    pub depth: u64,
    pub record: Option<Arc<Value>>,
    pub error: Option<String>,
    /// Its project stopped keeping a record here.
    pub stopped: bool,
    pub duplicate: bool,
    pub readonly: bool,
    /// The game or tool it is, or seems to be.
    pub boundary: Option<Value>,
    /// On the way to the folders the project shows, not one of them. Nothing for a folder that a visit found.
    pub structural: Option<bool>,
    /// How many files of which kind are directly inside (R-340), where the scan looked.
    pub contents: Option<Value>,
    /// One of the folders the project shows.
    pub listed: bool,
}

fn put(value: &mut Value, key: &str, more: Option<impl Into<Value>>) {
    if let Some(more) = more {
        value[key] = more.into();
    }
}

impl Row {
    /// Its id depends on the project and the place alone, so it is the same after every scan.
    pub fn id_of(project: &str, path: &Path) -> String {
        let mut place = key(path);
        // A drive's own folder keeps its backslash, as it had when the ids were first made.
        if path.parent().is_none() {
            place.push('\\');
        }
        super::record_files::digest(format!("{project}\0{place}").as_bytes())
    }

    /// The record; null when there is none.
    pub fn record(&self) -> &Value {
        self.record.as_deref().unwrap_or(&Value::Null)
    }

    /// Its record may be changed, as far as the scan could tell.
    pub fn usable(&self) -> bool {
        self.record.is_some() && !self.readonly && !self.stopped && self.error.is_none()
    }

    fn json(&self) -> Value {
        let mut value = json!({
            "rowId": self.id,
            "projectId": self.project,
            "path": self.path,
            "name": self.name,
            "depth": self.depth,
        });
        put(&mut value, "record", self.record.as_deref().cloned());
        put(&mut value, "error", self.error.clone());
        value["stopped"] = self.stopped.into();
        value["duplicate"] = self.duplicate.into();
        value["readonly"] = self.readonly.into();
        put(&mut value, "boundary", self.boundary.clone());
        put(&mut value, "structural", self.structural);
        put(&mut value, "contents", self.contents.clone());
        value
    }

    /// From a made-up collection (the tests of the search): only what a search reads.
    pub fn read(value: &Value) -> Self {
        let text = |key: &str| value[key].as_str().unwrap_or("").to_string();
        Row {
            id: text("rowId"),
            project: text("projectId"),
            path: text("path").into(),
            name: text("name"),
            record: value.get("record").cloned().map(Arc::new),
            listed: true,
            ..Row::default()
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
pub struct Progress {
    pub visited: u64,
    pub created: u64,
    pub errors: u64,
    pub active: bool,
    pub cancelled: bool,
}

impl Progress {
    pub fn json(self) -> Value {
        json!({
            "visited": self.visited,
            "created": self.created,
            "errors": self.errors,
            "active": self.active,
            "cancelled": self.cancelled,
        })
    }
}

#[derive(Clone, Default)]
pub struct State {
    /// Counts the changes.
    pub version: u64,
    pub projects: Vec<Arc<Linked>>,
    /// Every folder that was looked at, also those on the way to the shown ones.
    pub structure: Vec<Arc<Row>>,
    pub problems: Arc<Vec<String>>,
    pub progress: Progress,
}

impl State {
    pub fn row(&self, id: &str) -> Result<&Arc<Row>, Failure> {
        self.structure.iter().find(|row| row.id == id).ok_or_else(|| "資料已更新，請重新選取".into())
    }

    /// Whether nothing was changed in this copy of `old`: every part of it is still the same item.
    pub fn is_still(&self, old: &State) -> bool {
        fn same<T>(new: &[Arc<T>], old: &[Arc<T>]) -> bool {
            new.len() == old.len() && new.iter().zip(old).all(|(new, old)| Arc::ptr_eq(new, old))
        }
        same(&self.projects, &old.projects)
            && same(&self.structure, &old.structure)
            && Arc::ptr_eq(&self.problems, &old.problems)
            && self.progress == old.progress
    }

    /// Changes every row that `wanted` names.
    pub fn change_rows(&mut self, wanted: impl Fn(&Row) -> bool, change: impl Fn(&mut Row)) {
        for row in self.structure.iter_mut().filter(|row| wanted(row)) {
            let mut next = Row::clone(row);
            change(&mut next);
            if next != **row {
                *row = Arc::new(next);
            }
        }
    }

    /// Takes in what a scan found. What is as it was stays the same item, so the window is not told it again (R-699).
    pub fn take(&mut self, projects: Vec<Linked>, rows: Vec<Row>, problems: Vec<String>) {
        self.projects = kept(&self.projects, projects, |linked| linked.id.as_str());
        self.structure = kept(&self.structure, rows, |row| row.id.as_str());
        if *self.problems != problems {
            self.problems = Arc::new(problems);
        }
    }

    /// The folders whose records a change may reach, each once; of one that several projects have, the last one's row.
    pub fn usable(&self, wanted: impl Fn(&Row) -> bool) -> Vec<Arc<Row>> {
        let mut places: HashMap<String, usize> = HashMap::new();
        let mut rows: Vec<Arc<Row>> = Vec::new();
        for row in self.structure.iter().filter(|row| row.usable() && wanted(row)) {
            match places.get(&key(&row.path)) {
                Some(&at) => rows[at] = row.clone(),
                None => {
                    places.insert(key(&row.path), rows.len());
                    rows.push(row.clone());
                }
            }
        }
        rows
    }

    /// What turns a copy of `old` into this state; without `old`, all of it.
    pub fn after(&self, old: Option<&State>) -> Value {
        let none = State::default();
        let known = old.unwrap_or(&none);
        let row = |row: &Row| json!({ "row": row.json(), "listed": row.listed });
        let mut value = json!({
            "version": self.version,
            "from": old.map(|old| old.version),
            "projects": difference(&known.projects, &self.projects, |linked| json!({ "project": linked.json() })),
            "structure": difference(&known.structure, &self.structure, row),
            "progress": self.progress.json(),
        });
        if old.is_none_or(|old| !Arc::ptr_eq(&old.problems, &self.problems)) {
            value["problems"] = json!(*self.problems);
        }
        value
    }

    pub fn shown_rows(&self) -> impl Iterator<Item = &Arc<Row>> + Clone {
        self.structure.iter().filter(|row| row.listed)
    }

    /// Full Snapshot JSON matching src/shared/modelTypes.ts (projects, rows, structure, problems, progress, generation).
    pub fn snapshot(&self, generation: u64) -> Value {
        let projects: Vec<Value> = self.projects.iter().map(|linked| linked.json()).collect();
        let structure: Vec<Value> = self.structure.iter().map(|row| row.json()).collect();
        let rows: Vec<Value> = self
            .structure
            .iter()
            .zip(structure.iter())
            .filter(|(row, _)| row.listed)
            .map(|(_, value)| value.clone())
            .collect();
        json!({
            "projects": projects,
            "rows": rows,
            "structure": structure,
            "problems": *self.problems,
            "progress": self.progress.json(),
            "generation": generation,
        })
    }
}

fn kept<T: PartialEq>(old: &[Arc<T>], new: Vec<T>, id: impl Fn(&T) -> &str) -> Vec<Arc<T>> {
    let known: HashMap<&str, &Arc<T>> = old.iter().map(|item| (id(item), item)).collect();
    let same = |item: &T| known.get(id(item)).filter(|old| old.as_ref() == item).map(|old| Arc::clone(old));
    new.into_iter().map(|item| same(&item).unwrap_or_else(|| Arc::new(item))).collect()
}

// The new list: [from, to] for a run of the old one, anything else for a new item.
fn difference<T>(old: &[Arc<T>], new: &[Arc<T>], item: impl Fn(&T) -> Value) -> Value {
    let places: HashMap<*const T, usize> = old.iter().enumerate().map(|(at, item)| (Arc::as_ptr(item), at)).collect();
    let mut parts: Vec<Value> = Vec::new();
    let mut run: Option<(usize, usize)> = None;
    let end = |run: &mut Option<(usize, usize)>, parts: &mut Vec<Value>| {
        parts.extend(run.take().map(|(from, to)| json!([from, to])));
    };
    for each in new {
        match (places.get(&Arc::as_ptr(each)), &mut run) {
            (Some(&at), Some((_, to))) if *to == at => *to += 1,
            (Some(&at), _) => {
                end(&mut run, &mut parts);
                run = Some((at, at + 1));
            }
            (None, _) => {
                end(&mut run, &mut parts);
                parts.push(item(each));
            }
        }
    }
    end(&mut run, &mut parts);
    parts.into()
}

/// The name of a folder; of a drive's own folder, its path.
pub fn name_of(path: &Path) -> String {
    path.file_name().map_or_else(|| shown(path), |name| name.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_is_told_only_what_is_new() {
        let item = |text: &str| Arc::new(text.to_string());
        let old = [item("a"), item("b"), item("c"), item("d")];
        let new = [old[0].clone(), old[1].clone(), item("x"), old[3].clone(), old[2].clone()];
        assert_eq!(difference(&old, &new, |text| json!(text)), json!([[0, 2], "x", [3, 4], [2, 3]]));
        assert_eq!(difference(&old, &[], |text| json!(text)), json!([]));
    }

    #[test]
    fn what_a_scan_finds_unchanged_is_not_told_again() {
        let row = |id: &str, name: &str| Row { id: id.into(), name: name.into(), listed: true, ..Row::default() };
        let mut state = State::default();
        state.take(Vec::new(), vec![row("a", "A"), row("b", "B"), row("c", "C")], vec!["p".into()]);
        let old = state.clone();
        state.take(Vec::new(), vec![row("a", "A"), row("b", "new"), row("c", "C")], vec!["p".into()]);
        let news = state.after(Some(&old));
        assert_eq!(news["structure"][0], json!([0, 1]));
        assert_eq!(news["structure"][1]["row"]["name"], "new");
        assert_eq!(news["structure"][2], json!([2, 3]));
        assert!(news.get("problems").is_none());
        assert!(!state.is_still(&old));
        let known = state.clone();
        state.take(Vec::new(), vec![row("a", "A"), row("b", "new"), row("c", "C")], vec!["p".into()]);
        assert!(state.is_still(&known), "a scan that finds the same changes nothing");
        state.change_rows(|row| row.id == "a", |row| row.name = "A".into());
        assert!(Arc::ptr_eq(&state.structure[0], &old.structure[0]));
    }

    #[test]
    fn a_folder_keeps_its_id() {
        // sha256 of "p\0d:\\media\\a" and "p\0d:\\", as Node made them.
        let id = |text: &str| super::super::record_files::digest(text.as_bytes());
        assert_eq!(Row::id_of("p", Path::new("D:\\Media\\A")), id("p\0d:\\media\\a"));
        assert_eq!(Row::id_of("p", Path::new("D:\\")), id("p\0d:\\"));
    }
}
