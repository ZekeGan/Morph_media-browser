// What a value of a JSON file looks like, for the checks of the settings and of the collection's records.
use std::collections::HashSet;

use serde_json::Value;

use crate::sources::values::length;

pub const FOLDER_KINDS: [&str; 5] = ["game", "book", "music", "video", "general"];
/// The largest whole number JavaScript counts exactly.
pub const ANY: f64 = 9_007_199_254_740_991.0;

pub fn one_of(value: &Value, known: &[&str]) -> bool {
    value.as_str().is_some_and(|text| known.contains(&text))
}

/// Texts, each only once.
pub fn different(list: &[Value]) -> bool {
    let mut seen = HashSet::new();
    list.iter().all(|value| value.as_str().is_some_and(|text| seen.insert(text)))
}

/// The identity of a project, a group or a field.
pub fn key(text: &str) -> bool {
    (1..=100).contains(&text.len())
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && !["__proto__", "constructor", "prototype"].contains(&text)
}

pub fn is_key(value: &Value) -> bool {
    value.as_str().is_some_and(key)
}

/// A whole number between the two.
pub fn whole(value: &Value, least: f64, most: f64) -> bool {
    value.as_f64().is_some_and(|float| float.fract() == 0.0 && (least..=most).contains(&float))
}

pub fn entries(value: &Value, right: impl Fn(&str, &Value) -> bool) -> bool {
    value.as_object().is_some_and(|object| object.iter().all(|(key, value)| right(key, value)))
}

/// A text of at most so many characters, as JavaScript counts them.
pub fn text_up_to(value: &Value, most: usize) -> bool {
    value.as_str().is_some_and(|text| length(text) <= most)
}

pub fn folder_kind(value: &Value) -> bool {
    one_of(value, &FOLDER_KINDS)
}
