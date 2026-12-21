// Reading web pages without running them (R-283): HTTPS only, no credentials, no local or private addresses, at most
// three redirects, 2 MiB and 15 s; decoded with the page's own charset and scanned forward only for JSON-LD,
// OpenGraph and the title. The work on any page is bounded, however broken it is.
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use regex::Regex;
use serde_json::Value;
use url::Url;

use super::net::{self, Broken, Request};
use super::values::{cut, entities, list, space, trim};
use super::{pattern, picture_kind, source, Failure, Picture};

const PAGE_LIMIT: usize = 2 * 1024 * 1024;
const PICTURE_LIMIT: usize = 10 * 1024 * 1024;
const REDIRECTS: usize = 3;

fn no_credentials(url: &Url) -> bool {
    url.username().is_empty() && url.password().is_none()
}

// Follows at most three redirects; `allowed` judges every address, the first one too.
fn follow(
    first: Url,
    headers: &[(&'static str, String)],
    too_many: &Failure,
    unknown: &Failure,
    allowed: impl Fn(&Url) -> Result<(), Failure>,
) -> Result<(Url, net::Response), Failure> {
    let mut url = first;
    for hop in 0.. {
        allowed(&url)?;
        let mut request = Request::new(url.clone(), headers.to_vec());
        request.addresses = Some(net::checked(&url, unknown.clone())?);
        request.redirects = true;
        let response = net::send(&request)?;
        if !response.redirects() {
            return Ok((url, response));
        }
        let next = response.header("location").and_then(|to| url.join(to).ok());
        url = next.filter(|_| hop < REDIRECTS).ok_or(too_many.clone())?;
    }
    unreachable!()
}

pub fn fetch(address: &str, agent: &str) -> Result<(Url, String), Failure> {
    let headers = [("accept", "text/html,application/xhtml+xml".into()), ("user-agent", agent.into())];
    let offline: Failure = Broken::Offline.into();
    let first = Url::parse(address).map_err(|_| "來源網址不合法")?;
    let (url, response) = follow(first, &headers, &offline, &offline, |url| {
        if url.scheme() != "https" || !no_credentials(url) || url.host().is_none() || url.port().is_some() {
            return Err("只接受不含帳號密碼的 HTTPS 網址".into());
        }
        Ok(())
    })?;
    if !response.ok() {
        return Err(source(net::kind_of(response.status)));
    }
    let content_type = response.header("content-type").unwrap_or("").to_string();
    Ok((url, decode(&response.bytes(PAGE_LIMIT)?, &content_type)))
}

/// Downloads a picture from an address anyone could have typed: HTTP(S) only, public hosts only, and the bytes must be
/// a picture, whatever the server calls them.
pub fn picture(address: &str, agent: &str) -> Result<(Picture, String), Failure> {
    if address.encode_utf16().count() > 2048 {
        return Err("圖片網址不合法".into());
    }
    let first = Url::parse(address.trim()).map_err(|_| "圖片網址不合法")?;
    let headers = [("accept", "image/*".into()), ("user-agent", agent.into())];
    let too_many = "圖片網址重新導向過多或無效".into();
    let unknown = "無法解析圖片網址的主機".into();
    let (url, response) = follow(first, &headers, &too_many, &unknown, |url| {
        if !matches!(url.scheme(), "http" | "https") || !no_credentials(url) || url.host().is_none() {
            return Err("只接受不含帳號密碼的 HTTP(S) 圖片網址".into());
        }
        Ok(())
    })?;
    let bytes = super::body(response, PICTURE_LIMIT)?;
    let (mime, ext) = crate::picture_type::by_content(&bytes)
        .map(picture_kind)
        .ok_or("網址內容不是支援的圖片（PNG、JPEG、GIF、WebP、BMP、AVIF、ICO）")?;
    let last = url.path_segments().and_then(|parts| parts.rev().find(|part| !part.is_empty())).unwrap_or("");
    let last = super::values::unescape(last).unwrap_or_else(|| last.to_string());
    let last = last.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|', '\0'], "_");
    let name = pattern(r"(?i)\.[a-z0-9]{2,5}$").replace(cut(&last, 80), "").to_string();
    let name = format!("{}.{ext}", if name.is_empty() { "image" } else { &name });
    Ok((Picture { bytes, mime, ext }, name))
}

/// The charset from the HTTP header, else from a <meta> tag in the first 4 KiB, else UTF-8.
pub fn decode(bytes: &[u8], content_type: &str) -> String {
    let head: String = bytes.iter().take(4096).map(|byte| *byte as char).collect();
    let name =
        |expression: &str, text: &str| pattern(expression).captures(text).map(|found| found[1].to_ascii_lowercase());
    let declared = name(r#"(?i)charset\s*=\s*["']?([a-z0-9_-]+)"#, content_type)
        .or_else(|| name(r#"(?i)<meta[^>]{0,200}charset\s*=\s*["']?([a-z0-9_-]+)"#, &head));
    let encoding = match declared.as_deref().unwrap_or("") {
        "shift_jis" | "shift-jis" | "sjis" | "x-sjis" | "windows-31j" => encoding_rs::SHIFT_JIS,
        "euc-jp" | "x-euc-jp" => encoding_rs::EUC_JP,
        "big5" => encoding_rs::BIG5,
        "gbk" | "gb2312" => encoding_rs::GBK,
        "euc-kr" => encoding_rs::EUC_KR,
        _ => encoding_rs::UTF_8,
    };
    encoding.decode_with_bom_removal(bytes).0.into_owned()
}

// --- Forward-only scanning. `lower` is the page in lower case (ASCII only, so that places stay the same). ---

pub struct Page {
    html: String,
    lower: String,
}

pub struct Block<'a> {
    pub tag: &'a str,
    pub inner: &'a str,
}

impl Page {
    pub fn new(html: String) -> Self {
        Page { lower: html.to_ascii_lowercase(), html }
    }

    fn find(&self, text: &str, from: usize) -> Option<usize> {
        self.lower.get(from..)?.find(text).map(|at| from + at)
    }

    // The next `<name …>` from `at`: its start and the place after it.
    fn next(&self, open: &str, mut at: usize) -> Option<(usize, usize)> {
        loop {
            let start = self.find(open, at)?;
            let end = self.find(">", start)? + 1;
            let after = self.lower[start + open.len()..].chars().next().unwrap_or('>');
            if space(after) || after == '/' || after == '>' {
                return Some((start, end));
            }
            at = end;
        }
    }

    fn tags(&self, name: &str) -> impl Iterator<Item = &str> {
        let open = format!("<{name}");
        let mut at = 0;
        std::iter::from_fn(move || {
            let (start, end) = self.next(&open, at)?;
            at = end;
            Some(cut(&self.html[start..end], 4096))
        })
    }

    pub fn blocks(&self, name: &str, limit: usize) -> impl Iterator<Item = Block<'_>> {
        let (open, close) = (format!("<{name}"), format!("</{name}"));
        let mut at = 0;
        std::iter::from_fn(move || {
            let (start, end) = self.next(&open, at)?;
            let finish = self.find(&close, end)?;
            at = finish + close.len();
            Some(Block { tag: &self.html[start..end], inner: cut(&self.html[end..finish], limit) })
        })
    }
}

pub fn attribute(tag: &str, name: &'static str) -> Option<String> {
    static KNOWN: LazyLock<Mutex<HashMap<&str, Regex>>> = LazyLock::new(Mutex::default);
    let expression = KNOWN
        .lock()
        .unwrap()
        .entry(name)
        .or_insert_with(|| pattern(&format!(r#"(?i)\s{name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)))
        .clone();
    let found = expression.captures(tag)?;
    let value = (1..4).find_map(|n| found.get(n)).map_or("", |value| value.as_str());
    Some(entities(value, true))
}

// Text of a piece of HTML: tags removed, entities decoded, spaces collapsed.
fn text_of(fragment: &str) -> String {
    let lines = pattern(r"(?i)<br\s*/?>").replace_all(cut(fragment, 50_000), "\n").into_owned();
    let text = entities(&pattern("<[^<>]*>").replace_all(&lines, ""), true);
    let text = pattern(r"[ \t\r\x0c]+").replace_all(&text, " ").into_owned();
    trim(&pattern(r"\n\s*\n+").replace_all(&text, "\n")).to_string()
}

#[derive(Default)]
pub struct Meta {
    pub title: String,
    pub description: Option<String>,
    pub image: Option<String>,
    pub site_name: Option<String>,
    pub canonical: Option<String>,
    pub authors: Vec<Value>,
    pub date: Option<String>,
    pub keywords: Vec<Value>,
}

/// What a page says about itself: JSON-LD first, then OpenGraph, Twitter and plain <meta>, then <title>.
pub fn meta(html: String, base: &Url) -> Meta {
    let page = Page::new(html);
    let mut named: HashMap<String, String> = HashMap::new();
    for tag in page.tags("meta") {
        let key = attribute(tag, "property").or_else(|| attribute(tag, "name")).unwrap_or_default().to_lowercase();
        if let Some(content) = attribute(tag, "content").filter(|content| !key.is_empty() && !content.is_empty()) {
            named.entry(key).or_insert_with(|| trim(&content).to_string());
        }
    }
    let main = page
        .blocks("script", 500_000)
        .filter(|script| {
            attribute(script.tag, "type").is_some_and(|kind| kind.to_ascii_lowercase().contains("application/ld+json"))
        })
        .filter_map(|script| serde_json::from_str::<Value>(script.inner).ok())
        .find_map(|value| {
            let graph = &value["@graph"];
            let all = match (&value, graph) {
                (Value::Array(all), _) | (_, Value::Array(all)) => all.as_slice(),
                _ => std::slice::from_ref(&value),
            };
            all.iter().find(|item| item["name"].is_string() || item["headline"].is_string()).cloned()
        })
        .unwrap_or_default();
    let text = |value: &Value| value.as_str().map(|text| trim(&entities(text, true)).to_string());
    let names = |value: &Value| -> Vec<String> {
        let one = std::slice::from_ref(value);
        let all = if value.is_array() { list(value) } else { one };
        all.iter()
            .filter_map(|item| item.as_str().or(item["name"].as_str()))
            .map(|name| trim(&entities(name, true)).to_string())
            .filter(|name| !name.is_empty())
            .collect()
    };
    let values = |names: Vec<String>| names.into_iter().map(Value::String);
    let named = |key: &str| named.get(key).cloned();
    let absolute = |address: Option<String>| {
        address.filter(|address| !address.is_empty()).and_then(|address| base.join(&address).ok()).map(String::from)
    };
    let picture = &main["image"];
    let image = picture
        .as_str()
        .map(str::to_string)
        .or_else(|| names(picture).into_iter().next())
        .or_else(|| picture["url"].as_str().or(picture[0]["url"].as_str()).map(str::to_string))
        .or_else(|| named("og:image"))
        .or_else(|| named("twitter:image"));
    let canonical = page
        .tags("link")
        .find(|tag| {
            let rel = attribute(tag, "rel").unwrap_or_default().to_ascii_lowercase();
            rel.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').any(|word| word == "canonical")
        })
        .map_or_else(|| named("og:url"), |tag| attribute(tag, "href"));
    let keywords = named("keywords").or_else(|| main["keywords"].as_str().map(str::to_string)).unwrap_or_default();
    let keywords = keywords.split([',', '、', '，']).map(|word| trim(word).to_string()).filter(|word| !word.is_empty());
    let title = page.blocks("title", 200_000).next().map(|title| text_of(title.inner));
    Meta {
        title: text(&main["name"])
            .or_else(|| text(&main["headline"]))
            .or_else(|| named("og:title"))
            .or_else(|| named("twitter:title"))
            .or(title)
            .unwrap_or_default(),
        description: text(&main["description"]).or_else(|| named("og:description")).or_else(|| named("description")),
        image: absolute(image),
        site_name: named("og:site_name"),
        canonical: absolute(canonical),
        authors: values(names(&main["author"])).chain(values(names(&main["creator"]))).take(50).collect(),
        date: text(&main["datePublished"]).or_else(|| named("article:published_time")),
        keywords: values(keywords.collect()).chain(values(names(&main["genre"]))).take(200).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(html: &str) -> Meta {
        meta(html.into(), &Url::parse("https://a.example/dir/page").unwrap())
    }

    #[test]
    fn pages_are_decoded_with_their_own_charset() {
        let page = |head: &[u8], name: &[u8], tail: &[u8]| [head, name, tail].concat();
        let euc = page(b"<title>", &[0xa5, 0xc6, 0xa5, 0xb9, 0xa5, 0xc8], b"</title>");
        assert_eq!(decode(&euc, "text/html; charset=EUC-JP"), "<title>テスト</title>");
        let sjis = page(b"<meta charset=\"Shift_JIS\"><title>", &[0x83, 0x65, 0x83, 0x58, 0x83, 0x67], b"</title>");
        assert!(decode(&sjis, "text/html").ends_with("<title>テスト</title>"));
        assert_eq!(decode("\u{feff}é".as_bytes(), ""), "é");
        assert_eq!(decode(b"a\xffb", "text/html; charset=unknown"), "a\u{fffd}b");
    }

    #[test]
    fn a_page_is_read_from_what_it_says_about_itself() {
        let found = read(
            r#"<TITLE>Page <b>title</b></TITLE><meta property=og:title content='OG &amp; more'>
            <meta name="description" content="Text"><link rel="alternate canonical" href="/work/1">
            <meta property="og:image" content="cover.jpg"><metadata property="og:title" content="no">"#,
        );
        assert_eq!((found.title.as_str(), found.description.as_deref()), ("OG & more", Some("Text")));
        assert_eq!(found.canonical.as_deref(), Some("https://a.example/work/1"));
        assert_eq!(found.image.as_deref(), Some("https://a.example/dir/cover.jpg"));
        let found = read(
            r#"<script type="application/ld+json">{"@graph":[{"@type":"X"},{"name":"LD","image":[{"url":"/i.png"}],
            "author":[{"name":"A"},"B"],"genre":"G","keywords":"k1、k2","datePublished":"2020-01-02"}]}</script>"#,
        );
        assert_eq!((found.title.as_str(), found.image.as_deref()), ("LD", Some("https://a.example/i.png")));
        assert_eq!(
            (found.authors, found.keywords),
            (vec!["A".into(), "B".into()], vec!["k1".into(), "k2".into(), "G".into()])
        );
        assert_eq!(read("<title> A<br>\n\n B &nbsp; C </title>").title, "A\n B C");
    }

    #[test]
    fn broken_pages_take_no_long_time() {
        let started = std::time::Instant::now();
        let many = |piece: &str| piece.repeat(2_000_000 / piece.len());
        let script =
            format!("<meta property=\"og:title\" content=\"X\">{}", many("<script type=\"application/ld+json\">"));
        assert_eq!(read(&script).title, "X");
        for piece in [
            "<",
            "<meta ",
            "<meta content='",
            "<title>",
            "&",
            "<script>",
            "<link rel=canonical>",
            "<meta name=a content=&>",
        ] {
            read(&many(piece));
            read(&format!("<title>{}</title>", many(piece)));
            let json = serde_json::json!({ "name": "x", "description": many(piece), "author": many(piece) });
            read(&format!("<script type='application/ld+json'>{}</script>", json.to_string().replace("<", "\\u003c")));
            super::super::values::clean_text(&many(piece));
        }
        assert!(started.elapsed().as_secs() < 30, "{:?}", started.elapsed());
    }
}
