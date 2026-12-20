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
    if !meta.is_file() || meta.len() > MOST {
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
    let Some(found) = probe(file, &path, options) else { return Ok(Audio::default()) };
    // The file's usual kind of tag first, then any other it has.
    let tags: Vec<&Tag> = found.primary_tag().into_iter().chain(found.tags()).collect();
    let text = |key: ItemKey| tags.iter().find_map(|tag| tag.get_string(key).and_then(tidy));
    let number = |key: ItemKey| tags.iter().find_map(|tag| tag.get_string(key).and_then(first_number));
    let certain = match found.file_type() {
        _ if !length => false,
        // Only a guess from the first frame, as these files do not say how long they are.
        FileType::Aac => false,
        FileType::Mpeg => steady(&first_frames(&path)?),
        _ => true,
    };
    Ok(Audio {
        title: text(ItemKey::TrackTitle),
        album: text(ItemKey::AlbumTitle),
        artist: text(ItemKey::TrackArtist),
        album_artist: text(ItemKey::AlbumArtist),
        year: text(ItemKey::RecordingDate).or_else(|| text(ItemKey::Year)).and_then(|date| year(&date)),
        track: number(ItemKey::TrackNumber),
        disc: number(ItemKey::DiscNumber),
        length: certain.then(|| found.properties().duration().as_secs_f64()).filter(|length| *length > 0.0),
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

// Where the sound of an MP3 file starts, after its tag.
fn first_frames(path: &Path) -> Result<Vec<u8>, Error> {
    let mut file = File::open(path)?;
    let mut tag = [0; 10];
    file.read_exact(&mut tag)?;
    let skip = if tag.starts_with(b"ID3") {
        10 + tag[6..].iter().fold(0, |size, &byte| size << 7 | u64::from(byte & 0x7f))
    } else {
        0
    };
    file.seek(SeekFrom::Start(skip))?;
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
        frame(&bytes[at..]).is_some_and(|(_, size)| bytes.get(at + size..).is_some_and(|next| frame(next).is_some()))
    }) else {
        return false;
    };
    let first = &bytes[at..bytes.len().min(at + 200)];
    if [&b"Xing"[..], b"Info", b"VBRI"].iter().any(|name| first.windows(4).any(|part| part == *name)) {
        return true;
    }
    let mut rate = None;
    for _ in 0..FRAMES {
        let Some((kbps, size)) = bytes.get(at..).and_then(frame) else { break };
        if *rate.get_or_insert(kbps) != kbps {
            return false;
        }
        at += size;
    }
    true
}

// The bit rate and the size of the MP3 (layer III) frame that starts here.
fn frame(bytes: &[u8]) -> Option<(usize, usize)> {
    const FIRST: [usize; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const SECOND: [usize; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    let &[0xff, kind, rates, ..] = bytes else { return None };
    // MPEG 1, 2 or 2.5 (11, 10, 00) and layer III (01).
    let version = kind >> 3 & 3;
    if kind & 0xe6 != 0xe2 || version == 1 {
        return None;
    }
    let kbps = *if version == 3 { &FIRST } else { &SECOND }.get(usize::from(rates >> 4)).filter(|kbps| **kbps > 0)?;
    let samples = [44100, 48000, 32000].get(usize::from(rates >> 2 & 3))?;
    let (samples, block) = match version {
        3 => (*samples, 144_000),
        2 => (samples / 2, 72_000),
        _ => (samples / 4, 72_000),
    };
    Some((kbps, block * kbps / samples + usize::from(rates >> 1 & 1)))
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
            bytes.resize(frame(&bytes).unwrap().1, 0);
            bytes
        });
        frames.flatten().collect()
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
}
