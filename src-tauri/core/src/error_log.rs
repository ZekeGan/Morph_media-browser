// R-690: what went wrong, one line each, in <userData>/errors.log, so that a problem somebody reports can be looked into:
// the released window has no console. It stays on this computer. Two files at most: errors.log and the one before it.
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::settings::now;

const FILE: &str = "errors.log";
const BEFORE: &str = "errors.old.log";
const FILE_MOST: u64 = 256 * 1024;
const LINE_MOST: usize = 2000;

struct Log {
    dir: PathBuf,
    /// The same failure over and over (a timer, a thumbnail) is written once.
    last: String,
}

static LOG: Mutex<Option<Log>> = Mutex::new(None);
/// What went wrong before the folder was known.
static EARLY: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// From here on failures are written in this folder.
pub fn open(dir: &Path) {
    *LOG.lock().unwrap_or_else(|e| e.into_inner()) = Some(Log { dir: dir.into(), last: String::new() });
    let early = std::mem::take(&mut *EARLY.lock().unwrap_or_else(|e| e.into_inner()));
    early.iter().for_each(|(from, message)| note(from, message));
}

/// Writes one failure. `from`: which part it comes from. A log that cannot be written stops nothing.
pub fn note(from: &str, message: &str) {
    let line = format!("{from}: {}", clean(message));
    #[cfg(debug_assertions)]
    eprintln!("{line}");
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    let Some(log) = log.as_mut() else {
        let mut early = EARLY.lock().unwrap_or_else(|e| e.into_inner());
        if early.len() < 20 {
            early.push((from.into(), message.into()));
        }
        return;
    };
    if log.last == line {
        return;
    }
    let file = log.dir.join(FILE);
    if std::fs::metadata(&file).is_ok_and(|meta| meta.len() > FILE_MOST) {
        // One that cannot be put aside is full: it never grows past its size.
        if std::fs::rename(&file, log.dir.join(BEFORE)).is_err() {
            return;
        }
    }
    if let Ok(mut out) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = out.write_all(format!("{} {line}\r\n", now()).as_bytes());
    }
    log.last = line;
}

/// The file, when something was written.
pub fn file() -> Option<PathBuf> {
    let log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    log.as_ref().map(|log| log.dir.join(FILE)).filter(|file| file.is_file())
}

/// Writes down where a thread of the app broke, besides what Rust does.
pub fn watch_panics() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let what = info.payload();
        let what = what.downcast_ref::<&str>().copied().or(what.downcast_ref::<String>().map(String::as_str));
        let place = info.location().map(|at| format!(" ({}:{})", at.file(), at.line())).unwrap_or_default();
        note("crash", &format!("{}{place}", what.unwrap_or("?")));
        before(info);
    }));
}

// One line, not too long. What follows the ? of an address is left out: a website's key can be in it.
fn clean(message: &str) -> String {
    let flat: String = message.chars().map(|c| if c.is_control() { ' ' } else { c }).take(LINE_MOST).collect();
    let word = |word: &str| match word.find("://").and_then(|at| word[at..].find('?').map(|more| at + more)) {
        Some(end) => format!("{}?…", &word[..end]),
        None => word.to_string(),
    };
    flat.split(' ').map(word).collect::<Vec<_>>().join(" ")
}
