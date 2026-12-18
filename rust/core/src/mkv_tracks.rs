// The parts of a Matroska file read whole into memory: element headers, the track list, the seek list, the cue index,
// and the text of one subtitle block. Everything in them is untrusted.
use std::collections::{HashMap, HashSet};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};

use crate::host::Failure;

pub mod id {
    pub const EBML: u32 = 0x1a45dfa3;
    pub const SEGMENT: u32 = 0x18538067;
    pub const INFO: u32 = 0x1549a966;
    pub const TIMECODE_SCALE: u32 = 0x2ad7b1;
    pub const DURATION: u32 = 0x4489;
    pub const TITLE: u32 = 0x7ba9;
    pub const TRACKS: u32 = 0x1654ae6b;
    pub const TRACK_ENTRY: u32 = 0xae;
    pub const TRACK_NUMBER: u32 = 0xd7;
    pub const TRACK_TYPE: u32 = 0x83;
    pub const CODEC_ID: u32 = 0x86;
    pub const LANGUAGE: u32 = 0x22b59c;
    pub const LANGUAGE_BCP47: u32 = 0x22b59d;
    pub const NAME: u32 = 0x536e;
    pub const FLAG_DEFAULT: u32 = 0x88;
    pub const FLAG_FORCED: u32 = 0x55aa;
    pub const CONTENT_ENCODINGS: u32 = 0x6d80;
    pub const CONTENT_ENCODING: u32 = 0x6240;
    pub const CONTENT_COMPRESSION: u32 = 0x5034;
    pub const CONTENT_COMP_ALGO: u32 = 0x4254;
    pub const CONTENT_COMP_SETTINGS: u32 = 0x4255;
    pub const CONTENT_ENCRYPTION: u32 = 0x5035;
    pub const CODEC_PRIVATE: u32 = 0x63a2;
    pub const SEEK_HEAD: u32 = 0x114d9b74;
    pub const SEEK: u32 = 0x4dbb;
    pub const SEEK_ID: u32 = 0x53ab;
    pub const SEEK_POSITION: u32 = 0x53ac;
    pub const CUES: u32 = 0x1c53bb6b;
    pub const CUE_POINT: u32 = 0xbb;
    pub const CUE_TIME: u32 = 0xb3;
    pub const CUE_TRACK_POSITIONS: u32 = 0xb7;
    pub const CUE_TRACK: u32 = 0xf7;
    pub const CUE_CLUSTER_POSITION: u32 = 0xf1;
    pub const CUE_RELATIVE_POSITION: u32 = 0xf0;
    pub const CUE_DURATION: u32 = 0xb2;
    pub const CLUSTER: u32 = 0x1f43b675;
    pub const TIMECODE: u32 = 0xe7;
    pub const SIMPLE_BLOCK: u32 = 0xa3;
    pub const BLOCK_GROUP: u32 = 0xa0;
    pub const BLOCK: u32 = 0xa1;
    pub const BLOCK_DURATION: u32 = 0x9b;
    pub const ATTACHMENTS: u32 = 0x1941a469;
    pub const CHAPTERS: u32 = 0x1043a770;
    pub const TAGS: u32 = 0x1254c367;
    pub const TAG: u32 = 0x7373;
    pub const SIMPLE_TAG: u32 = 0x67c8;
    pub const TAG_NAME: u32 = 0x45a3;
    pub const TAG_STRING: u32 = 0x4487;
    /// An element with one of these ids ends an unknown-size cluster.
    pub const TOP_LEVEL: [u32; 8] = [CLUSTER, INFO, TRACKS, SEEK_HEAD, CUES, ATTACHMENTS, CHAPTERS, TAGS];
}

const DAMAGED: &str = "字幕軌資料損毀";
const MAX_TRACKS: usize = 64;
// R-425: a text cue shorter than this is a piece of an effect (karaoke and signs drawn frame by frame: one syllable
// per line), not something to read; fansub files can hold a hundred thousand of them in an opening.
pub const SHORT_CUE: f64 = 0.1;

pub struct Header {
    pub id: u32,
    // Where the element's data starts, counted from where the header was read; and its size (None: unknown).
    pub data: u64,
    pub size: Option<u64>,
}

/// One element header in a buffer; None when the buffer ends inside it.
pub fn header(bytes: &[u8]) -> Result<Option<Header>, Failure> {
    let Some(&first) = bytes.first() else { return Ok(None) };
    let id_length = first.leading_zeros() as usize + 1;
    if id_length > 4 {
        return Err(DAMAGED.into());
    }
    let Some(&lead) = bytes.get(id_length) else { return Ok(None) };
    let id = bytes[..id_length].iter().fold(0, |id, &byte| id << 8 | u32::from(byte));
    if lead == 0 {
        return Err(DAMAGED.into());
    }
    let size_length = lead.leading_zeros() as usize + 1;
    let Some(rest) = bytes.get(id_length + 1..id_length + size_length) else { return Ok(None) };
    let mask = (0xffu16 >> size_length) as u8;
    let size = rest.iter().fold(u64::from(lead & mask), |size, &byte| size << 8 | u64::from(byte));
    let unknown = lead & mask == mask && rest.iter().all(|&byte| byte == 0xff);
    if !unknown && size >= 1 << 53 {
        return Err(DAMAGED.into());
    }
    Ok(Some(Header { id, data: (id_length + size_length) as u64, size: (!unknown).then_some(size) }))
}

pub fn uint(bytes: &[u8]) -> u64 {
    bytes.iter().take(8).fold(0, |value, &byte| value << 8 | u64::from(byte))
}

/// The elements inside an element read whole into memory.
pub fn children(mut bytes: &[u8]) -> impl Iterator<Item = Result<(u32, &[u8]), Failure>> {
    std::iter::from_fn(move || match header(bytes) {
        Err(failure) => {
            bytes = &[];
            Some(Err(failure))
        }
        Ok(found) => {
            let found = found?;
            let start = found.data as usize;
            let end = start.saturating_add(found.size? as usize).min(bytes.len());
            let data = &bytes[start..end];
            bytes = &bytes[end..];
            Some(Ok((found.id, data)))
        }
    })
}

pub struct Cue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// R-421: a picture cue: its time and where its (still compressed) packet is in the file.
pub struct PictureCue {
    pub start: f64,
    pub end: f64,
    pub at: u64,
    pub size: u64,
}

/// R-421: a VobSub track's frame size and 16 colours, from its header.
pub struct Frame {
    width: u32,
    height: u32,
    palette: Vec<u32>,
}

pub struct Track {
    pub number: u64,
    language: Option<String>,
    name: Option<String>,
    default: bool,
    forced: bool,
    // PGS, VobSub and other picture subtitles: nothing to read as text.
    graphic: bool,
    format: Option<&'static str>,
    // How the track's blocks are stored: zlib, and the leading bytes stripped from each.
    pub zlib: bool,
    pub strip: Vec<u8>,
    // A VobSub track whose pictures can be shown.
    pub frame: Option<Frame>,
    pub cues: Vec<Cue>,
    pub pictures: Vec<PictureCue>,
    // R-425: the track went past the limits; what is here is only part of it.
    pub truncated: bool,
}

impl Track {
    /// A track with something to read: text, or pictures that can be shown.
    pub fn readable(&self) -> bool {
        !self.graphic || self.frame.is_some()
    }

    /// As src/backend/mkv-subtitles.ts's EmbeddedTrack.
    pub fn to_json(&self) -> Value {
        let cues: Vec<Value> =
            self.cues.iter().map(|cue| json!({ "start": cue.start, "end": cue.end, "text": cue.text })).collect();
        let mut track = json!({
            "number": self.number,
            "default": self.default,
            "forced": self.forced,
            "graphic": self.graphic,
        });
        track["cues"] = cues.into();
        if let Some(language) = &self.language {
            track["language"] = json!(language);
        }
        if let Some(name) = &self.name {
            track["name"] = json!(name);
        }
        if let Some(format) = self.format {
            track["format"] = json!(format);
        }
        if self.truncated {
            track["truncated"] = json!(true);
        }
        if let Some(frame) = &self.frame {
            track["picture"] = json!({
                "width": frame.width,
                "height": frame.height,
                "palette": frame.palette,
                "zlib": self.zlib,
            });
            if !self.strip.is_empty() {
                track["picture"]["strip"] = json!(B64.encode(&self.strip));
            }
            let pictures = self.pictures.iter();
            track["pictures"] = pictures
                .map(|cue| json!({ "start": cue.start, "end": cue.end, "at": cue.at, "size": cue.size }))
                .collect();
        }
        track
    }
}

// Up to the first NUL, at most 200 UTF-16 units.
fn short_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut units = 0;
    text.chars()
        .take_while(|&c| {
            units += c.len_utf16();
            c != '\0' && units <= 200
        })
        .collect()
}

pub fn parse_tracks(bytes: &[u8]) -> Result<Vec<Track>, Failure> {
    let mut found: Vec<Track> = Vec::new();
    for entry in children(bytes) {
        let (kind, entry) = entry?;
        if kind != id::TRACK_ENTRY || found.len() >= MAX_TRACKS {
            continue;
        }
        let (mut number, mut kind, mut codec) = (0, 0, String::new());
        let (mut language, mut bcp47, mut name) = (String::new(), String::new(), String::new());
        let (mut default, mut forced, mut unusable) = (true, false, false);
        let (mut zlib, mut strip, mut private) = (false, Vec::new(), None);
        for field in children(entry) {
            let (field, data) = field?;
            match field {
                id::TRACK_NUMBER => number = uint(data),
                id::TRACK_TYPE => kind = uint(data),
                id::CODEC_ID => codec = short_text(data),
                id::LANGUAGE => language = short_text(data),
                id::LANGUAGE_BCP47 => bcp47 = short_text(data),
                id::NAME => name = short_text(data),
                id::FLAG_DEFAULT => default = uint(data) != 0,
                id::FLAG_FORCED => forced = uint(data) != 0,
                id::CODEC_PRIVATE => private = Some(&data[..data.len().min(64 * 1024)]),
                id::CONTENT_ENCODINGS => {
                    for encoding in children(data) {
                        let (encoding, data) = encoding?;
                        if encoding != id::CONTENT_ENCODING {
                            continue;
                        }
                        for part in children(data) {
                            let (part, data) = part?;
                            unusable |= part == id::CONTENT_ENCRYPTION;
                            if part != id::CONTENT_COMPRESSION {
                                continue;
                            }
                            // Algorithm 0 (the default) is zlib; 3 (mkvmerge's default) strips the same leading bytes
                            // from every block, which are put back on reading (R-417). Others are not supported.
                            let (mut algorithm, mut settings) = (0, None);
                            for item in children(data) {
                                match item? {
                                    (id::CONTENT_COMP_ALGO, data) => algorithm = uint(data),
                                    (id::CONTENT_COMP_SETTINGS, data) => settings = Some(data),
                                    _ => {}
                                }
                            }
                            match (algorithm, settings) {
                                (0, _) => zlib = true,
                                (3, Some(settings)) if settings.len() <= 256 => strip = settings.to_vec(),
                                _ => unusable = true,
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        if kind != 0x11 || number == 0 || unusable {
            continue;
        }
        let format = match codec.as_str() {
            "S_TEXT/UTF8" | "S_TEXT/ASCII" => Some("srt"),
            "S_TEXT/ASS" | "S_ASS" => Some("ass"),
            "S_TEXT/SSA" | "S_SSA" => Some("ssa"),
            "S_TEXT/WEBVTT" => Some("vtt"),
            _ => None,
        };
        let graphic =
            ["S_HDMV/PGS", "S_HDMV/TEXTST", "S_VOBSUB", "S_DVBSUB", "S_IMAGE/BMP"].contains(&codec.as_str());
        if format.is_none() && !graphic {
            continue;
        }
        let code = if bcp47.is_empty() { language } else { bcp47 };
        let track = Track {
            number,
            language: Some(code).filter(|code| !code.is_empty() && code != "und"),
            name: Some(name).filter(|name| !name.is_empty()),
            default,
            forced,
            graphic,
            format,
            zlib,
            strip,
            // It can be shown when its header gives the palette.
            frame: private.filter(|_| codec == "S_VOBSUB").and_then(parse_frame),
            cues: Vec::new(),
            pictures: Vec::new(),
            truncated: false,
        };
        // A number used again replaces the track that had it.
        match found.iter_mut().find(|other| other.number == number) {
            Some(other) => *other = track,
            None => found.push(track),
        }
    }
    Ok(found)
}

// The text of a .idx file: "size: 720x480" and "palette: 000000, f0f0f0, …" (16 colours).
fn parse_frame(private: &[u8]) -> Option<Frame> {
    fn blank(c: &char) -> bool {
        *c == ' ' || *c == '\t'
    }
    let text: String = private.iter().map(|&byte| char::from(byte)).collect();
    let values = |key: &str| {
        let lines = text.split(['\n', '\r']);
        lines
            .filter_map(|line| {
                let line = line.trim_start_matches([' ', '\t']);
                line.get(..key.len())?.eq_ignore_ascii_case(key).then(|| &line[key.len()..])
            })
            .collect::<Vec<_>>()
    };
    let number = |text: &str| -> Option<(u32, usize)> {
        let digits = text.bytes().take(5).take_while(u8::is_ascii_digit).count();
        Some((text[..digits].parse().ok()?, digits))
    };
    let size = values("size:").into_iter().find_map(|line| {
        let line = line.trim_start_matches([' ', '\t']);
        let (width, digits) = number(line)?;
        let line = line[digits..].trim_start_matches([' ', '\t']).strip_prefix(['x', 'X'])?;
        let (height, _) = number(line.trim_start_matches([' ', '\t']))?;
        Some((width, height))
    });
    let line = values("palette:").into_iter().find_map(|line| {
        let colours = |c: &char| c.is_ascii_hexdigit() || *c == ',' || blank(c);
        let line: String = line.chars().skip_while(blank).take_while(colours).take(400).collect();
        (!line.is_empty()).then_some(line)
    })?;
    let palette: Vec<u32> = line
        .split(',')
        .take(16)
        .map(|colour| colour.trim_matches([' ', '\t']))
        .map(|colour| u32::from_str_radix(colour, 16).ok().filter(|_| colour.len() == 6))
        .collect::<Option<_>>()?;
    let (width, height) = size.unwrap_or((720, 480));
    let fits = (1..=1920).contains(&width) && (1..=1088).contains(&height);
    (fits && palette.len() == 16).then_some(Frame { width, height, palette })
}

pub struct Timing {
    pub stop: Option<f64>,
}

/// When a VobSub packet stops showing, from its control sequences; None when it is not a picture packet. The window
/// decodes the picture itself (src/shared/vobsub.ts).
pub fn vobsub_timing(data: &[u8]) -> Option<Timing> {
    if !(8..=64 * 1024).contains(&data.len()) {
        return None;
    }
    let u16_at = |at: usize| usize::from(data[at]) << 8 | usize::from(data[at + 1]);
    // A stated size of 0 marks the 32-bit layout of HD-DVD subtitles, which is not read.
    let first = u16_at(2);
    if u16_at(0) == 0 || first < 4 || first + 4 > data.len() {
        return None;
    }
    let (mut stop, mut area, mut fields) = (None, false, false);
    let mut at = first;
    for _ in 0..64 {
        let delay = (u16_at(at) * 1024) as f64 / 90000.0;
        let next = u16_at(at + 2);
        let mut p = at + 4;
        while p < data.len() {
            let command = data[p];
            p += 1;
            // The bytes a command needs must be inside the packet.
            let needs = match command {
                3 | 4 | 7 => 2,
                5 => 6,
                6 => 4,
                _ => 0,
            };
            if p + needs > data.len() {
                return None;
            }
            match command {
                0 | 1 | 3 | 4 => {}
                2 => stop = stop.or(Some(delay)),
                5 => area = true,
                6 => fields = true,
                7 => {
                    // Colour changes inside the picture: skipped by their stated size.
                    let size = u16_at(p);
                    if size < 2 {
                        return None;
                    }
                    p += size - needs;
                }
                // 0xff ends the sequence; an unknown command ends the reading of this sequence too.
                _ => break,
            }
            p += needs;
        }
        // The last sequence points at itself; one that points backwards would never end.
        if next <= at || next + 4 > data.len() {
            break;
        }
        at = next;
    }
    (area && fields).then_some(Timing { stop })
}

// What JavaScript's trim() takes for white space.
fn js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn tidy_lines(text: &str) -> String {
    let lines = text.split('\n').map(|line| line.trim_matches(js_space)).filter(|line| !line.is_empty());
    lines.collect::<Vec<_>>().join("\n")
}

// Takes out {…} blocks; `keep` sees each one and tells whether it stays.
fn without_blocks(text: &str, opening: &str, mut part: impl FnMut(&str, bool)) {
    let mut rest = text;
    while let Some(start) = rest.find(opening) {
        let Some(length) = rest[start..].find('}') else { break };
        part(&rest[..start], false);
        part(&rest[start..=start + length], true);
        rest = &rest[start + length + 1..];
    }
    part(rest, false);
}

// The words and line breaks of an ASS line (as assText in src/shared/subtitles.ts): override blocks go away, and so do
// the drawings between {\p1} and {\p0}.
fn ass_text(raw: &str) -> String {
    let (mut drawing, mut out) = (false, String::new());
    without_blocks(raw, "{", |part, block| {
        if block {
            let modes = part.match_indices("\\p").map(|(at, _)| &part[at + 2..]);
            if let Some(mode) = { modes }.find(|mode| mode.starts_with(|c: char| c.is_ascii_digit())) {
                drawing = mode.chars().take_while(char::is_ascii_digit).any(|digit| digit != '0');
            }
        } else if !drawing {
            out += part;
        }
    });
    tidy_lines(&out.replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " "))
}

/// The text of one block as it is shown; empty when there is none.
pub fn cue_text(track: &Track, payload: &[u8]) -> String {
    let text = String::from_utf8_lossy(payload).replace('\0', "");
    let text = match track.format {
        // "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text"; the text may hold commas.
        Some("ass" | "ssa") => return text.splitn(9, ',').nth(8).map(ass_text).unwrap_or_default(),
        // Cue settings line, cue identifier line, then the text.
        Some("vtt") => text.splitn(3, '\n').nth(2).unwrap_or_default().to_string(),
        _ => text,
    };
    let mut out = String::new();
    without_blocks(&text.replace('\r', ""), "{\\", |part, block| {
        if !block {
            out += part;
        }
    });
    tidy_lines(&out)
}

/// Where the cue index is, from the start of the Segment's data.
pub fn parse_seek_head(bytes: &[u8]) -> Result<Option<u64>, Failure> {
    for seek in children(bytes) {
        let (kind, seek) = seek?;
        if kind != id::SEEK {
            continue;
        }
        let (mut target, mut position) = (0, None);
        for item in children(seek) {
            match item? {
                (id::SEEK_ID, data) => target = uint(data),
                (id::SEEK_POSITION, data) => position = Some(uint(data)),
                _ => {}
            }
        }
        if target == u64::from(id::CUES) && position.is_some() {
            return Ok(position);
        }
    }
    Ok(None)
}

/// One entry of the cue index that points at a subtitle block (R-417).
pub struct IndexEntry {
    pub time: f64,
    pub track: u64,
    // Counted from the start of the Segment's data, and from the start of the cluster's.
    pub cluster: u64,
    pub relative: u64,
    pub duration: f64,
}

#[derive(Default)]
pub struct CueIndex {
    pub entries: Vec<IndexEntry>,
    // Tracks the index names at all (short pieces included), so a track whose every entry was skipped is still known
    // to be indexed and the file is not read whole for it.
    pub covered: HashSet<u64>,
    // Where clusters start, by time, from any track's entries: a file whose index has no subtitle places is read from
    // the cluster at the playback time onwards (R-425).
    pub clusters: Vec<(f64, u64)>,
}

/// `check` is called now and then, to stop a long read.
pub fn parse_cues(
    bytes: &[u8],
    tracks: &[Track],
    scale: f64,
    most: usize,
    mut check: impl FnMut() -> Result<(), Failure>,
) -> Result<CueIndex, Failure> {
    let wanted: HashMap<u64, bool> =
        tracks.iter().filter(|track| track.readable()).map(|track| (track.number, track.frame.is_none())).collect();
    let mut index = CueIndex::default();
    let mut clusters = HashSet::new();
    for (count, point) in children(bytes).enumerate() {
        let (kind, point) = point?;
        if count % 4096 == 0 {
            check()?;
        }
        if kind != id::CUE_POINT {
            continue;
        }
        let mut time = 0;
        let first = index.entries.len();
        for item in children(point) {
            let (item, data) = item?;
            if item == id::CUE_TIME {
                time = uint(data);
            }
            if item != id::CUE_TRACK_POSITIONS {
                continue;
            }
            let (mut track, mut cluster, mut relative, mut duration) = (0, None, None, 0);
            for field in children(data) {
                match field? {
                    (id::CUE_TRACK, data) => track = uint(data),
                    (id::CUE_CLUSTER_POSITION, data) => cluster = Some(uint(data)),
                    (id::CUE_RELATIVE_POSITION, data) => relative = Some(uint(data)),
                    (id::CUE_DURATION, data) => duration = uint(data),
                    _ => {}
                }
            }
            let Some(cluster) = cluster else { continue };
            if clusters.len() < 200_000 && clusters.insert(cluster) {
                index.clusters.push((time as f64 * scale / 1e9, cluster));
            }
            let (Some(relative), Some(&is_text)) = (relative, wanted.get(&track)) else { continue };
            index.covered.insert(track);
            let duration = duration as f64 * scale / 1e9;
            if is_text && duration > 0.0 && duration < SHORT_CUE {
                continue;
            }
            // Checked per entry: one cue point may hold a great many positions.
            if index.entries.len() >= most {
                return Err("內嵌字幕過大".into());
            }
            index.entries.push(IndexEntry { time: 0.0, track, cluster, relative, duration });
        }
        // The time may come after the places.
        for entry in &mut index.entries[first..] {
            entry.time = time as f64 * scale / 1e9;
        }
    }
    index.clusters.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    Ok(index)
}
