// R-282, R-646: text books for the novel reader, read only. A TXT or Markdown file is decoded and cut into chapters; an
// EPUB gives its chapters as text for the window to rebuild from a short list of allowed elements, and nothing in it
// is ever run. The rules are those of the TypeScript this replaced (R-646), so lengths,
// cuts and white space are taken as JavaScript takes them: in UTF-16 units.
use std::collections::HashMap;
use std::path::Path;
use std::sync::LazyLock;

use encoding_rs::{Encoding, BIG5, EUC_JP, EUC_KR, GBK, SHIFT_JIS, UTF_16BE, UTF_16LE};
use regex::Regex;
use serde_json::{json, Value};

use crate::host::Failure;
use crate::zip;

const MAX_TEXT: usize = 32 * 1024 * 1024;
// Package files are read with forward-only scanning: each search starts where the last one ended and stops at the
// first missing end, so a crafted file cannot make the scan slow. They are also capped at 1 MB.
const PACKAGE_LIMIT: usize = 1024 * 1024;

// The white space JavaScript knows.
fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn trim(text: &str) -> &str {
    text.trim_matches(space)
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

// A piece cut where JavaScript would cut it; half a character left at a cut becomes U+FFFD.
fn text(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn index_of(text: &[u16], wanted: &[u16], from: usize) -> Option<usize> {
    let last = text.len().checked_sub(wanted.len())?;
    (from..=last).find(|&at| text[at..at + wanted.len()] == *wanted)
}

// --- TXT ---

// Japanese and Chinese novels are often saved in a legacy encoding. Valid UTF-8 (or a byte order mark) wins; otherwise
// the encoding that decodes with the fewest replacement characters, and then the most kana / common CJK, is used.
pub fn decode_text(bytes: &[u8]) -> (String, &'static str) {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return (String::from_utf8_lossy(&bytes[3..]).into_owned(), "utf-8");
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        return (UTF_16LE.decode_with_bom_removal(&bytes[2..]).0.into_owned(), "utf-16le");
    }
    if bytes.starts_with(&[0xfe, 0xff]) {
        return (UTF_16BE.decode_with_bom_removal(&bytes[2..]).0.into_owned(), "utf-16be");
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return (text.to_owned(), "utf-8");
    }
    let sample = &bytes[..bytes.len().min(256 * 1024)];
    let choices: [(&'static Encoding, &'static str); 5] =
        [(SHIFT_JIS, "shift_jis"), (GBK, "gbk"), (BIG5, "big5"), (EUC_JP, "euc-jp"), (EUC_KR, "euc-kr")];
    let mut best = (SHIFT_JIS, "shift_jis", i64::MIN);
    for (encoding, name) in choices {
        let text = scored(encoding, name, sample);
        let count = |within: fn(char) -> bool| text.chars().filter(|&c| within(c)).count() as i64;
        let bad = count(|c| c == '\u{fffd}');
        let kana = count(|c| ('\u{3040}'..='\u{30ff}').contains(&c));
        let hangul = count(|c| ('\u{ac00}'..='\u{d7af}').contains(&c));
        let cjk = count(|c| ('\u{4e00}'..='\u{9fff}').contains(&c));
        let japanese = name == "shift_jis" || name == "euc-jp";
        // R-656: GBK's common characters read as Hangul in EUC-KR, and its other ones as Hanja. Korean books use
        // Hanja seldom, so read as Korean they count against it; otherwise Simplified Chinese came out as Korean.
        let score =
            -bad * 50 + if japanese { kana * 2 } else { 0 } + if name == "euc-kr" { hangul * 2 - cjk * 2 } else { cjk };
        if score > best.2 {
            best = (encoding, name, score);
        }
    }
    (best.0.decode_without_bom_handling(bytes).0.into_owned(), best.1)
}

// The text an encoding is judged by. EUC-KR and Big5 count only their plain two-byte codes: the extensions the standard
// adds (Windows' Korean and Hong Kong's characters) read most Shift_JIS as valid Hangul or Hanzi, and the old reader,
// whose decoders lacked them, would never take a Japanese book for Korean. The book itself is then decoded in full.
fn scored(encoding: &'static Encoding, name: &str, sample: &[u8]) -> String {
    let plain: fn(u8, u8) -> bool = match name {
        "euc-kr" => |lead, trail| (0xa1..=0xfe).contains(&lead) && (0xa1..=0xfe).contains(&trail),
        "big5" => |lead, trail| (0xa1..=0xf9).contains(&lead) && matches!(trail, 0x40..=0x7e | 0xa1..=0xfe),
        _ => return encoding.decode_without_bom_handling(sample).0.into_owned(),
    };
    let mut text = String::with_capacity(sample.len());
    let mut at = 0;
    while at < sample.len() {
        let lead = sample[at];
        if lead < 0x80 {
            text.push(char::from(lead));
            at += 1;
            continue;
        }
        match sample.get(at + 1) {
            Some(&trail) if plain(lead, trail) => {
                text.push_str(&encoding.decode_without_bom_handling(&sample[at..at + 2]).0);
                at += 2;
            }
            // Not a plain code: one replacement, and an ASCII byte after it is read again.
            Some(&trail) => {
                text.push('\u{fffd}');
                at += if trail < 0x80 { 1 } else { 2 };
            }
            None => {
                text.push('\u{fffd}');
                at += 1;
            }
        }
    }
    text
}

// Chapter headings as novels write them: 第一章 / 第12話 / Chapter 3 / プロローグ / 序章 / 番外編…, on their own line.
// `.` is any character but a line end, as in JavaScript; each character outside the BMP is tested as two (see below).
static HEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^[ \t\x{3000}]*(?:第[0-9０-９一二三四五六七八九十百千零〇两]+[章話话回節节卷部篇幕]", // i18n-ignore: chapter headings, not a message
        r"|(?:chapter|CHAPTER|Chapter)[[\s\x{feff}]--\x{85}]*[0-9IVXLC]+",
        r"|プロローグ|エピローグ|序章|終章|终章|序幕|楔子|番外編?|番外篇|あとがき|後記|后记)", // i18n-ignore: chapter headings, not a message
        r"(?:[ \t\x{3000}:：.．、\-][^\n\r\x{2028}\x{2029}]{0,40})?[ \t\x{3000}]*$",
    ))
    .expect("a fixed pattern")
});

fn is_heading(line: &str) -> bool {
    // JavaScript counts a character outside the BMP as two: so does the {0,40} here.
    let counted: String =
        line.chars().flat_map(|c| if c > '\u{ffff}' { ['\u{e000}', '\u{e000}'].to_vec() } else { vec![c] }).collect();
    HEADING.is_match(&counted)
}

pub struct Chapter {
    pub title: String,
    pub text: String,
}

pub fn split_chapters(whole: &str) -> Vec<Chapter> {
    let normal = whole.replace("\r\n", "\n").replace('\r', "\n");
    let mut chapters: Vec<(String, Vec<&str>)> = vec![(String::new(), Vec::new())];
    for line in normal.split('\n') {
        if line.encode_utf16().count() <= 50 && is_heading(line) {
            chapters.push((trim(line).trim_start_matches('\u{3000}').to_owned(), Vec::new()));
        } else if let Some((_, lines)) = chapters.last_mut() {
            lines.push(line);
        }
    }
    let result: Vec<Chapter> = chapters
        .into_iter()
        .map(|(title, lines)| Chapter { title, text: trim(&lines.join("\n")).to_owned() })
        .enumerate()
        .filter(|(index, chapter)| !chapter.text.is_empty() || (*index > 0 && !chapter.title.is_empty()))
        .map(|(_, chapter)| chapter)
        .collect();
    let first = result.first().map_or(0, |chapter| chapter.text.encode_utf16().count());
    if result.len() > 1 || first <= 60000 {
        return result;
    }
    // No headings in a long text: parts of about 20,000 characters, cut at a blank line when there is one nearby.
    let mut parts = Vec::new();
    let mut rest: &[u16] = &units(&result[0].text);
    let blank = units("\n\n");
    while !rest.is_empty() {
        // Only a blank line up to 25,000 counts, so the search ends there.
        let near = &rest[..rest.len().min(25002)];
        let mut cut = if rest.len() <= 25000 { Some(rest.len()) } else { index_of(near, &blank, 20000) };
        if cut.is_none_or(|cut| cut > 25000) {
            cut = Some(rest.len().min(20000));
        }
        let cut = cut.unwrap_or(rest.len());
        parts.push(Chapter { title: String::new(), text: trim(&text(&rest[..cut])).to_owned() });
        rest = &rest[cut..];
    }
    parts
}

// --- EPUB ---

// An attribute's value, quoted either way; the name in any case, as JavaScript's /i takes it (ASCII only).
static ATTRIBUTES: LazyLock<HashMap<&'static str, Regex>> = LazyLock::new(|| {
    let names = ["full-path", "id", "href", "media-type", "properties", "idref", "name", "content", "src"];
    let space = r"[[\s\x{feff}]--\x{85}]";
    let pattern = |name: &str| -> String {
        name.chars()
            .map(|c| {
                if c.is_ascii_alphabetic() {
                    format!("[{}{}]", c.to_ascii_lowercase(), c.to_ascii_uppercase())
                } else {
                    regex::escape(&c.to_string())
                }
            })
            .collect()
    };
    names
        .iter()
        .map(|&name| {
            let found = format!(r#"{space}{}{space}*={space}*(?:"([^"]*)"|'([^']*)')"#, pattern(name));
            (name, Regex::new(&found).expect("a fixed pattern"))
        })
        .collect()
});

fn attribute(tag: &[u16], name: &str) -> Option<String> {
    let tag = text(tag);
    let found = ATTRIBUTES[name].captures(&tag)?;
    found.get(1).or_else(|| found.get(2)).map(|value| value.as_str().to_owned())
}

static ENTITY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i-u)&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-f]+);").expect("a fixed pattern"));

fn decode_entities(value: &str) -> String {
    ENTITY
        .replace_all(value, |found: &regex::Captures| {
            let key = &found[1];
            let whole = found[0].to_owned();
            let Some(number) = key.strip_prefix('#') else {
                let named = match key.to_ascii_lowercase().as_str() {
                    "amp" => "&",
                    "lt" => "<",
                    "gt" => ">",
                    "quot" => "\"",
                    _ => "'",
                };
                return named.to_owned();
            };
            let (digits, radix) = match number.strip_prefix(['x', 'X']) {
                Some(hex) => (hex, 16),
                None => (number, 10),
            };
            let digits = digits.trim_start_matches('0');
            // Longer than any code point: left as it is.
            if digits.len() > 7 {
                return whole;
            }
            match u32::from_str_radix(if digits.is_empty() { "0" } else { digits }, radix) {
                Ok(code) if code > 0 && code <= 0x10ffff => char::from_u32(code).unwrap_or('\u{fffd}').to_string(),
                _ => whole,
            }
        })
        .into_owned()
}

static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^<>]*>").expect("a fixed pattern"));

fn plain(value: &[u16]) -> String {
    let start = text(&value[..value.len().min(1000)]);
    trim(&decode_entities(&TAG.replace_all(&start, ""))).to_owned()
}

fn lower(text: &[u16]) -> Vec<u16> {
    text.iter().map(|&unit| if (65..=90).contains(&unit) { unit + 32 } else { unit }).collect()
}

// Whether the unit after a tag's name ends the name: white space, / or >.
fn ends_name(unit: Option<&u16>) -> bool {
    match unit {
        None => true,
        Some(&unit) => {
            unit == u16::from(b'/') || unit == u16::from(b'>') || char::from_u32(u32::from(unit)).is_some_and(space)
        }
    }
}

fn tags(text: &[u16], name: &str) -> Vec<Vec<u16>> {
    let lower = lower(text);
    let open = units(&format!("<{}", name.to_ascii_lowercase()));
    let close = units(">");
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(start) = index_of(&lower, &open, at) {
        let Some(end) = index_of(&lower, &close, start) else { break };
        if ends_name(lower.get(start + open.len())) {
            found.push(text[start..(end + 1).min(start + 4096)].to_vec());
        }
        at = end + 1;
    }
    found
}

struct Element {
    tag: Vec<u16>,
    inner: Vec<u16>,
}

fn elements(text: &[u16], name: &str, nested: bool) -> Vec<Element> {
    let lower = lower(text);
    let open = units(&format!("<{}", name.to_ascii_lowercase()));
    let close = units(&format!("</{}", name.to_ascii_lowercase()));
    let greater = units(">");
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(start) = index_of(&lower, &open, at) {
        let Some(end) = index_of(&lower, &greater, start) else { break };
        if !ends_name(lower.get(start + open.len())) {
            at = end + 1;
            continue;
        }
        let Some(finish) = index_of(&lower, &close, end) else { break };
        found.push(Element {
            tag: text[start..(end + 1).min(start + 4096)].to_vec(),
            inner: text[end + 1..finish.min(end + 1 + 4096)].to_vec(),
        });
        // Nested elements (NCX navPoints inside navPoints) are read too, each by its own first label.
        at = if nested { end + 1 } else { finish + close.len() };
    }
    found
}

fn first_inner(text: &[u16], name: &str) -> Vec<u16> {
    elements(text, name, false).into_iter().next().map(|element| element.inner).unwrap_or_default()
}

// An identifier that is an ISBN-10 or ISBN-13, as its digits; anything else (a UUID, a store id) is not.
static ISBN_START: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[[\s\x{feff}]--\x{85}]*(?:[uU][rR][nN]:)?[iI][sS][bB][nN][[\x3A\s\x{feff}]--\x{85}]*")
        .expect("a fixed pattern")
});
static ISBN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:97[89][0-9]{10}|[0-9]{9}[0-9X])$").expect("a fixed pattern"));

pub fn isbn_of(value: &str) -> Option<String> {
    let digits: String = ISBN_START
        .replace(value, "")
        .chars()
        .filter(|&c| c != '-' && !space(c))
        .map(|c| c.to_ascii_uppercase())
        .collect();
    ISBN.is_match(&digits).then_some(digits)
}

// A path inside an EPUB, resolved against the file that names it; outside links and paths leaving the package give
// None. The same rule as packagePath in src/shared/novel.ts, which the window uses for links between chapters.
fn package_path(base: &str, href: &str) -> Option<String> {
    let raw = href.split('#').next().unwrap_or_default().split('?').next().unwrap_or_default();
    let clean = percent_decoded(raw)?;
    let scheme = clean.split_once(':').is_some_and(|(start, _)| {
        start.starts_with(|c: char| c.is_ascii_alphabetic())
            && start.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
    });
    if clean.is_empty() || scheme {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    if !clean.starts_with('/') {
        let folders = base.split('/').collect::<Vec<_>>();
        parts = folders[..folders.len() - 1].iter().copied().filter(|part| !part.is_empty() && *part != ".").collect();
    }
    for part in clean.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

// As decodeURIComponent: None where it would throw (a bad escape, or escapes that are not UTF-8).
fn percent_decoded(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let hex = std::str::from_utf8(bytes.get(at + 1..at + 3)?).ok()?;
            if !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u8::from_str_radix(hex, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

// A whole word (as JavaScript's \b sees words: ASCII letters, digits and _) in a list of properties.
fn has_word(list: &str, word: &str) -> bool {
    let part = |c: Option<u8>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == b'_');
    list.match_indices(word).any(|(at, _)| {
        let bytes = list.as_bytes();
        !part(at.checked_sub(1).map(|before| bytes[before])) && !part(bytes.get(at + word.len()).copied())
    })
}

#[derive(Clone, Default)]
struct Item {
    href: String,
    kind: String,
    properties: String,
}

// Items by id in the order first named; a later item with the same id takes the place of the earlier one.
#[derive(Default)]
struct Manifest {
    items: Vec<Item>,
    places: HashMap<String, usize>,
}

impl Manifest {
    fn set(&mut self, id: String, item: Item) {
        match self.places.get(&id) {
            Some(&place) => self.items[place] = item,
            None => {
                self.places.insert(id, self.items.len());
                self.items.push(item);
            }
        }
    }

    fn get(&self, id: &str) -> Option<&Item> {
        self.places.get(id).map(|&place| &self.items[place])
    }
}

struct Book<'a> {
    path: &'a Path,
    index: Value,
}

impl Book<'_> {
    // A text file of the book, when it is there and no larger than the limit.
    fn read(&self, name: &str, limit: usize) -> Result<Option<Vec<u16>>, Failure> {
        let found = self.index["texts"].as_array().into_iter().flatten().find(|entry| entry["name"] == name);
        let Some(entry) = found.filter(|entry| entry["size"].as_u64().is_some_and(|size| size <= limit as u64)) else {
            return Ok(None);
        };
        let bytes = zip::entry(self.path, &self.index, entry)?;
        Ok(Some(units(&String::from_utf8_lossy(&bytes))))
    }

    // As above, but an empty file counts as none.
    fn read_some(&self, name: &str, limit: usize) -> Result<Option<Vec<u16>>, Failure> {
        Ok(self.read(name, limit)?.filter(|text| !text.is_empty()))
    }
}

fn read_epub(path: &Path) -> Result<Value, Failure> {
    let book = Book { path, index: zip::index(path, true)? };
    let container = book.read_some("META-INF/container.xml", PACKAGE_LIMIT)?;
    let rootfile = container.and_then(|container| tags(&container, "rootfile").into_iter().next());
    let opf_path = rootfile
        .and_then(|rootfile| attribute(&rootfile, "full-path"))
        .filter(|path| !path.is_empty())
        .ok_or("EPUB 缺少 container.xml 或套件檔")?;
    let opf = book.read_some(&opf_path, PACKAGE_LIMIT)?.ok_or("EPUB 套件檔無法讀取")?;
    let mut manifest = Manifest::default();
    for tag in tags(&opf, "item") {
        let id = attribute(&tag, "id").filter(|id| !id.is_empty());
        let href = attribute(&tag, "href").filter(|href| !href.is_empty());
        if let (Some(id), Some(href)) = (id, href) {
            let item = Item {
                href: package_path(&opf_path, &decode_entities(&href)).unwrap_or_default(),
                kind: attribute(&tag, "media-type").unwrap_or_default(),
                properties: attribute(&tag, "properties").unwrap_or_default(),
            };
            manifest.set(id, item);
        }
    }
    let spine: Vec<Item> = tags(&opf, "itemref")
        .iter()
        .filter_map(|tag| manifest.get(&attribute(tag, "idref").unwrap_or_default()).cloned())
        .filter(|item| !item.href.is_empty())
        .collect();
    let title = plain(&first_inner(&opf, "dc:title"));
    let author = units(&plain(&first_inner(&opf, "dc:creator")));
    let author = text(&author[..author.len().min(200)]);
    // R-390: the ISBN, when one of the identifiers is one ("urn:isbn:978…", "978-4-…", "ISBN 4…").
    let isbn = elements(&opf, "dc:identifier", false).iter().find_map(|element| isbn_of(&plain(&element.inner)));
    // The cover: an EPUB 3 item marked cover-image, else the EPUB 2 <meta name="cover" content="item id">.
    let cover_meta = tags(&opf, "meta").into_iter().find(|tag| attribute(tag, "name").as_deref() == Some("cover"));
    let cover =
        manifest.items.iter().find(|item| has_word(&item.properties, "cover-image")).cloned().or_else(|| {
            cover_meta.and_then(|tag| manifest.get(&attribute(&tag, "content").unwrap_or_default()).cloned())
        });
    // Chapter names from the EPUB 3 navigation document, else the EPUB 2 NCX.
    let mut names: HashMap<String, String> = HashMap::new();
    let nav = manifest.items.iter().find(|item| has_word(&item.properties, "nav"));
    if let Some(nav) = nav {
        if let Some(nav_text) = book.read_some(&nav.href, PACKAGE_LIMIT)? {
            for anchor in elements(&nav_text, "a", false) {
                let href = attribute(&anchor.tag, "href").filter(|href| !href.is_empty());
                let target = href.and_then(|href| package_path(&nav.href, &decode_entities(&href)));
                let label = plain(&anchor.inner);
                if let Some(target) = target.filter(|target| !target.is_empty() && !label.is_empty()) {
                    names.entry(target).or_insert(label);
                }
            }
        }
    }
    let ncx = manifest.items.iter().find(|item| item.kind == "application/x-dtbncx+xml");
    if let Some(ncx) = ncx.filter(|_| names.is_empty()) {
        if let Some(ncx_text) = book.read_some(&ncx.href, PACKAGE_LIMIT)? {
            for point in elements(&ncx_text, "navPoint", true) {
                let label = plain(&first_inner(&point.inner, "text"));
                let content = tags(&point.inner, "content").into_iter().next();
                let src = content.and_then(|content| attribute(&content, "src")).filter(|src| !src.is_empty());
                let target = src.and_then(|src| package_path(&ncx.href, &decode_entities(&src)));
                if let Some(target) = target.filter(|target| !target.is_empty() && !label.is_empty()) {
                    names.entry(target).or_insert(label);
                }
            }
        }
    }
    let html_kind = |kind: &str| kind.to_ascii_lowercase().contains("html");
    let html_name = |name: &str| {
        let name = name.to_ascii_lowercase();
        [".htm", ".html", ".xhtm", ".xhtml"].iter().any(|end| name.ends_with(end))
    };
    let mut chapters = Vec::new();
    let mut total = 0;
    for item in &spine {
        if !html_kind(&item.kind) && !html_name(&item.href) {
            continue;
        }
        let Some(html) = book.read(&item.href, MAX_TEXT)? else { continue };
        total += html.len();
        if total > MAX_TEXT {
            return Err("EPUB 內容超出限制".into());
        }
        let title = names.get(&item.href).cloned().unwrap_or_default();
        chapters.push(json!({ "title": title, "html": text(&html), "path": item.href }));
    }
    if chapters.is_empty() {
        return Err("EPUB 沒有可讀的章節".into());
    }
    // Pictures are served through the read-only archive stream, numbered in page order.
    let images: Vec<&Value> =
        book.index["images"].as_array().into_iter().flatten().map(|image| &image["name"]).collect();
    let mut found =
        json!({ "format": "epub", "title": title, "encoding": "utf-8", "chapters": chapters, "images": images });
    if !author.is_empty() {
        found["author"] = json!(author);
    }
    if let Some(isbn) = isbn {
        found["isbn"] = json!(isbn);
    }
    if let Some(cover) = cover.filter(|cover| !cover.href.is_empty()) {
        found["cover"] = json!(cover.href);
    }
    Ok(found)
}

// The first Markdown heading (R-623), lines ending as JavaScript's /m takes them.
static MARKDOWN_HEADING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$").expect("a fixed pattern"));

fn without_ending(name: &str, ending: &str) -> String {
    let cut = name.len().checked_sub(ending.len()).filter(|&cut| name.is_char_boundary(cut));
    match cut {
        Some(cut) if name[cut..].eq_ignore_ascii_case(ending) => name[..cut].to_owned(),
        _ => name.to_owned(),
    }
}

pub fn read(path: &Path) -> Result<Value, Failure> {
    let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".epub") {
        return read_epub(path);
    }
    if std::fs::metadata(path)?.len() > MAX_TEXT as u64 {
        return Err("文字檔超過 32 MB，無法開啟".into());
    }
    let (whole, encoding) = decode_text(&std::fs::read(path)?);
    if lower.ends_with(".md") {
        // R-399: one chapter holding the whole file; the headings inside are the Markdown's own. R-623: its first
        // heading names the chapter (a chapter file of a Markdown book reads "第一章 …", not "Part 1"). // i18n-ignore: an example in a comment
        let body = whole.replace("\r\n", "\n").replace('\r', "\n");
        let heading = body
            .split(['\n', '\u{2028}', '\u{2029}'])
            .find_map(|line| MARKDOWN_HEADING.captures(line).map(|found| found[1].to_owned()));
        return Ok(json!({
            "format": "txt",
            "markdown": true,
            "title": without_ending(&name, ".md"),
            "encoding": encoding,
            "chapters": [{ "title": heading.unwrap_or_default(), "text": body }],
        }));
    }
    let chapters: Vec<Value> = split_chapters(&whole)
        .into_iter()
        .map(|chapter| json!({ "title": chapter.title, "text": chapter.text }))
        .collect();
    Ok(json!({ "format": "txt", "title": without_ending(&name, ".txt"), "encoding": encoding, "chapters": chapters }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf8_byte_order_marks_and_shift_jis() {
        assert_eq!(decode_text("第一章　始まり\n本文".as_bytes()).1, "utf-8"); // i18n-ignore: sample text
        let mut utf16 = vec![0xff, 0xfe];
        utf16.extend("こんにちは".encode_utf16().flat_map(u16::to_le_bytes));
        assert_eq!(decode_text(&utf16), ("こんにちは".to_owned(), "utf-16le"));
        // 「こんにちは、世界。」 in Shift_JIS. // i18n-ignore: sample text
        let sjis = [
            0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd, 0x81, 0x41, 0x90, 0xa2, 0x8a, 0x45, 0x81, 0x42,
        ];
        // i18n-ignore: sample text
        assert_eq!(decode_text(&sjis), ("こんにちは、世界。".to_owned(), "shift_jis"));
    }

    // R-656: books in each East Asian encoding are read in their own; GBK used to be taken for EUC-KR.
    #[test]
    fn tells_the_east_asian_encodings_apart() {
        let simplified = [
            "第一章 回家\n天色渐渐暗了下来，他一个人走在回家的路上。街边的小店已经开始点灯，空气里有饭菜的香味。", // i18n-ignore: sample text
            "她说：“我们明天一起去学校吧，老师说要开会。”我点了点头，心里却在想昨天发生的事情。", // i18n-ignore: sample text
            "这本书讲的是一个少年离开家乡，在大城市里努力工作，最后找到自己梦想的故事。", // i18n-ignore: sample text
            "公司今年的收入比去年增加了不少，但是成本也在上升，所以大家都觉得压力很大。", // i18n-ignore: sample text
            // Without the characters EUC-KR cannot read (上, 生, 少…), which alone used to keep it from Korean.
            "天渐渐暗了下来，他一个人走在回家的路。街边的小店已经开始点灯，空气里有饭菜的香味。她说我们明天一起去学校吧，老师说要开会。", // i18n-ignore: sample text
            "这本书讲的是一个年离开家乡，在大城市里努力工作，最后找到自己梦想的故事。公司今年的收入比去年增加了不，但是成本也在。", // i18n-ignore: sample text
        ];
        let traditional = "第一章 回家\n天色漸漸暗了下來，他一個人走在回家的路上。街邊的小店已經開始點燈。"; // i18n-ignore: sample text
        let japanese =
            "第一章　帰り道\n空はだんだん暗くなって、彼は一人で家への道を歩いていた。店の灯りがともり始めた。"; // i18n-ignore: sample text
        let korean = "제1장 집으로\n하늘이 점점 어두워지고, 그는 혼자서 집으로 가는 길을 걷고 있었다. 가게에 불이 켜지기 시작했다."; // i18n-ignore: sample text
        let guess = |text: &str, encoding: &'static Encoding| {
            let bytes = encoding.encode(text).0;
            let (read, name) = decode_text(&bytes);
            assert_eq!(read, text, "{name}");
            name
        };
        for text in simplified {
            assert_eq!(guess(text, GBK), "gbk", "{text}");
        }
        assert_eq!(guess(traditional, BIG5), "big5");
        assert_eq!(guess(japanese, SHIFT_JIS), "shift_jis");
        assert_eq!(guess(japanese, EUC_JP), "euc-jp");
        assert_eq!(guess(korean, EUC_KR), "euc-kr");
        // i18n-ignore: sample text
        assert_eq!(guess(&format!("{korean} 서울(漢陽)의 학교(學校)에 갔다."), EUC_KR), "euc-kr", "a little Hanja");
    }

    #[test]
    fn cuts_chapters_at_headings_and_long_texts_into_parts() {
        let chapters = split_chapters(
            // i18n-ignore: sample text
            "前書き\n\n第一章　出会い\n本文一\n\n第2話 再会\n本文二\nChapter 3\n本文三\n第一章は良い章だった。",
        );
        let titles: Vec<&str> = chapters.iter().map(|chapter| chapter.title.as_str()).collect(); // i18n-ignore: sample text
        assert_eq!(titles, ["", "第一章　出会い", "第2話 再会", "Chapter 3"]); // i18n-ignore: sample text
        assert!(chapters[3].text.contains("第一章は良い章だった"), "a sentence is not a heading"); // i18n-ignore: sample text
        let long = split_chapters(&format!("{}\n\n", "あ".repeat(80)).repeat(1000));
        assert!(long.len() >= 3 && long.iter().all(|part| part.text.encode_utf16().count() <= 25000));
    }

    #[test]
    fn counts_and_trims_as_javascript() {
        // A character outside the BMP counts as two: 20 fit the 40 after a heading, 21 do not.
        assert!(is_heading(&format!("第1章 {}", "😀".repeat(19)))); // i18n-ignore: sample text
        assert!(!is_heading(&format!("第1章 {}", "😀".repeat(21)))); // i18n-ignore: sample text
                                                                     // U+FEFF is white space to JavaScript, U+0085 is not.
        assert_eq!(trim("\u{feff} 第一章 \u{feff}"), "第一章"); // i18n-ignore: sample text
        assert_eq!(trim("\u{85}x"), "\u{85}x");
        assert!(is_heading("Chapter\u{feff}7") && !is_heading("Chapter\u{85}7"));
    }

    #[test]
    fn reads_isbns_entities_and_package_paths() {
        assert_eq!(isbn_of("ISBN 4-06-123456-X").as_deref(), Some("406123456X"));
        assert_eq!(isbn_of("urn:isbn:978-4-06-123456-7").as_deref(), Some("9784061234567"));
        assert_eq!(isbn_of("urn:uuid:5e1f"), None);
        assert_eq!(isbn_of("12345"), None);
        assert_eq!(
            decode_entities("A &amp; B &#x1F600;&#128512; &AMP; &unknown; &#0; &#x110000;"),
            "A & B 😀😀 & &unknown; &#0; &#x110000;"
        );
        // Half a character, which JavaScript would keep, is read as U+FFFD.
        assert_eq!(decode_entities("&#55357;"), "\u{fffd}");
        assert_eq!(package_path("OEBPS/text/ch1.xhtml", "../img/a.png").as_deref(), Some("OEBPS/img/a.png"));
        assert_eq!(package_path("OEBPS/ch1.xhtml", "../../../etc/passwd"), None);
        assert_eq!(package_path("OEBPS/ch1.xhtml", "https://example.com/a.png"), None);
        assert_eq!(package_path("OEBPS/ch1.xhtml", "c%E3%81%82.xhtml#x").as_deref(), Some("OEBPS/cあ.xhtml"));
        assert_eq!(package_path("OEBPS/ch1.xhtml", "c%E3%81.xhtml"), None);
        assert_eq!(package_path("OEBPS/ch1.xhtml", "c%zz.xhtml"), None);
    }
}
