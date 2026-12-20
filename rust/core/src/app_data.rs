// Where the app keeps its own data: %APPDATA%\morph, or %APPDATA%\media-viewer of versions before 0.42, which is renamed once at
// the start (R-587). A folder that holds something is never replaced, a link never followed, and when the old folder cannot
// be renamed (a file in it is open) it is used as it is.
use std::fs::Metadata;
use std::io::Result;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use crate::folder::{exact, gone, key, real, REPARSE_POINT};

fn look(path: &Path) -> Result<Option<Metadata>> {
    match std::fs::symlink_metadata(exact(path)) {
        Ok(meta) => Ok(Some(meta)),
        Err(error) if gone(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn find(parent: &Path) -> Value {
    find_with(parent, |from, to| std::fs::rename(exact(from), exact(to)))
}

/// `rename`: for tests of a rename that fails.
pub fn find_with(parent: &Path, rename: impl Fn(&Path, &Path) -> Result<()>) -> Value {
    let (target, legacy) = (parent.join("morph"), parent.join("media-viewer"));
    let unchanged = json!({ "dir": target, "migrated": false });
    let conflict = json!({ "dir": target, "migrated": false, "conflict": true });
    let failed = |dir: &Path, error: &std::io::Error| {
        json!({ "dir": dir, "migrated": false, "fallbackReason": error.to_string() })
    };
    // is_dir says no for a link.
    let present = match look(&legacy).and_then(|old| Ok((old, look(&target)?))) {
        Ok((Some(old), present)) if old.is_dir() => present,
        Ok(_) => return unchanged,
        Err(error) => return failed(&target, &error),
    };
    if let Some(present) = present {
        let empty = present.is_dir()
            && std::fs::read_dir(exact(&target)).is_ok_and(|mut entries| entries.next().is_none());
        if !empty {
            return conflict;
        }
    }
    // Only an empty folder is removed; anything in it makes this fail.
    let moved = match std::fs::remove_dir(exact(&target)) {
        Err(error) if !gone(&error) => Err(error),
        _ => rename(&legacy, &target),
    };
    let Err(error) = moved else { return json!({ "dir": target, "migrated": true }) };
    match (look(&legacy), look(&target)) {
        // Another copy of the program finished the same move: join it there.
        (Ok(None), Ok(Some(now))) if now.is_dir() => unchanged,
        // Never go back to the old folder while there is a new one.
        (Ok(_), Ok(Some(_))) => conflict,
        _ => failed(&legacy, &error),
    }
}

#[derive(Debug)]
pub struct LockError {
    pub in_use: bool,
    pub message: String,
}

/// Exclusive handle on `<user_data>/lockfile`, dropped only after shutdown writes complete.
pub struct LockFile {
    _file: std::fs::File,
}

/// Acquires `<user_data>/lockfile` with exclusive Windows share mode (`share_mode(0)`, matching Electron/libuv
/// `UV_FS_O_EXLOCK`), retrying up to 15 times (200 ms each) unless `cancelled` becomes true.
pub fn lock_user_data(
    user_data: &Path,
    cancelled: &AtomicBool,
) -> std::result::Result<LockFile, LockError> {
    #[cfg(not(windows))]
    compile_error!("lock_user_data requires Windows share_mode(0)");

    #[cfg(windows)]
    {
        use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

        // Verify `user_data` itself is not a symlink/junction before creating or opening lockfile inside it.
        match std::fs::symlink_metadata(exact(user_data)) {
            Ok(meta) => {
                if !meta.is_dir() || meta.file_attributes() & REPARSE_POINT != 0 {
                    return Err(LockError {
                        in_use: false,
                        message: "userData is not a regular directory".into(),
                    });
                }
            }
            Err(error) if gone(&error) => {
                std::fs::create_dir_all(exact(user_data)).map_err(|e| LockError {
                    in_use: false,
                    message: e.to_string(),
                })?;
                let meta = std::fs::symlink_metadata(exact(user_data)).map_err(|e| LockError {
                    in_use: false,
                    message: e.to_string(),
                })?;
                if !meta.is_dir() || meta.file_attributes() & REPARSE_POINT != 0 {
                    return Err(LockError {
                        in_use: false,
                        message: "userData is not a regular directory".into(),
                    });
                }
            }
            Err(error) => {
                return Err(LockError { in_use: false, message: error.to_string() });
            }
        }
        let resolved = real(user_data).map_err(|e| LockError {
            in_use: false,
            message: e.to_string(),
        })?;
        if key(&resolved) != key(user_data) {
            return Err(LockError {
                in_use: false,
                message: "userData traverses a link".into(),
            });
        }

        let lock_path = user_data.join("lockfile");
        for attempt in 0..=15 {
            if cancelled.load(Ordering::SeqCst) {
                return Err(LockError { in_use: false, message: "cancelled".into() });
            }
            let opened = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .share_mode(0)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(exact(&lock_path))
                .and_then(|file| {
                    let meta = file.metadata()?;
                    if !meta.is_file() || meta.file_attributes() & REPARSE_POINT != 0 {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidInput,
                            "lockfile is not a regular file",
                        ));
                    }
                    Ok(file)
                });

            match opened {
                Ok(file) => return Ok(LockFile { _file: file }),
                Err(error) => {
                    let code = error.raw_os_error();
                    let in_use = matches!(code, Some(5 | 32 | 33))
                        || error.kind() == std::io::ErrorKind::PermissionDenied;
                    if in_use && attempt < 15 {
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }
                    return Err(LockError { in_use, message: error.to_string() });
                }
            }
        }
        Err(LockError { in_use: true, message: "lockfile in use".into() })
    }
}
