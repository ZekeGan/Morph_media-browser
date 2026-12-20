// What an audio file says about itself: title, album, artist, year, track and, when asked, how long it is; and its
// cover (R-646).
use std::fs::File;
use std::io::{BufReader, Error, Read, Seek, SeekFrom};
use std::path::Path;

use lofty::config::ParseOptions;
use lofty::file::{AudioFile, FileType, TaggedFile, TaggedFileExt};
use lofty::picture::PictureType;
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag};
use ogg_pager::Packets;
use serde_json::{json, Map, Value};

use crate::folder::{ends, exact};
use crate::mkv;
use crate::picture_type;
use crate::stream;

#[derive(Clone, Default)]
pub struct Audio {
    pub title: Option<String>,
    pub album: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub year: Option<i64>,
    pub track: Option<i64>,
    pub disc: Option<i64>,
    /// In seconds.
    pub length: Option<f64>,
}

const MOST: u64 = 256 * 1024 * 1024;
const HEADER_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
const LARGEST_COVER: usize = 8 * 1024 * 1024;

/// The tags the album page shows (src/shared/album.ts AudioTags); a file that cannot be read has none.
pub fn tags(path: &Path) -> Value {
    let Ok(Ok(audio)) = std::panic::catch_unwind(|| read(path, true)) else { return json!({}) };
    let mut tags = Map::new();
    let mut put = |name: &str, value: Option<Value>| {
        if let Some(value) = value {
            tags.insert(name.into(), value);
        }
    };
    put("title", audio.title.map(Value::from));
    put("artist", audio.artist.map(Value::from));
    put("albumArtist", audio.album_artist.map(Value::from));
    put("album", audio.album.map(Value::from));
    put("year", audio.year.map(Value::from));
    put("track", audio.track.filter(|track| (1..=9999).contains(track)).map(Value::from));
    put("disc", audio.disc.filter(|disc| (1..=99).contains(disc)).map(Value::from));
    put("duration", audio.length.filter(|length| length.is_finite()).map(Value::from));
    Value::Object(tags)
}

/// The cover inside an audio file: the front cover, or else its first picture, with its type by content. Otherwise the
/// status the page is given: none (204), too large (413), not a picture shown here (415), not understood (422).
pub fn cover(path: &Path) -> Result<(&'static str, Vec<u8>), u16> {
    let file = stream::open_safe(path).map_err(|_| 422u16)?;
    let path = exact(path);
    let meta = file.metadata().map_err(|_| 422u16)?;
    if !meta.is_file() {
        return Err(422);
    }
    if meta.len() > MOST {
        return Err(413);
    }
    let options = ParseOptions::new().read_properties(false).read_cover_art(true);
    let found = std::panic::catch_unwind(|| probe(file, &path, options)).map_err(|_| 422u16)?.ok_or(422u16)?;
    let pictures: Vec<_> = found.tags().iter().flat_map(|tag| tag.pictures()).collect();
    let front = pictures.iter().find(|picture| picture.pic_type() == PictureType::CoverFront);
    let picture = front.or(pictures.first()).ok_or(204u16)?;
    if picture.data().len() > LARGEST_COVER {
        return Err(413);
    }
    let kind = picture_type::by_content(picture.data()).ok_or(415u16)?;
    Ok((kind, picture.data().to_vec()))
}

fn probe(file: File, path: &Path, options: ParseOptions) -> Option<TaggedFile> {
    let mut probe = Probe::new(BufReader::new(file)).options(options);
    if let Some(kind) = FileType::from_path(path) {
        probe = probe.set_file_type(kind);
    }
    // By its content first, as a file may be named wrongly.
    probe.guess_file_type().ok()?.read().ok()
}

/// A file that is not understood says nothing; an error is the computer's (a locked file, a share that is gone).
pub fn read(path: &Path, length: bool) -> Result<Audio, Error> {
    let path = exact(path);
    let mut file = File::open(&path)?;
    let meta = file.metadata()?;
    let file_len = meta.len();
    if !meta.is_file() || file_len > HEADER_LIMIT {
        return Ok(Audio::default());
    }
    if ends(&path.to_string_lossy(), &[".weba"]) {
        return Ok(mkv::about(&path).map(|(length, tags)| named(length, &tags)).unwrap_or_default());
    }
    let mut start = Vec::new();
    (&mut file).take(64).read_to_end(&mut start)?;
    file.rewind()?;
    if start.starts_with(b"OggS") && start.get(28..33) == Some(b"\x7fFLAC") {
        return Ok(flac_in_ogg(&mut BufReader::new(file)).unwrap_or_default());
    }
    let options = ParseOptions::new().read_properties(length).read_cover_art(false);
    let Some(found) = probe(file, &path, options) else {
        let fallback = if !length {
            None
        } else if ends(&path.to_string_lossy(), &[".mp3"]) {
            mp3_duration(&path, file_len)
        } else if ends(&path.to_string_lossy(), &[".aac"]) {
            aac_duration(&path, file_len)
        } else {
            None
        };
        return Ok(Audio { length: fallback, ..Audio::default() });
    };
    // The file's usual kind of tag first, then any other it has.
    let tags: Vec<&Tag> = found.primary_tag().into_iter().chain(found.tags()).collect();
    let text = |key: ItemKey| tags.iter().find_map(|tag| tag.get_string(key).and_then(tidy));
    let number = |key: ItemKey| tags.iter().find_map(|tag| tag.get_string(key).and_then(first_number));
    let duration = if !length {
        None
    } else {
        let reported = Some(found.properties().duration().as_secs_f64()).filter(|d| *d > 0.0 && d.is_finite());
        match found.file_type() {
            // Raw ADTS AAC has no container duration header; walk frame headers for exact length (R-657).
            FileType::Aac => aac_duration(&path, file_len),
            // CBR / Xing / Info / VBRI MP3s use lofty's fast header calculation; VBR MP3s without a
            // duration header (or corrupt 0-length headers) fall back to an exact MPEG frame header scan (R-657).
            FileType::Mpeg => {
                if reported.is_some() && first_frames(&path).is_ok_and(|bytes| steady(&bytes)) {
                    reported
                } else {
                    mp3_duration(&path, file_len)
                }
            }
            _ => reported,
        }
    };
    Ok(Audio {
        title: text(ItemKey::TrackTitle),
        album: text(ItemKey::AlbumTitle),
        artist: text(ItemKey::TrackArtist),
        album_artist: text(ItemKey::AlbumArtist),
        year: text(ItemKey::RecordingDate).or_else(|| text(ItemKey::Year)).and_then(|date| year(&date)),
        track: number(ItemKey::TrackNumber),
        disc: number(ItemKey::DiscNumber),
        length: duration,
    })
}

// "3", "03" and "3/12" are the third: the number at the start, as JavaScript's parseInt reads it.
fn first_number(text: &str) -> Option<i64> {
    let text = text.trim_start();
    let (sign, rest) = match text.strip_prefix('-') {
        Some(rest) => (-1, rest),
        None => (1, text.strip_prefix('+').unwrap_or(text)),
    };
    let digits: String = rest.chars().take_while(char::is_ascii_digit).take(18).collect();
    digits.parse::<i64>().ok().map(|number| sign * number)
}

// Advance past zero or more leading ID3v2 tags (including optional ID3v2.4 footers).
fn skip_id3v2(file: &mut File) -> Result<u64, Error> {
    let mut offset = 0u64;
    for _ in 0..8 {
        file.seek(SeekFrom::Start(offset))?;
        let mut tag = [0u8; 10];
        if file.read_exact(&mut tag).is_err() {
            break;
        }
        if !tag.starts_with(b"ID3") || tag[6..10].iter().any(|&b| b & 0x80 != 0) {
            break;
        }
        let body = tag[6..10].iter().fold(0u64, |size, &byte| (size << 7) | u64::from(byte & 0x7f));
        let footer = if tag[5] & 0x10 != 0 { 10 } else { 0 };
        offset = offset.saturating_add(10 + body + footer);
    }
    file.seek(SeekFrom::Start(offset))?;
    Ok(offset)
}

// Where the sound of an MP3 file starts, after its tag(s).
fn first_frames(path: &Path) -> Result<Vec<u8>, Error> {
    let mut file = File::open(path)?;
    skip_id3v2(&mut file)?;
    let mut bytes = Vec::new();
    file.take(256 * 1024).read_to_end(&mut bytes)?;
    Ok(bytes)
}

// The length of an MP3 file comes from its header about the whole file, or else from its size and bit rate. The second
// is wrong when the bit rate changes, so a file without that header is asked for its first frames.
fn steady(bytes: &[u8]) -> bool {
    const FRAMES: usize = 100;
    // The first frame may come after some padding.
    let Some(mut at) = (0..bytes.len()).find(|&at| {
        mpeg_frame(&bytes[at..]).is_some_and(|first| {
            bytes.get(at + first.size..).is_some_and(|next| {
                mpeg_frame(next).is_some_and(|second| second.version == first.version && second.layer == first.layer)
            })
        })
    }) else {
        return false;
    };
    let first = &bytes[at..bytes.len().min(at + 200)];
    if [&b"Xing"[..], b"Info", b"VBRI"].iter().any(|name| first.windows(4).any(|part| part == *name)) {
        return true;
    }
    let mut rate = None;
    for _ in 0..FRAMES {
        let Some(f) = bytes.get(at..).and_then(mpeg_frame) else { break };
        if *rate.get_or_insert(f.kbps) != f.kbps {
            return false;
        }
        at += f.size;
    }
    true
}

#[derive(Clone, Copy)]
struct MpegFrame {
    version: u8,
    layer: u8,
    kbps: usize,
    size: usize,
    samples: usize,
    sample_rate: usize,
}

// MPEG 1 / 2 / 2.5, Layer I / II / III frame header parser.
fn mpeg_frame(bytes: &[u8]) -> Option<MpegFrame> {
    const M1_L1: [usize; 15] = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
    const M1_L2: [usize; 15] = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
    const M1_L3: [usize; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const M2_L1: [usize; 15] = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
    const M2_L23: [usize; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

    let &[0xff, kind, rates, ..] = bytes else { return None };
    if kind & 0xe0 != 0xe0 {
        return None;
    }
    let version = (kind >> 3) & 3;
    let layer = (kind >> 1) & 3;
    if version == 1 || layer == 0 {
        return None;
    }
    let table = match (version == 3, layer) {
        (true, 3) => &M1_L1,
        (true, 2) => &M1_L2,
        (true, 1) => &M1_L3,
        (false, 3) => &M2_L1,
        (false, _) => &M2_L23,
        _ => return None,
    };
    let kbps = *table.get(usize::from(rates >> 4)).filter(|kbps| **kbps > 0)?;
    let base_rate = *[44100usize, 48000, 32000].get(usize::from((rates >> 2) & 3))?;
    let sample_rate = match version {
        3 => base_rate,
        2 => base_rate / 2,
        _ => base_rate / 4,
    };
    let padding = usize::from((rates >> 1) & 1);
    let (samples, size) = match layer {
        3 => (384, (12_000 * kbps / sample_rate + padding) * 4),
        2 => (1152, 144_000 * kbps / sample_rate + padding),
        1 => {
            if version == 3 {
                (1152, 144_000 * kbps / sample_rate + padding)
            } else {
                (576, 72_000 * kbps / sample_rate + padding)
            }
        }
        _ => return None,
    };
    (size >= 4).then_some(MpegFrame { version, layer, kbps, size, samples, sample_rate })
}

// Fill a rolling buffer from `file` until it holds at least `want` unread bytes (or EOF).
fn refill(file: &mut File, buf: &mut Vec<u8>, pos: &mut usize, want: usize, eof: &mut bool) {
    if buf.len().saturating_sub(*pos) >= want || *eof {
        return;
    }
    if *pos > 0 {
        buf.drain(..*pos);
        *pos = 0;
    }
    let mut chunk = [0u8; 64 * 1024];
    while buf.len() < want {
        match file.read(&mut chunk) {
            Ok(0) => {
                *eof = true;
                break;
            }
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(_) => {
                *eof = true;
                break;
            }
        }
    }
}

fn is_trailing_tag(bytes: &[u8]) -> bool {
    bytes.starts_with(b"TAG") || bytes.starts_with(b"APETAGEX") || bytes.starts_with(b"LYRICSBEGIN")
}

// Exact duration of an MPEG audio stream (including VBR MP3 without Xing/VBRI headers) by walking frame headers.
fn mp3_duration(path: &Path, file_len: u64) -> Option<f64> {
    if file_len == 0 || file_len > MOST {
        return None;
    }
    let mut file = File::open(path).ok()?;
    skip_id3v2(&mut file).ok()?;
    let mut buf = Vec::with_capacity(64 * 1024);
    let mut pos = 0usize;
    let mut eof = false;
    refill(&mut file, &mut buf, &mut pos, 256 * 1024, &mut eof);

    // Find the first confirmed frame sync (two consecutive matching frames, or one exact frame to EOF).
    let scan_limit = buf.len().min(256 * 1024);
    let mut locked_kind: Option<(u8, u8)> = None;
    let mut found_at = None;
    for at in 0..scan_limit {
        let Some(first) = mpeg_frame(&buf[at..]) else { continue };
        let next_at = at + first.size;
        let confirmed = if let Some(second) = buf.get(next_at..).and_then(mpeg_frame) {
            second.version == first.version && second.layer == first.layer
        } else {
            eof && next_at == buf.len()
        };
        if confirmed {
            locked_kind = Some((first.version, first.layer));
            found_at = Some(at);
            break;
        }
    }
    let ((version, layer), start) = (locked_kind?, found_at?);
    pos = start;

    let mut total_seconds = 0.0f64;
    let mut frames = 0usize;
    let mut is_first = true;
    loop {
        refill(&mut file, &mut buf, &mut pos, 8192, &mut eof);
        let rem = &buf[pos..];
        if rem.len() < 4 || is_trailing_tag(rem) {
            break;
        }
        if let Some(f) = mpeg_frame(rem).filter(|f| f.version == version && f.layer == layer && f.size <= rem.len()) {
            let header_only = is_first && {
                let slice = &rem[..rem.len().min(200)];
                [&b"Xing"[..], b"Info", b"VBRI"].iter().any(|tag| slice.windows(4).any(|w| w == *tag))
            };
            is_first = false;
            if !header_only {
                total_seconds += f.samples as f64 / f.sample_rate as f64;
                frames += 1;
            }
            pos += f.size;
            continue;
        }
        // Tolerate brief padding/corruption between frames (up to 4 KiB) if a confirmed frame pair follows.
        let search = rem.len().min(4096);
        let resync = (1..search).find(|&delta| {
            mpeg_frame(&rem[delta..]).is_some_and(|first| {
                first.version == version
                    && first.layer == layer
                    && rem.get(delta + first.size..).and_then(mpeg_frame).is_some_and(|second| {
                        second.version == version && second.layer == layer
                    })
            })
        });
        match resync {
            Some(delta) => pos += delta,
            None => break,
        }
    }
    (frames > 0 && total_seconds > 0.0 && total_seconds.is_finite()).then_some(total_seconds)
}

#[derive(Clone, Copy)]
struct AdtsFrame {
    size: usize,
    samples: usize,
    sample_rate: usize,
}

// Raw ADTS AAC frame header parser (ISO/IEC 13818-7 / 14496-3).
fn adts_frame(bytes: &[u8]) -> Option<AdtsFrame> {
    const RATES: [usize; 13] = [
        96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
    ];
    if bytes.len() < 7 || bytes[0] != 0xff || (bytes[1] & 0xf6) != 0xf0 {
        return None;
    }
    let sample_rate = *RATES.get(usize::from((bytes[2] >> 2) & 0x0f))?;
    let size = (usize::from(bytes[3] & 0x03) << 11)
        | (usize::from(bytes[4]) << 3)
        | usize::from(bytes[5] >> 5);
    let header_len = if (bytes[1] & 0x01) == 0 { 9 } else { 7 };
    if size < header_len {
        return None;
    }
    let blocks = usize::from(bytes[6] & 0x03) + 1;
    Some(AdtsFrame { size, samples: blocks * 1024, sample_rate })
}

// Exact duration of a raw ADTS .aac file by walking ADTS frame headers.
fn aac_duration(path: &Path, file_len: u64) -> Option<f64> {
    if file_len == 0 || file_len > MOST {
        return None;
    }
    let mut file = File::open(path).ok()?;
    skip_id3v2(&mut file).ok()?;
    let mut buf = Vec::with_capacity(64 * 1024);
    let mut pos = 0usize;
    let mut eof = false;
    refill(&mut file, &mut buf, &mut pos, 256 * 1024, &mut eof);

    let scan_limit = buf.len().min(256 * 1024);
    let mut locked_rate: Option<usize> = None;
    let mut found_at = None;
    for at in 0..scan_limit {
        let Some(first) = adts_frame(&buf[at..]) else { continue };
        let next_at = at + first.size;
        let confirmed = if let Some(second) = buf.get(next_at..).and_then(adts_frame) {
            second.sample_rate == first.sample_rate
        } else {
            eof && next_at == buf.len()
        };
        if confirmed {
            locked_rate = Some(first.sample_rate);
            found_at = Some(at);
            break;
        }
    }
    let (sample_rate, start) = (locked_rate?, found_at?);
    pos = start;

    let mut total_seconds = 0.0f64;
    let mut frames = 0usize;
    loop {
        refill(&mut file, &mut buf, &mut pos, 16 * 1024, &mut eof);
        let rem = &buf[pos..];
        if rem.len() < 7 || is_trailing_tag(rem) {
            break;
        }
        if let Some(f) = adts_frame(rem).filter(|f| f.sample_rate == sample_rate && f.size <= rem.len()) {
            total_seconds += f.samples as f64 / f.sample_rate as f64;
            frames += 1;
            pos += f.size;
            continue;
        }
        let search = rem.len().min(4096);
        let resync = (1..search).find(|&delta| {
            adts_frame(&rem[delta..]).is_some_and(|first| {
                first.sample_rate == sample_rate
                    && rem
                        .get(delta + first.size..)
                        .and_then(adts_frame)
                        .is_some_and(|second| second.sample_rate == sample_rate)
            })
        });
        match resync {
            Some(delta) => pos += delta,
            None => break,
        }
    }
    (frames > 0 && total_seconds > 0.0 && total_seconds.is_finite()).then_some(total_seconds)
}

// FLAC inside an Ogg file: the second packet holds the tags.
fn flac_in_ogg(file: &mut (impl Read + Seek)) -> Option<Audio> {
    let (packets, _) = Packets::read_count(file, 2).ok()?;
    let mut packets = packets.iter();
    // 0x7f "FLAC", two bytes of version, two of count, "fLaC", the block's four; then ten bytes of sizes.
    let about: [u8; 8] = packets.next()?.get(27..35)?.try_into().ok()?;
    let about = u64::from_be_bytes(about);
    let (rate, samples) = (about >> 44, about & 0xf_ffff_ffff);
    // Not always written there; the last page says how many samples came before it.
    let samples = if samples > 0 { samples } else { last_sample(file).unwrap_or(0) };
    let length = (rate > 0 && samples > 0).then(|| samples as f64 / rate as f64);
    let tags = packets.next().and_then(|packet| comments(packet.get(4..)?)).unwrap_or_default();
    Some(named(length, &tags))
}

fn last_sample(file: &mut (impl Read + Seek)) -> Option<u64> {
    // A page is at most 64 KiB.
    let size = file.seek(SeekFrom::End(0)).ok()?;
    file.seek(SeekFrom::Start(size.saturating_sub(128 * 1024))).ok()?;
    let mut end = Vec::new();
    file.read_to_end(&mut end).ok()?;
    let page = end.windows(4).rposition(|part| part == b"OggS")?;
    let position = end.get(page + 6..page + 14)?.try_into().ok()?;
    // All ones: no packet ends in that page.
    Some(u64::from_le_bytes(position)).filter(|position| *position != u64::MAX)
}

// NAME=text, each after its length; the program that wrote them comes first.
fn comments(mut bytes: &[u8]) -> Option<Vec<(String, String)>> {
    let number = |bytes: &mut &[u8]| {
        let (size, rest) = bytes.split_first_chunk::<4>()?;
        *bytes = rest;
        Some(u32::from_le_bytes(*size) as usize)
    };
    let writer = number(&mut bytes)?;
    bytes = bytes.get(writer..)?;
    let mut found = Vec::new();
    for _ in 0..number(&mut bytes)? {
        let Some((text, rest)) = number(&mut bytes).and_then(|size| bytes.split_at_checked(size)) else { break };
        bytes = rest;
        if let Some((name, text)) = String::from_utf8_lossy(text).split_once('=') {
            found.push((name.to_string(), text.to_string()));
        }
    }
    Some(found)
}

fn named(length: Option<f64>, tags: &[(String, String)]) -> Audio {
    let text = |names: &[&str]| {
        let named = |name: &str| names.iter().any(|known| name.eq_ignore_ascii_case(known));
        tags.iter().find(|(name, _)| named(name)).and_then(|(_, text)| tidy(text))
    };
    Audio {
        title: text(&["TITLE"]),
        album: text(&["ALBUM"]),
        artist: text(&["ARTIST"]),
        album_artist: text(&["ALBUMARTIST", "ALBUM_ARTIST"]),
        year: text(&["DATE", "DATE_RELEASED", "YEAR"]).and_then(|date| year(&date)),
        track: text(&["TRACKNUMBER", "PART_NUMBER"]).and_then(|track| first_number(&track)),
        disc: text(&["DISCNUMBER", "DISC"]).and_then(|disc| first_number(&disc)),
        length,
    }
}

fn tidy(text: &str) -> Option<String> {
    let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    (!text.is_empty()).then(|| text.chars().take(300).collect())
}

// 2019, 2019-05-06 and 20190506 all start with the year.
fn year(date: &str) -> Option<i64> {
    date.get(..4)?.parse().ok().filter(|year| (1..=9999).contains(year))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Frames of MPEG 1 layer III at 44.1 kHz: index 9 is 128 kbps, 5 is 64 kbps.
    fn mp3(rates: &[u8]) -> Vec<u8> {
        let frames = rates.iter().map(|rate| {
            let mut bytes = vec![0xff, 0xfb, rate << 4, 0];
            bytes.resize(mpeg_frame(&bytes).unwrap().size, 0);
            bytes
        });
        frames.flatten().collect()
    }

    // Raw ADTS AAC frames at 44.1 kHz (sr_idx = 4), 1 raw data block (1024 samples) each.
    fn adts(lengths: &[usize]) -> Vec<u8> {
        let mut out = Vec::new();
        for &len in lengths {
            let mut frame = vec![0u8; len];
            frame[0] = 0xff;
            frame[1] = 0xf1; // MPEG-4, layer 0, no CRC (7-byte header)
            frame[2] = (1 << 6) | (4 << 2); // AAC-LC, 44.1 kHz
            frame[3] = ((len >> 11) & 0x03) as u8;
            frame[4] = ((len >> 3) & 0xff) as u8;
            frame[5] = (((len & 0x07) << 5) | 0x1f) as u8;
            frame[6] = 0xfc; // 1 raw data block
            out.extend_from_slice(&frame);
        }
        out
    }

    fn id3v2(payload_len: usize, footer: bool) -> Vec<u8> {
        let mut tag = Vec::with_capacity(10 + payload_len + if footer { 10 } else { 0 });
        tag.extend_from_slice(b"ID3");
        tag.push(4);
        tag.push(0);
        tag.push(if footer { 0x10 } else { 0x00 });
        for shift in [21, 14, 7, 0] {
            tag.push(((payload_len >> shift) & 0x7f) as u8);
        }
        tag.resize(10 + payload_len, 0);
        if footer {
            tag.extend_from_slice(b"3DI\x04\x00\x10\x00\x00\x00\x00");
        }
        tag
    }

    #[test]
    fn a_changing_bit_rate_is_noticed() {
        assert!(steady(&mp3(&[9; 50])));
        assert!(!steady(&mp3(&[[9; 20], [5; 20]].concat())));
        let mut with_header = mp3(&[[9; 20], [5; 20]].concat());
        with_header[36..40].copy_from_slice(b"Xing");
        assert!(steady(&with_header));
        assert!(!steady(b"not a sound file"));
    }

    #[test]
    fn vbr_mp3_without_xing_and_stacked_id3_get_exact_duration() {
        let dir = std::env::temp_dir().join(format!("morph-audio-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("vbr-no-xing.mp3");
        // 40 frames at 44.1 kHz (1152 samples each) = 46080 / 44100 ≈ 1.0449 s,
        // preceded by two stacked ID3v2 tags (one with a footer) and followed by an ID3v1 tag.
        let mut bytes = id3v2(64, true);
        bytes.extend_from_slice(&id3v2(32, false));
        bytes.extend_from_slice(&mp3(&[[9; 20], [5; 20]].concat()));
        bytes.extend_from_slice(b"TAG");
        bytes.extend_from_slice(&[0u8; 125]);
        std::fs::write(&file, &bytes).unwrap();
        let got = read(&file, true).unwrap().length.expect("vbr mp3 should get exact duration");
        let expected = (40.0 * 1152.0) / 44100.0;
        assert!((got - expected).abs() < 0.005, "got {got}, expected {expected}");
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn raw_adts_aac_with_id3_gets_exact_duration() {
        let dir = std::env::temp_dir().join(format!("morph-audio-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("raw.aac");
        // 50 ADTS frames at 44.1 kHz (1024 samples each) = 51200 / 44100 ≈ 1.161 s.
        let mut bytes = id3v2(32, false);
        let lengths: Vec<usize> = (0..50).map(|i| 120 + (i % 5) * 17).collect();
        bytes.extend_from_slice(&adts(&lengths));
        std::fs::write(&file, &bytes).unwrap();
        let got = read(&file, true).unwrap().length.expect("raw adts aac should get exact duration");
        let expected = (50.0 * 1024.0) / 44100.0;
        assert!((got - expected).abs() < 0.005, "got {got}, expected {expected}");
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn corrupt_audio_returns_no_duration() {
        let dir = std::env::temp_dir().join(format!("morph-audio-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let bad_mp3 = dir.join("junk.mp3");
        let bad_aac = dir.join("junk.aac");
        std::fs::write(&bad_mp3, b"not an mp3 at all").unwrap();
        std::fs::write(&bad_aac, b"not an aac at all").unwrap();
        assert_eq!(read(&bad_mp3, true).unwrap().length, None);
        assert_eq!(read(&bad_aac, true).unwrap().length, None);
        let _ = std::fs::remove_file(&bad_mp3);
        let _ = std::fs::remove_file(&bad_aac);
    }
}
