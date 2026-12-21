// R-418: search by a folder's name. Every source is asked at the same time at its own hosts; the address of every
// candidate is built from an ID checked here, and picking one runs the ordinary preview. Nothing is matched by itself.
// Adult sources are included (C-143); a candidate known to be adult says so.
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use url::Url;

use super::site::Site;
use super::values::{clean, cut, escape, filled, given, list, one_line, text, utc, whole};
use super::{key_fingerprint, language, net, pattern, source, website, words, works, Failure, UUID_PATTERN};
use crate::host::{Answer, Reply};

const QUERY_MAX: usize = 200;
const RESULTS_MAX: usize = 10;
const SEARCH_CACHE_MAX: usize = 128;
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(30 * 60);

#[derive(PartialEq, Eq)]
struct SearchKey {
    provider: String,
    query: String,
    languages: Vec<String>,
    key_hash: String,
}

struct CachedSearch {
    key: SearchKey,
    items: Vec<Value>,
    until: Instant,
}

static SEARCH_CACHE: LazyLock<Mutex<Vec<CachedSearch>>> = LazyLock::new(Mutex::default);

pub(super) fn clear_cache() {
    SEARCH_CACHE.lock().unwrap_or_else(|broken| broken.into_inner()).clear();
}

type Searcher = fn(&Site, &str) -> Result<Vec<Value>, Failure>;

/// All sources that support name search (R-418, R-617, R-672); shared with IPC and settings validation.
pub const SEARCH_SOURCES: &[&str] = &[
    "vndb",
    "musicbrainz",
    "anilist",
    "bangumi",
    "steam",
    "tmdb",
    "dlsite",
    "nhentai",
    "mangadex",
    "kitsu",
    "mangaupdates",
    "googlebooks",
    "openlibrary",
    "narou",
    "itunes",
    "deezer",
    "steamgriddb",
    "wikidata",
    "commons",
];

const SEARCHERS: [(&str, Searcher); 19] = [
    ("vndb", vndb),
    ("musicbrainz", musicbrainz),
    ("anilist", anilist),
    ("bangumi", bangumi),
    ("steam", steam),
    ("tmdb", tmdb),
    ("dlsite", dlsite),
    ("nhentai", nhentai),
    ("mangadex", mangadex),
    ("kitsu", kitsu),
    ("mangaupdates", mangaupdates),
    ("googlebooks", googlebooks),
    ("openlibrary", openlibrary),
    ("narou", narou),
    ("itunes", itunes),
    ("deezer", deezer),
    ("steamgriddb", steamgriddb),
    ("wikidata", wikidata),
    ("commons", commons),
];

// A text on one line; nothing for anything else.
fn line(value: &Value, max: usize) -> String {
    cut(&one_line(value.as_str().unwrap_or("")), max).to_string()
}

fn name(value: &Value) -> String {
    line(value, 200)
}

fn clean_name(value: &Value) -> String {
    cut(&one_line(&clean(value)), 200).to_string()
}

fn year(value: &Value) -> String {
    if let Some(n) = whole(value).filter(|y| (1000..=9999).contains(y)) {
        return n.to_string();
    }
    let text = line(value, 20);
    text.get(..4).filter(|year| year.bytes().all(|b| b.is_ascii_digit())).unwrap_or("").to_string()
}

fn to_base36(mut n: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

fn merge_pair(first: Result<Vec<Value>, Failure>, second: Result<Vec<Value>, Failure>) -> Result<Vec<Value>, Failure> {
    match (first, second) {
        (Ok(a), Ok(b)) => {
            let (mut a, mut b) = (a.into_iter(), b.into_iter());
            let mut out = Vec::with_capacity(RESULTS_MAX);
            while out.len() < RESULTS_MAX {
                let before = out.len();
                if let Some(item) = a.next() {
                    out.push(item);
                }
                if out.len() < RESULTS_MAX {
                    if let Some(item) = b.next() {
                        out.push(item);
                    }
                }
                if out.len() == before {
                    break;
                }
            }
            Ok(out)
        }
        (Ok(items), Err(_)) | (Err(_), Ok(items)) => Ok(items.into_iter().take(RESULTS_MAX).collect()),
        (Err(err), Err(_)) => Err(err),
    }
}

fn pair(
    site: &Site,
    a: impl FnOnce(&Site) -> Result<Vec<Value>, Failure> + Send,
    b: impl FnOnce(&Site) -> Result<Vec<Value>, Failure> + Send,
) -> Result<Vec<Value>, Failure> {
    std::thread::scope(|scope| {
        let second = scope.spawn(move || b(site));
        let first = a(site);
        let second = second.join().unwrap_or_else(|_| Err(source("format")));
        merge_pair(first, second)
    })
}

fn rows(value: &Value) -> impl Iterator<Item = &Value> {
    list(value).iter().take(RESULTS_MAX)
}

fn id(value: &Value, most: i64) -> Option<i64> {
    whole(value).filter(|id| (1..=most).contains(id))
}

fn candidate(title: String, detail: &[String], url: String, adult: bool) -> Value {
    let detail: Vec<_> = detail.iter().filter(|part| !part.is_empty()).map(String::as_str).collect();
    let mut made = json!({ "title": title, "url": url });
    if !detail.is_empty() {
        made["detail"] = json!(detail.join(" · "));
    }
    if adult {
        made["adult"] = json!(true);
    }
    made
}

fn first(titles: &[String]) -> String {
    titles.iter().find(|title| !title.is_empty()).cloned().unwrap_or_default()
}

fn vndb(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let found = site.post(
        "https://api.vndb.org/kana/vn",
        json!({
            "filters": ["search", "=", query],
            "fields": "title,released,titles{lang,title}",
            "results": RESULTS_MAX,
        }),
    )?;
    let one = |item: &Value| {
        let id = item["id"].as_str().filter(|id| pattern("^v[1-9][0-9]{0,11}$").is_match(id))?;
        let titles = list(&item["titles"]).iter().take(50);
        let titles: Vec<_> =
            titles.filter_map(|title| Some((title["lang"].as_str()?, filled(&title["title"])?))).collect();
        let own = language::pick(&titles, site.languages).map_or(String::new(), |own| name(&json!(own)));
        let title = first(&[own, name(&item["title"])]);
        Some(candidate(title, &[year(&item["released"])], format!("https://vndb.org/{id}"), false))
    };
    Ok(rows(&found["results"]).filter_map(one).collect())
}

fn musicbrainz(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url =
        format!("https://musicbrainz.org/ws/2/release-group?fmt=json&limit={RESULTS_MAX}&query={}", escape(query));
    // It waits its turn with the previews (R-461).
    let found = net::musicbrainz_turn(|| site.json(&url))?;
    let one = |item: &Value| {
        let id = item["id"].as_str()?;
        let known = pattern(UUID_PATTERN).is_match(id);
        let detail = [year(&item["first-release-date"]), line(&item["artist-credit"][0]["name"], 100)];
        let url = format!("https://musicbrainz.org/release-group/{id}");
        known.then(|| candidate(name(&item["title"]), &detail, url, false))
    };
    Ok(rows(&found["release-groups"]).filter_map(one).collect())
}

fn anilist(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let asked = "query($s:String,$n:Int){Page(perPage:$n){media(search:$s){id type isAdult title{romaji english \
                 native} startDate{year}}}}";
    let found = site
        .post("https://graphql.anilist.co", json!({ "query": asked, "variables": { "s": query, "n": RESULTS_MAX } }))?;
    let one = |item: &Value| {
        let kind = match item["type"].as_str()? {
            "ANIME" => "anime",
            "MANGA" => "manga",
            _ => return None,
        };
        let id = id(&item["id"], i64::MAX)?;
        let [romaji, english, native] = ["romaji", "english", "native"].map(|key| name(&item["title"][key]));
        let own = site.languages.iter().map(|language| match language.as_str() {
            "en" => english.clone(),
            "ja" => native.clone(),
            _ => String::new(),
        });
        let title = first(&[first(&own.collect::<Vec<_>>()), romaji, english, native]);
        Some(candidate(
            title,
            &[year(&item["startDate"]["year"])],
            format!("https://anilist.co/{kind}/{id}/"),
            item["isAdult"] == true,
        ))
    };
    Ok(rows(&found["data"]["Page"]["media"]).filter_map(one).collect())
}

// With the user's token NSFW subjects are included (and marked); without it they are filtered out, as the site does.
fn bangumi(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!("https://api.bgm.tv/v0/search/subjects?limit={RESULTS_MAX}");
    let token = site.key("token");
    let found = if token.is_empty() {
        site.post(&url, json!({ "keyword": query, "filter": { "nsfw": false } }))?
    } else {
        site.post_with(&url, json!({ "keyword": query }), &[("authorization", format!("Bearer {token}"))])?
    };
    let chinese = site.languages.iter().any(|language| language.starts_with("zh"));
    let one = |item: &Value| {
        let id = id(&item["id"], i64::MAX)?;
        let (translated, original) = (name(&item["name_cn"]), name(&item["name"]));
        let title = first(&if chinese { [translated, original] } else { [original, translated] });
        let detail = [year(&item["date"])];
        Some(candidate(title, &detail, format!("https://bgm.tv/subject/{id}"), item["nsfw"] == true))
    };
    Ok(rows(&found["data"]).filter_map(one).collect())
}

// The country only changes prices, so it follows the first preferred language.
fn steam(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let found = site.json(&format!(
        "https://store.steampowered.com/api/storesearch/?term={}&l={}&cc={}",
        escape(query),
        language::steam(site.languages),
        language::country(site.languages),
    ))?;
    let one = |item: &Value| {
        let id = id(&item["id"], u32::MAX.into())?;
        Some(candidate(name(&item["name"]), &[], format!("https://store.steampowered.com/app/{id}/"), false))
    };
    Ok(rows(&found["items"]).filter_map(one).collect())
}

// R-419: movies and series, only for a user who has set a TMDB key.
fn tmdb(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!(
        "https://api.themoviedb.org/3/search/multi?include_adult=false&language={}&query={}",
        language::tmdb(site.languages),
        escape(query)
    );
    let found = works::tmdb_json(site, &url)?;
    let one = |item: &Value| {
        let kind = item["media_type"].as_str().filter(|kind| matches!(*kind, "movie" | "tv"))?;
        let id = Some(text(&item["id"])).filter(|id| pattern("^[1-9][0-9]{0,9}$").is_match(id))?;
        let year = year(given(&[&item["release_date"], &item["first_air_date"]]));
        let detail = [year, if kind == "tv" { "TV".into() } else { String::new() }];
        let title = name(given(&[&item["title"], &item["name"]]));
        Some(candidate(title, &detail, format!("https://www.themoviedb.org/{kind}/{id}"), false))
    };
    Ok(rows(&found["results"]).filter_map(one).collect())
}

// DLsite has no documented search; its product.json answers a keyword with work records (roughly the newest 50 that
// match, not ranked), so titles that hold the query come first. The shop must be one the preview accepts.
fn dlsite(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let found = site.json(&format!("https://www.dlsite.com/maniax/api/=/product.json?keyword={}", escape(query)))?;
    let one = |item: &Value| {
        let id = item["workno"].as_str().filter(|id| pattern("^[A-Z]{2}[0-9]{5,8}$").is_match(id))?;
        let shop = item["site_id"].as_str().map(|shop| if shop == "aix" { "ai" } else { shop })?;
        let shops = "^(?:maniax|home|girls|girls-drama|bl|bl-drama|comic|books|ai|soft|app|appx|pro)$";
        pattern(shops).is_match(shop).then(|| {
            let detail = [year(&item["regist_date"]), line(&item["maker_name"], 100)];
            let url = format!("https://www.dlsite.com/{shop}/work/=/product_id/{id}.html");
            candidate(name(&item["work_name"]), &detail, url, text(&item["age_category"]) == "3")
        })
    };
    let mut all: Vec<_> = list(&found).iter().take(50).filter_map(one).collect();
    let query = query.to_lowercase();
    all.sort_by_key(|made| !text(&made["title"]).to_lowercase().contains(&query));
    Ok(all)
}

fn nhentai(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let found = site.json(&format!("https://nhentai.net/api/v2/search?query={}", escape(query)))?;
    let japanese_first = site.languages.first().is_some_and(|language| language == "ja");
    let one = |item: &Value| {
        let id = id(&item["id"], 9_999_999_999)?;
        let (english, japanese) = (name(&item["english_title"]), name(&item["japanese_title"]));
        let title = first(&if japanese_first { [japanese, english] } else { [english, japanese] });
        let pages = whole(&item["num_pages"]).map_or(String::new(), |pages| format!("{pages} p"));
        Some(candidate(title, &[pages], format!("https://nhentai.net/g/{id}/"), true))
    };
    Ok(rows(&found["result"]).filter_map(one).collect())
}

// R-617: additional sources with official public search APIs.
fn mangadex(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!(
        "https://api.mangadex.org/manga?title={}&limit={RESULTS_MAX}\
         &contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica&contentRating[]=pornographic",
        escape(query)
    );
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let id = item["id"].as_str()?.to_ascii_lowercase();
        if !pattern(UUID_PATTERN).is_match(&id) {
            return None;
        }
        let a = &item["attributes"];
        let title = cut(&one_line(&works::mangadex_title(a, site.languages)), 200).to_string();
        let adult = matches!(a["contentRating"].as_str(), Some("erotica" | "pornographic"));
        Some(candidate(title, &[year(&a["year"])], format!("https://mangadex.org/title/{id}"), adult))
    };
    Ok(rows(&found["data"]).filter_map(one).collect())
}

fn kitsu_kind(site: &Site, kind: &str, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!("https://kitsu.io/api/edge/{kind}?filter[text]={}&page[limit]={RESULTS_MAX}", escape(query));
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let a = &item["attributes"];
        let slug = a["slug"]
            .as_str()
            .filter(|slug| {
                pattern("(?i)^[a-z0-9-]{1,100}$").is_match(slug) && !slug.bytes().all(|b| b.is_ascii_digit())
            })
            .map(str::to_ascii_lowercase);
        let key = slug.or_else(|| {
            let raw = text(&item["id"]);
            pattern("^[1-9][0-9]{0,11}$").is_match(&raw).then_some(raw)
        })?;
        let title = cut(&one_line(&works::kitsu_title(a, site.languages)), 200).to_string();
        let detail = [year(&a["startDate"]), line(&a["subtype"], 40)];
        Some(candidate(title, &detail, format!("https://kitsu.app/{kind}/{key}"), a["nsfw"] == true))
    };
    Ok(rows(&found["data"]).filter_map(one).collect())
}

fn kitsu(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    pair(site, |site| kitsu_kind(site, "anime", query), |site| kitsu_kind(site, "manga", query))
}

fn mangaupdates(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let found =
        site.post("https://api.mangaupdates.com/v1/series/search", json!({ "search": query, "perpage": RESULTS_MAX }))?;
    let one = |item: &Value| {
        let record = if item["record"].is_object() { &item["record"] } else { item };
        let series_id = id(given(&[&record["series_id"], &item["series_id"]]), 9_007_199_254_740_991)?;
        let short = to_base36(series_id as u64);
        let detail = [year(&record["year"]), line(&record["type"], 40)];
        let adult =
            list(&record["genres"]).iter().any(|genre| matches!(genre["genre"].as_str(), Some("Adult" | "Hentai")));
        Some(candidate(
            clean_name(&record["title"]),
            &detail,
            format!("https://www.mangaupdates.com/series/{short}"),
            adult,
        ))
    };
    Ok(rows(&found["results"]).filter_map(one).collect())
}

fn googlebooks(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let key = works::googlebooks_key(site, '&');
    let url = format!("https://www.googleapis.com/books/v1/volumes?q={}&maxResults={RESULTS_MAX}{key}", escape(query));
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let id = item["id"].as_str().filter(|id| pattern("^[A-Za-z0-9_-]{6,20}$").is_match(id))?;
        let v = &item["volumeInfo"];
        let detail = [year(&v["publishedDate"]), line(&v["authors"][0], 100)];
        let adult = v["maturityRating"] == "MATURE";
        Some(candidate(name(&v["title"]), &detail, format!("https://books.google.com/books?id={id}"), adult))
    };
    Ok(rows(&found["items"]).filter_map(one).collect())
}

fn openlibrary(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!(
        "https://openlibrary.org/search.json?q={}&limit={RESULTS_MAX}&fields=key,title,author_name,first_publish_year",
        escape(query)
    );
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let key =
            item["key"].as_str().filter(|key| pattern("^/(?:works|books)/OL[1-9][0-9]{0,12}[WM]$").is_match(key))?;
        let detail = [year(&item["first_publish_year"]), line(&item["author_name"][0], 100)];
        Some(candidate(name(&item["title"]), &detail, format!("https://openlibrary.org{key}"), false))
    };
    Ok(rows(&found["docs"]).filter_map(one).collect())
}

fn narou_site(site: &Site, api: &str, home: &str, adult: bool, query: &str) -> Result<Vec<Value>, Failure> {
    let url =
        format!("https://api.syosetu.com/{api}/api/?out=json&lim={RESULTS_MAX}&of=t-n-w-gf&word={}", escape(query));
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let ncode = item["ncode"]
            .as_str()
            .filter(|code| pattern("(?i)^n[0-9]{4}[a-z]{1,3}$").is_match(code))?
            .to_ascii_lowercase();
        let detail = [year(&item["general_firstup"]), line(&item["writer"], 100)];
        Some(candidate(name(&item["title"]), &detail, format!("https://{home}.syosetu.com/{ncode}/"), adult))
    };
    // Index 0 holds {"allcount": N}; novels start at index 1.
    Ok(list(&found).iter().skip(1).take(RESULTS_MAX).filter_map(one).collect())
}

fn narou(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    pair(
        site,
        |site| narou_site(site, "novelapi", "ncode", false, query),
        |site| narou_site(site, "novel18api", "novel18", true, query),
    )
}

fn itunes(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let country = language::country(site.languages).to_ascii_lowercase();
    let lang = language::itunes(site.languages).map_or(String::new(), |lang| format!("&lang={lang}"));
    let url = format!(
        "https://itunes.apple.com/search?term={}&media=music&entity=album&limit={RESULTS_MAX}&country={country}{lang}",
        escape(query)
    );
    let found = site.json(&url)?;
    let one = |item: &Value| {
        if item["wrapperType"] != "collection" {
            return None;
        }
        let id = id(&item["collectionId"], 999_999_999_999_999)?;
        let detail = [year(&item["releaseDate"]), line(&item["artistName"], 100)];
        Some(candidate(
            name(&item["collectionName"]),
            &detail,
            format!("https://music.apple.com/{country}/album/{id}"),
            false,
        ))
    };
    Ok(rows(&found["results"]).filter_map(one).collect())
}

fn deezer(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!("https://api.deezer.com/search/album?q={}&limit={RESULTS_MAX}", escape(query));
    let found = site.json(&url)?;
    if !found["error"].is_null() {
        return Err(source(if whole(&found["error"]["code"]) == Some(4) { "busy" } else { "offline" }));
    }
    let one = |item: &Value| {
        let id = id(&item["id"], 999_999_999_999_999)?;
        let detail = [line(&item["artist"]["name"], 100)];
        Some(candidate(name(&item["title"]), &detail, format!("https://www.deezer.com/album/{id}"), false))
    };
    Ok(rows(&found["data"]).filter_map(one).collect())
}

// Only with the user's own API key.
fn steamgriddb(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    const PREFIX: &str = "/api/v2/search/autocomplete/";
    if query.split(['/', '\\']).any(|seg| matches!(seg, "." | "..")) {
        return Ok(Vec::new());
    }
    let url = format!("https://www.steamgriddb.com{PREFIX}{}", escape(query));
    let safe = Url::parse(&url).ok().is_some_and(|parsed| {
        parsed.query().is_none()
            && parsed.fragment().is_none()
            && parsed.path().strip_prefix(PREFIX).is_some_and(|rest| !rest.is_empty() && !rest.contains('/'))
    });
    if !safe {
        return Ok(Vec::new());
    }
    let found = site.json_with(&url, &works::steamgriddb_auth(site))?;
    if found["success"] == false {
        return Err(source("offline"));
    }
    let one = |item: &Value| {
        let id = id(&item["id"], 9_999_999_999)?;
        let released = item["release_date"].as_f64().and_then(utc).map(|d| d[..4].to_string()).unwrap_or_default();
        Some(candidate(name(&item["name"]), &[released], format!("https://www.steamgriddb.com/game/{id}"), false))
    };
    Ok(rows(&found["data"]).filter_map(one).collect())
}

fn wikidata(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let lang = language::wikidata(site.languages);
    let url = format!(
        "https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&type=item&limit={RESULTS_MAX}\
         &language={lang}&uselang={lang}&search={}",
        escape(query)
    );
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let id = item["id"].as_str().filter(|id| pattern("^Q[1-9][0-9]{0,11}$").is_match(id))?;
        let title = first(&[name(&item["label"]), id.to_string()]);
        let detail = [line(&item["description"], 100)];
        Some(candidate(title, &detail, format!("https://www.wikidata.org/wiki/{id}"), false))
    };
    Ok(rows(&found["search"]).filter_map(one).collect())
}

fn commons(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let url = format!(
        "https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&list=search\
         &srnamespace=6&srlimit={RESULTS_MAX}&srsearch={}",
        escape(query)
    );
    let found = site.json(&url)?;
    let one = |item: &Value| {
        let id = id(&item["pageid"], 999_999_999_999)?;
        let raw = name(&item["title"]);
        let title = raw.strip_prefix("File:").unwrap_or(&raw).to_string();
        Some(candidate(title, &[], format!("https://commons.wikimedia.org/?curid={id}"), false))
    };
    Ok(rows(&found["query"]["search"]).filter_map(one).collect())
}

/// `keys`: by source. A source that needs the user's key is left out without a word when there is none.
/// `sources`: ask only these.
pub fn search(args: &Value) -> Answer {
    let query = line(&args["query"], QUERY_MAX);
    if query.is_empty() {
        return Err("請輸入要搜尋的名稱".into());
    }
    let chosen = args["sources"].as_array().map(|_| words(&args["sources"]));
    // Read as a mistake, not as "all".
    if chosen.as_ref().is_some_and(Vec::is_empty) {
        return Err("請至少選一個要搜尋的來源".into());
    }
    let languages = words(&args["languages"]);
    let agent = args["agent"].as_str().unwrap_or("");
    let none = Map::new();
    let keys = |of: &str| args["keys"][of].as_object().unwrap_or(&none);
    let has = |of: &str, key: &str| keys(of).get(key).and_then(Value::as_str).is_some_and(|value| !value.is_empty());
    let active = SEARCHERS.iter().filter(|(id, _)| {
        let wanted = chosen.as_ref().is_none_or(|chosen| chosen.iter().any(|one| one == id));
        wanted
            && match *id {
                "tmdb" => has("tmdb", "token"),
                "steamgriddb" => has("steamgriddb", "apiKey"),
                _ => true,
            }
    });
    let query_lower = query.to_lowercase();
    let ask = |id: &str, searcher: Searcher| -> Result<Vec<Value>, Failure> {
        let site_keys = keys(id);
        let cache_key = SearchKey {
            provider: id.to_string(),
            query: query_lower.clone(),
            languages: languages.clone(),
            key_hash: key_fingerprint(site_keys),
        };
        {
            let mut cache = SEARCH_CACHE.lock().unwrap_or_else(|broken| broken.into_inner());
            let now = Instant::now();
            cache.retain(|entry| entry.until > now);
            if let Some(pos) = cache.iter().position(|entry| entry.key == cache_key) {
                let entry = cache.remove(pos);
                let items = entry.items.clone();
                cache.push(entry);
                return Ok(items);
            }
        }
        let (rules, _) = website(id).ok_or(source("offline"))?;
        let site = Site {
            rules: &rules,
            input: Url::parse("https://search.invalid/").map_err(|_| source("offline"))?,
            agent,
            keys: site_keys,
            languages: &languages,
            release: None,
            track_count: None,
            values: Vec::new(),
        };
        let found = searcher(&site, &query)?;
        {
            let mut cache = SEARCH_CACHE.lock().unwrap_or_else(|broken| broken.into_inner());
            let now = Instant::now();
            cache.retain(|entry| entry.until > now && entry.key != cache_key);
            while cache.len() >= SEARCH_CACHE_MAX {
                cache.remove(0);
            }
            cache.push(CachedSearch { key: cache_key, items: found.clone(), until: now + SEARCH_CACHE_TTL });
        }
        Ok(found)
    };
    let answers: Vec<_> = std::thread::scope(|scope| {
        let ask = &ask;
        let running: Vec<_> = active.map(|(id, searcher)| (*id, scope.spawn(move || ask(id, *searcher)))).collect();
        running.into_iter().map(|(id, one)| (id, one.join().unwrap_or_else(|_| Err(source("format"))))).collect()
    });
    let (mut candidates, mut failed, mut reasons) = (Vec::new(), Vec::new(), Map::new());
    for (id, answer) in answers {
        match answer {
            Ok(found) => {
                for mut one in found.into_iter().filter(|one| one["title"] != "").take(RESULTS_MAX) {
                    one["provider"] = json!(id);
                    candidates.push(one);
                }
            }
            Err(failure) => {
                let reason = match failure.message.strip_prefix("source:") {
                    Some("keyRejected") => "restricted",
                    Some(kind) if kind.starts_with("busy:") => "busy",
                    Some(kind) => kind,
                    None => "offline",
                };
                failed.push(json!(id));
                reasons.insert(id.into(), json!(reason));
            }
        }
    }
    Ok(Reply::Json(json!({ "candidates": candidates, "failedSources": failed, "failedReasons": reasons })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_source_ids_match_searchers_and_helpers_handle_edges() {
        let ids: Vec<_> = SEARCHERS.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids.as_slice(), SEARCH_SOURCES);
        assert_eq!(to_base36(51_239_621_230), "njeqwry");
        assert_eq!(to_base36(88), "2g");
        assert_eq!(
            (year(&json!(1989)), year(&json!(0)), year(&json!("2024-05-01"))),
            ("1989".into(), "".into(), "2024".into())
        );
        let merged = merge_pair(Ok(vec![json!(1), json!(2)]), Ok(vec![json!(10), json!(20)])).unwrap();
        assert_eq!(merged, vec![json!(1), json!(10), json!(2), json!(20)]);
        assert_eq!(merge_pair(Ok(vec![json!(1)]), Err(source("offline"))).unwrap(), vec![json!(1)]);
        assert!(merge_pair(Err(source("offline")), Err(source("slow"))).is_err());
    }
}
