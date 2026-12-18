// What a file really is, from its first bytes (R-646): players report only "cannot decode", which hides disguised files.
use std::io::Read;
use std::path::Path;

use crate::folder::exact;
use crate::host::Failure;

/// The request "probeFile": zip, rar, 7z, gzip, html, empty, media or unknown.
pub fn probe(path: &Path) -> Result<&'static str, Failure> {
    let mut head = [0u8; 16];
    let mut file = std::fs::File::open(exact(path))?;
    let mut read = 0;
    while read < head.len() {
        let more = file.read(&mut head[read..])?;
        if more == 0 {
            break;
        }
        read += more;
    }
    let head = &head[..read];
    let starts = |prefix: &[u8]| head.starts_with(prefix);
    Ok(if head.is_empty() {
        "empty"
    } else if starts(&[0x50, 0x4b, 0x03, 0x04]) {
        "zip"
    } else if starts(b"Rar!") {
        "rar"
    } else if starts(&[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) {
        "7z"
    } else if starts(&[0x1f, 0x8b]) {
        "gzip"
    } else if markup(head) {
        "html"
    } else if head.get(4..8) == Some(b"ftyp")
        || starts(&[0x1a, 0x45, 0xdf, 0xa3])
        || [&b"RIFF"[..], b"OggS", b"FLV\x01", b"fLaC", b"ID3\x03", b"ID3\x04"].iter().any(|magic| starts(magic))
    {
        "media"
    } else {
        "unknown"
    })
}

/// `^\s*<(!doctype|html|\?xml)` without regard to case, over the bytes read as Latin-1.
fn markup(head: &[u8]) -> bool {
    // JavaScript's \s in Latin-1: tab to carriage return, space, no-break space.
    let rest: Vec<u8> = head.iter().copied().skip_while(|b| matches!(b, 0x09..=0x0d | 0x20 | 0xa0)).collect();
    let Some(after) = rest.strip_prefix(b"<") else { return false };
    let lower: Vec<u8> = after.iter().map(u8::to_ascii_lowercase).collect();
    [&b"!doctype"[..], b"html", b"?xml"].iter().any(|word| lower.starts_with(word))
}

/// The request "isFile": whether a path is a file now (a program chosen in the settings).
pub fn is_file(path: &Path) -> bool {
    std::fs::metadata(exact(path)).is_ok_and(|meta| meta.is_file())
}
