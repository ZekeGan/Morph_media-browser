// R-646: the bytes of a file the page plays or shows, by HTTP range. The media server has checked the file
// (media_server/http.rs) and sends the bytes on a part at a time, as the page reads them.
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;

use regex::Regex;
use serde_json::{json, Value};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};

use crate::folder::{exact, REPARSE_POINT};
use crate::host::Failure;

/// The most bytes one read gives.
pub const PART: u64 = 1024 * 1024;
// JavaScript's Number.MAX_SAFE_INTEGER: the old reader refused a range past it.
const SAFE: f64 = 9_007_199_254_740_991.0;

// The file is opened again for every part, so a link put in its place is refused (the link itself is opened, not what
// it points to), and its identity (its disk and its number there) says it is still the file the backend checked. A file
// still being written keeps its identity, so it plays on as it grows.
/// Opens a regular file without following reparse points/symlinks.
pub fn open_safe(path: &Path) -> Result<File, Failure> {
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let file = OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(exact(path))?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & REPARSE_POINT != 0 {
        return Err("不是檔案".into());
    }
    Ok(file)
}

fn opened(path: &Path) -> Result<(File, String), Failure> {
    let file = open_safe(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is open for as long as `file` lives, and `info` is written by the call alone.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }.map_err(|error| Failure {
        message: error.message(),
        system: true,
        gone: false,
    })?;
    let identity = format!("{:x}-{:x}-{:x}", info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow);
    Ok((file, identity))
}

/// The size of the file, its identity, and which bytes a Range header asks for: {size, identity, status, start, end}
/// with the end included; status 416 when the header cannot be met.
pub fn range(path: &Path, header: Option<&str>) -> Result<Value, Failure> {
    let (file, identity) = opened(path)?;
    let size = file.metadata()?.len();
    let mut answer = match header.map(|header| wanted(size, header)) {
        None => {
            let end: i64 = if size == 0 { -1 } else { i64::try_from(size - 1).unwrap_or(i64::MAX) };
            json!({ "status": 200, "start": 0, "end": end })
        }
        Some(Some((start, end))) => json!({ "status": 206, "start": start, "end": end }),
        Some(None) => json!({ "status": 416 }),
    };
    answer["size"] = size.into();
    answer["identity"] = identity.into();
    Ok(answer)
}

// bytes=start-end, bytes=start- or bytes=-length (the last bytes), as the old reader took them.
fn wanted(size: u64, header: &str) -> Option<(u64, u64)> {
    static FORM: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| Regex::new(r"^bytes=(\d*)-(\d*)$").unwrap());
    let found = FORM.captures(header)?;
    let (first, last) = (&found[1], &found[2]);
    // Numbers of any length, as JavaScript reads them.
    let number = |digits: &str| digits.parse::<f64>().unwrap_or(f64::INFINITY);
    let size = size as f64;
    let (start, mut end) = match (first.is_empty(), last.is_empty()) {
        (true, true) => return None,
        (true, false) => ((size - number(last)).max(0.0), size - 1.0),
        (false, _) => (number(first), size - 1.0),
    };
    if !first.is_empty() && !last.is_empty() {
        end = end.min(number(last));
    }
    if start > SAFE || end > SAFE || end < 0.0 || start > end || start >= size {
        return None;
    }
    Some((start as u64, end as u64))
}

/// Up to `length` bytes from `start`; fewer at the end of the file. Another file put in its place since `fileRange`
/// gives an error.
pub fn read(path: &Path, start: u64, length: u64, identity: &str) -> Result<Vec<u8>, Failure> {
    if length > PART {
        return Err("invalid length".into());
    }
    let (mut file, now) = opened(path)?;
    if now != identity {
        return Err("file replaced".into());
    }
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::with_capacity(length as usize);
    file.take(length).read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_are_read_as_before() {
        assert_eq!(wanted(100, "bytes=0-"), Some((0, 99)));
        assert_eq!(wanted(100, "bytes=10-19"), Some((10, 19)));
        assert_eq!(wanted(100, "bytes=10-500"), Some((10, 99)));
        assert_eq!(wanted(100, "bytes=-30"), Some((70, 99)));
        assert_eq!(wanted(100, "bytes=-300"), Some((0, 99)));
        assert_eq!(wanted(100, "bytes=-0"), None);
        assert_eq!(wanted(100, "bytes=100-"), None);
        assert_eq!(wanted(100, "bytes=20-10"), None);
        assert_eq!(wanted(100, "bytes=-"), None);
        assert_eq!(wanted(100, "bytes=1-2,4-5"), None);
        assert_eq!(wanted(100, "bytes=99999999999999999999-"), None);
        assert_eq!(wanted(0, "bytes=0-"), None);
    }
}
