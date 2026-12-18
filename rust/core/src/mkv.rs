// R-412: the subtitle tracks of a Matroska file (.mkv, .webm). The file is untrusted, so the reader only walks element
// headers: video and audio blocks are skipped by their size without being read, only the track list and the blocks of
// subtitle tracks are read. Everything is bounded (see Limits); a file that breaks a bound or is cut short gives an
// error or the cues read so far, never an unbounded read.
// R-421: VobSub picture tracks are read too. A picture cue keeps only where its packet is in the file (the packets
// of a film add up to far more than its text), and the packets near the playback time are read when asked for.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};

use crate::host::Failure;
use crate::mkv_tracks::{
    children, cue_text, header, id, parse_cues, parse_seek_head, parse_tracks, uint, vobsub_timing, Cue, CueIndex,
    Header, IndexEntry, PictureCue, Track, SHORT_CUE,
};
use crate::packed::unpack;

const WINDOW: u64 = 8192;
const SEEK_HEAD: u64 = 64 * 1024;
const CUES: u64 = 16 * 1024 * 1024;
const CANCELLED: &str = "已取消讀取內嵌字幕";
const TIMED_OUT: &str = "讀取內嵌字幕逾時";
const NOT_MATROSKA: &str = "不是 Matroska 影片檔";
// How often what was read so far is passed on.
const EVERY: Duration = Duration::from_millis(100);

struct Limits {
    // Longest read of one file, in milliseconds.
    ms: i64,
    // Element headers visited; a hostile file of empty elements cannot keep the reader busy longer.
    elements: u64,
    tracks_element: u64,
    block_payload: u64,
    cues_per_track: usize,
    cues_total: usize,
    text_total: usize,
    // Picture cues across all tracks (a real film has about 10 tracks of 1–2 thousand).
    pictures_total: usize,
}

impl Limits {
    // Tests ask for smaller ones.
    fn new(args: &Value) -> Self {
        let given = |name: &str, usual: u64| args["limits"][name].as_u64().unwrap_or(usual).min(usual);
        Limits {
            ms: args["ms"].as_i64().unwrap_or(120_000).min(120_000),
            elements: 8_000_000,
            tracks_element: given("tracksElement", 2 * 1024 * 1024),
            block_payload: given("blockPayload", 64 * 1024),
            cues_per_track: given("cuesPerTrack", 100_000) as usize,
            cues_total: 300_000,
            text_total: given("textTotal", 16 * 1024 * 1024) as usize,
            pictures_total: 200_000,
        }
    }
}

/// What the backend may say while a file is read: the playback time to read first, and to stop.
#[derive(Default)]
struct Control {
    // Messages may overtake each other; only the latest counts.
    turn: u64,
    focus: f64,
    stop: bool,
}

// A file has one track list, perhaps repeated; a hostile one could repeat it for ever.
const TRACK_LISTS: usize = 16;

type Controls = HashMap<String, Arc<Mutex<Control>>>;
static READING: Mutex<Option<Controls>> = Mutex::new(None);

// Made by whichever comes first, the read or a message for it.
fn control_of(job: &str) -> Arc<Mutex<Control>> {
    let mut reading = READING.lock().unwrap_or_else(|broken| broken.into_inner());
    let reading = reading.get_or_insert_default();
    // Left by messages that came after their read had ended.
    if reading.len() > 16 {
        reading.retain(|_, control| Arc::strong_count(control) > 1);
    }
    reading.entry(job.to_string()).or_default().clone()
}

pub fn control(args: &Value) {
    let control = control_of(args["job"].as_str().unwrap_or(""));
    let mut control = control.lock().unwrap_or_else(|broken| broken.into_inner());
    control.stop |= args["stop"] == true;
    let turn = args["turn"].as_u64().unwrap_or(0);
    if let Some(focus) = args["focus"].as_f64().filter(|_| turn > control.turn) {
        (control.turn, control.focus) = (turn, focus);
    }
}

// The file read through a small window: a skip over a video block costs no read of that block.
struct Source {
    file: File,
    size: u64,
    buffer: Vec<u8>,
    start: u64,
}

impl Source {
    /// Fewer bytes than asked at the end of the file.
    fn bytes(&mut self, at: u64, length: u64) -> Result<&[u8], Failure> {
        if at >= self.size || length == 0 {
            return Ok(&[]);
        }
        let have = self.start + self.buffer.len() as u64;
        if at < self.start || (at + length > have && have < self.size) || at >= have {
            self.buffer.clear();
            self.start = at;
            self.file.seek(SeekFrom::Start(at))?;
            let length = length.max(WINDOW).min(self.size - at);
            (&mut self.file).take(length).read_to_end(&mut self.buffer)?;
        }
        let from = (at - self.start) as usize;
        let to = (from + length as usize).min(self.buffer.len());
        Ok(self.buffer.get(from..to).unwrap_or_default())
    }

    /// The header at a place in the file, with `data` counted from the start of the file.
    fn header(&mut self, at: u64) -> Result<Option<Header>, Failure> {
        let found = header(self.bytes(at, 16)?)?;
        Ok(found.map(|found| Header { data: at + found.data, ..found }))
    }
}

impl Header {
    fn end(&self, most: u64) -> u64 {
        self.size.map_or(most, |size| self.data.saturating_add(size).min(most))
    }

    fn has(&self, most: u64) -> Option<u64> {
        self.size.filter(|size| (1..=most).contains(size))
    }
}

// One block (SimpleBlock, or the Block of a BlockGroup): its track's place in the list, the time inside the cluster,
// and the payload.
struct Block {
    track: usize,
    offset: f64,
    at: u64,
    payload: Vec<u8>,
}

struct Reader<'a> {
    source: Source,
    limits: Limits,
    started: Instant,
    control: Arc<Mutex<Control>>,
    tracks: Vec<Track>,
    scale: f64,
    elements: u64,
    text: usize,
    cues: usize,
    pictures: usize,
    cluster_times: HashMap<u64, Option<u64>>,
    event: &'a dyn Fn(Value),
    // What has been passed on: per track, how many cues or pictures.
    told: Vec<usize>,
    told_at: Option<Instant>,
    percent: i64,
}

pub fn read(path: &Path, args: &Value, event: &dyn Fn(Value)) -> Result<Value, Failure> {
    let job = args["job"].as_str().unwrap_or("");
    let control = control_of(job);
    {
        let mut control = control.lock().unwrap_or_else(|broken| broken.into_inner());
        if control.turn == 0 {
            control.focus = args["focus"].as_f64().unwrap_or(0.0);
        }
    }
    let result = read_tracks(path, args, control, event);
    READING.lock().unwrap_or_else(|broken| broken.into_inner()).get_or_insert_default().remove(job);
    let mut tracks = result?;
    for track in &mut tracks {
        track.cues.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.end.total_cmp(&b.end)));
        track.pictures.sort_by(|a, b| a.start.total_cmp(&b.start).then(a.at.cmp(&b.at)));
    }
    Ok(tracks.iter().map(Track::to_json).collect())
}

fn read_tracks(
    path: &Path,
    args: &Value,
    control: Arc<Mutex<Control>>,
    event: &dyn Fn(Value),
) -> Result<Vec<Track>, Failure> {
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut reader = Reader {
        source: Source { file, size, buffer: Vec::new(), start: 0 },
        limits: Limits::new(args),
        started: Instant::now(),
        control,
        tracks: Vec::new(),
        scale: 1_000_000.0,
        elements: 0,
        text: 0,
        cues: 0,
        pictures: 0,
        cluster_times: HashMap::new(),
        event,
        told: Vec::new(),
        told_at: None,
        percent: -1,
    };
    reader.file()?;
    Ok(reader.tracks)
}

impl Reader<'_> {
    fn tick(&mut self) -> Result<(), Failure> {
        if self.control.lock().unwrap_or_else(|broken| broken.into_inner()).stop {
            return Err(CANCELLED.into());
        }
        self.elements += 1;
        if self.elements > self.limits.elements || self.started.elapsed().as_millis() as i64 > self.limits.ms {
            return Err(TIMED_OUT.into());
        }
        Ok(())
    }

    fn focus(&self) -> f64 {
        self.control.lock().unwrap_or_else(|broken| broken.into_inner()).focus
    }

    // Passes on what was read since the last time, in the order it was read.
    fn progress(&mut self, fraction: f64) {
        let percent = (fraction * 100.0).floor() as i64;
        if self.told_at.is_some_and(|at| at.elapsed() < EVERY) && percent < 100 {
            return;
        }
        let mut cues = Vec::new();
        let mut truncated = Vec::new();
        for (at, track) in self.tracks.iter().enumerate() {
            let told = &mut self.told[at];
            cues.extend(track.cues.iter().skip(*told).map(|cue| json!([at, cue.start, cue.end, cue.text])));
            if track.frame.is_some() {
                let new = track.pictures.iter().skip(*told);
                cues.extend(new.map(|cue| json!([at, cue.start, cue.end, cue.at, cue.size])));
            }
            *told = track.cues.len() + track.pictures.len();
            if track.truncated {
                truncated.push(at);
            }
        }
        if cues.is_empty() && percent == self.percent {
            return;
        }
        self.percent = percent;
        self.told_at = Some(Instant::now());
        let mut event = json!({ "fraction": fraction.min(1.0), "truncated": truncated });
        event["cues"] = cues.into();
        (self.event)(event);
    }

    fn share(&self, at: u64) -> f64 {
        at as f64 / self.source.size as f64
    }

    fn number(&mut self, found: &Header) -> Result<u64, Failure> {
        Ok(uint(self.source.bytes(found.data, found.size.unwrap_or(0).min(8))?))
    }

    fn block(&mut self, at: u64, size: u64) -> Result<Option<Block>, Failure> {
        let start = self.source.bytes(at, 12)?;
        let Some(&lead) = start.first().filter(|&&lead| lead != 0) else { return Ok(None) };
        let length = lead.leading_zeros() as usize + 1;
        if length > 4 || start.len() < length + 3 {
            return Ok(None);
        }
        let first = u64::from(lead) & (0xff >> length);
        let number = start[1..length].iter().fold(first, |number, &byte| number << 8 | u64::from(byte));
        let offset = i16::from_be_bytes([start[length], start[length + 1]]);
        // No lacing: a subtitle block is one cue.
        let laced = start[length + 2] & 0x06 != 0;
        let track = self.tracks.iter().position(|track| track.number == number && track.readable());
        let Some(track) = track.filter(|_| !laced) else { return Ok(None) };
        let payload = size.saturating_sub(length as u64 + 3);
        if payload == 0 || payload > self.limits.block_payload {
            return Ok(None);
        }
        let at = at + length as u64 + 3;
        let offset = f64::from(offset) * self.scale / 1e9;
        Ok(Some(Block { track, offset, at, payload: self.source.bytes(at, payload)?.to_vec() }))
    }

    fn add(&mut self, cluster: u64, block: &Block, duration: f64) {
        let start = cluster as f64 * self.scale / 1e9 + block.offset;
        let track = &mut self.tracks[block.track];
        let mut body = [&track.strip[..], &block.payload].concat();
        if track.zlib {
            // A damaged or oversized block is left out; the other cues stay.
            let Some(unpacked) = unpack(&body, true, self.limits.block_payload as usize) else { return };
            body = unpacked;
        }
        if track.frame.is_some() {
            // R-421: a block that is not a picture packet is left out. A cue with no duration of its own shows for as
            // long as the packet says, or a few seconds (the next cue replaces it earlier).
            let Some(timing) = vobsub_timing(&body).filter(|_| !track.truncated) else { return };
            // R-425: a track past the limits stops growing and says so; the other tracks are still read.
            if track.pictures.len() >= self.limits.cues_per_track || self.pictures >= self.limits.pictures_total {
                track.truncated = true;
                return;
            }
            self.pictures += 1;
            let length = match timing.stop {
                _ if duration > 0.0 => duration,
                Some(stop) if stop > 0.0 => stop,
                _ => 8.0,
            };
            let size = block.payload.len() as u64;
            track.pictures.push(PictureCue { start, end: start + length, at: block.at, size });
            return;
        }
        // R-425: pieces of an effect are left out (see SHORT_CUE).
        if duration > 0.0 && duration < SHORT_CUE {
            return;
        }
        let text = cue_text(track, &body);
        if text.is_empty() || track.truncated {
            return;
        }
        let length = text.encode_utf16().count();
        if track.cues.len() >= self.limits.cues_per_track
            || self.cues >= self.limits.cues_total
            || self.text + length > self.limits.text_total
        {
            track.truncated = true;
            return;
        }
        self.text += length;
        self.cues += 1;
        track.cues.push(Cue { start, end: start + if duration > 0.0 { duration } else { 3.0 }, text });
    }

    // A BlockGroup: its Block and BlockDuration. None when the block is not on a readable subtitle track.
    fn group(&mut self, from: u64, to: u64) -> Result<Option<(Block, f64)>, Failure> {
        let (mut at, mut block, mut duration) = (from, None, 0.0);
        while at < to {
            self.tick()?;
            let Some(child) = self.source.header(at)? else { break };
            let end = child.end(to);
            if child.id == id::BLOCK {
                block = self.block(child.data, end.saturating_sub(child.data))?;
                // The rest of the group is not needed.
                if block.is_none() {
                    return Ok(None);
                }
            } else if child.id == id::BLOCK_DURATION {
                duration = self.number(&child)? as f64 * self.scale / 1e9;
            }
            at = end;
        }
        Ok(block.map(|block| (block, duration)))
    }

    // A cluster: its children up to its end (or, with no size, up to the next top-level element). Returns where it
    // ends.
    fn cluster(&mut self, from: u64, to: u64, unknown: bool) -> Result<u64, Failure> {
        let (mut at, mut time) = (from, 0);
        while at < to {
            self.tick()?;
            let Some(found) = self.source.header(at)? else { return Ok(to) };
            if unknown && id::TOP_LEVEL.contains(&found.id) {
                return Ok(at);
            }
            let next = found.end(to);
            match found.id {
                id::TIMECODE => time = self.number(&found)?,
                id::SIMPLE_BLOCK => {
                    if let Some(block) = self.block(found.data, next.saturating_sub(found.data))? {
                        self.add(time, &block, 0.0);
                    }
                }
                id::BLOCK_GROUP => {
                    if let Some((block, duration)) = self.group(found.data, next)? {
                        self.add(time, &block, duration);
                    }
                }
                _ => {}
            }
            at = next;
            self.progress(self.share(at));
        }
        Ok(to)
    }

    // R-417: the cluster's own time, read from its first children (Timecode comes first in practice).
    fn cluster_time(&mut self, at: u64) -> Result<Option<u64>, Failure> {
        if let Some(&known) = self.cluster_times.get(&at) {
            return Ok(known);
        }
        let mut time = None;
        if let Some(cluster) = self.source.header(at)?.filter(|found| found.id == id::CLUSTER) {
            let mut inner = cluster.data;
            for _ in 0..4 {
                self.tick()?;
                let Some(child) = self.source.header(inner)? else { break };
                let Some(size) = child.size else { break };
                if child.id == id::TIMECODE {
                    time = Some(self.number(&child)?);
                    break;
                }
                inner = child.data.saturating_add(size);
            }
        }
        if self.cluster_times.len() < 1_000_000 {
            self.cluster_times.insert(at, time);
        }
        Ok(time)
    }

    // The block an index entry points at: the cluster's time, the block and its duration. Ok(Err(())) when it was
    // read already.
    #[allow(clippy::type_complexity)]
    fn indexed(
        &mut self,
        entry: &IndexEntry,
        base: u64,
        end: u64,
        seen: &mut HashSet<u64>,
    ) -> Result<Result<Option<(u64, Block, f64)>, ()>, Failure> {
        let cluster_at = base.saturating_add(entry.cluster);
        let time = self.cluster_time(cluster_at)?;
        let cluster = self.source.header(cluster_at)?.filter(|found| found.id == id::CLUSTER);
        let (Some(time), Some(cluster)) = (time, cluster) else { return Ok(Ok(None)) };
        let at = cluster.data.saturating_add(entry.relative);
        if at >= end {
            return Ok(Ok(None));
        }
        if !seen.insert(at) {
            return Ok(Err(()));
        }
        let Some(found) = self.source.header(at)?.filter(|found| found.size.is_some()) else { return Ok(Ok(None)) };
        let limit = found.end(u64::MAX);
        Ok(Ok(match found.id {
            id::SIMPLE_BLOCK => {
                self.block(found.data, limit - found.data)?.map(|block| (time, block, entry.duration))
            }
            id::BLOCK_GROUP => self.group(found.data, limit)?.map(|(block, duration)| {
                let duration = if duration > 0.0 { duration } else { entry.duration };
                (time, block, duration)
            }),
            _ => None,
        }))
    }

    // R-417: read only the blocks the cue index points at, nearest the playback time first. False when the index
    // does not cover every text track or points at blocks that are not there; the whole file is read instead.
    fn from_index(&mut self, index: &CueIndex, base: u64, end: u64) -> Result<bool, Failure> {
        let covered = |track: &Track| !track.readable() || index.covered.contains(&track.number);
        if !self.tracks.iter().all(covered) {
            return Ok(false);
        }
        let mut seen = HashSet::new();
        let mut left: Vec<&IndexEntry> = index.entries.iter().collect();
        let (mut done, mut missed, mut focused) = (0, 0, None);
        while !left.is_empty() {
            self.tick()?;
            let focus = self.focus();
            if focused != Some(focus) {
                focused = Some(focus);
                left.sort_by(|a, b| (b.time - focus).abs().total_cmp(&(a.time - focus).abs()));
            }
            let Some(entry) = left.pop() else { break };
            done += 1;
            // A place that is not a block of that track (or not an element at all) counts as a miss, not as a damaged
            // file.
            let found = match self.indexed(entry, base, end, &mut seen) {
                Ok(Err(())) => continue,
                Ok(Ok(found)) => found,
                Err(failure) if [CANCELLED, TIMED_OUT].contains(&failure.message.as_str()) => return Err(failure),
                Err(_) => None,
            };
            match found.filter(|(_, block, _)| self.tracks[block.track].number == entry.track) {
                Some((time, block, duration)) => self.add(time, &block, duration),
                None => {
                    missed += 1;
                    if missed > 2 && missed > done / 50 {
                        return Ok(false);
                    }
                }
            }
            self.progress(done as f64 / index.entries.len() as f64);
        }
        Ok(true)
    }

    // R-425: the clusters from `from` up to `to`, as top-level elements (anything else is stepped over).
    fn walk(&mut self, from: u64, to: u64, share: impl Fn(u64) -> f64) -> Result<(), Failure> {
        let mut at = from;
        while at < to {
            self.tick()?;
            let Some(found) = self.source.header(at)? else { return Ok(()) };
            let next = found.end(to);
            if found.id == id::CLUSTER {
                at = self.cluster(found.data, next, found.size.is_none())?;
                self.progress(share(at));
            } else if found.size.is_none() {
                return Ok(());
            } else {
                at = next;
            }
        }
        Ok(())
    }

    // A damaged or oversized index is not used: the file is then read whole.
    fn index(&mut self, at: u64) -> Result<Option<CueIndex>, Failure> {
        let Ok(Some(element)) = self.source.header(at) else { return Ok(None) };
        let Some(size) = element.has(CUES).filter(|_| element.id == id::CUES) else { return Ok(None) };
        let Ok(bytes) = self.source.bytes(element.data, size).map(<[u8]>::to_vec) else { return Ok(None) };
        let tracks = std::mem::take(&mut self.tracks);
        let index = parse_cues(&bytes, &tracks, self.scale, self.limits.cues_per_track * 4, || self.tick());
        self.tracks = tracks;
        match index {
            Err(failure) if failure.message == CANCELLED => Err(failure),
            index => Ok(index.ok()),
        }
    }

    fn file(&mut self) -> Result<(), Failure> {
        let first = self.source.header(0)?.filter(|found| found.id == id::EBML).ok_or(NOT_MATROSKA)?;
        let first_size = first.size.filter(|&size| size <= 4096).ok_or(NOT_MATROSKA)?;
        let segment = self.source.header(first.data + first_size)?;
        let segment = segment.filter(|found| found.id == id::SEGMENT).ok_or(NOT_MATROSKA)?;
        let base = segment.data;
        let end = segment.end(self.source.size);
        let mut at = base;
        let mut lists = 0;
        let mut cues_at = None;
        while at < end {
            self.tick()?;
            let Some(found) = self.source.header(at)? else { break };
            let next = found.end(end);
            match found.id {
                id::SEEK_HEAD if found.has(SEEK_HEAD).is_some() => {
                    // A damaged seek list only means no index: the file is then read whole.
                    let bytes = self.source.bytes(found.data, next.saturating_sub(found.data))?;
                    if let Ok(Some(place)) = parse_seek_head(bytes) {
                        cues_at = cues_at.or(Some(base.saturating_add(place)));
                    }
                }
                id::CUES if cues_at.is_none() => cues_at = Some(at),
                id::INFO if found.has(65536).is_some() => {
                    let mut scale = 0;
                    for item in children(self.source.bytes(found.data, next.saturating_sub(found.data))?) {
                        match item? {
                            (id::TIMECODE_SCALE, data) if data.len() <= 8 && uint(data) != 0 => scale = uint(data),
                            _ => {}
                        }
                    }
                    if scale != 0 {
                        self.scale = scale as f64;
                    }
                }
                id::TRACKS if lists < TRACK_LISTS => {
                    let size = found.size.filter(|&size| size <= self.limits.tracks_element);
                    self.tracks = parse_tracks(self.source.bytes(found.data, size.ok_or("字幕軌資料過大")?)?)?;
                    self.told = vec![0; self.tracks.len()];
                    lists += 1;
                    let tracks: Vec<Value> = self.tracks.iter().map(Track::to_json).collect();
                    (self.event)(json!({ "tracks": tracks }));
                    // Nothing to read in the rest of the file when no track has text or pictures that can be shown.
                    if !self.tracks.iter().any(Track::readable) {
                        break;
                    }
                }
                id::CLUSTER => {
                    if let Some(place) = cues_at.filter(|_| lists > 0) {
                        cues_at = None;
                        if let Some(index) = self.index(place)? {
                            if self.from_index(&index, base, end)? {
                                break;
                            }
                            self.start_over();
                            if let Some(middle) = self.playing_cluster(&index, base, at) {
                                let span = end.saturating_sub(at).max(1) as f64;
                                self.walk(middle, end, |now| now.saturating_sub(middle) as f64 / span)?;
                                let rest = end.saturating_sub(middle);
                                self.walk(at, middle, |now| (rest + now.saturating_sub(at)) as f64 / span)?;
                                break;
                            }
                        }
                    }
                    at = self.cluster(found.data, next, found.size.is_none())?;
                    self.progress(self.share(at));
                    continue;
                }
                _ if found.size.is_none() => break,
                _ => {}
            }
            at = next;
        }
        if lists == 0 {
            return Err("影片檔沒有軌道資訊".into());
        }
        self.progress(1.0);
        Ok(())
    }

    // The index could not be trusted: the clusters are read with nothing kept.
    fn start_over(&mut self) {
        for track in &mut self.tracks {
            track.cues.clear();
            track.pictures.clear();
            track.truncated = false;
        }
        self.told.fill(0);
        (self.text, self.cues, self.pictures) = (0, 0, 0);
        (self.event)(json!({ "reset": true }));
    }

    // R-425: with no usable subtitle places, the clusters are read from the one at the playback time onwards, then
    // from the beginning up to it, so the subtitles being watched come first. Only a place that really starts a
    // cluster; anything else would read bytes twice.
    fn playing_cluster(&mut self, index: &CueIndex, base: u64, first: u64) -> Option<u64> {
        let focus = self.focus();
        let (_, at) = index.clusters.iter().rev().find(|(time, _)| *time <= focus)?;
        let at = base.saturating_add(*at);
        let found = self.source.header(at).ok()??;
        (at > first && found.id == id::CLUSTER).then_some(at)
    }
}

/// A file's length in seconds and its tags (name and text). Only headers are walked; the sound itself is skipped.
pub fn about(path: &Path) -> Result<(Option<f64>, Vec<(String, String)>), Failure> {
    const ELEMENTS: usize = 100_000;
    const MOST: u64 = 1024 * 1024;
    let file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut source = Source { file, size, buffer: Vec::new(), start: 0 };
    let (mut at, mut end) = (0, size);
    let (mut length, mut tags) = (None, Vec::new());
    for _ in 0..ELEMENTS {
        let Some(found) = source.header(at)?.filter(|_| at < end) else { break };
        if found.id == id::SEGMENT {
            (at, end) = (found.data, found.end(size));
            continue;
        }
        // A part of unknown size can only be walked through, which is not worth it here.
        let Some(whole) = found.size else { break };
        at = found.data.saturating_add(whole);
        if whole > MOST || !matches!(found.id, id::INFO | id::TAGS) {
            continue;
        }
        let bytes = source.bytes(found.data, whole)?;
        if found.id == id::INFO {
            length = info_length(bytes)?;
            // The file's title is the track's, as a TITLE tag would be.
            let title = children(bytes).flatten().find(|(kind, _)| *kind == id::TITLE);
            tags.extend(title.map(|(_, text)| ("TITLE".to_string(), String::from_utf8_lossy(text).into_owned())));
            continue;
        }
        for tag in children(bytes) {
            let (kind, tag) = tag?;
            for (_, simple) in children(tag).flatten().filter(|(part, _)| (kind, *part) == (id::TAG, id::SIMPLE_TAG)) {
                let part = |wanted: u32| {
                    let found = children(simple).flatten().find(|(kind, _)| *kind == wanted);
                    found.map(|(_, text)| String::from_utf8_lossy(text).into_owned())
                };
                tags.extend(part(id::TAG_NAME).zip(part(id::TAG_STRING)));
            }
        }
    }
    Ok((length, tags))
}

fn info_length(bytes: &[u8]) -> Result<Option<f64>, Failure> {
    let (mut scale, mut length) = (1_000_000, None);
    for part in children(bytes) {
        match part? {
            (id::TIMECODE_SCALE, value) => scale = uint(value),
            (id::DURATION, value) => {
                let whole = value.try_into().map(f64::from_be_bytes);
                length = whole.or_else(|_| value.try_into().map(|value| f64::from(f32::from_be_bytes(value)))).ok();
            }
            _ => {}
        }
    }
    Ok(length.map(|length| length * scale as f64 / 1e9).filter(|length| length.is_finite() && *length > 0.0))
}

/// R-421: the packets of some picture cues, read from the places noted while the file was read and unpacked the way
/// the track says. A place that no longer holds a packet (or lies outside the file) gives null for that cue.
pub fn pictures(path: &Path, args: &Value) -> Result<Value, Failure> {
    let limit = 64 * 1024;
    let mut file = File::open(path)?;
    let zlib = args["zlib"] == true;
    let strip = B64.decode(args["strip"].as_str().unwrap_or("")).map_err(|_| "字幕軌資料損毀")?;
    let mut packet = |cue: &Value| -> Option<Value> {
        let size = cue["size"].as_u64().filter(|size| (1..=limit).contains(size))?;
        file.seek(SeekFrom::Start(cue["at"].as_u64()?)).ok()?;
        let mut body = strip.clone();
        let read = (&mut file).take(size).read_to_end(&mut body).ok()?;
        if read as u64 != size {
            return None;
        }
        let body = if zlib { unpack(&body, true, limit as usize)? } else { body };
        (body.len() as u64 <= limit).then(|| json!(B64.encode(body)))
    };
    let cues = args["cues"].as_array().map(Vec::as_slice).unwrap_or_default();
    Ok(cues.iter().take(1000).map(|cue| packet(cue).unwrap_or(Value::Null)).collect())
}
