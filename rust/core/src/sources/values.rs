// Reading the JSON and text of websites. A reply may hold anything anywhere: a value of another type counts as absent.
// Text is cut at a number of UTF-16 units, as the window counts it.
use serde_json::{json, Value};

use super::{source, Failure};

pub fn parse(text: &str) -> Result<Value, Failure> {
    serde_json::from_str(text).or_else(|_| {
        // Half of a character pair ("\ud83d" alone, where a site cut a text) is no valid text, but the rest is.
        serde_json::from_str(&without_halves(text)).map_err(|_| source("format"))
    })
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

pub fn space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(space)
}

/// Every run of white space becomes one blank.
pub fn one_line(text: &str) -> String {
    text.split(space).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" ")
}

pub fn length(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

pub fn cut(text: &str, max: usize) -> &str {
    let mut left = max;
    for (at, c) in text.char_indices() {
        if c.len_utf16() > left {
            return &text[..at];
        }
        left -= c.len_utf16();
    }
    text
}

/// A value as text: nothing for null.
pub fn text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Number(number) => match number.as_f64() {
            Some(float) if number.is_f64() => decimal(float),
            _ => number.to_string(),
        },
        Value::Array(list) => list.iter().map(text).collect::<Vec<_>>().join(","),
        Value::Bool(yes) => yes.to_string(),
        Value::Object(_) => String::new(),
    }
}

fn decimal(float: f64) -> String {
    format!("{float}")
}

/// A number for a preview; a whole one is written without a fraction.
pub fn numeric(float: f64) -> Value {
    if float.fract() == 0.0 && float.abs() < 9e15 {
        json!(float as i64)
    } else {
        json!(float)
    }
}

/// A number, also one written as text.
pub fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => trim(text).parse().ok().filter(|float: &f64| float.is_finite()),
        _ => None,
    }
}

/// A whole number of a size that stays exact in the window.
pub fn whole(value: &Value) -> Option<i64> {
    let float = value.as_f64()?;
    (float.fract() == 0.0 && float.abs() <= 9_007_199_254_740_991.0).then_some(float as i64)
}

/// Text that is more than white space.
pub fn filled(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| !trim(text).is_empty())
}

fn empty(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => true,
        Value::String(text) => text.is_empty(),
        Value::Number(number) => number.as_f64() == Some(0.0),
        _ => false,
    }
}

/// The first value that is there and not empty, else the last.
pub fn first<'a>(values: &[&'a Value]) -> &'a Value {
    values.iter().find(|value| !empty(value)).or(values.last()).copied().unwrap_or(&Value::Null)
}

/// The first value that is there at all.
pub fn given<'a>(values: &[&'a Value]) -> &'a Value {
    values.iter().find(|value| !value.is_null()).copied().unwrap_or(&Value::Null)
}

pub fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// One member of every entry of a list.
pub fn each(value: &Value, key: &str) -> Value {
    list(value).iter().map(|item| item[key].clone()).collect()
}

/// The first `max` units of a text: the day of a time, say.
pub fn start(value: &Value, max: usize) -> Value {
    value.as_str().map_or(Value::Null, |text| json!(cut(text, max)))
}

/// &amp; &#39; &#x27; and the like. `blank`: &nbsp; too. The end of one is looked for only nearby: a page may hold
/// nothing but "&".
pub fn entities(text: &str, blank: bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let found = rest.bytes().take(40).position(|byte| byte == b';').and_then(|end| {
            let name = rest[1..end].to_ascii_lowercase();
            let c = match name.as_str() {
                "amp" => '&',
                "quot" => '"',
                "apos" => '\'',
                "lt" => '<',
                "gt" => '>',
                "nbsp" if blank => ' ',
                _ => {
                    let digits = name.strip_prefix('#')?;
                    let (digits, base) = digits.strip_prefix('x').map_or((digits, 10), |hex| (hex, 16));
                    if digits.is_empty() || !digits.bytes().all(|byte| (byte as char).is_digit(base)) {
                        return None;
                    }
                    let code = u32::from_str_radix(digits, base).ok().filter(|code| (1..=0x10ffff).contains(code))?;
                    char::from_u32(code).unwrap_or('\u{fffd}')
                }
            };
            Some((c, end + 1))
        });
        let (c, size) = found.unwrap_or(('&', 1));
        out.push(c);
        rest = &rest[size..];
    }
    out + rest
}

fn without_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('<') {
        let Some(end) = rest[at..].find('>') else { break };
        out.push_str(&rest[..at]);
        rest = &rest[at + end + 1..];
    }
    out + rest
}

pub fn clean_text(text: &str) -> String {
    cut(&without_tags(&entities(text, false)), 10_000).to_string()
}

pub fn clean(value: &Value) -> String {
    clean_text(&text(value))
}

pub fn tags(value: &Value, max: usize) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in list(value).iter().filter_map(Value::as_str) {
        let tag = cut(&clean_text(item), 100).to_string();
        if !tag.is_empty() && seen.insert(tag.clone()) {
            found.push(tag);
            if found.len() == max {
                break;
            }
        }
    }
    found
}

/// Percent-encodes a part of an address (a name, a key).
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn unescape(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let digits = text.get(at + 1..at + 3).filter(|digits| digits.bytes().all(|d| d.is_ascii_hexdigit()))?;
            out.push(u8::from_str_radix(digits, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 2026-11-13T04:05:06.000Z from a Unix time in seconds.
pub fn utc(seconds: f64) -> Option<String> {
    let ms = (seconds * 1000.0).trunc();
    // Year 1 to 9999.
    if !(-62_135_596_800_000.0..=253_402_300_799_999.0).contains(&ms) {
        return None;
    }
    let (days, rest) = ((ms as i64).div_euclid(86_400_000), (ms as i64).rem_euclid(86_400_000));
    // Days since 1970 to a date (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let year = yoe + era * 400 + i64::from(month <= 2);
    let (hour, minute, second) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    Some(format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", rest % 1000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_from_websites_is_read_as_the_window_reads_it() {
        assert_eq!(entities("A &amp; B &#39;x&#x27; &nbsp;&bad; & &#0;", false), "A & B 'x' &nbsp;&bad; & &#0;");
        assert_eq!(entities("a&nbsp;b", true), "a b");
        assert_eq!(clean_text("<b>Title</b> &lt;i&gt; 5 < 6"), "Title  5 < 6");
        assert_eq!((cut("a😀b", 2), cut("a😀b", 3), length("a😀b")), ("a", "a😀", 4));
        assert_eq!(tags(&json!(["a", 1, "a", "", "<i>b</i>"]), 200), ["a", "b"]);
        assert_eq!(text(&json!([1.5, 2, "x", null])), "1.5,2,x,");
        assert_eq!(utc(1_072_396_800.0).as_deref(), Some("2003-12-26T00:00:00.000Z"));
        assert_eq!(utc(951_782_400.5).as_deref(), Some("2000-02-29T00:00:00.500Z"));
        assert_eq!(utc(1e20), None);
        assert_eq!(escape("a b/ü&"), "a%20b%2F%C3%BC%26");
        assert_eq!(unescape("a%20b%C3%BC").as_deref(), Some("a bü"));
        assert_eq!((unescape("%zz"), unescape("%C3")), (None, None));
    }

    #[test]
    fn half_a_character_does_not_spoil_a_reply() {
        let half = parse(r#"{"a":"x\ud83d","b":"\\ud83d","c":"\ud83d\ude00"}"#).unwrap();
        assert_eq!(half, json!({ "a": "x\u{fffd}", "b": "\\ud83d", "c": "😀" }));
        assert!(parse("<html>").is_err());
        assert!(parse("\\").is_err());
    }
}
