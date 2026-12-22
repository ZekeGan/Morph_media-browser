// One folder of a scan: whether it is a game, and if not, what is directly inside. The order of the folders, their records
// and every write are in library/scan.rs.
use std::path::Path;

use serde_json::{json, Value};

use crate::file_names::{chapter_numbered, page_numbered};
use crate::folder::{self, ends, Entry, Kind};
use crate::game::{detect, Probe, Stop};
use crate::host::Failure;
use crate::picture_type;

#[derive(Clone, Default)]
pub struct Looked {
    /// The game or tool it is. Its inside is not listed then.
    pub found: Option<Value>,
    pub inside: Option<Inside>,
    /// Why the inside could not be listed, though the folder itself was judged.
    pub unread: Option<String>,
}

/// `detecting`: ask whether it is a game first; `sources`: source code counts as a sign. `listing`: what is inside is
/// wanted.
pub fn look(path: &Path, detecting: bool, sources: bool, listing: bool) -> Result<Looked, Stop> {
    folder::safe_path(path, Path::new(""))?;
    let mut probe = Probe::new(path);
    let mut looked = Looked::default();
    if detecting {
        if let Some(found) = detect(&mut probe, sources)? {
            looked.found = Some(found.json());
            return Ok(looked);
        }
    }
    if !listing {
        return Ok(looked);
    }
    let mut inside = Inside::default();
    // The search has listed the folder already.
    let known = if detecting { probe.list("").ok() } else { None };
    let read = match known {
        Some(listing) => {
            listing.entries.iter().for_each(|entry| inside.add(entry));
            Ok(())
        }
        None => {
            folder::list(path).and_then(|mut found| found.try_for_each(|entry| entry.map(|entry| inside.add(&entry))))
        }
    };
    match read {
        Ok(()) => looked.inside = Some(inside),
        Err(error) => looked.unread = Some(error.to_string()),
    }
    Ok(looked)
}

/// The request "scanFolder", for the tests of what a folder is taken for.
pub fn folder(path: &Path, args: &Value) -> Result<Value, Failure> {
    let wanted = |key: &str| args[key] == true;
    Ok(match look(path, wanted("detect"), wanted("sources"), wanted("list")) {
        Err(Stop::Limit) => json!({ "limit": true }),
        Err(Stop::Failed(failure)) => return Err(failure),
        Ok(Looked { found: Some(found), .. }) => json!({ "found": found }),
        Ok(Looked { unread: Some(why), .. }) => json!({ "unread": why }),
        Ok(Looked { inside: Some(inside), .. }) => {
            json!({ "folders": inside.folders, "links": inside.links, "contents": inside.contents() })
        }
        Ok(_) => json!({}),
    })
}

// What a folder holds itself, by extension only (nothing is opened): the same counts as countFile in
// src/shared/kind.ts, which the window uses for an opened folder.
#[derive(Clone, Default)]
pub struct Inside {
    pub folders: Vec<String>,
    pub links: Vec<String>,
    pictures: Vec<String>,
    markdowns: Vec<String>,
    videos: usize,
    audio: usize,
    texts: usize,
    epubs: usize,
    comics: usize,
    sidecars: usize,
    total: usize,
}

impl Inside {
    fn add(&mut self, entry: &Entry) {
        let name = &entry.name;
        if matches!(name.to_lowercase().as_str(), ".morph" | ".media-viewer") {
            return;
        }
        match entry.kind {
            Kind::Folder => self.folders.push(name.clone()),
            Kind::Link => self.links.push(name.clone()),
            Kind::File => self.count(name),
        }
    }

    pub fn count(&mut self, name: &str) {
        // A name that only has a dot at its start has no extension.
        let typed = |types: &[&str]| name.rfind('.').is_some_and(|at| at > 0) && ends(name, types);
        // Subtitles are left out, as the opened folder's sample leaves them out, so both totals agree.
        if typed(&[".srt", ".vtt", ".ass", ".ssa"]) {
            return;
        }
        self.total += 1;
        if picture_type::by_name(name).is_some() {
            self.pictures.push(name.to_string());
        } else if typed(&[".mp4", ".webm", ".mkv", ".avi", ".mov"]) {
            self.videos += 1;
        } else if typed(&[".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".weba"]) {
            self.audio += 1;
        } else if typed(&[".md"]) {
            self.markdowns.push(name.to_string());
        } else if typed(&[".txt", ".epub"]) {
            self.texts += 1;
            self.epubs += usize::from(typed(&[".epub"]));
        } else if typed(&[".cbz", ".cbr", ".cb7"]) {
            self.comics += 1;
        } else if typed(&[".cue", ".lrc", ".m3u", ".m3u8", ".log"]) {
            self.sidecars += 1;
        }
    }

    pub fn contents(&self) -> Value {
        json!({
            "images": self.pictures.len(),
            "videos": self.videos,
            "audio": self.audio,
            "texts": self.texts,
            "epubs": self.epubs,
            "comics": self.comics,
            "sidecars": self.sidecars,
            "pages": page_numbered(&self.pictures),
            "markdowns": self.markdowns.len(),
            "chapters": chapter_numbered(&self.markdowns),
            "total": self.total,
        })
    }
}
