// MusicBrainz: recordings, artists, and albums (release-groups, R-393) merged with one of their versions (releases,
// R-449). Covers come from the Cover Art Archive. Every request takes its turn (net::musicbrainz_turn).
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::net::musicbrainz_turn;
use super::site::{Site, Work};
use super::values::{clean, clean_text, cut, each, filled, first, list, number, tags, text};
use super::works::Found;
use super::{language, pattern, source, Failure};

const UUID: &str = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const RELEASE: &str = "artist-credits+recordings+labels+media+genres+tags+release-groups";
// R-671, R-677: album() fetches release/{chosen} with genres+tags so the 2-request fast path still gets them.
const ALBUM_RELEASE: &str = "recordings+labels+media+release-groups+genres+tags";
const DISCS_MAX: usize = 50;

fn is_id(value: &Value) -> Option<String> {
    value.as_str().filter(|id| pattern(&format!("(?i)^{UUID}$")).is_match(id)).map(str::to_ascii_lowercase)
}

fn ask(site: &Site, path: &str, included: &str) -> Result<Value, Failure> {
    musicbrainz_turn(|| site.json(&format!("https://musicbrainz.org/ws/2/{path}?inc={included}&fmt=json")))
}

// The front picture of a release or release-group; it redirects to archive.org.
fn cover(kind: &str, id: &str) -> Option<String> {
    Some(format!("https://coverartarchive.org/{kind}/{id}/front-500"))
}

fn own(data: &Value, id: &str) -> Result<(), Failure> {
    if data["id"] == id {
        Ok(())
    } else {
        Err(source("notFound"))
    }
}

// R-395: a length in milliseconds as "m:ss" or "h:mm:ss"; longer than a day is not a real length.
fn duration(ms: &Value) -> Option<String> {
    let ms = ms.as_f64().filter(|ms| *ms > 0.0 && *ms <= 86_400_000.0)?;
    let total = (ms / 1000.0 + 0.5).floor() as u64;
    let (h, m, s) = (total / 3600, total / 60 % 60, total % 60);
    Some(if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") })
}

fn genres_and_tags(site: &mut Site, data: &Value) {
    site.list("GENRES", &each(&data["genres"], "name"));
    site.list("TAGS", &each(&data["tags"], "name"));
}

// R-381: a name in a preferred language, from the entry's primary aliases for that language; else the name itself.
fn name_in(site: &Site, name: &Value, aliases: &Value) -> String {
    let primary = list(aliases).iter().filter(|alias| alias["primary"] == true);
    let own: Vec<_> = primary.filter_map(|alias| Some((alias["locale"].as_str()?, filled(&alias["name"])?))).collect();
    language::pick(&own, site.languages).map_or_else(|| clean(name), clean_text)
}

fn recording(site: &mut Site, id: &str) -> Found {
    let data = ask(site, &format!("recording/{id}"), "artist-credits+releases+genres+tags")?;
    own(&data, id)?;
    let release = &data["releases"][0];
    site.list("ARTISTS", &each(&data["artist-credit"], "name"));
    site.words("DURATION", &duration(&data["length"]).unwrap_or_default());
    site.text("FIRST_RELEASE", &release["title"]);
    site.text("RELEASE_DATE", first(&[&data["first-release-date"], &release["date"]]));
    genres_and_tags(site, &data);
    Ok(Work {
        title: clean(&data["title"]),
        canonical: format!("https://musicbrainz.org/recording/{id}"),
        ..Work::default()
    })
}

fn artist(site: &mut Site, id: &str) -> Found {
    let data = ask(site, &format!("artist/{id}"), "aliases+genres+tags")?;
    own(&data, id)?;
    site.text("ARTIST_TYPE", &data["type"]);
    site.text("COUNTRY", &data["country"]);
    site.text("BEGIN_DATE", &data["life-span"]["begin"]);
    site.text("END_DATE", &data["life-span"]["end"]);
    site.text("DISAMBIGUATION", &data["disambiguation"]);
    genres_and_tags(site, &data);
    Ok(Work {
        title: name_in(site, &data["name"], &data["aliases"]),
        canonical: format!("https://musicbrainz.org/artist/{id}"),
        ..Work::default()
    })
}

fn discs(data: &Value) -> &[Value] {
    let all = list(&data["media"]);
    &all[..all.len().min(DISCS_MAX)]
}

fn label_names(data: &Value) -> Value {
    list(&data["label-info"]).iter().map(|item| item["label"]["name"].clone()).collect()
}

fn track_count(disc: &Value) -> usize {
    number(&disc["track-count"]).filter(|count| *count > 0.0).map_or(0, |count| count as usize)
}

// A version's own data: label and catalogue number, disc count and format, and the track list (disc-number, title,
// length). Its date is the version's (EDITION_DATE) when the album's first release date is kept apart.
fn edition(site: &mut Site, data: &Value, date_key: &str) {
    site.text(date_key, &data["date"]);
    site.text("COUNTRY", &data["country"]);
    site.text("BARCODE", &data["barcode"]);
    let discs = discs(data);
    site.list(
        "TRACKS",
        &discs.iter().flat_map(|disc| list(&disc["tracks"])).map(|track| track["title"].clone()).collect(),
    );
    site.list("LABEL", &label_names(data));
    site.list("CATALOG_NUMBER", &each(&data["label-info"], "catalog-number"));
    if !discs.is_empty() {
        site.number("DISC_COUNT", &json!(discs.len()));
    }
    site.list("MEDIA_FORMAT", &discs.iter().map(|disc| disc["format"].clone()).collect());
    let total: usize =
        discs.iter().map(|disc| disc["tracks"].as_array().map_or_else(|| track_count(disc), Vec::len)).sum();
    if total > 0 {
        site.number("TRACK_COUNT", &json!(total));
    }
    let lines = discs.iter().enumerate().flat_map(|(disc, data)| {
        list(&data["tracks"]).iter().enumerate().map(move |(index, track)| {
            let number = track["number"].as_str().filter(|number| !number.is_empty());
            let number = number.map_or_else(|| (index + 1).to_string(), str::to_string);
            let length = duration(&track["length"]).map_or(String::new(), |length| format!(" ({length})"));
            json!(format!("{}-{number} {}{length}", disc + 1, clean(&track["title"])))
        })
    });
    site.list("TRACK_LIST", &lines.collect());
}

#[derive(Clone, Default)]
struct Version {
    id: String,
    date: String,
    country: String,
    /// "2×CD", "CD + DVD"
    formats: String,
    tracks: usize,
    label: String,
    catalog: String,
    official: bool,
}

impl Version {
    fn read(raw: &Value) -> Option<Version> {
        let mut counts: Vec<(String, usize)> = Vec::new();
        for disc in discs(raw) {
            let format = clean(&disc["format"]);
            let format = if format.is_empty() { "?" } else { cut(&format, 40) };
            match counts.iter_mut().find(|(known, _)| known == format) {
                Some((_, count)) => *count += 1,
                None => counts.push((format.to_string(), 1)),
            }
        }
        let formats: Vec<_> =
            counts.into_iter().map(|(format, n)| if n > 1 { format!("{n}×{format}") } else { format }).collect();
        let short = |text: &str, max: usize| cut(&clean_text(text), max).to_string();
        Some(Version {
            id: is_id(&raw["id"])?,
            date: short(&text(&raw["date"]), 10),
            country: short(&text(&raw["country"]), 10),
            formats: short(&formats.join(" + "), 100),
            tracks: discs(raw).iter().map(track_count).sum(),
            label: short(&tags(&label_names(raw), 200).join(" / "), 100),
            catalog: short(&tags(&each(&raw["label-info"], "catalog-number"), 200).join(" / "), 100),
            official: raw["status"] == "Official",
        })
    }

    // As the version menu lists it: what is not known is left out.
    fn json(&self, wanted_tracks: Option<i64>) -> Value {
        let mut all = Map::new();
        all.insert("id".into(), json!(self.id));
        for (key, value) in [
            ("date", &self.date),
            ("country", &self.country),
            ("formats", &self.formats),
            ("label", &self.label),
            ("catalog", &self.catalog),
        ] {
            if !value.is_empty() {
                all.insert(key.into(), json!(value));
            }
        }
        if self.tracks > 0 {
            all.insert("tracks".into(), json!(self.tracks));
        }
        all.insert("official".into(), json!(self.official));
        if let Some(wanted) = wanted_tracks {
            all.insert("matches".into(), json!(self.tracks > 0 && self.tracks as i64 == wanted));
        }
        all.into()
    }
}

/// The version picked for the folder: one whose track count matches its music files; among those (or among all, when
/// none matches) an official release, then the earliest, then a CD or digital one.
fn pick(list: &[Version], track_count: Option<i64>) -> Option<(String, &'static str)> {
    let matching: Vec<_> = list.iter().filter(|version| track_count == Some(version.tracks as i64)).collect();
    let (pool, why) = if matching.is_empty() { (list.iter().collect(), "fallback") } else { (matching, "match") };
    let common = pattern(r"^(?:[0-9]+×)?(?:CD|Digital Media)\b");
    let rank = |version: &Version| {
        let date = if version.date.is_empty() { "9999" } else { &version.date };
        (!version.official, date.to_string(), !common.is_match(&version.formats))
    };
    pool.into_iter().min_by_key(|version| rank(version)).map(|version| (version.id.clone(), why))
}

// Switching versions asks again for the same album; its data and version list are kept a short while, so only the new
// version is fetched.
struct Album {
    id: String,
    group: Value,
    versions: Vec<Version>,
    until: Instant,
}
static ALBUMS: Mutex<Vec<Album>> = Mutex::new(Vec::new());
const ALBUMS_MAX: usize = 10;
const ALBUM_KEPT: Duration = Duration::from_secs(15 * 60);

/// R-677: builds a release-group summary from the first release returned by `release?release-group=...&inc=...release-groups+artist-credits`,
/// saving a full MusicBrainz API round-trip (3 requests -> 2 requests) on multi-release albums.
fn group_from_releases(id: &str, releases: &[Value]) -> Option<Value> {
    let first = releases.iter().find(|r| r["release-group"]["id"] == id)?;
    let mut group = first["release-group"].clone();
    if clean(&group["title"]).is_empty() {
        return None;
    }
    if list(&group["artist-credit"]).is_empty() && !list(&first["artist-credit"]).is_empty() {
        group["artist-credit"] = first["artist-credit"].clone();
    }
    Some(group)
}

fn album_data(site: &Site, id: &str, reuse: bool) -> Result<(Value, Vec<Version>), Failure> {
    let albums = || ALBUMS.lock().unwrap_or_else(|broken| broken.into_inner());
    if reuse {
        if let Some(known) = albums().iter().find(|album| album.id == id && album.until > Instant::now()) {
            return Ok((known.group.clone(), known.versions.clone()));
        }
    }
    // R-677: fetch releases with embedded release-group + artist-credits first (limit=50), so multi-release albums
    // need only 2 MusicBrainz calls total instead of 3. Fall back to release-group/{id} when empty or not embedded.
    let found = musicbrainz_turn(|| {
        site.json(&format!(
            "https://musicbrainz.org/ws/2/release?release-group={id}&inc=media+labels+release-groups+artist-credits&limit=50&fmt=json"
        ))
    });
    let (group, versions) = match found {
        Err(err)
            if err.message.starts_with("source:busy")
                || err.message == "source:slow"
                || err.message == "source:offline"
                || err.message == "source:restricted" =>
        {
            return Err(err);
        }
        Ok(ref reply) if group_from_releases(id, list(&reply["releases"])).is_some() => {
            let raw = list(&reply["releases"]);
            let group = group_from_releases(id, raw).unwrap();
            let versions: Vec<_> = raw.iter().filter_map(Version::read).collect();
            (group, versions)
        }
        _ => {
            let group = ask(site, &format!("release-group/{id}"), "artist-credits+aliases+genres+tags+releases")?;
            own(&group, id)?;
            let versions: Vec<_> = match found {
                Ok(ref reply) if !list(&reply["releases"]).is_empty() => {
                    list(&reply["releases"]).iter().filter_map(Version::read).collect()
                }
                _ => match group["releases"].as_array() {
                    Some(embedded) if embedded.is_empty() => Vec::new(),
                    Some(embedded) if embedded.len() == 1 => embedded.iter().filter_map(Version::read).collect(),
                    _ => {
                        let listed = musicbrainz_turn(|| {
                            site.json(&format!(
                                "https://musicbrainz.org/ws/2/release?release-group={id}&inc=media+labels&limit=100&fmt=json"
                            ))
                        });
                        list(&listed.unwrap_or_default()["releases"]).iter().filter_map(Version::read).collect()
                    }
                },
            };
            (group, versions)
        }
    };
    let mut albums = albums();
    albums.retain(|album| album.id != id && album.until > Instant::now());
    if albums.len() >= ALBUMS_MAX {
        albums.remove(0);
    }
    albums.push(Album {
        id: id.into(),
        group: group.clone(),
        versions: versions.clone(),
        until: Instant::now() + ALBUM_KEPT,
    });
    Ok((group, versions))
}

// An album's name, artists, type, first release date and genres, with the track list, label, catalogue number, discs,
// date and cover of one version; the source address is the version's. `given`: a version already fetched (a pasted
// /release/ address).
fn album(site: &mut Site, id: &str, given: Option<Value>) -> Found {
    let (group, mut versions) = album_data(site, id, site.release.is_some())?;
    let listed = !versions.is_empty();
    // A pasted version the list does not hold (an album with more than 100) is still offered.
    if let Some(pasted) = given.as_ref().and_then(Version::read) {
        if !versions.iter().any(|version| version.id == pasted.id) {
            versions.push(pasted);
        }
    }
    let chosen = match site.release {
        Some(Value::String(wanted)) => {
            let wanted = is_id(&json!(wanted)).ok_or(source("notFound"))?;
            if listed && !versions.iter().any(|version| version.id == wanted) {
                return Err(source("notFound"));
            }
            Some((wanted, "chosen"))
        }
        // The album alone.
        Some(_) => None,
        None => match &given {
            Some(given) => Some((text(&given["id"]), "chosen")),
            None => pick(&versions, site.track_count),
        },
    };
    site.list("ARTISTS", &each(&group["artist-credit"], "name"));
    let kinds = std::iter::once(&group["primary-type"]).chain(list(&group["secondary-types"])).map(text);
    let kinds: Vec<_> = kinds.filter(|kind| !kind.is_empty()).collect();
    site.words("ALBUM_TYPE", &kinds.join(" / "));
    site.text("RELEASE_DATE", &group["first-release-date"]);
    genres_and_tags(site, &group);
    let album_url = format!("https://musicbrainz.org/release-group/{id}");
    let title = name_in(site, &group["title"], &group["aliases"]);
    let mut more = Map::new();
    if !versions.is_empty() || chosen.is_some() {
        more.insert("versions".into(), versions.iter().map(|version| version.json(site.track_count)).collect());
    }
    let Some((chosen, why)) = chosen else {
        return Ok(Work { title, canonical: album_url, image: cover("release-group", id), album_image: None, more });
    };
    more.insert("version".into(), json!(chosen));
    more.insert("versionPick".into(), json!(why));
    let data = match given.filter(|given| given["id"] == chosen.as_str()) {
        Some(given) => given,
        None => ask(site, &format!("release/{chosen}"), ALBUM_RELEASE)?,
    };
    // The version must belong to this album, also when the list could not be read.
    own(&data, &chosen)?;
    own(&data["release-group"], id)?;
    // R-671: when single-release shortcut skipped the version-list request, enrich its metadata from the fetched release.
    if versions.len() == 1 && versions[0].id == chosen && versions[0].tracks == 0 {
        if let Some(full) = Version::read(&data) {
            versions[0] = full;
            more.insert("versions".into(), versions.iter().map(|version| version.json(site.track_count)).collect());
        }
    }
    // R-677: when 2-request fast path synthesized `group` from releases (which omits genres/tags), read them from `data`.
    if list(&group["genres"]).is_empty() && list(&group["tags"]).is_empty() {
        genres_and_tags(site, &data);
    }
    edition(site, &data, "EDITION_DATE");
    site.words("RELEASE_GROUP_URL", &album_url);
    Ok(Work {
        title,
        canonical: format!("https://musicbrainz.org/release/{chosen}"),
        image: cover("release", &chosen),
        album_image: cover("release-group", id),
        more,
    })
}

pub fn musicbrainz(site: &mut Site) -> Found {
    let parts = site.parts(&format!("(?i)^/(recording|artist|release-group|release)/({UUID})/?$"))?;
    let id = parts[2].to_ascii_lowercase();
    match parts[1].to_ascii_lowercase().as_str() {
        "recording" => return recording(site, &id),
        "artist" => return artist(site, &id),
        "release-group" => return album(site, &id, None),
        _ => {}
    }
    let data = ask(site, &format!("release/{id}"), RELEASE)?;
    own(&data, &id)?;
    // A version of a known album is shown with the album's version menu, this version picked.
    if let Some(group) = is_id(&data["release-group"]["id"]) {
        return album(site, &group, Some(data));
    }
    site.list("ARTISTS", &each(&data["artist-credit"], "name"));
    edition(site, &data, "RELEASE_DATE");
    genres_and_tags(site, &data);
    Ok(Work {
        title: clean(&data["title"]),
        canonical: format!("https://musicbrainz.org/release/{id}"),
        image: cover("release", &id),
        ..Work::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_version_with_the_folders_track_count_is_picked() {
        let version = |id: &str, date: &str, tracks, formats: &str, official| Version {
            id: id.into(),
            date: date.into(),
            tracks,
            formats: formats.into(),
            official,
            ..Version::default()
        };
        let list = [
            version("late", "2010", 10, "CD", true),
            version("vinyl", "2001", 10, "12\" Vinyl", true),
            version("same-day-cd", "2001", 10, "2×CD", true),
            version("bootleg", "1999", 10, "", false),
            version("other", "1998", 12, "", true),
        ];
        let picked = |count| pick(&list, count).unwrap();
        assert_eq!(picked(Some(10)), ("same-day-cd".into(), "match"));
        assert_eq!(picked(Some(12)), ("other".into(), "match"));
        // None matches (or no count): the earliest official version, and the window says no count matched.
        assert_eq!(picked(Some(7)), ("other".into(), "fallback"));
        assert_eq!(picked(None), ("other".into(), "fallback"));
        assert_eq!(pick(&[], Some(10)), None);
    }

    #[test]
    fn lengths_are_written_as_people_write_them() {
        let written = |ms: Value| duration(&ms).unwrap_or_default();
        assert_eq!((written(json!(61_500)), written(json!(3_600_000))), ("1:02".into(), "1:00:00".into()));
        assert_eq!(
            (written(json!(0)), written(json!("5")), written(json!(1e9))),
            (String::new(), String::new(), String::new())
        );
    }
}
