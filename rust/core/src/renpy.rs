// R-384: a Ren'Py game shipped without options.rpy still carries config.save_directory in its compiled script
// (game/options.rpyc), either loose or inside an .rpa archive. Everything here only reads: the .rpa index and one small
// script are read with fixed size limits, nothing is unpacked to disk, and anything unexpected gives None.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use crate::folder::{self, ends, Kind};
use crate::packed::unpack;

const SCRIPT_LIMIT: u64 = 1024 * 1024;
const INDEX_LIMIT: u64 = 8 * 1024 * 1024;
const UNPACKED_LIMIT: usize = 16 * 1024 * 1024;
const MOST_ARCHIVES: usize = 20;
const LONGEST_NAME: usize = 1024;
const MOST_STEPS: usize = 1_000_000;
const KEY: &str = "config.save_directory";

fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize
}

// The quoted text that starts here, of 1 to `most` characters.
fn quoted(text: &str, most: usize, refused: impl Fn(char) -> bool) -> Option<&str> {
    let quote = text.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let rest = &text[1..];
    let end = rest.find(|c: char| matches!(c, '"' | '\'') || refused(c))?;
    let inside = &rest[..end];
    (rest[end..].starts_with(quote) && (1..=most).contains(&inside.chars().count())).then_some(inside)
}

fn assigned(text: &str, read: impl Fn(&str) -> Option<&str>) -> Option<String> {
    text.match_indices(KEY).find_map(|(at, _)| {
        read(text[at + KEY.len()..].trim_start().strip_prefix('=')?.trim_start()).map(str::to_string)
    })
}

/// `config.save_directory = "Name-123"` in a script's source. Either quote may end the name.
pub fn setting(source: &str) -> Option<String> {
    assigned(source, |value| {
        let rest = value.strip_prefix(['"', '\''])?;
        let end = rest.find(['"', '\'', '\r', '\n'])?;
        (end > 0 && rest[end..].starts_with(['"', '\''])).then_some(&rest[..end])
    })
}

// A compiled script holds the setting as a source string (a Python block), or the name of a `define` followed by its
// quoted value a little further on.
fn compiled_setting(text: &str) -> Option<String> {
    let direct = |value: &str| quoted(value, 200, |c| matches!(c, '\\' | '\r' | '\n' | '\0')).map(str::len);
    if let Some(name) = assigned(text, |value| direct(value).map(|length| &value[1..1 + length])) {
        return Some(name);
    }
    let after = &text[text.find(KEY)? + KEY.len()..];
    let end = after.char_indices().nth(300).map_or(after.len(), |(at, _)| at);
    let near = &after[..end];
    near.match_indices(['"', '\''])
        .find_map(|(at, _)| quoted(&near[at..], 200, |c| c == '\\' || c < ' '))
        .map(str::to_string)
}

// The pickled script of a .rpyc: "RENPY RPC2" with a slot table (slot 1 is the script), or a bare zlib stream.
fn script_setting(bytes: &[u8]) -> Option<String> {
    let mut data = bytes;
    if bytes.starts_with(b"RENPY RPC2") {
        let mut script = None;
        for slot in bytes[10..].as_chunks::<12>().0.iter().take(16) {
            match u32_at(slot, 0) {
                0 => break,
                1 => {
                    let start = u32_at(slot, 4);
                    script = start.checked_add(u32_at(slot, 8)).and_then(|end| bytes.get(start..end)).or(script);
                }
                _ => {}
            }
        }
        data = script?;
    }
    let script = unpack(data, true, UNPACKED_LIMIT)?;
    // Only the text around the setting is needed; each byte is one character (Latin-1).
    let at = script.windows(KEY.len()).position(|part| part == KEY.as_bytes())?;
    compiled_setting(&script[at..].iter().map(|&byte| char::from(byte)).collect::<String>())
}

/// config.save_directory out of options.rpyc, loose in game/ or inside one of its .rpa archives.
pub fn save_folder(root: &Path) -> Option<String> {
    // A link on the way there stops the search, archives included.
    folder::safe_path(root, Path::new("game/options.rpyc")).ok()?;
    let loose = folder::small_file(root, "game/options.rpyc", SCRIPT_LIMIT);
    if let Some(name) = loose.and_then(|bytes| script_setting(&bytes)) {
        return Some(name);
    }
    let mut archives: Vec<String> = folder::list(&root.join("game"))
        .ok()?
        .collect::<Result<Vec<_>, _>>()
        .ok()?
        .into_iter()
        .filter(|entry| entry.kind == Kind::File && ends(&entry.name, &[".rpa"]))
        .map(|entry| entry.name)
        .collect();
    archives.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    archives.iter().take(MOST_ARCHIVES).find_map(|name| from_archive(root, &format!("game/{name}")))
}

// A hexadecimal number, up to what follows it.
fn hex(text: Option<&str>) -> Option<u64> {
    let text = text?;
    let end = text.find(|c: char| !c.is_ascii_hexdigit()).unwrap_or(text.len());
    u64::from_str_radix(&text[..end], 16).ok().filter(|number| *number < 1 << 53)
}

fn from_archive(root: &Path, below: &str) -> Option<String> {
    folder::safe_path(root, Path::new(below)).ok()?;
    let mut file = File::open(folder::exact(&root.join(below))).ok()?;
    let size = file.metadata().ok()?.len();
    let mut head = Vec::new();
    (&mut file).take(64).read_to_end(&mut head).ok()?;
    let head = String::from_utf8_lossy(&head).into_owned();
    let mut parts = head.split('\n').next()?.split(' ');
    // RPA-3.0 <index offset in hex> <key in hex>; RPA-2.0 has the offset only and no key.
    let version = parts.next()?;
    let offset = hex(parts.next())?;
    let key = match version {
        "RPA-3.0" => hex(parts.next())?,
        "RPA-2.0" => 0,
        _ => return None,
    };
    if offset == 0 || offset >= size || size - offset > INDEX_LIMIT {
        return None;
    }
    let mut read = |at: u64, length: u64| {
        let mut bytes = vec![0; length as usize];
        file.seek(SeekFrom::Start(at)).ok()?;
        file.read_exact(&mut bytes).ok()?;
        Some(bytes)
    };
    let index = unpack(&read(offset, size - offset)?, true, UNPACKED_LIMIT)?;
    let (start, length) = index_entry(&index, |name| {
        ends(name, &["options.rpyc"]) && matches!(name.as_bytes().iter().nth_back(12), None | Some(b'/' | b'\\'))
    })?;
    // Offsets and lengths are stored XOR the key, as 32-bit numbers, in version 3.
    let plain = |number: i64| u64::from(number as u32 ^ key as u32);
    let (start, length) = (plain(start), plain(length));
    if length > SCRIPT_LIMIT || start + length > size {
        return None;
    }
    script_setting(&read(start, length)?)
}

// A value of a pickle. Lists and dictionaries live in `Pickle::made` and may be named more than once.
#[derive(Clone, Copy)]
enum Item {
    Nothing,
    Number(i64),
    Text { start: usize, end: usize },
    List(usize),
    Dictionary(usize),
}

struct Pickle<'a> {
    bytes: &'a [u8],
    at: usize,
    stack: Vec<Item>,
    marks: Vec<usize>,
    // A dictionary is its keys and values in turn.
    made: Vec<Vec<Item>>,
}

impl Pickle<'_> {
    // The place of the next bytes.
    fn skip(&mut self, count: usize) -> Option<(usize, usize)> {
        let start = self.at;
        self.at = start.checked_add(count).filter(|end| *end <= self.bytes.len())?;
        Some((start, self.at))
    }

    // An unsigned number of 1, 2 or 4 bytes.
    fn number(&mut self, size: usize) -> Option<usize> {
        let (start, end) = self.skip(size)?;
        Some(self.bytes[start..end].iter().rev().fold(0, |number, &byte| number << 8 | usize::from(byte)))
    }

    fn text(&mut self, length_size: usize) -> Option<Item> {
        let length = self.number(length_size)?;
        let (start, end) = self.skip(length)?;
        Some(Item::Text { start, end })
    }

    fn long(&mut self, length_size: usize) -> Option<Item> {
        let length = self.number(length_size)?;
        // Offsets and lengths fit in 8 bytes; a longer number is not an index.
        if length > 8 {
            return None;
        }
        let (start, end) = self.skip(length)?;
        let negative = end > start && self.bytes[end - 1] & 0x80 != 0;
        let mut whole = [if negative { 0xff } else { 0 }; 8];
        whole[..length].copy_from_slice(&self.bytes[start..end]);
        Some(Item::Number(i64::from_le_bytes(whole)))
    }

    fn pop(&mut self) -> Item {
        self.stack.pop().unwrap_or(Item::Nothing)
    }

    fn top(&self) -> Item {
        self.stack.last().copied().unwrap_or(Item::Nothing)
    }

    fn make(&mut self, items: Vec<Item>) -> usize {
        self.made.push(items);
        self.made.len() - 1
    }

    fn from(&mut self, start: usize) -> Vec<Item> {
        self.stack.split_off(start.min(self.stack.len()))
    }

    fn from_mark(&mut self) -> Vec<Item> {
        let start = self.marks.pop().unwrap_or(self.stack.len());
        self.from(start)
    }

    fn list(&self) -> Option<usize> {
        if let Item::List(at) = self.top() {
            Some(at)
        } else {
            None
        }
    }

    fn dictionary(&self) -> Option<usize> {
        if let Item::Dictionary(at) = self.top() {
            Some(at)
        } else {
            None
        }
    }
}

// Just enough of the pickle format (the protocol 0–3 codes Ren'Py writes) to read one entry of an archive index
// { name: [(offset, length, prefix)] }: the first that is wanted. Anything else, or any malformed input, gives None.
fn index_entry(bytes: &[u8], wanted: impl Fn(&str) -> bool) -> Option<(i64, i64)> {
    const EMPTY: Item = Item::Text { start: 0, end: 0 };
    let mut pickle = Pickle { bytes, at: 0, stack: Vec::new(), marks: Vec::new(), made: Vec::new() };
    let mut memo = std::collections::HashMap::new();
    for _ in 0..MOST_STEPS {
        match pickle.number(1)? as u8 {
            0x80 => {
                pickle.skip(1)?;
            }
            b'}' => {
                let at = pickle.make(Vec::new());
                pickle.stack.push(Item::Dictionary(at));
            }
            b']' | b')' => {
                let at = pickle.make(Vec::new());
                pickle.stack.push(Item::List(at));
            }
            b'(' => pickle.marks.push(pickle.stack.len()),
            code @ (b'q' | b'r') => {
                let name = pickle.number(if code == b'q' { 1 } else { 4 })?;
                memo.insert(name, pickle.top());
            }
            code @ (b'h' | b'j') => {
                let name = pickle.number(if code == b'h' { 1 } else { 4 })?;
                pickle.stack.push(memo.get(&name).copied().unwrap_or(Item::Nothing));
            }
            code @ (b'X' | b'T' | b'U') => {
                let item = pickle.text(if code == b'U' { 1 } else { 4 })?;
                pickle.stack.push(item);
            }
            code @ (b'C' | b'B') => {
                pickle.text(if code == b'C' { 1 } else { 4 })?;
                pickle.stack.push(EMPTY);
            }
            code @ (b'K' | b'M') => {
                let number = pickle.number(if code == b'K' { 1 } else { 2 })?;
                pickle.stack.push(Item::Number(number as i64));
            }
            b'J' => {
                let number = pickle.number(4)? as u32 as i32;
                pickle.stack.push(Item::Number(number.into()));
            }
            code @ (0x8a | 0x8b) => {
                let item = pickle.long(if code == 0x8a { 1 } else { 4 })?;
                pickle.stack.push(item);
            }
            b'c' => {
                // A global (the empty bytes prefix is written as _codecs.encode): the call that follows yields an empty
                // value.
                for _ in 0..2 {
                    while pickle.number(1)? != 10 {}
                }
                pickle.stack.push(EMPTY);
            }
            b'R' => {
                pickle.pop();
                pickle.pop();
                pickle.stack.push(EMPTY);
            }
            code @ 0x85..=0x87 => {
                let items = pickle.from(pickle.stack.len().saturating_sub(usize::from(code - 0x84)));
                let at = pickle.make(items);
                pickle.stack.push(Item::List(at));
            }
            b't' | b'l' => {
                let items = pickle.from_mark();
                let at = pickle.make(items);
                pickle.stack.push(Item::List(at));
            }
            b'a' => {
                let item = pickle.pop();
                let at = pickle.list()?;
                pickle.made[at].push(item);
            }
            b'e' => {
                let items = pickle.from_mark();
                let at = pickle.list()?;
                pickle.made[at].extend(items);
            }
            b's' => {
                let (value, key) = (pickle.pop(), pickle.pop());
                let at = pickle.dictionary()?;
                pickle.made[at].extend([key, value]);
            }
            b'u' => {
                let mut items = pickle.from_mark();
                let at = pickle.dictionary()?;
                items.truncate(items.len() / 2 * 2);
                pickle.made[at].extend(items);
            }
            b'0' => {
                pickle.pop();
            }
            b'N' => pickle.stack.push(Item::Nothing),
            b'.' => {
                let at = pickle.dictionary()?;
                return entry_of(&pickle, at, wanted);
            }
            _ => return None,
        }
    }
    None
}

// A name set twice keeps its last value. One text can be the key of millions of pairs in a crafted file, so long ones are
// not read and nothing is kept for each.
fn entry_of(pickle: &Pickle, dictionary: usize, wanted: impl Fn(&str) -> bool) -> Option<(i64, i64)> {
    let mut found: Option<(&[u8], usize)> = None;
    for pair in pickle.made[dictionary].as_chunks::<2>().0 {
        let (Item::Text { start, end }, Item::List(list)) = (pair[0], pair[1]) else { continue };
        if end - start > LONGEST_NAME {
            continue;
        }
        let name = &pickle.bytes[start..end];
        match &mut found {
            Some((first, last)) if *first == name => *last = list,
            None if wanted(&String::from_utf8_lossy(name)) => found = Some((name, list)),
            _ => {}
        }
    }
    pickle.made[found?.1].iter().find_map(|entry| match entry {
        Item::List(entry) => match pickle.made[*entry][..] {
            [Item::Number(start), Item::Number(length), ..] => Some((start, length)),
            _ => None,
        },
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // { name: [(5, 6)], name: [(5, 6)], … } with the name and its value written once.
    fn repeated(name: &str, pairs: usize) -> Vec<u8> {
        let mut index = b"\x80\x02X".to_vec();
        index.extend((name.len() as u32).to_le_bytes());
        index.extend(name.as_bytes());
        index.extend(b"q\x000](K\x05K\x06\x86eq\x010}(");
        index.extend(b"h\x00h\x01".repeat(pairs));
        index.extend(b"u.");
        index
    }

    #[test]
    fn a_name_used_for_every_entry_is_not_copied_each_time() {
        let script = |name: &str| name.ends_with("options.rpyc");
        assert_eq!(index_entry(&repeated("game/options.rpyc", 100_000), script), Some((5, 6)));
        let long = "x".repeat(8 << 20) + "/options.rpyc";
        assert_eq!(index_entry(&repeated(&long, 400_000), script), None);
    }
}
