// The collection's portable records: what a folder's and a project's file may hold, how an older one is brought up to date,
// and what removing a field changes in them (C-155, R-645). Nothing here reads or writes a file. The window needs some
// of the rules while something is edited, so src/shared has them too: cellLists.ts, fieldGroups.ts, fields.ts and
// query.ts. tests/record-rules.test.ts asks both and compares.
//
// Records are kept as the JSON they came as: what this version does not know is written back unchanged.
pub mod cells;
pub mod check;
pub mod export;
pub mod fields;
mod groups;
pub mod upgrade;

use serde_json::{json, Map, Value};

use crate::host::Failure;
use crate::json;
use crate::query::{self, Field};

pub type Object = Map<String, Value>;

pub fn array(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

// What JavaScript counts as something in `if (value)`.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(yes) => *yes,
        Value::Number(number) => number.as_f64() != Some(0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

// String(value)
fn script_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Object(_) => "[object Object]".into(),
        Value::Array(list) => {
            let item = |item: &Value| if item.is_null() { String::new() } else { script_text(item) };
            list.iter().map(item).collect::<Vec<_>>().join(",")
        }
        other => json::compact(other),
    }
}

// Whether a saved search reads a field.
fn searches(search: &Value, field: &str) -> bool {
    array(&search["queryAst"]["groups"]).iter().flat_map(array).any(|term| term["field"] == field)
}

/// A project without one of its fields, wherever it was used.
pub fn without_field(project: &mut Object, field: &str) {
    groups::without_field(project, field);
    cells::change(project, |cells| cells::without_field(cells, field));
    if let Some(bindings) = project.get_mut("fieldBindings").and_then(Value::as_array_mut) {
        bindings.retain(|binding| binding["attributeId"] != field);
    }
    if let Some(saved) = project.get_mut("savedSearches").and_then(Value::as_array_mut) {
        saved.retain(|search| !searches(search, field));
    }
}

/// Group components were removed; a project saved while they existed loads without them and what they held.
pub fn without_group_cells(value: &mut Value) {
    match value {
        Value::Array(list) => {
            list.retain(|item| item.get("kind").is_none_or(|kind| kind != "group"));
            list.iter_mut().for_each(without_group_cells);
        }
        Value::Object(object) => object.values_mut().for_each(without_group_cells),
        _ => {}
    }
}

/// One rule, for the tests of the records and those that compare it with the window's. A record travels as text, so that
/// an odd one cannot spoil the request.
pub fn rules(args: &Value) -> Result<Value, Failure> {
    let text = |key: &str| args[key].as_str().unwrap_or("");
    let mut value = json::parse(text("value")).map_err(|error| error.to_string())?;
    let field = text("field");
    let answer = match text("do") {
        "read" => {
            let project = value["kind"] == "media-viewer.project";
            value = upgrade::stored(value)?;
            if project { check::project(&value) } else { check::folder(&value) }?;
            value
        }
        "checkProject" => check::project(&value).map(|()| Value::Null)?,
        "checkDetails" => check::details(&value).map(|()| Value::Null)?,
        "withoutField" => {
            without_field(value.as_object_mut().ok_or("not a project")?, field);
            value
        }
        "withoutGroupCells" => {
            without_group_cells(&mut value);
            value
        }
        "pictures" => cells::pictures(&value).into(),
        "manifest" => export::manifest(&value).map(|()| Value::Null)?,
        "package" => export::upgrade(1, value, field == "project"),
        "path" => {
            let path = value.as_str().unwrap_or("");
            json!([export::role(path).map(|role| format!("{role:?}").to_lowercase()), export::normal(path)])
        }
        "valid" => json!(fields::valid_value(field, &value)),
        "readDate" => json!(fields::read_date(&value, field)),
        "importedValue" => fields::imported_value(&value, Some(field).filter(|field| !field.is_empty())),
        "textAsDate" => json!(fields::text_as_date(&value, field)),
        "unifyTarget" => json!(fields::unify_target(array(&value).iter().filter_map(Value::as_str))),
        "dateOrText" => json!(fields::date_or_text(value.as_str().unwrap_or(""), field)),
        "stabilize" => {
            let known: Vec<Field> =
                serde_json::from_value(args["fields"].clone()).map_err(|error| error.to_string())?;
            query::stabilize(value.as_str().unwrap_or(""), &known.iter().collect::<Vec<_>>())?
        }
        _ => return Err("unknown rule".into()),
    };
    Ok(json::compact(&answer).into())
}
