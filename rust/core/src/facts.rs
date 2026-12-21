// R-438: what a card can say about an album or video folder without opening it: how many audio and video files, the
// album's name, artist and year (from the tags of the first few tracks) and its total length (filled in afterwards in
// the background). Kept in a local SQLite file that can be deleted and rebuilt; it is never written to the folder's own
// record. An entry stays valid while the folder's modification time and its media files' count and total size are the
// same.
use std::cmp::Ordering;
use std::collections::HashMap;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, Row};
use serde_json::{json, Value};

use crate::audio::{self, Audio};
use crate::folder::{self, ends, Entry, Kind};
use crate::host::Failure;
use crate::search::{beside, locked};

const MAX_FILES: usize = 2000;
const TAG_TRACKS: usize = 3;
const MAX_TRACKS_FOR_LENGTH: usize = 300;
// R-455: lengths waiting to be read; the folders asked about last (the cards on screen) go first, and the oldest
// waiting ones are dropped (asked for again when their card comes back).
const MAX_WAITING: usize = 40;
// Stored for a length that cannot be read: not asked again until the folder changes.
const UNKNOWN: f64 = -1.0;

struct Job {
    folder: PathBuf,
    tracks: Vec<String>,
    sig: String,
}

#[derive(Default)]
struct Lengths {
    waiting: Vec<Job>,
    reading: Option<PathBuf>,
}

struct Facts {
    // None once it is closed.
    db: Mutex<Option<Connection>>,
    // Tag reads go one at a time; lengths are read beside them (R-455), so that a folder's name and artist never wait
    // for another folder's tracks to be read through.
    tags: Mutex<()>,
    lengths: Mutex<Lengths>,
    // Between two tracks; tests set it to make a long album take a while.
    pause: Duration,
}

type Open = HashMap<PathBuf, Arc<Facts>>;
static OPEN: LazyLock<Mutex<Open>> = LazyLock::new(Mutex::default);

#[derive(Clone)]
struct Stored {
    sig: String,
    audio: usize,
    video: usize,
    album: Option<String>,
    artist: Option<String>,
    year: Option<i64>,
    length: Option<f64>,
}

fn checked(path: &Path) -> Result<Connection, rusqlite::Error> {
    let db = Connection::open(path)?;
    let state: String = db.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if state == "ok" { Ok(db) } else { Err(rusqlite::Error::InvalidQuery) }
}

pub fn open(path: &Path, args: &Value) -> Result<(), Failure> {
    close(path);
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // A damaged index is set aside (only the last one is kept) and a new one started. When the file cannot be moved
    // (another program holds it), this run keeps its index in memory.
    let db = checked(path)
        .or_else(|_| {
            let moved = std::fs::rename(path, beside(path, ".damaged"));
            moved.map_err(|_| rusqlite::Error::InvalidQuery).and_then(|()| Connection::open(path))
        })
        .or_else(|_| Connection::open_in_memory())?;
    // Waiting for the disk at every folder took 0.15 s on a hard disk. What a power cut damages is found above and read again.
    db.execute_batch(
        "PRAGMA synchronous=OFF;
        CREATE TABLE IF NOT EXISTS facts(
        folder TEXT PRIMARY KEY, sig TEXT NOT NULL, audio INTEGER NOT NULL, video INTEGER NOT NULL,
        album TEXT, artist TEXT, year INTEGER, duration REAL);
        CREATE TABLE IF NOT EXISTS track_tags(
        folder TEXT NOT NULL, file TEXT NOT NULL, sig TEXT NOT NULL, tags TEXT NOT NULL,
        PRIMARY KEY(folder, file));",
    )?;
    let facts = Facts {
        db: Mutex::new(Some(db)),
        tags: Mutex::default(),
        lengths: Mutex::default(),
        pause: Duration::from_millis(args["pause"].as_u64().unwrap_or(0)),
    };
    locked(&OPEN).insert(path.to_path_buf(), Arc::new(facts));
    Ok(())
}

pub fn close(path: &Path) {
    let facts = locked(&OPEN).remove(path);
    if let Some(facts) = facts {
        locked(&facts.lengths).waiting.clear();
        *locked(&facts.db) = None;
    }
}

/// The facts of one folder: from the index when it is still valid, else read again.
pub fn read(index: &Path, path: &Path) -> Result<Value, Failure> {
    let facts = locked(&OPEN).get(index).cloned().ok_or("the index of facts is not open")?;
    facts.read(path)
}

/// R-678: reads one audio file's tags & duration using the persistent `track_tags` SQLite cache in `facts.db`
/// (keyed by folder + file name + `v2:{size}:{mtime}`). Falls back to direct `audio::tags` if the index is closed.
pub fn track_tags(index: &Path, file: &Path) -> Value {
    let Some(facts) = locked(&OPEN).get(index).cloned() else {
        return audio::tags(file);
    };
    facts.track_tags(file)
}

impl Facts {
    fn read(self: &Arc<Self>, path: &Path) -> Result<Value, Failure> {
        folder::safe_path(path, Path::new(""))?;
        let changed = std::fs::metadata(folder::exact(path))?.last_write_time();
        let Media { mut tracks, videos, size } = media(folder::list(path)?)?;
        tracks.sort_by(|a, b| by_name(a, b));
        // v2: R-657 adds exact frame-scanned durations for VBR MP3 (without Xing) and raw ADTS AAC.
        let sig = format!("v2:{changed}:{}:{videos}:{size}", tracks.len());
        let known = self.stored(path)?.filter(|known| known.sig == sig);
        let facts = match known {
            Some(known) => known,
            None => {
                // R-678: prune deleted tracks from track_tags when a folder's file set changes.
                self.prune_tracks(path, &tracks);
                let mut fresh = self.tags(path, &tracks);
                (fresh.sig, fresh.video) = (sig, videos);
                if tracks.len() > MAX_TRACKS_FOR_LENGTH {
                    fresh.length = Some(UNKNOWN);
                }
                self.store(path, &fresh)?;
                fresh
            }
        };
        if facts.length.is_none() && !tracks.is_empty() {
            self.fill(Job { folder: path.to_path_buf(), tracks, sig: facts.sig.clone() });
        }
        Ok(facts.json())
    }

    fn tags(&self, path: &Path, tracks: &[String]) -> Stored {
        let _turn = locked(&self.tags);
        let tags: Vec<Audio> = tracks
            .iter()
            .take(TAG_TRACKS)
            .map(|track| header(path, track, false).unwrap_or_default())
            .collect();
        Stored {
            sig: String::new(),
            audio: tracks.len(),
            video: 0,
            album: agreed(&tags, |tag| &tag.album),
            artist: agreed(&tags, |tag| &tag.album_artist).or_else(|| agreed(&tags, |tag| &tag.artist)),
            year: agreed(&tags, |tag| &tag.year),
            length: None,
        }
    }

    // The total length, one track at a time in the background. Nothing is stored until every track is known, so a
    // partial sum is never shown.
    fn fill(self: &Arc<Self>, job: Job) {
        let mut lengths = locked(&self.lengths);
        if lengths.reading.as_ref() == Some(&job.folder) {
            return;
        }
        // Asked again: it moves to the front of the queue.
        lengths.waiting.retain(|waiting| waiting.folder != job.folder);
        lengths.waiting.push(job);
        if lengths.waiting.len() > MAX_WAITING {
            lengths.waiting.remove(0);
        }
        if lengths.reading.is_none() {
            let facts = self.clone();
            let started = std::thread::Builder::new().spawn(move || while facts.next_length() {});
            // Set here already, so that the next question does not start a second one.
            lengths.reading = started.is_ok().then(PathBuf::new);
        }
    }

    fn next_length(&self) -> bool {
        let job = {
            let mut lengths = locked(&self.lengths);
            let job = lengths.waiting.pop();
            lengths.reading = job.as_ref().map(|job| job.folder.clone());
            job
        };
        let Some(job) = job else { return false };
        // A length that could not be asked for (a locked file) is tried again when its card comes back.
        if let Some(length) = self.length(&job) {
            if let Ok(Some(stored)) = self.stored(&job.folder) {
                // Only for the folder as it was when the job started; a folder that changed meanwhile is read again.
                if stored.sig == job.sig {
                    let _ = self.store(&job.folder, &Stored { length: Some(length), ..stored });
                }
            }
        }
        true
    }

    fn track_sig(file: &Path) -> Option<String> {
        let meta = std::fs::symlink_metadata(folder::exact(file)).ok()?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return None;
        }
        Some(format!("v2:{}:{}", meta.file_size(), meta.last_write_time()))
    }

    fn stored_track(&self, folder_key: &str, name: &str, sig: &str) -> Option<Value> {
        let db = locked(&self.db);
        let db = db.as_ref()?;
        let mut select = db.prepare_cached("SELECT sig, tags FROM track_tags WHERE folder=? AND file=?").ok()?;
        let (saved_sig, raw): (String, String) = select.query_row((folder_key, name), |r| Ok((r.get(0)?, r.get(1)?))).optional().ok()??;
        if saved_sig != sig {
            return None;
        }
        serde_json::from_str(&raw).ok()
    }

    fn store_track(&self, folder_key: &str, name: &str, sig: &str, tags: &Value) {
        let Ok(raw) = serde_json::to_string(tags) else { return };
        let db = locked(&self.db);
        let Some(db) = db.as_ref() else { return };
        if let Ok(mut insert) = db.prepare_cached("INSERT OR REPLACE INTO track_tags VALUES(?,?,?,?)") {
            let _ = insert.execute((folder_key, name, sig, raw));
        };
    }

    fn prune_tracks(&self, folder: &Path, tracks: &[String]) {
        let folder_key = folder.to_string_lossy();
        let keep: std::collections::HashSet<&str> = tracks.iter().map(String::as_str).collect();
        let db = locked(&self.db);
        let Some(db) = db.as_ref() else { return };
        let stale: Vec<String> = db
            .prepare_cached("SELECT file FROM track_tags WHERE folder=?")
            .ok()
            .and_then(|mut stmt| {
                stmt.query_map([folder_key.as_ref()], |row| row.get::<_, String>(0))
                    .ok()
                    .map(|rows| rows.filter_map(Result::ok).filter(|name| !keep.contains(name.as_str())).collect())
            })
            .unwrap_or_default();
        if stale.is_empty() {
            return;
        }
        if let Ok(mut del) = db.prepare_cached("DELETE FROM track_tags WHERE folder=? AND file=?") {
            for name in stale {
                let _ = del.execute((folder_key.as_ref(), name));
            }
        };
    }

    fn track_tags(&self, file: &Path) -> Value {
        let (Some(parent), Some(name)) = (file.parent(), file.file_name()) else {
            return audio::tags(file);
        };
        if folder::safe_path(parent, Path::new(name)).is_err() {
            return json!({});
        }
        let Some(sig) = Self::track_sig(file) else {
            return audio::tags(file);
        };
        let parent_key = parent.to_string_lossy();
        let name_key = name.to_string_lossy();
        if let Some(cached) = self.stored_track(&parent_key, &name_key, &sig) {
            return cached;
        }
        match audio::tags_checked(file) {
            Ok(fresh) => {
                self.store_track(&parent_key, &name_key, &sig, &fresh);
                fresh
            }
            Err(_) => json!({}),
        }
    }

    fn length(&self, job: &Job) -> Option<f64> {
        let mut total = 0.0;
        let folder_key = job.folder.to_string_lossy();
        for track in &job.tracks {
            std::thread::sleep(self.pause);
            if locked(&self.db).is_none() {
                return None;
            }
            if folder::safe_path(&job.folder, Path::new(track)).is_err() {
                return None;
            }
            let file = job.folder.join(track);
            if let Some(sig) = Self::track_sig(&file) {
                if let Some(cached) = self.stored_track(&folder_key, track, &sig) {
                    match cached["duration"].as_f64().filter(|&d| d.is_finite() && d >= 0.0) {
                        Some(d) => {
                            total += d;
                            continue;
                        }
                        None => return Some(UNKNOWN),
                    }
                }
                let tags = audio::tags_checked(&file).ok()?;
                self.store_track(&folder_key, track, &sig, &tags);
                match tags["duration"].as_f64().filter(|&d| d.is_finite() && d >= 0.0) {
                    Some(d) => {
                        total += d;
                        continue;
                    }
                    None => return Some(UNKNOWN),
                }
            }
            match header(&job.folder, track, true).ok()?.length {
                Some(length) => total += length,
                None => return Some(UNKNOWN),
            }
        }
        Some(total)
    }

    fn stored(&self, path: &Path) -> Result<Option<Stored>, Failure> {
        let db = locked(&self.db);
        let db = db.as_ref().ok_or("the index of facts is closed")?;
        let mut select = db.prepare_cached("SELECT * FROM facts WHERE folder=?")?;
        Ok(select.query_row([path.to_string_lossy()], Stored::from_row).optional()?)
    }

    fn store(&self, path: &Path, facts: &Stored) -> Result<(), Failure> {
        let db = locked(&self.db);
        let db = db.as_ref().ok_or("the index of facts is closed")?;
        let mut insert = db.prepare_cached("INSERT OR REPLACE INTO facts VALUES(?,?,?,?,?,?,?,?)")?;
        insert.execute((
            path.to_string_lossy(),
            &facts.sig,
            facts.audio as i64,
            facts.video as i64,
            &facts.album,
            &facts.artist,
            facts.year,
            facts.length,
        ))?;
        Ok(())
    }
}

impl Stored {
    fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Stored {
            sig: row.get(1)?,
            audio: row.get::<_, i64>(2)? as usize,
            video: row.get::<_, i64>(3)? as usize,
            album: row.get(4)?,
            artist: row.get(5)?,
            year: row.get(6)?,
            length: row.get(7)?,
        })
    }

    // What is not known is left out.
    fn json(&self) -> Value {
        let mut facts = json!({ "audio": self.audio, "video": self.video });
        let known = [
            ("album", json!(self.album)),
            ("artist", json!(self.artist)),
            ("year", json!(self.year)),
            ("duration", json!(self.length.filter(|length| *length != UNKNOWN))),
        ];
        for (name, value) in known {
            if !value.is_null() {
                facts[name] = value;
            }
        }
        facts
    }
}

#[derive(Debug, Default, PartialEq)]
struct Media {
    tracks: Vec<String>,
    videos: usize,
    // Of all of them together.
    size: u64,
}

// By extension only: the audio and video types of src/backend/media-files.ts.
fn media(entries: impl Iterator<Item = std::io::Result<Entry>>) -> std::io::Result<Media> {
    let mut media = Media::default();
    for entry in entries {
        let entry = entry?;
        // Hidden files are left out, as the folder's own listing does (R-455).
        if entry.kind != Kind::File || entry.hidden {
            continue;
        }
        if ends(&entry.name, &[".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".weba"]) {
            media.tracks.push(entry.name);
        } else if ends(&entry.name, &[".mp4", ".webm", ".mkv", ".avi", ".mov"]) {
            media.videos += 1;
        } else {
            continue;
        }
        media.size += entry.size;
        if media.tracks.len() + media.videos == MAX_FILES {
            break;
        }
    }
    Ok(media)
}

// A decoder's bug on a strange file says no more than a file that is not understood.
fn header(folder: &Path, track: &str, length: bool) -> Result<Audio, Failure> {
    folder::safe_path(folder, Path::new(track))?;
    let file = folder.join(track);
    Ok(std::panic::catch_unwind(|| audio::read(&file, length)).unwrap_or_else(|_| Ok(Audio::default()))?)
}

// What every track says the same.
fn agreed<T: Clone + PartialEq>(tags: &[Audio], value: impl Fn(&Audio) -> &Option<T>) -> Option<T> {
    let first = value(tags.first()?).as_ref()?;
    tags.iter().all(|tag| value(tag).as_ref() == Some(first)).then(|| first.clone())
}

// 2 before 10, whatever the case of the letters.
fn by_name(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a, b);
    while let (Some(x), Some(y)) = (a.chars().next(), b.chars().next()) {
        let digits = |text: &str| text.find(|c: char| !c.is_ascii_digit()).unwrap_or(text.len());
        let (m, n) = (digits(a), digits(b));
        let (order, m, n) = if m > 0 && n > 0 {
            let (p, q) = (a[..m].trim_start_matches('0'), b[..n].trim_start_matches('0'));
            (p.len().cmp(&q.len()).then(p.cmp(q)), m, n)
        } else {
            (x.to_lowercase().cmp(y.to_lowercase()), x.len_utf8(), y.len_utf8())
        };
        if order != Ordering::Equal {
            return order;
        }
        (a, b) = (&a[m..], &b[n..]);
    }
    a.len().cmp(&b.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_are_in_the_order_of_their_numbers() {
        let mut names = ["10 b", "2 a", "01 c", "B", "a", "1 c extra"];
        names.sort_by(|a, b| by_name(a, b));
        assert_eq!(names, ["01 c", "1 c extra", "2 a", "10 b", "a", "B"]);
    }

    #[test]
    fn hidden_files_and_folders_are_not_counted() {
        let entry = |name: &str, kind, hidden| Ok(Entry { name: name.into(), kind, hidden, size: 5, modified: 0.0 });
        let entries = [
            entry("01.MP3", Kind::File, false),
            entry("02.mp3", Kind::File, true),
            entry("live.mp4", Kind::Folder, false),
            entry("clip.mp4", Kind::File, false),
            entry("other.mp4", Kind::Link, false),
            entry("notes.txt", Kind::File, false),
        ];
        let found = Media { tracks: vec!["01.MP3".into()], videos: 1, size: 10 };
        assert_eq!(media(entries.into_iter()).unwrap(), found);
    }
}
