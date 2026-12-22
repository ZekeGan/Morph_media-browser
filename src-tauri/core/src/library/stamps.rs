// Whether anything changed on the disk since the last scan, told by the times Windows keeps (R-700): coming back to the
// window then costs one look at each folder and record instead of a scan. Not seen: a change inside a subfolder of a
// game, or of another folder that the scan does not list. The scan at the start and the one asked for by hand see those.
use std::collections::HashMap;
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Path, PathBuf, Prefix};

use windows::core::HSTRING;
use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeInformationW};

use super::record_files::{data_dir, legacy_data_dir, FOLDER_FILE};
use crate::folder::exact;

/// The last change and the size of a file, the last change of a folder; None when it is not there.
type Seen = Option<(u64, u64)>;

pub type Stamp = (PathBuf, Seen);

/// How many places are looked at at the same time.
const TOGETHER: usize = 16;

fn seen(path: &Path) -> Seen {
    let meta = std::fs::symlink_metadata(exact(path)).ok()?;
    Some((meta.last_write_time(), if meta.is_dir() { 0 } else { meta.len() }))
}

pub fn of(path: PathBuf) -> Stamp {
    let now = seen(&path);
    (path, now)
}

/// A folder's record.
pub fn of_record(dir: &Path) -> Vec<Stamp> {
    let mut found = vec![of(data_dir(dir).join(FOLDER_FILE))];
    if found[0].1.is_none() {
        found.push(of(legacy_data_dir(dir).join(FOLDER_FILE)));
    }
    found
}

/// A folder and its record.
pub fn of_folder(dir: &Path) -> Vec<Stamp> {
    let mut found = of_record(dir);
    found.push(of(dir.into()));
    found
}

#[derive(Default)]
pub struct Stamps(HashMap<PathBuf, Seen>);

impl Stamps {
    /// Taken before the place is read, so a change made meanwhile is still seen as one. The first one of a place counts.
    pub fn add(&mut self, stamps: impl IntoIterator<Item = Stamp>) {
        for (path, seen) in stamps {
            self.0.entry(path).or_insert(seen);
        }
    }

    /// The place was read again.
    pub fn renew(&mut self, stamps: impl IntoIterator<Item = Stamp>) {
        self.0.extend(stamps);
    }

    pub fn unchanged(&self) -> bool {
        let places: Vec<_> = self.0.iter().collect();
        let same = |part: &[(&PathBuf, &Seen)]| part.iter().all(|(path, before)| seen(path) == **before);
        std::thread::scope(|scope| {
            let parts = places.chunks(places.len().div_ceil(TOGETHER).max(1));
            let running: Vec<_> = parts.map(|part| scope.spawn(move || same(part))).collect();
            running.into_iter().all(|part| part.join().unwrap_or(false))
        })
    }
}

/// Whether a folder's time changes with what is put into it or taken away: so on NTFS and ReFS, not on exFAT or FAT, and
/// a network share does not say what it really is.
pub fn keeps_times(root: &Path) -> bool {
    const REMOTE: u32 = 4;
    let Some(Component::Prefix(prefix)) = root.components().next() else { return false };
    let Prefix::Disk(letter) = prefix.kind() else { return false };
    let drive = HSTRING::from(format!("{}:\\", letter as char));
    let mut name = [0u16; 16];
    // SAFETY: both only read the zero-ended text, and the second writes at most the length of `name`.
    let known = unsafe {
        GetDriveTypeW(&drive) != REMOTE
            && GetVolumeInformationW(&drive, None, None, None, None, Some(&mut name)).is_ok()
    };
    let name = String::from_utf16_lossy(&name);
    known && matches!(name.trim_end_matches('\0'), "NTFS" | "ReFS")
}
