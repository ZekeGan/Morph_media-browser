// What a folder is found by: its name, its path and its fields, a project's own value before the shared one. The index
// itself is search.rs.
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::maintenance::shown;
use super::state::{Linked, Row, State};
use super::{opened, project::defined_fields};
use crate::host::Failure;
use crate::json;
use crate::query::Field;
use crate::records::fields::read_date;
use crate::records::{array, cells, truthy};
use crate::search::{self, Context, Entry, Project, Words};

const SEARCHABLE: [&str; 8] = ["string", "tags", "number", "datetime", "boolean", "enum", "url", "date"];

/// The request "searchSync": the index is brought up to the collection `store`. The tests of the search give a made-up
/// collection as text instead.
pub fn sync(index: &Path, args: &Value) -> Result<(), Failure> {
    let force = args["force"] == true;
    let (state, synced) = match args["snapshot"].as_str() {
        Some(text) => (Arc::new(made_up(&json::parse(text).map_err(|error| error.to_string())?)), None),
        None => {
            let state = opened(args)?.state();
            let synced = (args["store"].as_str().unwrap_or("").to_string(), state.version);
            if !force && search::holds(index, &synced)? {
                return Ok(());
            }
            (state, Some(synced))
        }
    };
    let mut fields = Fields::default();
    let projects: HashMap<&str, &Linked> =
        state.projects.iter().map(|linked| (linked.id.as_str(), &**linked)).collect();
    let mut with_rows: HashSet<&str> = HashSet::new();
    let mut rows = Vec::new();
    for row in state.shown_rows() {
        let linked = projects.get(row.project.as_str()).copied();
        rows.push(indexed(row, linked, &mut fields));
        if let Some(linked) = linked.filter(|linked| with_rows.insert(&linked.id)) {
            fields.add_project(linked);
        }
    }
    // What the project says about a field counts, not what one folder says.
    projects
        .values()
        .filter(|linked| with_rows.contains(linked.id.as_str()))
        .for_each(|linked| fields.add_project(linked));
    let context = context(&state, fields.list);
    search::sync(index, context, &rows, synced, force)
}

fn made_up(snapshot: &Value) -> State {
    let linked = |value: &Value| {
        let text = |key: &str| value[key].as_str().map(str::to_string);
        Arc::new(Linked {
            id: text("projectId").unwrap_or_default(),
            root: text("root").unwrap_or_default().into(),
            project: value.get("project").cloned(),
            error: text("error"),
        })
    };
    State {
        projects: array(&snapshot["projects"]).iter().map(linked).collect(),
        structure: array(&snapshot["rows"]).iter().map(|row| Arc::new(Row::read(row))).collect(),
        ..State::default()
    }
}

/// The fields a search can name, in the order they were met; a later word about one replaces the earlier.
#[derive(Default)]
struct Fields {
    list: Vec<Field>,
    places: HashMap<(String, String), usize>,
}

impl Fields {
    fn add(&mut self, field: Field) {
        let place = (field.project_id.clone(), field.attribute_id.clone());
        match self.places.get(&place) {
            Some(&at) => self.list[at] = field,
            None => {
                self.places.insert(place, self.list.len());
                self.list.push(field);
            }
        }
    }

    fn add_project(&mut self, linked: &Linked) {
        let project = linked.definition();
        defined_fields(&linked.id, project).for_each(|field| self.add(field));
        // A field group is searched by its name; any member that has the value finds the folder.
        for group in array(&project["fieldGroups"]) {
            let mut bindings = array(&project["fieldBindings"]).iter();
            let first = bindings.find(|item| item["attributeId"] == group["memberIds"][0]);
            self.add(Field {
                key: text(&group["name"]),
                kind: first.map_or("string".into(), |first| text(&first["type"])),
                project_id: linked.id.clone(),
                attribute_id: text(&group["groupId"]),
            });
        }
    }
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or("").into()
}

fn indexed(row: &Row, linked: Option<&Linked>, fields: &mut Fields) -> search::Row {
    let path = shown(&row.path);
    let fixed = |field: &str, key: &str, value: &str| Entry {
        field: field.into(),
        key: key.into(),
        kind: "string".into(),
        value: json!(value),
    };
    let mut values = vec![fixed("@name", "folder_name", &row.name), fixed("@path", "path", &path)];
    let record = row.record();
    let shared = array(&record["attributes"]);
    let own = array(&record["projectOverrides"][&row.project]);
    let bindings = linked.map_or(&[][..], |linked| array(&linked.definition()["fieldBindings"]));
    let same = |a: &Value, b: &Value| a["attributeId"] == b["attributeId"];
    // In the order of the shared values; the project's own value stands in the place of the shared one.
    let shown = shared.iter().map(|item| own.iter().rfind(|other| same(other, item)).unwrap_or(item));
    let more = own.iter().filter(|item| !shared.iter().any(|other| same(other, item)));
    for item in shown.chain(more) {
        let kind = item["type"].as_str().unwrap_or("");
        if !SEARCHABLE.contains(&kind) {
            continue;
        }
        let binding = bindings.iter().find(|binding| same(binding, item));
        let name = text(binding.map_or(&item["key"], |binding| &binding["alias"]));
        // Text in a date field is indexed as the date it reads as, so comparing dates finds it (R-240).
        let date =
            binding.and_then(|binding| binding["type"].as_str()).filter(|kind| matches!(*kind, "date" | "datetime"));
        let value = date.and_then(|kind| read_date(&item["value"], kind));
        let field = text(&item["attributeId"]);
        values.push(Entry {
            field: field.clone(),
            key: name.to_lowercase(),
            kind: kind.into(),
            value: value.map_or_else(|| item["value"].clone(), Value::from),
        });
        fields.add(Field { key: name, kind: kind.into(), project_id: row.project.clone(), attribute_id: field });
    }
    search::Row { id: row.id.clone(), project: row.project.clone(), name: row.name.clone(), path, values }
}

fn context(state: &State, fields: Vec<Field>) -> Context {
    let mut context = Context { fields, ..Context::default() };
    let ids = |list: &Value| array(list).iter().map(text).collect::<Vec<String>>();
    for linked in &state.projects {
        context.projects.push(Project {
            id: linked.id.clone(),
            root: shown(&linked.root),
            unread: linked.error.is_some(),
        });
        for group in array(&linked.definition()["fieldGroups"]) {
            let members = ids(&group["memberIds"]);
            context.chains.insert(text(&group["groupId"]), members.clone());
            context.groups.insert(text(&group["groupId"]), members);
        }
        let own_words = |item: &&Value| truthy(&item["trueLabel"]) || truthy(&item["falseLabel"]);
        for item in array(&linked.definition()["fieldBindings"]).iter().filter(own_words) {
            context.words.push(Words {
                project_id: linked.id.clone(),
                attribute_id: text(&item["attributeId"]),
                yes: item["trueLabel"].as_str().map(str::to_string),
                no: item["falseLabel"].as_str().map(str::to_string),
            });
        }
    }
    // A field that a component lists with fallback fields also finds what is in those: one value that may come from
    // several websites.
    for cell in state.projects.iter().flat_map(|linked| cells::all(linked.definition())) {
        let (field, more) = (text(&cell["attributeId"]), ids(&cell["fallbackIds"]));
        if field.is_empty() || more.is_empty() {
            continue;
        }
        let chain = context.chains.entry(field).or_default();
        for id in more {
            if !chain.contains(&id) {
                chain.push(id);
            }
        }
    }
    context
}
