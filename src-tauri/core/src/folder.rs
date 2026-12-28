// Folders as the backend sees them: what is directly inside, and whether a path stays inside its root without
// following a link. Everything here only reads.
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

use crate::host::Failure;

const HIDDEN: u32 = 0x2;
const SYSTEM: u32 = 0x4;
pub const REPARSE_POINT: u32 = 0x400;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    File,
    Folder,
    /// A symbolic link, a junction or any other reparse point: never followed.
    Link,
}

pub struct Entry {
    pub name: String,
    pub kind: Kind,
    /// Hidden or system, from the listing itself.
    pub hidden: bool,
    pub size: u64,
    /// Its last change in milliseconds, as Node gives it; from the listing too.
    pub modified: f64,
}

/// The `\\?\` form. Without it Windows drops dots and spaces at the end of a name, which would be another folder, and
/// some calls refuse long paths.
pub fn exact(path: &Path) -> PathBuf {
    let text = path.to_string_lossy().replace('/', "\\");
    if text.starts_with(r"\\?\") || text.starts_with(r"\\.\") {
        return text.into();
    }
    // A drive's own folder keeps its backslash; an empty last part would be a name of its own here.
    let text = if text.ends_with(":\\") { &text } else { text.trim_end_matches('\\') };
    match text.strip_prefix(r"\\") {
        Some(share) => format!(r"\\?\UNC\{share}").into(),
        None => format!(r"\\?\{text}").into(),
    }
}

// How paths are compared: as Windows does, without regard to case.
pub fn key(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\").to_lowercase();
    text.trim_end_matches('\\').to_string()
}

/// Where a path is, without links.
pub fn real(path: &Path) -> std::io::Result<PathBuf> {
    let text = std::fs::canonicalize(exact(path))?.to_string_lossy().into_owned();
    Ok(match text.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}").into(),
        None => text.strip_prefix(r"\\?\").unwrap_or(&text).into(),
    })
}

/// Whether a path is the folder or something below it.
pub fn within(folder: &Path, path: &Path) -> bool {
    let (folder, path) = (key(folder), key(path));
    path.strip_prefix(&folder).is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
}

/// The path from a folder to something inside it; None when it is not inside.
pub fn below(folder: &Path, path: &Path) -> Option<PathBuf> {
    let mut parts = path.components();
    let same = |part: Component| parts.next().is_some_and(|other| key(part.as_ref()) == key(other.as_ref()));
    folder.components().all(same).then(|| parts.as_path().to_path_buf())
}

/// The same with the separator the records use.
pub fn relative(folder: &Path, path: &Path) -> String {
    below(folder, path).unwrap_or_else(|| path.to_path_buf()).to_string_lossy().replace('\\', "/")
}

/// There is no such file or folder. Windows' own codes: a share that dropped is also ErrorKind::NotFound, but says nothing
/// about what is there.
pub fn gone(error: &std::io::Error) -> bool {
    const FILE_NOT_FOUND: i32 = 2;
    const PATH_NOT_FOUND: i32 = 3;
    const INVALID_NAME: i32 = 123;
    const BAD_PATHNAME: i32 = 161;
    const NOT_A_DIRECTORY: i32 = 267;
    matches!(
        error.raw_os_error(),
        Some(FILE_NOT_FOUND | PATH_NOT_FOUND | INVALID_NAME | BAD_PATHNAME | NOT_A_DIRECTORY)
    )
}

/// Every part below the trusted root is checked, and the root itself must not be reached through a link.
pub fn safe_path(root: &Path, below: &Path) -> Result<(), Failure> {
    only_names(below)?;
    not_linked(root)?;
    safe_below(root, below)
}

fn only_names(below: &Path) -> Result<(), Failure> {
    if !below.components().all(|part| matches!(part, Component::Normal(_))) {
        return Err("路徑超出受管範圍".into());
    }
    Ok(())
}

/// The root is where its path says: no link is on the way to it.
pub fn not_linked(root: &Path) -> Result<(), Failure> {
    if key(&real(root)?) != key(root) {
        return Err("不跟隨符號連結或 junction".into());
    }
    Ok(())
}

/// `safe_path` for the many names of one listing, whose root `not_linked` was asked about just before.
pub fn safe_below(root: &Path, below: &Path) -> Result<(), Failure> {
    only_names(below)?;
    let mut current = root.to_path_buf();
    for part in below.components() {
        current.push(part);
        match std::fs::symlink_metadata(exact(&current)) {
            Ok(meta) if meta.file_type().is_symlink() => return Err("不跟隨符號連結或 junction".into()),
            Ok(_) => {}
            Err(error) if gone(&error) => return Ok(()),
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

/// The same for the whole path of something inside the root.
pub fn check(root: &Path, path: &Path) -> Result<(), Failure> {
    safe_path(root, &below(root, path).ok_or("路徑超出受管範圍")?)
}

fn entry(found: std::fs::DirEntry) -> std::io::Result<Entry> {
    // The listing carries the attributes; this opens nothing and follows no link.
    let meta = found.metadata()?;
    let attributes = meta.file_attributes();
    let kind = if attributes & REPARSE_POINT != 0 {
        Kind::Link
    } else if meta.is_dir() {
        Kind::Folder
    } else {
        Kind::File
    };
    let name = found.file_name().to_string_lossy().into_owned();
    let modified = crate::zip::modified_ms(&meta).unwrap_or(0.0);
    Ok(Entry { name, kind, hidden: attributes & (HIDDEN | SYSTEM) != 0, size: meta.len(), modified })
}

/// What is directly inside a folder, in the order Windows lists it.
pub fn list(folder: &Path) -> std::io::Result<impl Iterator<Item = std::io::Result<Entry>>> {
    Ok(std::fs::read_dir(exact(folder))?.map(|found| found.and_then(entry)))
}

/// A small text file inside a folder; None when it is missing, too big, a link or unreadable.
pub fn small_text(root: &Path, below: &str, most: u64) -> Option<String> {
    small_file(root, below, most).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

pub fn small_file(root: &Path, below: &str, most: u64) -> Option<Vec<u8>> {
    safe_path(root, Path::new(below)).ok()?;
    read_small(&root.join(below), most)
}

/// The whole of a file that is not over `most` bytes, even if it grows meanwhile.
pub fn read_small(file: &Path, most: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    // Asked before it is opened: opening a device or a pipe could wait for ever.
    if !std::fs::metadata(exact(file)).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(exact(file)).ok()?.take(most + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= most).then_some(bytes)
}

/// Whether a name ends in one of these (".exe"), whatever its case.
pub fn ends(name: &str, endings: &[&str]) -> bool {
    let name = name.as_bytes();
    endings.iter().any(|ending| {
        name.len() >= ending.len() && name[name.len() - ending.len()..].eq_ignore_ascii_case(ending.as_bytes())
    })
}

/// Whether a name starts with one of these, whatever its case.
pub fn starts(name: &str, beginnings: &[&str]) -> bool {
    let name = name.as_bytes();
    beginnings
        .iter()
        .any(|start| name.len() >= start.len() && name[..start.len()].eq_ignore_ascii_case(start.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dropped_share_is_not_a_missing_folder() {
        const BAD_NETWORK_PATH: i32 = 53;
        assert!(gone(&std::io::Error::from_raw_os_error(3)));
        assert!(!gone(&std::io::Error::from_raw_os_error(BAD_NETWORK_PATH)));
    }
}
