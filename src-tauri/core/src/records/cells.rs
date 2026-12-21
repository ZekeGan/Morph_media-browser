// The lists of layout components a project keeps (src/shared/cellLists.ts): the card being shown, the card layouts and the
// right-panel layouts (R-368, R-409). What must reach every component goes through `all` or `change`.
use serde_json::{json, Map, Value};

use super::{array, truthy, Object};

pub const LAYOUTS: &str = "layoutPresets";
pub const PANELS: &str = "panelPresets";

/// Every component of every list: the card, the card layouts, the right-panel layouts. The layout in use is there as well
/// as the card, which is a copy of it.
pub fn all(project: &Value) -> impl Iterator<Item = &Value> {
    let presets = [LAYOUTS, PANELS].into_iter().flat_map(|holder| array(&project[holder]));
    std::iter::once(project).chain(presets).flat_map(|holder| array(&holder["cells"]))
}

/// Makes the same change to every list. What has not the expected shape stays as it is.
pub fn change(project: &mut Object, mut each: impl FnMut(Vec<Value>) -> Vec<Value>) {
    let mut one = |holder: &mut Object| {
        if let Some(Value::Array(list)) = holder.get_mut("cells") {
            *list = each(std::mem::take(list));
        }
    };
    one(project);
    for holder in [LAYOUTS, PANELS] {
        let presets = project.get_mut(holder).and_then(Value::as_array_mut).into_iter().flatten();
        presets.filter_map(Value::as_object_mut).for_each(&mut one);
    }
}

/// The conditions a component is shown or worded by.
pub fn conditions(cell: &Value) -> impl Iterator<Item = &Value> {
    let main = cell.get("condition").filter(|condition| truthy(condition));
    let more = array(&cell["moreConditions"]).iter();
    main.into_iter().chain(more).chain(array(&cell["textRules"]).iter().map(|rule| &rule["when"]))
}

/// The components that show a picture, each once. Without a book layout the built-in one shows the default cover, which
/// can be given a picture of its own.
pub fn pictures(project: &Value) -> Vec<Value> {
    let mut found = Map::new();
    let cover = json!({
        "cellId": "book-cover",
        "kind": "image",
        "imageCover": true,
        "grid": { "x": 0, "y": 0, "w": 4, "h": 4 },
        "style": { "textColor": "#e4e6e8", "backgroundColor": "transparent" },
    });
    let built_in = !truthy(&project["layoutRules"]["panel"]["types"]["book"]);
    for cell in all(project).filter(|cell| cell["kind"] == "image").chain(built_in.then_some(&cover)) {
        found.insert(cell["cellId"].as_str().unwrap_or("").into(), cell.clone());
    }
    found.into_iter().map(|(_, cell)| cell).collect()
}

/// The components when a field is removed: those that show it alone and those whose condition reads it go, one with
/// fallbacks moves on to its next field.
pub fn without_field(cells: Vec<Value>, field: &str) -> Vec<Value> {
    cells.into_iter().filter_map(|cell| cell_without(cell, field)).collect()
}

fn cell_without(mut cell: Value, field: &str) -> Option<Value> {
    let reads = |condition: &Value| condition["attributeId"] == field;
    let Some(object) = cell.as_object_mut() else { return Some(cell) };
    // Extra conditions and text rules that read the field are dropped; the main condition still removes the component.
    if object.get("moreConditions").is_some_and(|more| array(more).iter().any(reads)) {
        let mode = object.shift_remove("conditionMode");
        let mut more = object.shift_remove("moreConditions").unwrap_or_default();
        more.as_array_mut()?.retain(|condition| !reads(condition));
        if !array(&more).is_empty() {
            object.insert("moreConditions".into(), more);
            object.extend(mode.map(|mode| ("conditionMode".into(), mode)));
        }
    }
    if object.get("textRules").is_some_and(|rules| array(rules).iter().any(|rule| reads(&rule["when"]))) {
        let mut rules = object.shift_remove("textRules").unwrap_or_default();
        rules.as_array_mut()?.retain(|rule| !reads(&rule["when"]));
        if !array(&rules).is_empty() {
            object.insert("textRules".into(), rules);
        }
    }
    if object.get("condition").is_some_and(reads) {
        return None;
    }
    let fallbacks = object.get("fallbackIds").map_or(&[][..], array);
    let mut rest: Vec<Value> = fallbacks.iter().filter(|id| *id != field).cloned().collect();
    let shown = object.get("attributeId").is_some_and(|id| id == field);
    if !shown && rest.len() == fallbacks.len() {
        return Some(cell);
    }
    object.shift_remove("fallbackIds");
    if shown {
        if rest.is_empty() {
            return None;
        }
        object.insert("attributeId".into(), rest.remove(0));
    }
    if !rest.is_empty() {
        object.insert("fallbackIds".into(), rest.into());
    }
    Some(cell)
}
