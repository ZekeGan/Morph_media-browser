// What a search line means. The window reads the same lines for saved searches (src/shared/query.ts); both are held to
// tests/fixtures/search-queries.json.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::host::{sentence, Failure};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Term {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub value: String,
    pub exclude: bool,
    // Set when the term comes from a saved search, which names the field itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_type: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub project_id: String,
    pub attribute_id: String,
}

// What JavaScript takes for white space.
fn space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

// As JavaScript counts a text's length.
fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The field a key means, and its type.
pub fn field(key: &str, available: &[&Field]) -> Result<(String, String), Failure> {
    let exact = available.iter().any(|field| field.key.to_lowercase() == key);
    let (alias, id) = match key.rsplit_once('@').filter(|_| !exact) {
        Some((alias, id)) => (alias, Some(id).filter(|id| !id.is_empty())),
        None => (key, None),
    };
    let mut found = available.iter().filter(|field| {
        field.key.to_lowercase() == alias && id.is_none_or(|id| field.attribute_id.to_lowercase() == id)
    });
    let Some(first) = found.next() else {
        return match alias {
            "path" if id.is_none() => Ok(("@path".into(), "string".into())),
            "name" | "folder_name" if id.is_none() => Ok(("@name".into(), "string".into())),
            _ => Err(sentence("找不到欄位「{0}」，可從欄位提示選擇", key)),
        };
    };
    if found.any(|field| field.attribute_id != first.attribute_id || field.kind != first.kind) {
        return Err(sentence("欄位「{0}」有多個身分；請使用提示中的 key@完整屬性ID", alias));
    }
    Ok((first.attribute_id.clone(), first.kind.clone()))
}

#[derive(Deserialize)]
struct Saved {
    groups: Vec<Vec<SavedTerm>>,
}

#[derive(Deserialize)]
struct SavedTerm {
    field: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    value: String,
    exclude: bool,
}

/// Whether a search may be saved like this.
pub fn valid(saved: &Value) -> bool {
    let Some(groups) = saved["groups"].as_array().filter(|groups| groups.iter().all(Value::is_array)) else {
        return false;
    };
    let terms = || groups.iter().filter_map(Value::as_array).flatten();
    let id = |id: &str| {
        let sign = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-');
        matches!(id, "@name" | "@path") || ((1..=100).contains(&id.len()) && id.chars().all(sign))
    };
    let short = |value: &Value, most: usize| value.as_str().is_some_and(|text| length(text) <= most);
    saved["version"].as_f64() == Some(1.0)
        && (1..=50).contains(&groups.len())
        && terms().count() <= 50
        && terms().all(|term| {
            let field = |field: &Value| field.as_str().is_some_and(id) && short(&term["type"], 40);
            short(&term["value"], 2000) && term["exclude"].is_boolean() && term.get("field").is_none_or(field)
        })
        && terms().filter_map(|term| term["value"].as_str()).map(length).sum::<usize>() <= 2000
}

/// A typed search as it is saved: its fields named by identity.
pub fn stabilize(query: &str, available: &[&Field]) -> Result<Value, Failure> {
    let term = |term: Term| -> Result<Value, Failure> {
        let mut saved = json!({});
        if let Some(key) = &term.key {
            let (id, kind) = field(key, available)?;
            saved = json!({ "field": id, "type": kind });
        }
        saved["value"] = term.value.into();
        saved["exclude"] = term.exclude.into();
        Ok(saved)
    };
    let group = |group: Vec<Term>| group.into_iter().map(term).collect::<Result<Vec<_>, _>>();
    let groups = parse(query)?.into_iter().map(group).collect::<Result<Vec<_>, _>>()?;
    Ok(json!({ "version": 1, "groups": groups }))
}

/// A saved search: its fields are known by identity, whatever they are called now.
pub fn restore(saved: &Value, available: &[&Field]) -> Result<Vec<Vec<Term>>, Failure> {
    let saved = if valid(saved) { Saved::deserialize(saved).ok() } else { None };
    let saved = saved.ok_or("常用搜尋格式不合法")?;
    saved
        .groups
        .into_iter()
        .map(|group| group.into_iter().map(|term| restore_term(term, available)).collect())
        .collect()
}

fn restore_term(term: SavedTerm, available: &[&Field]) -> Result<Term, Failure> {
    let SavedTerm { field, kind, value, exclude } = term;
    let Some(id) = field else { return Ok(Term { value, exclude, ..Term::default() }) };
    let (key, kind) = match id.as_str() {
        "@name" => ("name".to_string(), "string".to_string()),
        "@path" => ("path".to_string(), "string".to_string()),
        _ => {
            let kind = kind.unwrap_or_default();
            let found: Vec<_> = available.iter().filter(|field| field.attribute_id == id).collect();
            if found.is_empty() || found.iter().any(|field| field.kind != kind) {
                return Err("常用搜尋的欄位已移除或格式改了，請重新確認條件".into());
            }
            let alias = &found[0].key;
            let ambiguous = available
                .iter()
                .any(|field| field.attribute_id != id && field.key.to_lowercase() == alias.to_lowercase());
            (if ambiguous { format!("{alias}@{id}") } else { alias.clone() }, kind)
        }
    };
    Ok(Term { key: Some(key), value, exclude, field_id: Some(id), expected_type: Some(kind) })
}

// While a word is read, these stand for a separator inside it (,) and for signs that were quoted or escaped (: -).
const NEXT_VALUE: char = '\u{1}';
const PLAIN_COLON: char = '\u{2}';
const PLAIN_MINUS: char = '\u{3}';

/// Groups joined by OR (~), each of terms that must all hold.
pub fn parse(source: &str) -> Result<Vec<Vec<Term>>, Failure> {
    if length(source) > 2000 {
        return Err("搜尋字串最多 2,000 字".into());
    }
    let mut groups = vec![Vec::new()];
    let mut token = String::new();
    let (mut quote, mut escaped) = (false, false);
    for c in source.trim_matches(space).chars() {
        if escaped {
            token.push(match c {
                ':' => PLAIN_COLON,
                '-' if token.is_empty() => PLAIN_MINUS,
                _ => c,
            });
            escaped = false;
            continue;
        }
        match c {
            '\\' => escaped = true,
            '"' => quote = !quote,
            _ if !quote && space(c) => finish(&mut token, &mut groups)?,
            '~' if !quote => {
                finish(&mut token, &mut groups)?;
                if groups.last().is_none_or(Vec::is_empty) {
                    return Err("OR 前缺少條件".into());
                }
                groups.push(Vec::new());
            }
            ':' if quote => token.push(PLAIN_COLON),
            '-' if quote && token.is_empty() => token.push(PLAIN_MINUS),
            ',' if !quote => token.push(NEXT_VALUE),
            _ => token.push(c),
        }
    }
    if quote || escaped {
        return Err("引號或跳脫未完成".into());
    }
    finish(&mut token, &mut groups)?;
    if groups.len() > 1 && groups.last().is_none_or(Vec::is_empty) {
        return Err("OR 後缺少條件".into());
    }
    if groups.iter().flatten().count() > 50 {
        return Err("一次最多 50 個條件".into());
    }
    Ok(groups)
}

// A word read whole: its terms go into the last group.
fn finish(token: &mut String, groups: &mut [Vec<Term>]) -> Result<(), Failure> {
    if token.is_empty() {
        return Ok(());
    }
    let word = std::mem::take(token);
    let plain = |text: &str| text.replace(PLAIN_COLON, ":").replace(PLAIN_MINUS, "-").to_lowercase();
    let (exclude, word) = match word.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, word.as_str()),
    };
    let (key, values) = match word.split_once(':') {
        Some((key, values)) => (Some(plain(key)), values),
        None => (None, word),
    };
    if key.as_deref() == Some("") || values.split(NEXT_VALUE).any(str::is_empty) {
        return Err("條件缺少欄位或值".into());
    }
    let terms = values.split(NEXT_VALUE).map(|value| Term {
        key: key.clone(),
        value: plain(value),
        exclude,
        ..Term::default()
    });
    if let Some(group) = groups.last_mut() {
        group.extend(terms);
    }
    Ok(())
}

fn join(groups: &[Vec<Term>], and: &str, or: &str, write: impl Fn(&Term) -> String) -> String {
    let group = |group: &Vec<Term>| group.iter().map(&write).collect::<Vec<_>>().join(and);
    groups.iter().map(group).collect::<Vec<_>>().join(or)
}

/// The search as a line that can be typed.
pub fn text(groups: &[Vec<Term>]) -> String {
    join(groups, " ", " ~ ", |term| {
        let key = term.key.as_ref().map_or(String::new(), |key| format!("{}:", json!(key)));
        format!("{}{key}{}", if term.exclude { "-" } else { "" }, json!(term.value))
    })
}

/// The search as it was understood.
pub fn describe(groups: &[Vec<Term>]) -> String {
    let described = join(groups, " AND ", " OR ", |term| {
        let key = term.key.as_ref().map_or(String::new(), |key| format!("{key}:"));
        format!("{}{key}{}", if term.exclude { "NOT " } else { "" }, json!(term.value))
    });
    if described.is_empty() {
        "全部資料夾".into()
    } else {
        described
    }
}

// A number as JavaScript writes it.
fn number(number: &serde_json::Number) -> String {
    let Some(value) = number.as_f64().filter(|_| number.is_f64()) else { return number.to_string() };
    if value == 0.0 {
        return "0".into();
    }
    if (1e-6..1e21).contains(&value.abs()) {
        return value.to_string();
    }
    let text = format!("{value:e}");
    if text.contains("e-") {
        text
    } else {
        text.replace('e', "e+")
    }
}

fn raw(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Number(value) => number(value),
        Value::Array(items) => items.iter().map(raw).collect::<Vec<_>>().join("\n"),
        other => other.to_string(),
    }
}

// The words of every interface language, whichever is shown now.
const YES: [&str; 5] = ["是", "はい", "sí", "yes", "true"]; // i18n-ignore: what people type
const NO: [&str; 4] = ["否", "いいえ", "no", "false"]; // i18n-ignore: what people type

/// A value as it is kept in the index and compared.
pub fn normalize(value: &Value, kind: &str) -> String {
    let raw = raw(value);
    match kind {
        "boolean" if YES.contains(&raw.as_str()) => "true".into(),
        "boolean" if NO.contains(&raw.as_str()) => "false".into(),
        "date" | "datetime" if raw.len() == 8 && raw.bytes().all(|byte| byte.is_ascii_digit()) => {
            format!("{}-{}-{}", &raw[..4], &raw[4..6], &raw[6..])
        }
        _ => raw.to_lowercase(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer<T: Serialize>(result: Result<T, Failure>) -> Value {
        match result {
            Ok(value) => json!(value),
            Err(failure) => json!({ "error": failure.message }),
        }
    }

    #[test]
    fn answers_as_the_window_does() {
        let cases: Value = serde_json::from_str(include_str!("../../../tests/fixtures/search-queries.json")).unwrap();
        let list = |name: &str| cases[name].as_array().filter(|list| !list.is_empty()).unwrap();
        let fields: Vec<Field> = serde_json::from_value(cases["fields"].clone()).unwrap();
        let fields: Vec<&Field> = fields.iter().collect();
        for case in list("parse") {
            let query = case["query"].as_str().unwrap();
            match parse(query) {
                Ok(groups) => {
                    assert_eq!(json!(groups), case["groups"], "{query}");
                    assert_eq!(describe(&groups), case["described"], "{query}");
                    assert_eq!(text(&groups), case["text"], "{query}");
                }
                Err(failure) => assert_eq!(failure.message, case["error"], "{query}"),
            }
        }
        for case in list("keys") {
            let key = case["key"].as_str().unwrap();
            let found = field(key, &fields).map(|(field, kind)| json!({ "field": field, "type": kind }));
            assert_eq!(answer(found), case["answer"], "{key}");
        }
        for case in list("saved") {
            assert_eq!(answer(restore(&case["saved"], &fields)), case["groups"], "{}", case["saved"]);
        }
        for case in list("values") {
            assert_eq!(normalize(&case["value"], case["type"].as_str().unwrap()), case["text"], "{case}");
        }
    }
}
