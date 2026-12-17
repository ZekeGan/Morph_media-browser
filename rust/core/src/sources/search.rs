// R-418: search by a folder's name. Every source is asked at the same time at its own hosts; the address of every
// candidate is built from an ID checked here, and picking one runs the ordinary preview. Nothing is matched by itself.
// Adult sources are included (C-143); a candidate known to be adult says so.
use serde_json::{json, Map, Value};
use url::Url;

use super::site::Site;
use super::values::{cut, escape, filled, given, list, one_line, text, whole};
use super::{language, net, pattern, source, website, words, Failure};
use crate::host::{Answer, Reply};

const QUERY_MAX: usize = 200;
const RESULTS_MAX: usize = 10;

type Searcher = fn(&Site, &str) -> Result<Vec<Value>, Failure>;

const SEARCHERS: [(&str, Searcher); 9] = [
    ("vndb", vndb),
    ("musicbrainz", musicbrainz),
    ("anilist", anilist),
    ("bangumi", bangumi),
    ("steam", steam),
    ("tmdb", tmdb),
    ("dlsite", dlsite),
    ("fanza", fanza),
    ("nhentai", nhentai),
];

// A text on one line; nothing for anything else.
fn line(value: &Value, max: usize) -> String {
    cut(&one_line(value.as_str().unwrap_or("")), max).to_string()
}

fn name(value: &Value) -> String {
    line(value, 200)
}

fn year(value: &Value) -> String {
    let text = line(value, 20);
    text.get(..4).filter(|year| year.bytes().all(|b| b.is_ascii_digit())).unwrap_or("").to_string()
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
    let url = format!(
        "https://musicbrainz.org/ws/2/release-group?fmt=json&limit={RESULTS_MAX}&query={}",
        escape(query)
    );
    // It waits its turn with the previews (R-461).
    let found = net::musicbrainz_turn(|| site.json(&url))?;
    let one = |item: &Value| {
        let id = item["id"].as_str()?;
        let known = pattern("^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$").is_match(id);
        let detail = [year(&item["first-release-date"]), line(&item["artist-credit"][0]["name"], 100)];
        let url = format!("https://musicbrainz.org/release-group/{id}");
        known.then(|| candidate(name(&item["title"]), &detail, url, false))
    };
    Ok(rows(&found["release-groups"]).filter_map(one).collect())
}

fn anilist(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let asked = "query($s:String,$n:Int){Page(perPage:$n){media(search:$s){id type isAdult title{romaji english \
                 native} startDate{year}}}}";
    let found = site.post(
        "https://graphql.anilist.co",
        json!({ "query": asked, "variables": { "s": query, "n": RESULTS_MAX } }),
    )?;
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
        let year = whole(&item["startDate"]["year"]).filter(|year| *year != 0);
        let year = year.map_or(String::new(), |year| year.to_string());
        Some(candidate(title, &[year], format!("https://anilist.co/{kind}/{id}/"), item["isAdult"] == true))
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
    let country = match site.languages.first().map_or("", String::as_str) {
        "zh-TW" => "TW",
        "zh-CN" => "CN",
        "ja" => "JP",
        "es" => "ES",
        _ => "US",
    };
    let found = site.json(&format!(
        "https://store.steampowered.com/api/storesearch/?term={}&l={}&cc={country}",
        escape(query),
        language::steam(site.languages)
    ))?;
    let one = |item: &Value| {
        let id = id(&item["id"], u32::MAX.into())?;
        Some(candidate(name(&item["name"]), &[], format!("https://store.steampowered.com/app/{id}/"), false))
    };
    Ok(rows(&found["items"]).filter_map(one).collect())
}

// R-419: movies and series, only for a user who has set a TMDB key.
fn tmdb(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let token = site.key("token");
    let url = format!(
        "https://api.themoviedb.org/3/search/multi?include_adult=false&language={}&query={}",
        language::tmdb(site.languages),
        escape(query)
    );
    let found = if token.starts_with("eyJ") {
        site.json_with(&url, &[("authorization", format!("Bearer {token}"))])?
    } else {
        site.json(&format!("{url}&api_key={}", escape(token)))?
    };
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
    let found =
        site.json(&format!("https://www.dlsite.com/maniax/api/=/product.json?keyword={}", escape(query)))?;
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

// Only with the user's own API ID and affiliate ID.
fn fanza(site: &Site, query: &str) -> Result<Vec<Value>, Failure> {
    let found = site.json(&format!(
        "https://api.dmm.com/affiliate/v3/ItemList?output=json&site=FANZA&hits={RESULTS_MAX}&keyword={}&api_id={}\
         &affiliate_id={}",
        escape(query),
        escape(site.key("apiId")),
        escape(site.key("affiliateId"))
    ))?;
    let status = &found["result"]["status"];
    if !status.is_null() && text(status) != "200" {
        return Err(source("offline"));
    }
    let one = |item: &Value| {
        let id = Some(text(&item["content_id"])).filter(|id| pattern("(?i)^[a-z0-9_]{3,40}$").is_match(id))?;
        let url = format!("https://www.dmm.co.jp/dc/doujin/-/detail/=/cid={}/", id.to_ascii_lowercase());
        Some(candidate(name(&item["title"]), &[year(&item["date"])], url, true))
    };
    Ok(rows(&found["result"]["items"]).filter_map(one).collect())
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

/// `keys`: by source. A source that needs the user's key is left out without a word when there is none; FANZA needs
/// both parts of its key. `sources`: ask only these.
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
                "fanza" => has("fanza", "apiId") && has("fanza", "affiliateId"),
                "tmdb" => has("tmdb", "token"),
                _ => true,
            }
    });
    let ask = |id: &str, searcher: Searcher| -> Result<Vec<Value>, Failure> {
        let (rules, _) = website(id).ok_or(source("offline"))?;
        let site = Site {
            rules: &rules,
            input: Url::parse("https://search.invalid/").map_err(|_| source("offline"))?,
            agent,
            keys: keys(id),
            languages: &languages,
            release: None,
            track_count: None,
            values: Vec::new(),
        };
        searcher(&site, &query)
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
