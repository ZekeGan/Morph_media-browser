// Where the app keeps its own data: %APPDATA%\morph, or %APPDATA%\media-viewer of versions before 0.42, which is renamed once at
// the start (R-587). A folder that holds something is never replaced, a link never followed, and when the old folder cannot
// be renamed (a file in it is open) it is used as it is.
use std::fs::Metadata;
use std::io::Result;
use std::path::Path;

use serde_json::{json, Value};

use crate::folder::{exact, gone};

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
