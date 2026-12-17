// The steps that bring older records up to date. The window has the same ones (src/shared/upgrade.ts); both are tried on
// the old formats in tests/fixtures. Only the copy in memory changes: it is written when the record is saved for another
// reason. Rules: docs/architecture/DATA_FORMAT.md#格式升級與相容規則.
use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::{array, cells, groups, script_text, Object};
use crate::format::{self, DETAILS, FOLDER, PROJECT};
use crate::host::Failure;
use crate::shape::FOLDER_KINDS;
use crate::sources::values::{cut, numeric};

/// A record as it is read from its file or the copy beside it. Other JSON comes back as it is.
pub fn stored(value: Value) -> Result<Value, Failure> {
    if value["kind"] == "media-viewer.folder" {
        let mut folder = format::upgrade(&FOLDER, value)?.0;
        if let Some(details) = folder.get_mut("details") {
            *details = format::upgrade(&DETAILS, details.take())?.0;
        }
        return Ok(folder);
    }
    if value["kind"] == "media-viewer.project" {
        let mut project = format::upgrade(&PROJECT, value)?.0;
        if let Some(project) = project.as_object_mut() {
            groups::settle(project);
        }
        return Ok(project);
    }
    Ok(value)
}

/// Folder 1 -> 2 (R-387): the combined audio/video kind is split into music and video. A folder set to the old kind by hand
/// loses that choice, so what it holds decides.
pub fn folder_1(mut folder: Value) -> Value {
    if let Some(details) = folder.get_mut("details").and_then(Value::as_object_mut) {
        if details.get("kind").is_some_and(|kind| kind == "media") {
            details.shift_remove("kind");
        }
    }
    folder
}

/// Project 1 -> 2 (R-409). What a folder showed stays what it shows:
/// - book templates (bookPresets) become panel layouts with their ids and names; the project's chosen one (bookPresetId)
///   becomes the book kind's layout; without them an edited book template (contentCells.book) becomes a layout of its own,
///   given the cover component an edited template from before R-362 had drawn beside it;
/// - the other edited content templates (game, media, general; an empty one showed nothing) become layouts for their
///   kinds, music and video sharing the media one;
/// - kindLayouts, folderLayouts and folderBookPresets become layout rules, unless the project already has rules (R-413),
///   which then replaced them already. Rules already set are never overwritten.
pub fn project_1(mut project: Value) -> Value {
    let Some(object) = project.as_object_mut() else { return project };
    let mut old = |key: &str| object.shift_remove(key);
    let templates = old("contentCells").unwrap_or_default();
    let has_cover = old("contentCover").is_some_and(|cover| cover == true);
    let books = old("bookPresets").unwrap_or_default();
    let chosen_book = old("bookPresetId");
    let folder_books = old("folderBookPresets").unwrap_or_default();
    let kind_layouts = old("kindLayouts").unwrap_or_default();
    let folder_layouts = old("folderLayouts").unwrap_or_default();
    let mut rules = match object.get("layoutRules") {
        Some(Value::Object(rules)) => rules.clone(),
        _ => rules_of(&kind_layouts, folder_layouts, folder_books),
    };

    let mut panel = rules.get("panel").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut types = panel.get("types").and_then(Value::as_object).cloned().unwrap_or_default();
    let mut presets = Presets::default();
    // A book rule that names a template which no longer exists fell back to the project's default before; it is filled
    // again below instead of being kept.
    let is_book = |id: &Value| array(&books).iter().any(|book| book.is_object() && book["id"] == *id);
    if types.get("book").is_some_and(|id| !is_book(id)) {
        types.shift_remove("book");
    }
    if !array(&books).is_empty() {
        array(&books).iter().for_each(|preset| presets.keep(preset.clone()));
        if let Some(id) = chosen_book {
            types.entry("book").or_insert(id);
        }
    } else if let Value::Array(book) = &templates["book"] {
        let cells = if has_cover { book.clone() } else { with_cover(book) };
        let id = presets.add("panel-book", "書籍 預設", cells);
        types.entry("book").or_insert(id);
    }
    for (key, kinds, name) in [
        ("game", &["game"][..], "遊戲 預設"),
        ("media", &["music", "video"], "音樂／影片 預設"),
        ("general", &["general"], "一般 預設"),
    ] {
        let cells = array(&templates[key]);
        if !cells.is_empty() {
            let id = presets.add(&format!("panel-{key}"), name, cells.to_vec());
            for kind in kinds {
                types.entry(*kind).or_insert_with(|| id.clone());
            }
        }
    }
    if !types.is_empty() {
        panel.insert("types".into(), types.into());
    }
    if !panel.is_empty() {
        rules.insert("panel".into(), panel.into());
    }
    if rules.is_empty() {
        object.shift_remove("layoutRules");
    } else {
        object.insert("layoutRules".into(), rules.into());
    }
    if !presets.list.is_empty() {
        object.insert("panelPresets".into(), presets.list.into());
    }
    project
}

// The layout rules the older settings stood for.
fn rules_of(kind_layouts: &Value, folder_layouts: Value, folder_books: Value) -> Object {
    let filled = |value: &Value| value.as_object().is_some_and(|object| !object.is_empty());
    let mut types = Object::new();
    for kind in FOLDER_KINDS {
        let key = if matches!(kind, "music" | "video") { "media" } else { kind };
        types.extend(kind_layouts.get(key).map(|id| (kind.to_string(), id.clone())));
    }
    let mut card = Object::new();
    if !types.is_empty() {
        card.insert("types".into(), types.into());
    }
    if filled(&folder_layouts) {
        card.insert("folders".into(), folder_layouts);
    }
    let mut rules = Object::new();
    if !card.is_empty() {
        rules.insert("card".into(), card.into());
    }
    if filled(&folder_books) {
        rules.insert("panel".into(), json!({ "folders": folder_books }));
    }
    rules
}

#[derive(Default)]
struct Presets {
    list: Vec<Value>,
    ids: HashSet<String>,
    names: HashSet<String>,
}

impl Presets {
    fn keep(&mut self, preset: Value) {
        if preset.is_object() {
            self.ids.insert(text_of(&preset, "id"));
            self.names.insert(text_of(&preset, "name").to_lowercase());
        }
        self.list.push(preset);
    }

    fn add(&mut self, id: &str, name: &str, cells: Vec<Value>) -> Value {
        let id = free(id, |id| self.ids.contains(id), |base, number| format!("{base}-{number}"));
        let taken = |name: &str| self.names.contains(&name.to_lowercase());
        let name = free(name, taken, |base, number| format!("{base} ({number})"));
        self.keep(json!({ "id": id, "name": name, "cells": cells }));
        id.into()
    }
}

// String(value.key)
fn text_of(value: &Value, key: &str) -> String {
    value.get(key).map_or("undefined".into(), script_text)
}

// A name that is not taken: the base, then base 2, base 3…
fn free(base: &str, taken: impl Fn(&str) -> bool, numbered: impl Fn(&str, u32) -> String) -> String {
    let mut name = base.to_string();
    let mut number = 2;
    while taken(&name) {
        name = numbered(base, number);
        number += 1;
    }
    name
}

// JavaScript's Math.round.
fn round(float: f64) -> f64 {
    (float + 0.5).floor()
}

// A book template from before R-362 had the cover drawn beside it: the cover becomes a component on the left and the rest
// moves into the remaining two thirds, components that would meet moving down. When that does not fit the 100 rows (or
// the list is not as expected), the template is kept as it was, without the cover.
fn with_cover(cells: &[Value]) -> Vec<Value> {
    let box_of = |cell: &Value| {
        let side = |key: &str| {
            cell["grid"][key].as_f64().filter(|float| float.fract() == 0.0 && (0.0..=100.0).contains(float))
        };
        Some([side("x")?, side("y")?, side("w")?, side("h")?])
    };
    let boxes = cells.iter().map(box_of).collect::<Option<Vec<_>>>().filter(|boxes| boxes.len() < 50);
    let has_one = cells.iter().any(|cell| cell["kind"] == "image" || cell["cellId"] == "book-cover");
    let Some(boxes) = boxes.filter(|_| !has_one) else { return cells.to_vec() };
    let bottom = boxes.iter().map(|[_, y, _, h]| y + h).fold(4.0, f64::max);
    let cover = [0.0, 0.0, 4.0, bottom.min(8.0)];
    let beside = |[x, y, w, h]: &[f64; 4]| {
        let left = (4.0 + round(x * 8.0 / 12.0)).min(11.0);
        let end = 4.0 + round((x + w) * 8.0 / 12.0);
        [left, *y, (end.min(12.0) - left).max(1.0), *h]
    };
    let mut moved: Vec<[f64; 4]> = boxes.iter().map(beside).collect();
    let mut order: Vec<usize> = (0..moved.len()).collect();
    order.sort_by(|a, b| moved[*a][1].total_cmp(&moved[*b][1]).then(moved[*a][0].total_cmp(&moved[*b][0])));
    let meets = |a: &[f64; 4], b: &[f64; 4]| {
        a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
    };
    let mut placed = vec![cover];
    for at in order {
        while placed.iter().any(|other| meets(&moved[at], other)) {
            moved[at][1] += 1.0;
        }
        if moved[at][1] + moved[at][3] > 100.0 {
            return cells.to_vec();
        }
        placed.push(moved[at]);
    }
    let cover = json!({
        "cellId": "book-cover",
        "kind": "image",
        "imageCover": true,
        "grid": { "x": 0, "y": 0, "w": 4, "h": numeric(cover[3]) },
        "style": { "textColor": "#e4e6e8", "backgroundColor": "transparent" },
    });
    let rest = cells.iter().zip(moved).map(|(cell, [x, y, w, _])| {
        let mut cell = cell.clone();
        for (key, value) in [("x", x), ("y", y), ("w", w)] {
            cell["grid"][key] = numeric(value);
        }
        cell
    });
    std::iter::once(cover).chain(rest).collect()
}

// Left, top, width and height of a component. Nothing when they are not all numbers (a file changed by hand): the
// component is then left as it is, and its old kind fails the check, so that the file stays.
fn place(cell: &Value) -> Option<[f64; 4]> {
    let side = |key: &str| cell["grid"][key].as_f64();
    Some([side("x")?, side("y")?, side("w")?, side("h")?])
}

// The identities in a list, and the number each base has come to.
struct Ids {
    taken: HashSet<String>,
    next: HashMap<String, u32>,
}

impl Ids {
    fn of(cells: &[Value]) -> Self {
        let id = |cell: &Value| if cell.is_object() { text_of(cell, "cellId") } else { String::new() };
        Ids { taken: cells.iter().map(id).collect(), next: HashMap::new() }
    }

    fn unique(&mut self, base: &str) -> Value {
        let number = self.next.entry(base.into()).or_insert(1);
        let mut id = base.to_string();
        while *number > 1 || self.taken.contains(&id) {
            *number += 1;
            id = format!("{base}-{number}");
            if !self.taken.contains(&id) {
                break;
            }
        }
        self.taken.insert(id.clone());
        id.into()
    }
}

/// Project 2 -> 3 (R-437). What a component showed stays what it shows, as components that exist now:
/// - game-cover becomes an image component set to the folder cover, keeping its place and fit (blur unless set);
/// - album-info and video-info become that cover on the left third (at least one column, the rest of their width goes to
///   the new album-facts / video-facts); one column wide keeps only the facts.
pub fn project_2(mut project: Value) -> Value {
    if let Some(project) = project.as_object_mut() {
        cells::change(project, |list| {
            let mut ids = Ids::of(&list);
            list.into_iter().flat_map(|cell| with_covers(cell, &mut ids)).collect()
        });
    }
    project
}

fn with_covers(mut cell: Value, ids: &mut Ids) -> Vec<Value> {
    if !cell["grid"].is_object() {
        return vec![cell];
    }
    let facts = match cell["kind"].as_str() {
        Some("game-cover") => {
            cell["kind"] = "image".into();
            cell["imageCover"] = true.into();
            if cell["imageFit"].is_null() {
                cell["imageFit"] = "blur".into();
            }
            return vec![cell];
        }
        Some("album-info") => "album-facts",
        Some("video-info") => "video-facts",
        _ => return vec![cell],
    };
    let Some([left, _, width, _]) = place(&cell) else { return vec![cell] };
    cell["kind"] = facts.into();
    if width < 2.0 {
        return vec![cell];
    }
    let side = round(width / 3.0).max(1.0);
    let id = ids.unique(&format!("{}-cover", text_of(&cell, "cellId")));
    let mut cover = json!({ "cellId": id, "kind": "image", "imageCover": true });
    if let Some(style) = cell.get("style") {
        cover["style"] = style.clone();
    }
    cover["grid"] = cell["grid"].clone();
    cover["grid"]["w"] = numeric(side);
    cell["grid"]["x"] = numeric(left + side);
    cell["grid"]["w"] = numeric(width - side);
    vec![cover, cell]
}

// What an old component showed, line by line. "@" names a kind of component, the rest are facts of the system.
fn fact_lines(kind: &str) -> Option<&'static [&'static [&'static str]]> {
    match kind {
        "album-facts" => Some(&[&["albumName"], &["albumArtist", "albumYear"], &["trackCount", "totalLength"]]),
        "video-facts" => Some(&[&["videoCount"], &["@video-play"]]),
        "book-card" => Some(&[&["bookTitle"], &["bookAuthor"]]),
        _ => None,
    }
}

// The lines that fit the old component's box: as many as it is tall, at most three, and two side by side where it is at
// least two columns wide. `one`: only the first small component, over the whole box.
fn lines(cell: &Value, one: bool) -> Option<Vec<&'static [&'static str]>> {
    let lines = fact_lines(cell["kind"].as_str()?)?;
    let [_, _, width, height] = place(cell)?;
    let count = if one { 1 } else { height.clamp(1.0, 3.0) as usize };
    Some(lines.iter().take(count).map(|line| if width >= 2.0 { *line } else { &line[..1] }).collect())
}

/// Project 3 -> 4 (R-469). The album facts, video facts and book card become the small components that show the same things
/// inside the box the old component had. The first keeps its id and style; the others get new unique ids and the same
/// style. Everything else is kept as it was.
pub fn project_3(mut project: Value) -> Value {
    // A list holds at most 50 components (see check.rs): when the split ones would not fit, each old component becomes
    // only its first small one.
    const MOST: usize = 50;
    if let Some(project) = project.as_object_mut() {
        cells::change(project, |list| {
            let mut ids = Ids::of(&list);
            let parts = |cell: &Value| lines(cell, false).map_or(1, |lines| lines.iter().map(|line| line.len()).sum());
            let one = list.iter().map(parts).sum::<usize>() > MOST;
            let split = |cell: Value| match lines(&cell, one) {
                Some(lines) => split(cell, &lines, &mut ids),
                None => vec![cell],
            };
            list.into_iter().flat_map(split).collect()
        });
    }
    project
}

fn split(mut cell: Value, lines: &[&[&str]], ids: &mut Ids) -> Vec<Value> {
    let Some([x, y, width, height]) = place(&cell) else { return vec![cell] };
    let id_text = text_of(&cell, "cellId");
    let Some(rest) = cell.as_object_mut() else { return Vec::new() };
    rest.shift_remove("kind");
    let mut id = rest.shift_remove("cellId");
    let mut parts: Vec<Value> = Vec::new();
    for (row, line) in lines.iter().enumerate() {
        let left = (width / line.len() as f64).ceil();
        for (column, name) in line.iter().enumerate() {
            let plain = name.trim_start_matches('@');
            // Every component gets its own copy of the old one's style and other settings.
            let mut part = rest.clone();
            let own_id = if parts.is_empty() {
                id.take()
            } else {
                // An id has at most 100 characters.
                Some(ids.unique(&format!("{}-{plain}", cut(&id_text, 95 - plain.len()))))
            };
            part.extend(own_id.map(|id| ("cellId".into(), id)));
            if *name == plain {
                part.insert("kind".into(), "system-info".into());
                part.insert("systemInfo".into(), plain.into());
            } else {
                part.insert("kind".into(), plain.into());
            }
            let wide = match (column, line.len()) {
                (0, 1) => width,
                (0, _) => left,
                _ => width - left,
            };
            // The last line takes what is left of the old height.
            let tall = if row + 1 == lines.len() { (height - row as f64).max(1.0) } else { 1.0 };
            let place = json!({
                "x": numeric(x + column as f64 * left),
                "y": numeric(y + row as f64),
                "w": numeric(wide),
                "h": numeric(tall),
            });
            part.insert("grid".into(), place);
            parts.push(part.into());
        }
    }
    parts
}
