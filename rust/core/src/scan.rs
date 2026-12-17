// One folder of a scan: whether it is a game, and if not, what is directly inside. The backend keeps the order of the
// folders, the records and every write (src/backend/library-scan.ts).
use std::path::Path;

use serde_json::{json, Value};

use crate::file_names::{chapter_numbered, page_numbered};
use crate::folder::{self, ends, Entry, Kind};
use crate::game::{detect, Probe, Stop};
use crate::host::Failure;
use crate::picture_type;

/// `detect`: ask whether it is a game first; a game's inside is not listed. `list`: what is inside is wanted.
pub fn folder(path: &Path, args: &Value) -> Result<Value, Failure> {
    folder::safe_path(path, Path::new(""))?;
    let mut probe = Probe::new(path);
    let detecting = args["detect"] == true;
    if detecting {
        match detect(&mut probe, args["sources"] == true) {
            Ok(None) => {}
            Ok(Some(found)) => return Ok(json!({ "found": found.json() })),
            Err(Stop::Limit) => return Ok(json!({ "limit": true })),
            Err(Stop::Failed(failure)) => return Err(failure),
        }
    }
    if args["list"] != true {
        return Ok(json!({}));
    }
    let mut inside = Inside::default();
    // The search has listed the folder already.
    let known = if detecting { probe.list("").ok() } else { None };
    let read = match known {
        Some(listing) => {
            listing.entries.iter().for_each(|entry| inside.add(entry));
            Ok(())
        }
        None => folder::list(path).and_then(|mut found| found.try_for_each(|entry| entry.map(|entry| inside.add(&entry)))),
    };
    Ok(match read {
        Ok(()) => inside.json(),
        // The folder itself was judged; only its inside stays unknown.
        Err(error) => json!({ "unread": error.to_string() }),
    })
}

// What a folder holds itself, by extension only (nothing is opened): the same counts as countFile in
// src/shared/kind.ts, which the window uses for an opened folder.
#[derive(Default)]
struct Inside {
    folders: Vec<String>,
    links: Vec<String>,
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

    fn count(&mut self, name: &str) {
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

    fn json(self) -> Value {
        json!({
            "folders": self.folders,
            "links": self.links,
            "contents": {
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
            },
        })
    }
}
