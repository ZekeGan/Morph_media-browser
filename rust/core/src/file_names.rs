// Do a folder's file names read as the pages or chapters of one book? The same rules as pageNumbered and
// chapterNumbered in src/shared/kind.ts, which explain them; the window uses those for an opened folder, the scan uses
// these. tests/fixtures/file-names.json holds both to the same answers.
use std::collections::HashMap;

// The white space JavaScript knows.
fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

// The largest group, the first one when several are as large.
struct Groups<T> {
    places: HashMap<String, usize>,
    groups: Vec<Vec<T>>,
}

impl<T> Groups<T> {
    fn new() -> Self {
        Groups { places: HashMap::new(), groups: Vec::new() }
    }

    fn add(&mut self, key: String, item: T) {
        let place = *self.places.entry(key).or_insert(self.groups.len());
        if place == self.groups.len() {
            self.groups.push(Vec::new());
        }
        self.groups[place].push(item);
    }

    // Only when it holds at least 80% of the names.
    fn best(self, names: usize) -> Option<Vec<T>> {
        let best = self.groups.into_iter().reduce(|best, group| if group.len() > best.len() { group } else { best })?;
        (best.len() * 5 >= names * 4).then_some(best)
    }
}

// The numbers in these spans start at 0 or 1 and run mostly without gaps. None is over 19998.
fn runs(spans: &[(usize, usize)]) -> bool {
    let mut covered = vec![false; 20_000];
    let mut changes = vec![0i64; 20_001];
    for &(from, to) in spans {
        changes[from] += 1;
        changes[to + 1] -= 1;
    }
    let mut open = 0;
    for (number, covered) in covered.iter_mut().enumerate() {
        open += changes[number];
        *covered = open > 0;
    }
    let (Some(first), Some(last)) = (covered.iter().position(|&c| c), covered.iter().rposition(|&c| c)) else {
        return false;
    };
    first <= 1 && covered.iter().filter(|&&c| c).count() * 5 >= (last - first + 1) * 4
}

// Where the run of digits that starts here ends.
fn digits(text: &str, start: usize) -> usize {
    text[start..].find(|c: char| !c.is_ascii_digit()).map_or(text.len(), |length| start + length)
}

pub fn chapter_numbered(names: &[String]) -> usize {
    if names.len() < 2 {
        return 0;
    }
    let mut groups = Groups::new();
    for name in names {
        let name = if crate::folder::ends(name, &[".md"]) { &name[..name.len() - 3] } else { name };
        let stem = name.trim_matches(space);
        let Some(start) = stem.find(|c: char| c.is_ascii_digit()) else { continue };
        let end = digits(stem, start);
        if end - start > 4 {
            continue;
        }
        let pattern = stem[..start].to_lowercase();
        let pattern = pattern.trim_end_matches(|c| space(c) || matches!(c, '_' | '.' | '-'));
        let number: usize = stem[start..end].parse().unwrap_or(0);
        groups.add(pattern.to_string(), (number, number));
    }
    match groups.best(names.len()) {
        Some(best) if best.len() >= 2 && runs(&best) => best.len(),
        _ => 0,
    }
}

const ATTACHMENTS: [&str; 18] = [
    "cover",
    "covers",
    "credit",
    "credits",
    "info",
    "colophon",
    "end",
    "ending",
    "back",
    "front",
    "toc",
    "thumb",
    "thumbs",
    "thumbnail",
    "folder",
    "omake",
    "bonus",
    "extra",
];

// Names of gallery sites and cameras, and names that start with a date, are not pages.
fn not_a_page(stem: &str) -> bool {
    const SITES: [&str; 10] =
        ["danbooru", "yandere", "yande.re", "yande_re", "yande re", "konachan", "gelbooru", "img_", "dsc", "pxl_"];
    crate::folder::starts(stem, &SITES) || dated(stem.as_bytes())
}

fn dated(stem: &[u8]) -> bool {
    let two = |at: usize| stem.get(at..at + 2).is_some_and(|part| part.iter().all(u8::is_ascii_digit));
    let after = |at: usize| if matches!(stem.get(at), Some(b'-' | b'_' | b'.')) { at + 1 } else { at };
    let month = after(4);
    (stem.starts_with(b"19") || stem.starts_with(b"20")) && two(2) && two(month) && two(after(month + 2))
}

// The text before the page number, its digits, and the last page when the name is of several (012-013, 012a).
fn page(stem: &str) -> Option<(&str, &str, Option<&str>)> {
    let bytes = stem.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if !bytes[at].is_ascii_digit() {
            at += 1;
            continue;
        }
        let end = digits(stem, at);
        let letter = end + usize::from(bytes.get(end).is_some_and(u8::is_ascii_alphabetic));
        if letter == bytes.len() {
            return Some((&stem[..at], &stem[at..end], None));
        }
        if bytes[letter] == b'-' && letter + 1 < bytes.len() && digits(stem, letter + 1) == bytes.len() {
            return Some((&stem[..at], &stem[at..end], Some(&stem[letter + 1..])));
        }
        at = end;
    }
    None
}

pub fn page_numbered(names: &[String]) -> usize {
    let stems: Vec<&str> = names
        .iter()
        .map(|name| match name.rfind('.') {
            Some(at) if at > 0 => &name[..at],
            _ => name,
        })
        .map(|stem| stem.trim_matches(space))
        .filter(|stem| !ATTACHMENTS.iter().any(|one| stem.eq_ignore_ascii_case(one)))
        .collect();
    if stems.len() < 3 {
        return 0;
    }
    let mut groups = Groups::new();
    for stem in &stems {
        let Some((before, number, last)) = page(stem) else { continue };
        // A page number is at most 9999; padding may make the digits longer (00200) but not past six.
        let from: usize = number.parse().unwrap_or(usize::MAX);
        if number.len() > 6 || from > 9999 || not_a_page(stem) || before.contains(['\u{2028}', '\u{2029}']) {
            continue;
        }
        // Digits too many to count are still a later page.
        let to = last.map_or(from, |last| last.parse().unwrap_or(usize::MAX)).clamp(from, from + 9999);
        let before = before.to_lowercase();
        let before = before.trim_end_matches(|c| space(c) || matches!(c, '_' | '-'));
        let pattern = if matches!(before, "p" | "pg" | "page") { "p" } else { before };
        groups.add(pattern.to_string(), (from, to));
    }
    match groups.best(stems.len()) {
        Some(best) if runs(&best) => best.len(),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_as_the_window_does() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/file-names.json")).unwrap();
        for (kind, read) in [("pages", page_numbered as fn(&[String]) -> usize), ("chapters", chapter_numbered)] {
            let cases = cases[kind].as_array().unwrap();
            assert!(!cases.is_empty());
            for case in cases {
                let names: Vec<String> =
                    case["names"].as_array().unwrap().iter().map(|name| name.as_str().unwrap().into()).collect();
                assert_eq!(read(&names) as u64, case["count"].as_u64().unwrap(), "{kind}: {names:?}");
            }
        }
    }
}
