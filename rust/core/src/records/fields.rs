// The values of the collection's fields, read as the window reads them (src/shared/fields.ts). Both are
// held to the same answers by tests/record-rules.test.ts.
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{json, Value};
use windows::Win32::Foundation::SYSTEMTIME;
use windows::Win32::System::Time::SystemTimeToTzSpecificLocalTimeEx;

use crate::shape::text_up_to;
use crate::sources::values::{length, trim, utc_ms};

/// Text and tag lists can share a component; every other type only shows itself.
pub fn compatible(display: Option<&str>, source: Option<&str>) -> bool {
    let textual = |kind| matches!(kind, "string" | "tags");
    match (display, source) {
        (Some(a), Some(b)) => !a.is_empty() && !b.is_empty() && (a == b || (textual(a) && textual(b))),
        _ => false,
    }
}

/// Types that may replace each other in a record when a field's purpose changed (R-240).
pub fn date_or_text(a: &str, b: &str) -> bool {
    let one = |kind| matches!(kind, "string" | "date" | "datetime");
    one(a) && one(b)
}

pub fn http_url(text: &str) -> bool {
    length(text) <= 10_000
        && url::Url::parse(text).is_ok_and(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.host_str().is_some_and(|host| !host.is_empty())
                && url.username().is_empty()
                && url.password().unwrap_or("").is_empty()
        })
}

fn days_in(year: i64, month: i64) -> i64 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// Days since 1970 (Howard Hinnant's days_from_civil).
fn days(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year.rem_euclid(400);
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

fn pattern(text: &str) -> Regex {
    // White space as JavaScript has it.
    Regex::new(&text.replace("SPACE", r"[[\s--\u{85}]\u{feff}]")).expect("a fixed pattern")
}

fn part(found: &Captures, at: usize) -> i64 {
    found.get(at).and_then(|text| text.as_str().parse().ok()).unwrap_or(0)
}

/// A day that exists, written 2020-11-12.
pub fn calendar_date(text: &str) -> bool {
    static DAY: LazyLock<Regex> = LazyLock::new(|| pattern(r"^([0-9]{4})-([0-9]{2})-([0-9]{2})$"));
    DAY.captures(text).is_some_and(|found| {
        let (year, month, day) = (part(&found, 1), part(&found, 2), part(&found, 3));
        (1..=12).contains(&month) && (1..=days_in(year, month)).contains(&day)
    })
}

/// Whether JavaScript reads this as a time: 2026-12-18T04:05:06.789Z or a shorter form of it, the only ones the app
/// writes. A day that does not exist (02-30) counts as the one after, as there.
pub fn time(text: &str) -> bool {
    milliseconds(text).is_some()
}

// Since 1970. A time without a zone is taken for one of Greenwich: whoever needs the moment asks with a zone.
fn milliseconds(text: &str) -> Option<i64> {
    static TIME: LazyLock<Regex> = LazyLock::new(|| {
        pattern(concat!(
            r"^([0-9]{4})(?:-([0-9]{2})(?:-([0-9]{2}))?)?",
            r"(?:[Tt ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?(?:[Zz]|([+-])([0-9]{2}):?([0-9]{2}))?)?$"
        ))
    });
    let found = TIME.captures(text)?;
    let at = |place| part(&found, place);
    let (month, day) = (found.get(2).map_or(1, |_| at(2)), found.get(3).map_or(1, |_| at(3)));
    let (hour, minute, second) = (at(4), at(5), at(6));
    let midnight = hour == 24 && minute == 0 && second == 0;
    let right = (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && (hour < 24 || midnight)
        && minute < 60
        && second < 60
        && at(9) < 24
        && at(10) < 60;
    let east = if found.get(8).is_some_and(|sign| sign.as_str() == "-") { -1 } else { 1 };
    let minutes = (days(at(1), month, day) * 24 + hour) * 60 + minute - east * (at(9) * 60 + at(10));
    let thousandths: String =
        found.get(7).map_or("", |text| text.as_str()).chars().chain("000".chars()).take(3).collect();
    right.then(|| (minutes * 60 + second) * 1000 + thousandths.parse::<i64>().unwrap_or(0))
}

// A moment as this computer's clock shows it: 2020-11-12T10:05, with the seconds when there are any.
fn local(ms: i64) -> Option<String> {
    // Windows counts from 1601; the calendar repeats every 400 years.
    const CYCLE: i64 = 146_097 * 86_400_000;
    let cycles = if ms < -11_644_473_600_000 { 5 } else { 0 };
    let text = utc_ms((ms + cycles * CYCLE) as f64)?;
    let number = |from: usize, to: usize| text[from..to].parse().unwrap_or(0);
    let moment = SYSTEMTIME {
        wYear: number(0, 4),
        wMonth: number(5, 7),
        wDay: number(8, 10),
        wHour: number(11, 13),
        wMinute: number(14, 16),
        wSecond: number(17, 19),
        ..Default::default()
    };
    let mut here = SYSTEMTIME::default();
    // SAFETY: two times on the stack; no zone is named, so it is the one of this computer.
    unsafe { SystemTimeToTzSpecificLocalTimeEx(None, &moment, &mut here) }.ok()?;
    let year = i64::from(here.wYear) - cycles * 400;
    let minute = format!("{year}-{:02}-{:02}T{:02}:{:02}", here.wMonth, here.wDay, here.wHour, here.wMinute);
    Some(if here.wSecond > 0 { format!("{minute}:{:02}", here.wSecond) } else { minute })
}

fn month(name: &str) -> Option<i64> {
    const NAMES: [&str; 12] = [
        "january",
        "february",
        "march",
        "april",
        "may",
        "june",
        "july",
        "august",
        "september",
        "october",
        "november",
        "december",
    ];
    // "Nov", "Nov.", "Sept" and "November" all name November; at least three letters.
    let word = name.strip_suffix('.').unwrap_or(name).to_ascii_lowercase();
    let at = NAMES.iter().position(|full| word.len() >= 3 && full.starts_with(&word))?;
    Some(at as i64 + 1)
}

pub struct Date {
    /// A time of the day too.
    pub timed: bool,
    pub value: String,
}

/// A date written as text: ISO dates and times, 2020/11/12, 2020年11月12日 and English month names. A year alone, a year
/// and month, or anything else is not a date. A time with a zone becomes this computer's local time.
pub fn parse_date(text: &str) -> Option<Date> {
    static TIMED: LazyLock<Regex> = LazyLock::new(|| {
        pattern(concat!(
            r"^([0-9]{4})-([0-9]{2})-([0-9]{2})[Tt ]([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?(?:\.[0-9]+)?",
            r"([Zz]|[+-][0-9]{2}(?::?[0-9]{2})?)?$"
        ))
    });
    static NUMBERS: LazyLock<Regex> = LazyLock::new(|| pattern(r"^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})$"));
    static EASTERN: LazyLock<Regex> = LazyLock::new(|| {
        // i18n-ignore: a date's own words
        pattern(r"^([0-9]{4})SPACE*年SPACE*([0-9]{1,2})SPACE*月SPACE*([0-9]{1,2})SPACE*日$")
    });
    static DAY_FIRST: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^([0-9]{1,2})SPACE+([A-Za-z.]+),?SPACE+([0-9]{4})$"));
    static MONTH_FIRST: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^([A-Za-z.]+)SPACE+([0-9]{1,2}),?SPACE+([0-9]{4})$"));
    if length(text) > 100 {
        return None;
    }
    let text = trim(text);
    // A year before 1000 has fewer digits here and is refused.
    let day = |year: i64, month: i64, day: i64| {
        Some(format!("{year}-{month:02}-{day:02}")).filter(|date| calendar_date(date))
    };
    if let Some(found) = TIMED.captures(text) {
        let at = |place| part(&found, place);
        let date = day(at(1), at(2), at(3))?;
        if at(4) > 23 || at(5) > 59 || at(6) > 59 {
            return None;
        }
        let Some(zone) = found.get(7) else {
            let second = if at(6) > 0 { format!(":{:02}", at(6)) } else { String::new() };
            return Some(Date { timed: true, value: format!("{date}T{:02}:{:02}{second}", at(4), at(5)) });
        };
        // A zone may be written with its hours only.
        let minutes = if zone.len() == 3 { ":00" } else { "" };
        return Some(Date { timed: true, value: local(milliseconds(&format!("{text}{minutes}"))?)? });
    }
    let date = if let Some(found) = NUMBERS.captures(text).or_else(|| EASTERN.captures(text)) {
        day(part(&found, 1), part(&found, 2), part(&found, 3))
    } else if let Some(found) = DAY_FIRST.captures(text) {
        day(part(&found, 3), month(&found[2])?, part(&found, 1))
    } else {
        let found = MONTH_FIRST.captures(text)?;
        day(part(&found, 3), month(&found[1])?, part(&found, 2))
    };
    Some(Date { timed: false, value: date? })
}

fn date_time(text: &str) -> bool {
    static STORED: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2})?)?$"));
    STORED.is_match(text) && time(text)
}

/// A stored value as a date (or date-and-time) field shows, compares and finds it (R-240).
pub fn read_date(value: &Value, kind: &str) -> Option<String> {
    let text = value.as_str()?;
    let found = if calendar_date(text) || date_time(text) { text.to_string() } else { parse_date(text)?.value };
    Some(if kind == "date" { found.chars().take(10).collect() } else { found })
}

/// R-364: a text value as the date type its field is unified to, or nothing when it cannot be read as one.
pub fn text_as_date(value: &Value, to: &str) -> Option<String> {
    static WRITTEN: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]"));
    let text = value.as_str()?;
    let found = parse_date(text)?;
    if to == "datetime" {
        return found.timed.then_some(found.value);
    }
    // The calendar day the text wrote, whatever its zone.
    let written = trim(text);
    let from = if WRITTEN.is_match(written) { written } else { &found.value };
    Some(from.chars().take(10).collect())
}

/// The only date type among a field's values next to text, if there is one.
pub fn unify_target<'a>(kinds: impl IntoIterator<Item = &'a str>) -> Option<&'static str> {
    let (mut text, mut day, mut timed) = (false, false, false);
    for kind in kinds {
        match kind {
            "string" => text = true,
            "date" => day = true,
            "datetime" => timed = true,
            _ => return None,
        }
    }
    match (text, day, timed) {
        (true, true, false) => Some("date"),
        (true, false, true) => Some("datetime"),
        _ => None,
    }
}

pub fn valid_value(kind: &str, value: &Value) -> bool {
    let text = value.as_str();
    match kind {
        "boolean" | "enum" | "url" | "date" if value.is_null() => true,
        "string" => text_up_to(value, 10_000),
        "tags" => value
            .as_array()
            .is_some_and(|list| list.len() <= 200 && list.iter().all(|tag| text_up_to(tag, 100) && *tag != json!(""))),
        "number" => value.is_number(),
        "datetime" => text.is_some_and(date_time),
        "boolean" => value.is_boolean(),
        "enum" => text_up_to(value, 100) && text != Some(""),
        "url" => text.is_some_and(http_url),
        "date" => text.is_some_and(calendar_date),
        _ => false,
    }
}

/// R-240: imported dates are stored as dates: the gallery's posting time with its time, release dates as the day the
/// source wrote. A value that is not a full date stays text, and so does every value of a field switched to text.
pub fn imported_value(value: &Value, field_type: Option<&str>) -> Value {
    let wanted = match value["key"].as_str().unwrap_or("") {
        "GALLERY_POSTED_UTC" => "datetime",
        "RELEASE_DATE" | "EDITION_DATE" | "STORE_RELEASE_DATE" => "date",
        _ => return value.clone(),
    };
    if value["type"] != "string" || field_type == Some("string") {
        return value.clone();
    }
    let Some(text) = value["value"].as_str() else { return value.clone() };
    let Some(parsed) = parse_date(text) else { return value.clone() };
    let mut out = value.clone();
    if wanted == "datetime" && field_type != Some("date") {
        out["type"] = json!(if parsed.timed { "datetime" } else { "date" });
        out["value"] = json!(parsed.value);
        return out;
    }
    // A release date keeps the calendar day written at the source, not the day in this computer's time zone.
    let written = text.len() >= 11
        && text.as_bytes()[..10].iter().enumerate().all(|(at, b)| {
            if at == 4 || at == 7 {
                *b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
        && matches!(text.as_bytes()[10], b'T' | b' ');
    let day: String = if written { text.chars().take(10).collect() } else { parsed.value.chars().take(10).collect() };
    out["type"] = json!("date");
    out["value"] = json!(day);
    out
}
