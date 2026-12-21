// Website sources (R-643): a pasted address becomes a preview, a name becomes a list of candidates, and the address
// of a picture becomes the picture. `net` is the only way out, `site` holds what the code of one website may do, and
// the websites themselves are in `works`, `vndb`, `musicbrainz`, `ehentai` and `steam`. Nothing here writes a file.
// A failure is a sentence for the window, or "source:<kind>", which src/backend/sources.ts words.
pub mod address;
mod ehentai;
mod language;
mod musicbrainz;
pub mod net;
mod page;
mod search;
mod site;
mod steam;
pub(crate) mod values;
mod vndb;
mod works;

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde_json::{json, Map, Value};
use url::Url;

use crate::host::{sentence, Answer, Failure, Reply};
use net::Request;
pub use search::{search, SEARCH_SOURCES};
use site::{plain, Rules, Site, Work};
use values::{clean_text, cut, tags, trim};

const PICTURE_LIMIT: usize = 10 * 1024 * 1024;
const PICTURES_LIMIT: usize = 30 * 1024 * 1024;
const SCREENSHOTS_MAX: usize = 12;
const NO_COVER: &str = "封面無法取得；可略過或手動匯入";

/// Why a website gave nothing: offline, busy, slow, notFound, restricted, format; or keyMissing, keyRejected,
/// keyMaybeNsfw.
fn source(kind: &str) -> Failure {
    format!("source:{kind}").into()
}

pub(super) const UUID_PATTERN: &str = "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$";

/// Regular expressions are written in the code, so there are few; each is made once.
fn pattern(expression: &str) -> Regex {
    static KNOWN: LazyLock<Mutex<HashMap<String, Regex>>> = LazyLock::new(Mutex::default);
    let mut known = KNOWN.lock().unwrap_or_else(|broken| broken.into_inner());
    if let Some(found) = known.get(expression) {
        return found.clone();
    }
    let made = Regex::new(expression).expect("a valid expression");
    known.insert(expression.to_string(), made.clone());
    made
}

struct Picture {
    bytes: Vec<u8>,
    mime: &'static str,
    ext: &'static str,
}

fn picture_kind(mime: &'static str) -> (&'static str, &'static str) {
    let ext = match mime {
        "image/jpeg" => "jpg",
        "image/x-icon" => "ico",
        other => other.strip_prefix("image/").unwrap_or("bin"),
    };
    (mime, ext)
}

fn body(response: net::Response, limit: usize) -> Result<Vec<u8>, Failure> {
    if !response.ok() {
        return Err(sentence("來源無法取得（HTTP {0}）", &response.status.to_string()));
    }
    response.bytes(limit)
}

type Adapter = fn(&mut Site) -> works::Found;

// The hosts of every website: where its data and its covers come from.
fn website(provider: &str) -> Option<(Rules, Adapter)> {
    let to = |hosts, covers| Rules { hosts, covers, ..Rules::default() };
    let found: (Rules, Adapter) = match provider {
        "bangumi" => (to(&["api.bgm.tv"], &["lain.bgm.tv"]), works::bangumi),
        "anilist" => (to(&["graphql.anilist.co"], &["s4.anilist.co"]), works::anilist),
        "vndb" => (to(&["api.vndb.org"], &["t.vndb.org"]), vndb::vndb),
        "musicbrainz" => (
            Rules { covers_from_archive: true, ..to(&["musicbrainz.org"], &["coverartarchive.org"]) },
            musicbrainz::musicbrainz,
        ),
        "openlibrary" => (to(&["openlibrary.org"], &["covers.openlibrary.org"]), works::openlibrary),
        "commons" => (to(&["commons.wikimedia.org"], &["upload.wikimedia.org"]), works::commons),
        "wikidata" => {
            (to(&["www.wikidata.org", "commons.wikimedia.org"], &["upload.wikimedia.org"]), works::wikidata)
        }
        "dlsite" => (to(&["www.dlsite.com"], &["img.dlsite.jp"]), works::dlsite),
        "pixiv" => (Rules { referer: true, ..to(&["www.pixiv.net"], &["i.pximg.net"]) }, works::pixiv),
        // ltn.hitomi.la lost its DNS record in 2026-11; the gallery data moved here (R-297). It may move again.
        "hitomi" => (Rules { referer: true, ..to(&["ltn.gold-usergeneratedcontent.net"], &[]) }, works::hitomi),
        "tmdb" => (Rules { needs_key: true, ..to(&["api.themoviedb.org"], &["image.tmdb.org"]) }, works::tmdb),
        "steamgriddb" => (
            Rules { needs_key: true, ..to(&["www.steamgriddb.com"], &["cdn2.steamgriddb.com"]) },
            works::steamgriddb,
        ),
        "fanza" => {
            (to(&["api.dmm.com"], &["pics.dmm.co.jp", "pics.dmm.com", "doujin-assets.dmm.co.jp"]), works::fanza)
        }
        "booth" => (to(&["booth.pm"], &["booth.pximg.net"]), works::booth),
        "nhentai" => (to(&["nhentai.net"], &["t1.nhentai.net"]), works::nhentai),
        "itch" => (
            Rules {
                host_ending: Some(".itch.io"),
                accept: Some("application/json, text/html;q=0.9"),
                ..to(&["api.vndb.org"], &["img.itch.zone"])
            },
            works::itch,
        ),
        "kakuyomu" => (to(&["kakuyomu.jp"], &["cdn-static.kakuyomu.jp"]), works::kakuyomu),
        "mangadex" => (to(&["api.mangadex.org"], &["uploads.mangadex.org"]), works::mangadex),
        // Kitsu answers only the JSON:API media type (406 otherwise).
        "kitsu" => (
            Rules {
                accept: Some("application/vnd.api+json"),
                ..to(&["kitsu.io"], &["media.kitsu.io", "media.kitsu.app"])
            },
            works::kitsu,
        ),
        "mangaupdates" => (to(&["api.mangaupdates.com"], &["cdn.mangaupdates.com"]), works::mangaupdates),
        "narou" => (to(&["api.syosetu.com"], &[]), works::narou),
        "itunes" => (
            to(
                &["itunes.apple.com"],
                &[
                    "is1-ssl.mzstatic.com",
                    "is2-ssl.mzstatic.com",
                    "is3-ssl.mzstatic.com",
                    "is4-ssl.mzstatic.com",
                    "is5-ssl.mzstatic.com",
                ],
            ),
            works::itunes,
        ),
        "deezer" => (
            to(&["api.deezer.com"], &["e-cdns-images.dzcdn.net", "cdn-images.dzcdn.net", "cdns-images.dzcdn.net"]),
            works::deezer,
        ),
        "danbooru" => (to(&["danbooru.donmai.us"], &["cdn.donmai.us"]), works::danbooru),
        "googlebooks" => (
            to(&["www.googleapis.com"], &["books.google.com", "books.googleusercontent.com"]),
            works::googlebooks,
        ),
        "eh" | "exh" => (to(&["api.e-hentai.org"], &["ehgt.org"]), ehentai::ehentai),
        "steam" => (to(&["store.steampowered.com"], steam::PICTURE_HOSTS), steam::steam),
        _ => return None,
    };
    Some(found)
}

// Downloads a picture from a website's own picture hosts. Redirects are refused unless the website's covers are kept
// at archive.org; every address is checked the same way as the first. Only JPEG, PNG and WebP are kept, whatever the
// server calls them.
fn download(rules: &Rules, agent: &str, address: &str, referer: Option<&str>) -> Option<Picture> {
    let archive = |url: &Url| {
        url.host_str().is_some_and(|host| pattern(r"^(?:[a-z0-9-]{1,40}\.){0,3}archive\.org$").is_match(host))
    };
    let mut url = Url::parse(address).ok().filter(|url| rules.covers.contains(&url.host_str().unwrap_or("")))?;
    let mut headers = vec![("user-agent", agent.to_string())];
    if let Some(page) = referer.filter(|_| rules.referer) {
        headers.push(("referer", page.to_string()));
    }
    for hop in 0.. {
        if !plain(&url) {
            return None;
        }
        let mut request = Request::new(url.clone(), headers.clone());
        request.redirects = rules.covers_from_archive;
        let response = net::send(&request).ok()?;
        if !response.redirects() {
            let bytes = body(response, PICTURE_LIMIT).ok()?;
            let mime = crate::picture_type::by_content(&bytes)
                .filter(|mime| matches!(*mime, "image/jpeg" | "image/png" | "image/webp"))?;
            let (mime, ext) = picture_kind(mime);
            return Some(Picture { bytes, mime, ext });
        }
        url = response.header("location").and_then(|to| url.join(to).ok()).filter(|next| hop < 3 && archive(next))?;
    }
    None
}

// What goes back: the preview, and the pictures after it; `cover`, `albumCover` and `images` say, in this order, how
// many bytes each has.
#[derive(Default)]
struct Parts {
    json: Map<String, Value>,
    bytes: Vec<u8>,
}

impl Parts {
    fn picture(&mut self, picture: Picture) -> Value {
        self.bytes.extend_from_slice(&picture.bytes);
        json!({ "mime": picture.mime, "ext": picture.ext, "size": picture.bytes.len() })
    }

    fn add(&mut self, key: &str, picture: Option<Picture>) -> bool {
        let Some(picture) = picture else { return false };
        let named = self.picture(picture);
        self.json.insert(key.into(), named);
        true
    }

    fn reply(mut self, provider: &str, work: Work, values: Vec<Value>) -> Answer {
        let mut preview = work.more;
        preview.insert("provider".into(), json!(provider));
        preview.insert("title".into(), json!(cut(&work.title, 200)));
        preview.insert("source".into(), json!(work.canonical));
        preview.insert("values".into(), values.into());
        self.json.insert("preview".into(), preview.into());
        Ok(Reply::Both(self.json.into(), self.bytes))
    }
}

fn status(text: &str) -> Value {
    json!({ "key": "COVER_STATUS", "type": "string", "value": text })
}

fn words(list: &Value) -> Vec<String> {
    values::list(list).iter().filter_map(|word| word.as_str().map(str::to_string)).collect()
}

/// The preview of a work. The backend has found which website the address belongs to; `keys` are the user's for it.
pub fn preview(args: &Value) -> Answer {
    let agent = args["agent"].as_str().unwrap_or("");
    let address = args["source"].as_str().unwrap_or("");
    let mut provider = args["provider"].as_str().unwrap_or("");
    if provider == "web" {
        return web(address, agent);
    }
    let none = Map::new();
    let keys = args["keys"].as_object().unwrap_or(&none);
    // R-293: a DMM/FANZA address without the user's key is looked up through VNDB (games only).
    if provider == "fanza" && keys.is_empty() {
        provider = "vndb";
    }
    let (rules, adapter) = website(provider).ok_or("來源網址與選定來源不符或未支援")?;
    if rules.needs_key && keys.is_empty() {
        return Err(source("keyMissing"));
    }
    let languages = words(&args["languages"]);
    let mut site = Site {
        rules: &rules,
        // Steam takes a bare App ID.
        input: Url::parse(address).or_else(|_| steam::address(address)).map_err(|_| "來源網址不合法")?,
        agent,
        keys,
        languages: &languages,
        release: args.get("release"),
        track_count: args["trackCount"].as_i64(),
        values: Vec::new(),
    };
    let mut work = adapter(&mut site)?;
    if trim(&work.title).is_empty() {
        return Err(source("format"));
    }
    let mut values = std::mem::take(&mut site.values);
    // E-Hentai and Steam name their title and address themselves.
    if !matches!(provider, "eh" | "exh" | "steam") {
        let first = [("TITLE", &work.title), ("SOURCE_URL", &work.canonical)];
        values.splice(0..0, first.map(|(key, text)| json!({ "key": key, "type": "string", "value": text })));
        values.extend(language_notice(&work.title, &values, &languages));
    }
    let mut parts = Parts::default();
    let (image, album_image) = (work.image.take(), work.album_image.take());
    let asked = image.is_some() || album_image.is_some();
    let fetch = |address: Option<String>| download(&rules, agent, &address?, Some(&work.canonical));
    let cover = parts.add("cover", fetch(image));
    let album = parts.add("albumCover", fetch(album_image));
    if asked && !cover && !album {
        let eh = matches!(provider, "eh" | "exh");
        values.push(status(if eh { "封面縮圖無法取得；可略過或手動匯入" } else { NO_COVER }));
    }
    if matches!(provider, "vndb" | "steam") {
        screenshots(&mut parts, &rules, agent, &values);
    }
    parts.reply(if provider == "exh" { "eh" } else { provider }, work, values)
}

// R-420: a title or description that is in none of the preferred languages gets a notice (it never blocks the import).
// The value is "<preferred ids>|<script>"; the import window words it in the interface language.
fn language_notice(title: &str, values: &[Value], languages: &[String]) -> Option<Value> {
    let description = values.iter().find(|value| value["key"] == "DESCRIPTION").and_then(|found| found["value"].as_str());
    let script = language::foreign_script(description.unwrap_or(title), description.is_some(), languages)?;
    Some(json!({ "key": "LANGUAGE_NOTICE", "type": "string", "value": format!("{}|{script}", languages.join(",")) }))
}

// R-422: the screenshots are downloaded with the preview, so that the user can pick; only those the preview names.
// One that cannot be had is left out.
fn screenshots(parts: &mut Parts, rules: &Rules, agent: &str, values: &[Value]) {
    let Some(shots) = values.iter().find(|value| value["key"] == "SCREENSHOTS") else { return };
    let mut images: Vec<Value> = Vec::new();
    let mut total = 0;
    for address in words(&shots["value"]).iter().take(SCREENSHOTS_MAX) {
        // No further picture is asked for once one of full size could not fit.
        if total + PICTURE_LIMIT > PICTURES_LIMIT {
            break;
        }
        let Some(picture) = download(rules, agent, address, None) else { continue };
        total += picture.bytes.len();
        let mut image = parts.picture(picture);
        image["role"] = json!("screenshot");
        image["n"] = json!(images.len() + 1);
        images.push(image);
    }
    if !images.is_empty() {
        parts.json.insert("images".into(), images.into());
    }
}

// R-283: any web page, from its JSON-LD, OpenGraph and title only.
fn web(address: &str, agent: &str) -> Answer {
    let (url, html) = page::fetch(address, agent)?;
    let meta = page::meta(html, &url);
    let title = cut(&clean_text(&meta.title), 1000).to_string();
    if trim(&title).is_empty() {
        return Err(source("format"));
    }
    let canonical = meta.canonical.unwrap_or_else(|| url.to_string());
    let text = |text: Option<String>| json!(clean_text(&text.unwrap_or_default()));
    let mut values: Vec<Value> = Vec::new();
    for (key, kind, value) in [
        ("TITLE", "string", json!(title)),
        ("SOURCE_URL", "string", json!(canonical)),
        ("DESCRIPTION", "string", text(meta.description)),
        ("AUTHORS", "tags", json!(tags(&meta.authors.into(), 200))),
        ("RELEASE_DATE", "string", text(meta.date)),
        ("TAGS", "tags", json!(tags(&meta.keywords.into(), 200))),
        ("SITE_NAME", "string", text(meta.site_name)),
    ] {
        if value != "" && value != json!([]) {
            values.push(json!({ "key": key, "type": kind, "value": value }));
        }
    }
    let mut parts = Parts::default();
    // The cover may be on any host, so it is fetched like a picture whose address the user typed.
    if let Some(image) = meta.image.filter(|image| image.starts_with("https://")) {
        if !parts.add("cover", page::picture(&image, agent).ok().map(|(picture, _)| picture)) {
            values.push(status(NO_COVER));
        }
    }
    parts.reply("web", Work { title, canonical, ..Work::default() }, values)
}

/// A picture whose address the user typed, with a file name made from the address.
pub fn picture(args: &Value) -> Answer {
    let (picture, name) = page::picture(args["url"].as_str().unwrap_or(""), args["agent"].as_str().unwrap_or(""))?;
    Ok(Reply::Both(json!({ "mime": picture.mime, "ext": picture.ext, "name": name }), picture.bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_websites_own_picture_hosts_are_asked() {
        let (rules, _) = website("vndb").unwrap();
        for address in [
            "https://evil.test/a.jpg",
            "http://t.vndb.org/a.jpg",
            "https://t.vndb.org:8443/a.jpg",
            "https://user@t.vndb.org/a.jpg",
            "https://t.vndb.org.evil.test/a.jpg",
            "not an address",
        ] {
            assert!(download(&rules, "", address, None).is_none(), "{address}");
        }
        assert!(website("nowhere").is_none());
    }

    #[test]
    fn a_text_in_no_preferred_language_gets_a_notice() {
        let languages = ["en".to_string(), "ja".to_string()];
        let description = [json!({ "key": "DESCRIPTION", "type": "string", "value": "한글" })];
        let notice = language_notice("Title", &description, &languages).unwrap();
        assert_eq!(notice["value"], "en,ja|ko");
        assert!(language_notice("Title", &[], &languages).is_none());
    }
}
