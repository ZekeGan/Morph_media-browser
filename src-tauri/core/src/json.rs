// JSON as JavaScript reads and writes it. The app's own files were written by Node up to R-644 and the window still reads
// them, so a file that is saved again keeps the same bytes wherever nothing changed.
use std::io::{Result, Write};

use serde::Serialize;
use serde_json::ser::{CompactFormatter, Formatter, PrettyFormatter};
use serde_json::{Map, Value};

/// Half of a character pair ("\ud83d" alone, where a text was cut) is no valid text, but the rest is.
pub fn parse(text: &str) -> serde_json::Result<Value> {
    let mut value = serde_json::from_str(text).or_else(|_| serde_json::from_str(&without_halves(text)))?;
    as_script(&mut value);
    Ok(value)
}

/// The largest whole number JavaScript counts exactly.
const EXACT: f64 = 9_007_199_254_740_991.0;

// JavaScript's one kind of number: 1.0 is 1, so that equal values compare equal here too.
fn as_script(value: &mut Value) {
    match value {
        Value::Number(number) => {
            let Some(float) = number.as_f64() else { return };
            if number.is_f64() && float.fract() == 0.0 && float.abs() <= EXACT {
                *value = (float as i64).into();
            } else if !number.is_f64() && float.abs() > EXACT {
                *value = float.into();
            }
        }
        Value::Array(list) => list.iter_mut().for_each(as_script),
        Value::Object(object) => {
            object.values_mut().for_each(as_script);
            number_keys_first(object);
        }
        _ => {}
    }
}

// A key that is a whole number, as JavaScript takes it for a place in a list.
fn place(key: &str) -> Option<u32> {
    let plain = key == "0" || (!key.starts_with('0') && key.bytes().all(|byte| byte.is_ascii_digit()));
    key.parse().ok().filter(|place| plain && *place < u32::MAX)
}

// JavaScript keeps such keys before all others, by size.
fn number_keys_first(object: &mut Map<String, Value>) {
    if object.keys().any(|key| place(key).is_some()) {
        let mut members: Vec<_> = std::mem::take(object).into_iter().collect();
        members.sort_by_key(|(key, _)| place(key).unwrap_or(u32::MAX));
        object.extend(members);
    }
}

fn in_order(value: &Value) -> bool {
    match value {
        Value::Array(list) => list.iter().all(in_order),
        Value::Object(object) => {
            object.keys().map(|key| place(key).unwrap_or(u32::MAX)).is_sorted() && object.values().all(in_order)
        }
        _ => true,
    }
}

fn without_halves(text: &str) -> String {
    let unit = |at: usize| {
        let digits = text.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(digits, 16).ok()
    };
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = text[at..].find('\\') {
        out.push_str(&text[at..at + found]);
        at += found;
        let (size, half) = match unit(at) {
            Some(0xd800..=0xdbff) if matches!(unit(at + 6), Some(0xdc00..=0xdfff)) => (12, false),
            Some(0xd800..=0xdfff) => (6, true),
            // A backslash and what it stands before, so that "\\ud800" stays a backslash and text.
            _ => (1 + text[at + 1..].chars().next().map_or(0, char::len_utf8), false),
        };
        out.push_str(if half { "\\ufffd" } else { &text[at..at + size] });
        at += size;
    }
    out.push_str(&text[at..]);
    out
}

/// JSON.stringify(value)
pub fn compact(value: &Value) -> String {
    write(value, CompactFormatter)
}

/// JSON.stringify(value, null, 2)
pub fn pretty(value: &Value) -> String {
    write(value, PrettyFormatter::with_indent(b"  "))
}

fn write(value: &Value, layout: impl Formatter) -> String {
    if !in_order(value) {
        let mut ordered = value.clone();
        as_script(&mut ordered);
        return write(&ordered, layout);
    }
    let mut out = Vec::new();
    let mut writer = serde_json::Serializer::with_formatter(&mut out, Script(layout));
    value.serialize(&mut writer).expect("a JSON value can always be written");
    String::from_utf8(out).expect("JSON is text")
}

// JavaScript has one kind of number and writes 1.0 as 1.
fn number(float: f64) -> String {
    let size = float.abs();
    if size == 0.0 {
        return "0".into();
    }
    // serde_json writes the digits JavaScript does; Rust's own sometimes end one higher, where two texts are as near.
    let text = Value::from(float).to_string();
    let text = text.strip_suffix(".0").unwrap_or(&text);
    let (digits, exponent) = text.split_once('e').unwrap_or((text, ""));
    let exponent: i32 = exponent.parse().unwrap_or(0);
    if exponent == 0 || !(1e-6..1e21).contains(&size) {
        return if exponent > 0 { format!("{digits}e+{exponent}") } else { text.into() };
    }
    let (sign, digits) = digits.strip_prefix('-').map_or(("", digits), |rest| ("-", rest));
    let (whole, part) = digits.split_once('.').unwrap_or((digits, ""));
    let all = format!("{whole}{part}");
    if exponent < 0 {
        return format!("{sign}0.{}{all}", "0".repeat(-exponent as usize - 1));
    }
    format!("{sign}{all:0<width$}", width = exponent as usize + 1)
}

// Another layout with JavaScript's numbers.
struct Script<F>(F);

impl<F: Formatter> Formatter for Script<F> {
    fn write_i64<W: ?Sized + Write>(&mut self, out: &mut W, value: i64) -> Result<()> {
        self.write_f64(out, value as f64)
    }
    fn write_u64<W: ?Sized + Write>(&mut self, out: &mut W, value: u64) -> Result<()> {
        self.write_f64(out, value as f64)
    }
    fn write_f64<W: ?Sized + Write>(&mut self, out: &mut W, value: f64) -> Result<()> {
        out.write_all(number(value).as_bytes())
    }
    fn begin_array<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.begin_array(out)
    }
    fn end_array<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.end_array(out)
    }
    fn begin_array_value<W: ?Sized + Write>(&mut self, out: &mut W, first: bool) -> Result<()> {
        self.0.begin_array_value(out, first)
    }
    fn end_array_value<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.end_array_value(out)
    }
    fn begin_object<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.begin_object(out)
    }
    fn end_object<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.end_object(out)
    }
    fn begin_object_key<W: ?Sized + Write>(&mut self, out: &mut W, first: bool) -> Result<()> {
        self.0.begin_object_key(out, first)
    }
    fn begin_object_value<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.begin_object_value(out)
    }
    fn end_object_value<W: ?Sized + Write>(&mut self, out: &mut W) -> Result<()> {
        self.0.end_object_value(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_a_character_does_not_spoil_a_text() {
        let half = parse(r#"{"a":"x\ud83d","b":"\\ud83d","c":"\ud83d\ude00"}"#).unwrap();
        assert_eq!(half, serde_json::json!({ "a": "x\u{fffd}", "b": "\\ud83d", "c": "😀" }));
        assert!(parse("<html>").is_err());
        assert!(parse("\\").is_err());
    }

    #[test]
    fn numbers_and_keys_are_kept_as_javascript_keeps_them() {
        let value = parse(r#"{"b":1.0,"10":{"x":0,"2":1},"a":12345678901234567890,"9":2,"01":3}"#).unwrap();
        assert_eq!(value["b"], serde_json::json!(1));
        assert_eq!(compact(&value), r#"{"9":2,"10":{"2":1,"x":0},"b":1,"a":12345678901234567000,"01":3}"#);
        let mut later = serde_json::json!({ "a": 1 });
        later["5"] = 2.into();
        assert_eq!(compact(&later), r#"{"5":2,"a":1}"#);
    }

    #[test]
    fn numbers_and_layout_are_those_of_javascript() {
        let text = r#"{"b":[1.0,-0.0,0.1,1e21,1.5e-7,0.000001,0.35,123456789012,-2.50],"a":{},"c":[]}"#;
        let value = parse(text).unwrap();
        assert_eq!(compact(&value), r#"{"b":[1,0,0.1,1e+21,1.5e-7,0.000001,0.35,123456789012,-2.5],"a":{},"c":[]}"#);
        assert_eq!(
            pretty(&parse(r#"{"a":[1,{"b":"\u0001\né"}],"c":{},"d":[]}"#).unwrap()),
            "{\n  \"a\": [\n    1,\n    {\n      \"b\": \"\\u0001\\né\"\n    }\n  ],\n  \"c\": {},\n  \"d\": []\n}"
        );
        // The shortest text that reads back as the same number, digit for digit.
        for text in [
            "0.1",
            "0.30000000000000004",
            "5e-324",
            "1.7976931348623157e+308",
            "667.2000122070312",
            "0.00000125",
            "-0.0000031",
            "123456789012345680000",
            "-100000000000000000000",
            "1.25e+21",
        ] {
            assert_eq!(compact(&parse(text).unwrap()), text);
        }
    }
}
