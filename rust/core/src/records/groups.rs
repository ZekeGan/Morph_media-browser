// Field groups (R-226): fields that hold the same kind of data from different sources, shown as one. Here is what a record
// needs when it is read or when a field is removed; the rest is done by the window (src/shared/fieldGroups.ts).
use std::collections::{HashMap, HashSet};

use serde_json::Value;

use super::{array, cells, script_text, truthy, Object};
use crate::sources::values::{cut, trim};

fn named<'a>(groups: &'a [Value], id: &Value) -> Option<&'a Value> {
    groups.iter().find(|group| group["groupId"] == *id)
}

fn member(group: &Value, field: &Value) -> bool {
    array(&group["memberIds"]).contains(field)
}

// Sets the groups and drops the folders' choices that no longer fit them.
fn put(project: &mut Object, groups: &[Value]) {
    if groups.is_empty() {
        project.shift_remove("fieldGroups");
    } else {
        project.insert("fieldGroups".into(), groups.into());
    }
    let Some(sources) = project.get_mut("groupSources").and_then(Value::as_object_mut) else { return };
    let fits = |id: &str, chosen: &Value| named(groups, &id.into()).is_some_and(|group| member(group, chosen));
    sources.retain(|_, chosen| {
        chosen.as_object_mut().is_some_and(|chosen| {
            chosen.retain(|id, field| fits(id, field));
            !chosen.is_empty()
        })
    });
    if sources.is_empty() {
        project.shift_remove("groupSources");
    }
}

/// Groups are optional, so an older app ignores them and may delete or rename a member field. What no longer fits is
/// settled on reading instead of refusing the project: missing, repeated or incompatible members leave their group, empty
/// groups go, a name now taken by a field gets a number, the folders' choices and the components follow. Anything else is
/// left for the check.
pub fn settle(project: &mut Object) {
    let Some(Value::Array(saved)) = project.get("fieldGroups") else { return };
    let bindings = || project.get("fieldBindings").map_or(&[][..], array).iter().filter(|field| field.is_object());
    let kinds: HashMap<&str, Option<&Value>> =
        bindings().filter_map(|field| Some((field["attributeId"].as_str()?, field.get("type")))).collect();
    let textual = |kind: &Value| kind == "string" || kind == "tags";
    let fits = |a: Option<&Value>, b: Option<&Value>| a == b || (a.is_some_and(textual) && b.is_some_and(textual));
    let alias = |field: &Value| match &field["alias"] {
        Value::Null => String::new(),
        alias => trim(&script_text(alias)).to_lowercase(),
    };
    let mut taken: HashSet<String> = bindings().map(alias).collect();
    let mut used = HashSet::new();
    // The number each name has come to.
    let mut next: HashMap<&str, u32> = HashMap::new();
    let mut groups = Vec::new();
    for group in saved.iter().filter(|group| group.is_object()) {
        let (Some(ids), Some(name)) = (group["memberIds"].as_array(), group["name"].as_str()) else {
            groups.push(group.clone());
            continue;
        };
        let mut members: Vec<&str> = Vec::new();
        for id in ids.iter().filter_map(Value::as_str) {
            let Some(kind) = kinds.get(id) else { continue };
            if !used.contains(id) && members.first().is_none_or(|first| fits(kinds[first], *kind)) {
                members.push(id);
            }
        }
        if members.is_empty() {
            continue;
        }
        used.extend(members.iter().copied());
        let base = Some(cut(trim(name), 95)).filter(|name| !name.is_empty()).unwrap_or("Group");
        let mut name = base.to_string();
        let number = next.entry(base).or_insert(2);
        while !taken.insert(name.to_lowercase()) {
            name = format!("{base} {number}");
            *number += 1;
        }
        let mut group = group.clone();
        group["name"] = name.into();
        group["memberIds"] = members.into();
        groups.push(group);
    }
    put(project, &groups);
    cells::change(project, |mut cells| {
        for cell in cells.iter_mut().filter_map(Value::as_object_mut) {
            let Some(id) = cell.get("groupId") else { continue };
            match named(&groups, id) {
                None => drop(cell.shift_remove("groupId")),
                Some(group) if cell.get("attributeId").is_some_and(|field| member(group, field)) => {}
                Some(group) => drop(cell.insert("attributeId".into(), group["memberIds"][0].clone())),
            }
        }
        cells
    });
}

/// A field leaves its group: a component that shows the group moves on to the next member, and a group without members goes.
pub fn without_field(project: &mut Object, field: &str) {
    let before = project.get("fieldGroups").map_or(&[][..], array).to_vec();
    let field = Value::from(field);
    if !before.iter().any(|group| member(group, &field)) {
        return;
    }
    let mut groups = before.clone();
    for members in groups.iter_mut().filter_map(|group| group["memberIds"].as_array_mut()) {
        members.retain(|id| *id != field);
    }
    groups.retain(|group| !array(&group["memberIds"]).is_empty());
    put(project, &groups);
    let first = |id: &Value| named(&before, id).map(|group| group["memberIds"][0].clone());
    cells::change(project, |mut cells| {
        for cell in cells.iter_mut().filter_map(Value::as_object_mut) {
            let Some(id) = cell.get("groupId").filter(|id| truthy(id)) else { continue };
            if let Some(group) = named(&groups, id) {
                if !cell.get("attributeId").is_some_and(|field| member(group, field)) {
                    cell.insert("attributeId".into(), group["memberIds"][0].clone());
                }
                continue;
            }
            // The group is gone: the component stays with its first member.
            let field = first(id);
            cell.shift_remove("groupId");
            cell.extend(field.map(|field| ("attributeId".into(), field)));
        }
        cells
    });
    // A saved search that named a group that is gone searches its first member from then on.
    let searches = project.get_mut("savedSearches").and_then(Value::as_array_mut).into_iter().flatten();
    for term in searches.flat_map(terms) {
        if let (None, Some(field)) = (named(&groups, &term["field"]), first(&term["field"])) {
            term["field"] = field;
        }
    }
}

fn terms(search: &mut Value) -> impl Iterator<Item = &mut Value> {
    let query = search.get_mut("queryAst").and_then(|query| query.get_mut("groups"));
    let groups = query.and_then(Value::as_array_mut).into_iter().flatten();
    groups.filter_map(Value::as_array_mut).flatten().filter(|term| term.is_object())
}
