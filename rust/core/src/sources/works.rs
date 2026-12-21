// One function per website: the pasted address gives an ID, the site's API (or page) gives the work. VNDB and
// MusicBrainz have files of their own.
use serde_json::{json, Value};
use url::form_urlencoded::Serializer;
use url::Url;

use super::page::{attribute, Page};
use super::site::{Site, Work};
use super::values::{
    clean, clean_text, cut, each, escape, filled, first, given, length, list, number, numeric, one_line, parse, start,
    text, trim, unescape, utc, whole,
};
use super::{language, pattern, source, Failure};

pub type Found = Result<Work, Failure>;

fn work(title: String, canonical: String, image: Option<String>) -> Found {
    Ok(Work { title, canonical, image, ..Work::default() })
}

fn address(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string)
}

fn found(yes: bool) -> Result<(), Failure> {
    if yes { Ok(()) } else { Err(source("notFound")) }
}

// The first of these languages that has a title.
fn in_order<'a>(titles: &'a Value, languages: &[&str]) -> Option<&'a str> {
    languages.iter().find_map(|language| filled(&titles[*language]))
}

pub(super) fn mangadex_title(a: &Value, languages: &[String]) -> String {
    let mut all = language::entries(&a["title"]);
    all.extend(list(&a["altTitles"]).iter().flat_map(language::entries));
    let title = language::pick(&all, languages)
        .or_else(|| in_order(&a["title"], &["en", "ja-ro", "ja"]))
        .or_else(|| all.first().map(|(_, title)| *title));
    clean_text(title.unwrap_or(""))
}

pub(super) fn kitsu_title(a: &Value, languages: &[String]) -> String {
    // Kitsu names its titles en, en_jp (romaji), ja_jp, zh_cn…
    let named = |code| match code {
        "ja_jp" => "ja",
        "en_us" => "en",
        other => other,
    };
    let titles: Vec<_> = language::entries(&a["titles"]).into_iter().map(|(code, title)| (named(code), title)).collect();
    match language::pick(&titles, languages) {
        Some(title) => clean_text(title),
        None if !a["canonicalTitle"].is_null() => clean(&a["canonicalTitle"]),
        None => clean_text(in_order(&a["titles"], &["en", "en_jp"]).unwrap_or("")),
    }
}

pub(super) fn googlebooks_key(site: &Site, sep: char) -> String {
    let key = site.key("apiKey");
    if key.is_empty() { String::new() } else { format!("{sep}key={}", escape(key)) }
}

pub(super) fn steamgriddb_auth(site: &Site) -> [(&'static str, String); 1] {
    [("authorization", format!("Bearer {}", site.key("apiKey")))]
}

// A Read Access Token (a JWT) goes in the Authorization header, an API key in the query.
pub(super) fn tmdb_json(site: &Site, url: &str) -> Result<Value, Failure> {
    let token = site.key("token");
    if token.starts_with("eyJ") {
        return site.json_with(url, &[("authorization", format!("Bearer {token}"))]);
    }
    site.json(&format!("{url}&api_key={}", escape(token)))
}

// --- Manga and anime ---

pub fn bangumi(site: &mut Site) -> Found {
    let id = site.parts(r"^/subject/([1-9][0-9]{0,11})/?$")?.remove(1);
    // The optional personal token opens NSFW entries, which answer 404 without it (R-286).
    let token = site.key("token").to_string();
    let extra = if token.is_empty() { vec![] } else { vec![("authorization", format!("Bearer {token}"))] };
    let data = site.json_with(&format!("https://api.bgm.tv/v0/subjects/{id}"), &extra).map_err(|failure| {
        let hidden = token.is_empty() && failure.message == source("notFound").message;
        if hidden { source("keyMaybeNsfw") } else { failure }
    })?;
    found(text(&data["id"]) == id)?;
    site.text("TITLE_ORIGINAL", &data["name"]);
    site.text("DESCRIPTION", &data["summary"]);
    site.text("RELEASE_DATE", &data["date"]);
    site.number("EPISODE_COUNT", &data["total_episodes"]);
    site.list("TAGS", &each(&data["tags"], "name"));
    // name_cn is the Chinese title and name the original (Japanese); the first preferred language that has one wins.
    let own = site.languages.iter().find_map(|language| match language.as_str() {
        chinese if chinese.starts_with("zh") => filled(&data["name_cn"]),
        "ja" => filled(&data["name"]),
        _ => None,
    });
    let title = own.map_or_else(|| clean(first(&[&data["name_cn"], &data["name"]])), clean_text);
    work(title, format!("https://bgm.tv/subject/{id}"), address(&data["images"]["medium"]))
}

pub fn anilist(site: &mut Site) -> Found {
    let parts = site.parts(r"^/(anime|manga)/([1-9][0-9]{0,11})(?:/[^/]*)?/?$")?;
    let id: i64 = parts[2].parse().map_err(|_| source("notFound"))?;
    let query = "query($id:Int!){Media(id:$id){id title{romaji english native} description genres format episodes \
                 chapters startDate{year month day} coverImage{large}}}";
    let reply = site.post("https://graphql.anilist.co", json!({ "query": query, "variables": { "id": id } }))?;
    let data = &reply["data"]["Media"];
    found(whole(&data["id"]) == Some(id))?;
    let title = &data["title"];
    site.text("TITLE_ORIGINAL", &title["native"]);
    site.text("DESCRIPTION", &data["description"]);
    site.text("FORMAT", &data["format"]);
    site.list("GENRES", &data["genres"]);
    site.number("EPISODE_COUNT", &data["episodes"]);
    site.number("CHAPTER_COUNT", &data["chapters"]);
    let part = |name: &str| whole(&data["startDate"][name]).filter(|part| *part != 0);
    if let Some(year) = part("year") {
        let date = match (part("month"), part("day")) {
            (Some(month), Some(day)) => format!("{year}-{month:02}-{day:02}"),
            (Some(month), None) => format!("{year}-{month:02}"),
            _ => year.to_string(),
        };
        site.words("RELEASE_DATE", &date);
    }
    // Only English and Japanese are languages; romaji is none.
    let own = site.languages.iter().find_map(|language| match language.as_str() {
        "en" => filled(&title["english"]),
        "ja" => filled(&title["native"]),
        _ => None,
    });
    let title =
        own.map_or_else(|| clean(first(&[&title["native"], &title["english"], &title["romaji"]])), clean_text);
    work(title, format!("https://anilist.co/{}/{id}/", parts[1]), address(&data["coverImage"]["large"]))
}

pub fn mangadex(site: &mut Site) -> Found {
    let id = site
        .parts(r"(?i)^/title/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:/[^/]*)?/?$")?
        .remove(1)
        .to_ascii_lowercase();
    let reply = site.json(&format!(
        "https://api.mangadex.org/manga/{id}?includes[]=cover_art&includes[]=author&includes[]=artist"
    ))?;
    let data = &reply["data"];
    found(data["id"] == id.as_str())?;
    let a = &data["attributes"];
    let related = |kind: &str, member: &str| -> Value {
        let all = list(&data["relationships"]).iter().filter(|relation| relation["type"] == kind);
        all.map(|relation| relation["attributes"][member].clone()).collect()
    };
    let others = list(&a["altTitles"]);
    if let Some(original) = others.iter().find_map(|titles| in_order(titles, &["ja", "ko", "zh"])) {
        site.words("TITLE_ORIGINAL", original);
    }
    // The preferred languages first (title, then its alternative titles), else the site's own order.
    let description = language::pick_from(&a["description"], site.languages)
        .or_else(|| in_order(&a["description"], &["en", "ja", "zh-hk", "zh"]));
    site.words("DESCRIPTION", description.unwrap_or(""));
    site.list("AUTHORS", &related("author", "name"));
    site.list("ARTISTS", &related("artist", "name"));
    let tags: Value = list(&a["tags"]).iter().map(|tag| tag["attributes"]["name"]["en"].clone()).collect();
    site.list("TAGS", &tags);
    site.number("RELEASE_YEAR", &a["year"]);
    site.text("STATUS", &a["status"]);
    site.text("AGE_CATEGORY", &a["contentRating"]);
    let covers = related("cover_art", "fileName");
    let file = covers[0].as_str().filter(|file| pattern(r"^[A-Za-z0-9_.-]+$").is_match(file));
    work(
        mangadex_title(a, site.languages),
        format!("https://mangadex.org/title/{id}"),
        file.map(|file| format!("https://uploads.mangadex.org/covers/{id}/{file}.512.jpg")),
    )
}

pub fn kitsu(site: &mut Site) -> Found {
    let parts = site.parts(r"(?i)^/(anime|manga)/([a-z0-9-]{1,100})/?$")?;
    let (kind, key) = (parts[1].to_ascii_lowercase(), &parts[2]);
    let by = if key.bytes().all(|b| b.is_ascii_digit()) { "id" } else { "slug" };
    let reply =
        site.json(&format!("https://kitsu.io/api/edge/{kind}?filter[{by}]={}&include=categories", escape(key)))?;
    let data = &reply["data"][0];
    let id = text(&data["id"]);
    found(!id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))?;
    let a = &data["attributes"];
    site.words("TITLE_ORIGINAL", in_order(&a["titles"], &["ja_jp", "ko_kr", "zh_cn"]).unwrap_or(""));
    site.text("DESCRIPTION", &a["synopsis"]);
    site.text("RELEASE_DATE", &a["startDate"]);
    site.text("FORMAT", &a["subtype"]);
    site.text("STATUS", &a["status"]);
    site.number("EPISODE_COUNT", &a["episodeCount"]);
    site.number("CHAPTER_COUNT", &a["chapterCount"]);
    let genres = list(&reply["included"]).iter().filter(|item| item["type"] == "categories");
    site.list("GENRES", &genres.map(|item| item["attributes"]["title"].clone()).collect());
    let title = kitsu_title(a, site.languages);
    let poster = &a["posterImage"];
    work(
        title,
        format!("https://kitsu.app/{kind}/{}", text(given(&[&a["slug"], &data["id"]]))),
        address(given(&[&poster["medium"], &poster["original"]])),
    )
}

pub fn mangaupdates(site: &mut Site) -> Found {
    let short = site.parts(r"(?i)^/series/([0-9a-z]{1,12})(?:/[^/]*)?/?$")?.remove(1).to_ascii_lowercase();
    // The address carries the series ID in base 36; the API wants the number.
    let id = i64::from_str_radix(&short, 36).ok().filter(|id| (1..=9_007_199_254_740_991).contains(id));
    let id = id.ok_or(source("notFound"))?;
    let data = site.json(&format!("https://api.mangaupdates.com/v1/series/{id}"))?;
    found(number(&data["series_id"]) == Some(id as f64))?;
    site.text("DESCRIPTION", &data["description"]);
    site.text("FORMAT", &data["type"]);
    site.text("RELEASE_YEAR", &data["year"]);
    site.text("STATUS", &data["status"]);
    site.list("GENRES", &each(&data["genres"], "genre"));
    site.list("AUTHORS", &each(&data["authors"], "name"));
    site.list("TITLE_ALIASES", &each(&data["associated"], "title"));
    site.list("PUBLISHERS", &each(&data["publishers"], "publisher_name"));
    work(
        clean(&data["title"]),
        format!("https://www.mangaupdates.com/series/{short}"),
        address(&data["image"]["url"]["original"]),
    )
}

// --- Galleries ---

// The gallery data is a JavaScript file; only its JSON object is read, the script itself is never run.
pub fn hitomi(site: &mut Site) -> Found {
    let parts = site.parts(r"^/(?:(?:reader|galleries)/([1-9][0-9]{0,11})|[^/]+/[^/]*-([1-9][0-9]{0,11}))\.html$")?;
    let id = if parts[1].is_empty() { &parts[2] } else { &parts[1] };
    let script = site.page(&format!("https://ltn.gold-usergeneratedcontent.net/galleries/{id}.js"))?;
    let payload = pattern(r"(?s)^\s*(?:var|let|const)\s+galleryinfo\s*=\s*(\{.*\})\s*;?\s*$").captures(&script);
    let data = parse(&payload.ok_or(source("format"))?[1])?;
    found(text(&data["id"]) == *id)?;
    site.text("TITLE_ORIGINAL", &data["japanese_title"]);
    site.text("LANGUAGE", &data["language"]);
    site.text("FORMAT", &data["type"]);
    site.text("RELEASE_DATE", &data["date"]);
    site.list("AUTHORS", &each(&data["artists"], "artist"));
    // R-365: circles, series and characters, and the ♀/♂ marks of its tags, kept as "female:" / "male:" the way
    // E-Hentai names them, with their own fields as well.
    site.list("GROUP", &each(&data["groups"], "group"));
    site.list("PARODY", &each(&data["parodys"], "parody"));
    site.list("CHARACTER", &each(&data["characters"], "character"));
    let mark = |tag: &Value| match () {
        _ if text(&tag["female"]) == "1" => "female",
        _ if text(&tag["male"]) == "1" => "male",
        _ => "",
    };
    let tags = list(&data["tags"]);
    let all = tags.iter().map(|tag| match (mark(tag), tag["tag"].as_str()) {
        ("", _) | (_, None) => tag["tag"].clone(),
        (mark, Some(name)) => json!(format!("{mark}:{name}")),
    });
    site.list("TAGS", &all.collect());
    for (key, wanted) in [("FEMALE", "female"), ("MALE", "male")] {
        site.list(key, &tags.iter().filter(|tag| mark(tag) == wanted).map(|tag| tag["tag"].clone()).collect());
    }
    if let Some(files) = data["files"].as_array() {
        site.number("PAGE_COUNT", &json!(files.len()));
    }
    work(clean(&data["title"]), format!("https://hitomi.la/reader/{id}.html"), None)
}

// R-367: nhentai's own API (v2): a gallery is public without a key. Fields are named the way E-Hentai's are.
pub fn nhentai(site: &mut Site) -> Found {
    let id = site.parts(r"^/g/([1-9][0-9]{0,9})/?$")?.remove(1);
    let data = site.json(&format!("https://nhentai.net/api/v2/galleries/{id}"))?;
    let title = &data["title"];
    found(text(&data["id"]) == id && title.is_object())?;
    let tags = list(&data["tags"]);
    let of = |kind: &str| -> Value {
        tags.iter().filter(|tag| tag["type"] == kind).map(|tag| tag["name"].clone()).collect()
    };
    site.text("TITLE_ORIGINAL", &title["japanese"]);
    site.text("TITLE_PRETTY", &title["pretty"]);
    let all = tags.iter().map(|tag| match tag["name"].as_str() {
        Some(name) if tag["type"] != "tag" => json!(format!("{}:{name}", text(&tag["type"]))),
        _ => tag["name"].clone(),
    });
    site.list("TAGS", &all.collect());
    for key in ["PARODY", "CHARACTER", "ARTIST", "GROUP", "LANGUAGE"] {
        site.list(key, &of(&key.to_ascii_lowercase()));
    }
    site.text("GALLERY_CATEGORY", &of("category")[0]);
    site.text("SCANLATOR", &data["scanlator"]);
    site.number("PAGE_COUNT", &data["num_pages"]);
    site.number("FAVORITE_COUNT", &data["num_favorites"]);
    if let Some(posted) = data["upload_date"].as_f64().and_then(utc) {
        site.words("GALLERY_POSTED_UTC", &posted);
    }
    // The cover path is checked before it becomes an address on the thumbnail host.
    let cover = data["cover"]["path"]
        .as_str()
        .filter(|path| pattern(r"^galleries/[0-9]{1,12}/cover\.(?:jpg|png|webp|gif)(?:\.webp)?$").is_match(path));
    work(
        clean(first(&[&title["english"], &title["japanese"], &title["pretty"]])),
        format!("https://nhentai.net/g/{id}/"),
        cover.map(|path| format!("https://t1.nhentai.net/{path}")),
    )
}

// Tags come grouped (artist, copyright, character, general).
pub fn danbooru(site: &mut Site) -> Found {
    let id = site.parts(r"^/posts/([0-9]{1,12})/?$")?.remove(1);
    // The optional account key raises the request limits.
    let (login, key) = (site.key("login"), site.key("apiKey"));
    let account = if login.is_empty() || key.is_empty() {
        String::new()
    } else {
        format!("?login={}&api_key={}", escape(login), escape(key))
    };
    let data = site.json(&format!("https://danbooru.donmai.us/posts/{id}.json{account}"))?;
    found(text(&data["id"]) == id)?;
    let split = |key: &str| -> Value {
        data[key].as_str().unwrap_or("").split(' ').filter(|tag| !tag.is_empty()).map(|tag| json!(tag)).collect()
    };
    let (copyright, character) = (split("tag_string_copyright"), split("tag_string_character"));
    site.list("ARTIST", &split("tag_string_artist"));
    site.list("PARODY", &copyright);
    site.list("CHARACTER", &character);
    site.list("TAGS", &split("tag_string_general"));
    let rating = match data["rating"].as_str() {
        Some("g") => "general",
        Some("s") => "sensitive",
        Some("q") => "questionable",
        Some("e") => "explicit",
        _ => "",
    };
    site.words("AGE_CATEGORY", rating);
    site.text("RELEASE_DATE", &start(&data["created_at"], 10));
    let names: Vec<_> = [&character[0], &copyright[0]].into_iter().filter_map(Value::as_str).collect();
    let title = if names.is_empty() { format!("Danbooru #{id}") } else { names.join(" · ") };
    work(
        clean_text(&title),
        format!("https://danbooru.donmai.us/posts/{id}"),
        address(given(&[&data["large_file_url"], &data["preview_file_url"]])),
    )
}

pub fn pixiv(site: &mut Site) -> Found {
    let novel = site.input.path() == "/novel/show.php";
    let id = if novel {
        let id = site.query("id").filter(|id| pattern("^[1-9][0-9]{0,12}$").is_match(id));
        id.ok_or("請輸入此來源的完整作品網址")?
    } else {
        site.parts(r"^(?:/[a-z]{2})?/artworks/([1-9][0-9]{0,12})/?$")?.remove(1)
    };
    let kind = if novel { "novel" } else { "illust" };
    let response = site.json(&format!("https://www.pixiv.net/ajax/{kind}/{id}"))?;
    let data = &response["body"];
    let own = if novel { &data["id"] } else { given(&[&data["id"], &data["illustId"]]) };
    let refused = !matches!(&response["error"], Value::Null | Value::Bool(false));
    if refused || text(own) != id {
        return Err(source("restricted"));
    }
    site.text("AUTHORS", &data["userName"]);
    site.text("DESCRIPTION", &data["description"]);
    site.text("RELEASE_DATE", &data["createDate"]);
    site.list("TAGS", &each(&data["tags"]["tags"], "tag"));
    let title = clean(&data["title"]);
    if novel {
        site.number("WORD_COUNT", given(&[&data["characterCount"], &data["textCount"]]));
        site.text("SERIES", &data["seriesNavData"]["title"]);
        return work(title, format!("https://www.pixiv.net/novel/show.php?id={id}"), address(&data["coverUrl"]));
    }
    site.number("PAGE_COUNT", &data["pageCount"]);
    work(title, format!("https://www.pixiv.net/artworks/{id}"), address(&data["urls"]["small"]))
}

// --- Shops ---

// product.json has the names (circle, creators by role, genres, series); the older info/ajax adds price, download
// count and rating and may fail.
pub fn dlsite(site: &mut Site) -> Found {
    let parts = site.parts(
        r"^/(maniax|home|girls|girls-drama|bl|bl-drama|comic|books|ai|soft|app|appx|pro)/(?:work|announce)/=/product_id/([A-Z]{2}[0-9]{5,8})(?:\.html)?/?$",
    )?;
    let (shop, id) = (&parts[1], parts[2].as_str());
    // R-420: the first preferred language asks DLsite for its translated names (only where DLsite has them).
    let locale = language::dlsite(site.languages).map_or(String::new(), |locale| format!("&locale={locale}"));
    let reply = site.json(&format!("https://www.dlsite.com/{shop}/api/=/product.json?workno={id}{locale}"))?;
    let data = list(&reply).iter().find(|item| item["workno"] == id).ok_or(source("notFound"))?;
    let info = format!("https://www.dlsite.com/{shop}/product/info/ajax?product_id={id}&cdn_cache_min=1{locale}");
    let info = site.json(&info).unwrap_or_default();
    let sales = &info[id];
    site.words("PRODUCT_ID", id);
    site.text("MAKER_NAME", &data["maker_name"]);
    site.text("MAKER_ID", given(&[&data["maker_id"], &sales["maker_id"]]));
    site.text("WORK_TYPE", given(&[&data["work_type"], &sales["work_type"]]));
    site.text("WORK_TYPE_NAME", &data["work_type_string"]);
    site.text("DESCRIPTION", &data["intro_s"]);
    site.text("SERIES", first(&[&data["series_name"], &sales["title_name"]]));
    // Creators are grouped by role (created_by, voice_by, scenario_by…); each role becomes its own tag field.
    for (role, people) in data["creaters"].as_object().into_iter().flatten().take(20) {
        if pattern("^[a-z]{1,20}_by$").is_match(role) {
            site.list(&role.to_ascii_uppercase(), &each(people, "name"));
        }
    }
    site.list("GENRES", &each(&data["genres"], "name"));
    site.text("RELEASE_DATE", &start(given(&[&data["regist_date"], &sales["regist_date"]]), 10));
    let age = number(given(&[&data["age_category"], &sales["age_category"]]));
    let ages = [(1.0, "全年齡"), (2.0, "R-15"), (3.0, "成人")];
    site.words("AGE_CATEGORY", ages.iter().find(|(n, _)| Some(*n) == age).map_or("", |(_, name)| name));
    site.number("PRICE_JPY", &sales["price"]);
    site.number("DOWNLOAD_COUNT", &sales["dl_count"]);
    site.number("RATING", &sales["rate_average_2dp"]);
    let image = [&data["image_main"]["url"], &sales["work_image"]]
        .into_iter()
        .find_map(|url| url.as_str().filter(|url| url.starts_with("//")));
    work(
        clean(given(&[&data["work_name"], &sales["work_name"]])),
        format!("https://www.dlsite.com/{shop}/work/=/product_id/{id}.html"),
        image.map(|url| format!("https:{url}")),
    )
}

// BOOTH serves each item as JSON next to its page (R-292).
pub fn booth(site: &mut Site) -> Found {
    let id = site.parts(r"(?i)^(?:/[a-z]{2}(?:-[a-z]{2})?)?/items/([0-9]{1,12})/?$")?.remove(1);
    let data = site.json(&format!("https://booth.pm/ja/items/{id}.json"))?;
    found(text(&data["id"]) == id)?;
    site.list("GROUP", &json!([data["shop"]["name"]]));
    site.text("DESCRIPTION", &data["description"]);
    site.list("GENRES", &json!([data["category"]["parent"]["name"], data["category"]["name"]]));
    site.list("TAGS", &each(&data["tags"], "name"));
    site.text("PRICE", &data["price"]);
    site.text("RELEASE_DATE", &start(&data["published_at"], 10));
    site.words("AGE_CATEGORY", data["is_adult"].as_bool().map_or("", |adult| if adult { "成人" } else { "全年齡" }));
    work(clean(&data["name"]), format!("https://booth.pm/ja/items/{id}"), address(&data["images"][0]["original"]))
}

// DMM's web service needs API ID and affiliate ID, and its terms ask to show a credit (the window does).
pub fn fanza(site: &mut Site) -> Found {
    let (path, query) = (site.input.path(), site.input.query().map_or(String::new(), |query| format!("?{query}")));
    let cid = pattern(r"(?i)(?:^|[/?&])cid=([a-z0-9_]{3,40})")
        .captures(&format!("{path}{query}"))
        .or_else(|| pattern(r"(?i)/detail/([a-z0-9_]{3,40})/?$").captures(path))
        .map(|found| found[1].to_ascii_lowercase())
        .ok_or("請輸入此來源的完整作品網址")?;
    let shop = if site.input.host_str().unwrap_or("").ends_with("dmm.com") { "DMM.com" } else { "FANZA" };
    let reply = site.json(&format!(
        "https://api.dmm.com/affiliate/v3/ItemList?output=json&hits=1&site={shop}&cid={}&api_id={}&affiliate_id={}",
        escape(&cid),
        escape(site.key("apiId")),
        escape(site.key("affiliateId")),
    ))?;
    let result = &reply["result"];
    if matches!(whole(&result["status"]), Some(400 | 401)) {
        return Err(source("restricted"));
    }
    let data = &result["items"][0];
    found(text(&data["content_id"]).to_lowercase() == cid)?;
    let info = &data["iteminfo"];
    let names = |keys: &[&str]| -> Value {
        keys.iter().flat_map(|key| list(&info[*key])).map(|item| item["name"].clone()).collect()
    };
    site.text("PRODUCT_ID", &data["content_id"]);
    site.text("RELEASE_DATE", &start(&data["date"], 10));
    site.list("GENRES", &names(&["genre"]));
    site.list("MAKER_NAME", &names(&["maker"]));
    site.list("AUTHORS", &names(&["author", "actress", "artist"]));
    site.list("SERIES", &names(&["series"]));
    site.words("SOURCE_CREDIT", "Powered by FANZA Webサービス"); // i18n-ignore: the credit DMM asks for
    let own = data["URL"].as_str().filter(|url| pattern(r"^https://[a-z0-9.-]+\.dmm\.(co\.jp|com)/").is_match(url));
    work(
        clean(&data["title"]),
        own.map_or_else(|| site.input.to_string(), str::to_string),
        address(&data["imageURL"]["large"]),
    )
}

// R-359: itch.io has no public API for other people's games, but every game page has a public data.json beside it and
// an information table. The table only adds to data.json. VNDB keeps itch.io links for visual novels, so the same game
// is looked up there and offered as a second source the user may choose; nothing is merged.
pub fn itch(site: &mut Site) -> Found {
    let author = |url: &Url| url.host_str().and_then(|host| host.strip_suffix(".itch.io")).map(str::to_string);
    let mut game = site.parts(r"(?i)^/([a-z0-9][a-z0-9_-]{0,99})/?$")?.remove(1).to_ascii_lowercase();
    let mut name = author(&site.input).ok_or("請輸入此來源的完整作品網址")?;
    // R-523: an author who renamed their account leaves the old address redirecting to the new host. itch.io itself
    // answers that redirect, so the game is read from where it went and the new address is the one kept.
    let (data, end) = site.json_moved(&format!("https://{name}.itch.io/{game}/data.json"))?;
    let moved = pattern(r"(?i)^/([a-z0-9][a-z0-9_-]{0,99})/data\.json$").captures(end.path());
    name = author(&end).ok_or(source("notFound"))?;
    game = moved.ok_or(source("notFound"))?[1].to_ascii_lowercase();
    let page = format!("https://{name}.itch.io/{game}");
    found(data["title"].is_string() && data["id"].is_number())?;
    site.text("ITCH_ID", &data["id"]);
    site.list("AUTHORS", &each(&data["authors"], "name"));
    site.list("TAGS", &data["tags"]);
    site.text("PRICE", &data["price"]);
    if let Ok(html) = site.page(&page) {
        itch_page(site, &html);
    }
    let release = site.post(
        "https://api.vndb.org/kana/release",
        json!({ "filters": ["extlink", "=", ["itch", format!("{name}/{game}")]], "fields": "vns{id,title}", "results": 1 }),
    );
    let release = release.unwrap_or_default();
    let vn = &release["results"][0]["vns"][0];
    let vn_id = vn["id"].as_str().filter(|id| pattern("^v[1-9][0-9]{0,11}$").is_match(id));
    let mut more = serde_json::Map::new();
    if let Some(id) = vn_id {
        let title = clean(&vn["title"]);
        let related = json!({ "provider": "vndb", "url": format!("https://vndb.org/{id}"), "title": cut(&title, 200) });
        more.insert("related".into(), related);
    }
    // The game's own link gives its exact address (slug spelling). It must stay on this author's host, so a page cannot
    // claim to be someone else's game.
    let own = data["links"]["self"].as_str().and_then(|url| Url::parse(url).ok()).filter(|url| {
        url.scheme() == "https"
            && author(url).as_ref() == Some(&name)
            && pattern(r"(?i)^/[a-z0-9][a-z0-9_-]{0,99}/?$").is_match(url.path())
    });
    let canonical = own.map_or(page, |url| {
        format!("{}{}", url.origin().ascii_serialization(), url.path().strip_suffix('/').unwrap_or(url.path()))
    });
    Ok(Work { title: clean(&data["title"]), canonical, image: address(&data["cover_image"]), album_image: None, more })
}

fn itch_page(site: &mut Site, html: &str) {
    let rows = itch_table(html);
    let row = |name: &str| rows.iter().rev().find(|row| row.label == name);
    let split = |name: &str| -> Value {
        let cell = row(name).map_or("", |row| &row.text);
        cell.split(',').map(|part| json!(trim(part))).collect()
    };
    site.list("GENRES", &split("Genre"));
    site.list("PLATFORMS", &split("Platforms"));
    site.words("RELEASE_STATUS", row("Status").map_or("", |row| &row.text));
    site.list("MADE_WITH", &split("Made with"));
    site.list("LANGUAGES", &split("Languages"));
    // Only the first release is a release date; "Updated" is the latest upload.
    let published = row("Published").and_then(|row| written_day(row.title.as_deref().unwrap_or(&row.text)));
    site.words("RELEASE_DATE", &published.unwrap_or_default());
    let about = itch_product(html);
    site.text("DESCRIPTION", &about["description"]);
    if let Some(rating) = number(&about["aggregateRating"]["ratingValue"]) {
        site.number("RATING", &numeric(rating));
    }
    site.number("RATING_COUNT", &about["aggregateRating"]["ratingCount"]);
}

struct Row {
    label: String,
    text: String,
    title: Option<String>,
}

// <tr><td>Label</td><td>value</td></tr>, with dates in an <abbr title="…">. Any itch.io user can write the page, so
// the work is bounded: at most 60 rows, each cell 4000 characters.
fn itch_table(html: &str) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::new();
    let mut rest = html;
    while rows.len() < 60 {
        let Some((_, row)) = rest.split_once("<tr><td>") else { break };
        let Some(label) = row.find("</td>") else { break };
        // The row may end right there, with no value.
        let Some(end) = row[label..].find("</td></tr>").map(|at| label + at) else { break };
        rest = &row[end + 10..];
        let (label, cell) = (&row[..label], row.get(label + 5..end).unwrap_or(""));
        if length(label) > 40 || label.contains('<') || length(cell) > 4000 {
            continue;
        }
        let value = pattern("^<td[^>]{0,200}>").replace(cell, "");
        rows.push(Row {
            label: trim(label).to_string(),
            text: one_line(&clean_text(&value)),
            title: pattern(r#"title="([^"]{1,100})""#).captures(&value).map(|found| found[1].to_string()),
        });
    }
    rows
}

// "11 November 2026 @ 17:48 UTC" → 2026-11-11.
fn written_day(value: &str) -> Option<String> {
    const MONTHS: [&str; 12] =
        ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let words: Vec<_> = value.split(|c: char| !c.is_ascii_alphanumeric()).filter(|word| !word.is_empty()).collect();
    let month_of = |word: &str| {
        let short = word.get(..3)?.to_ascii_lowercase();
        MONTHS.iter().position(|month| *month == short).map(|at| at + 1)
    };
    let [a, b, year, ..] = words.as_slice() else { return None };
    let (day, month) = month_of(b).map(|month| (*a, month)).or_else(|| Some((*b, month_of(a)?)))?;
    let day: u32 = day.parse().ok().filter(|day| (1..=31).contains(day))?;
    let year: u32 = year.parse().ok().filter(|year| (1000..=9999).contains(year))?;
    Some(format!("{year}-{month:02}-{day:02}"))
}

// The page's own description and rating (schema.org Product): at most five blocks of 20000 characters.
fn itch_product(html: &str) -> Value {
    let blocks = html.split(r#"<script type="application/ld+json">"#).skip(1).take(5);
    blocks
        .filter_map(|block| block.split_once("</script>"))
        .filter(|(inner, _)| inner.len() <= 60_000)
        .filter_map(|(inner, _)| parse(inner).ok())
        .find(|data| data["@type"] == "Product")
        .unwrap_or_default()
}

// --- Books ---

pub fn openlibrary(site: &mut Site) -> Found {
    let parts = site.parts(r"^/(works|books)/(OL[1-9][0-9]{0,12}[WM])(?:/[^/]*)?/?$")?;
    let key = format!("/{}/{}", parts[1], parts[2]);
    let data = site.json(&format!("https://openlibrary.org{key}.json"))?;
    found(data["key"] == key.as_str())?;
    let description = &data["description"];
    site.text("DESCRIPTION", if description.is_string() { description } else { &description["value"] });
    site.text("RELEASE_DATE", first(&[&data["publish_date"], &data["first_publish_date"]]));
    site.list("ISBN", given(&[&data["isbn_13"], &data["isbn_10"]]));
    site.list("TAGS", &data["subjects"]);
    site.list("PUBLISHERS", &data["publishers"]);
    let authors = list(&data["authors"]).iter().take(3).filter_map(|author| {
        let key = given(&[&author["author"]["key"], &author["key"]]).as_str()?;
        let known = pattern("^/authors/OL[1-9][0-9]{0,12}A$").is_match(key);
        known.then(|| site.json(&format!("https://openlibrary.org{key}.json")).ok())?.map(|author| author["name"].clone())
    });
    let authors = authors.collect();
    site.list("AUTHORS", &authors);
    let cover = whole(&data["covers"][0]).filter(|cover| *cover > 0);
    work(
        clean(&data["title"]),
        format!("https://openlibrary.org{key}"),
        cover.map(|cover| format!("https://covers.openlibrary.org/b/id/{cover}-M.jpg?default=false")),
    )
}

pub fn googlebooks(site: &mut Site) -> Found {
    let path = site.input.path();
    let asked = site.query("id").filter(|_| path.strip_suffix('/').unwrap_or(path) == "/books");
    let id = match asked.filter(|id| pattern("^[A-Za-z0-9_-]{6,20}$").is_match(id)) {
        Some(id) => id,
        None => site.parts(r"^/books/edition/[^/]*/([A-Za-z0-9_-]{6,20})/?$")?.remove(1),
    };
    // Without a key the anonymous quota is shared by everyone and often used up (429).
    let key = googlebooks_key(site, '?');
    let data = site.json(&format!("https://www.googleapis.com/books/v1/volumes/{id}{key}"))?;
    found(data["id"] == id.as_str())?;
    let v = &data["volumeInfo"];
    site.text("SUBTITLE", &v["subtitle"]);
    site.list("AUTHORS", &v["authors"]);
    site.list("PUBLISHERS", &json!([v["publisher"]]));
    site.text("RELEASE_DATE", &v["publishedDate"]);
    site.text("DESCRIPTION", &v["description"]);
    site.number("PAGE_COUNT", &v["pageCount"]);
    site.list("GENRES", &v["categories"]);
    site.text("LANGUAGE", &v["language"]);
    let numbers = list(&v["industryIdentifiers"]).iter().filter(|one| text(&one["type"]).contains("ISBN"));
    site.list("ISBN", &numbers.map(|one| one["identifier"].clone()).collect());
    let links = &v["imageLinks"];
    let cover = given(&[&links["thumbnail"], &links["smallThumbnail"]]).as_str().map(|url| {
        let secure = url.strip_prefix("http:").map_or(url.to_string(), |rest| format!("https:{rest}"));
        secure.replacen("&edge=curl", "", 1)
    });
    work(clean(&v["title"]), format!("https://books.google.com/books?id={id}"), cover)
}

// The official novel API by ncode, also of the R18 sister site (novel18).
pub fn narou(site: &mut Site) -> Found {
    let ncode = site.parts(r"(?i)^/(n[0-9]{4}[a-z]{1,3})/?(?:[0-9]+/?)?$")?.remove(1).to_ascii_lowercase();
    let adult = site.input.host_str() == Some("novel18.syosetu.com");
    let (api, home) = if adult { ("novel18api", "novel18") } else { ("novelapi", "ncode") };
    let reply = site.json(&format!(
        "https://api.syosetu.com/{api}/api/?out=json&lim=1&of=t-w-s-g-k-gf-ga-nu-l-e&ncode={ncode}"
    ))?;
    let data = &reply[1];
    found(data["title"].is_string())?;
    site.list("AUTHORS", &json!([data["writer"]]));
    site.text("DESCRIPTION", &data["story"]);
    let words = data["keyword"].as_str().unwrap_or("").split(super::values::space);
    site.list("TAGS", &words.map(|word| json!(word)).collect());
    site.text("RELEASE_DATE", &start(&data["general_firstup"], 10));
    site.number("CHAPTER_COUNT", &data["general_all_no"]);
    site.number("WORD_COUNT", &data["length"]);
    // i18n-ignore: the words the site itself uses
    site.words("STATUS", whole(&data["end"]).map_or("", |end| if end == 0 { "完結" } else if end == 1 { "連載中" } else { "" })); // i18n-ignore: the site's own words
    work(clean(&data["title"]), format!("https://{home}.syosetu.com/{ncode}/"), None)
}

// カクヨム embeds the work in its page's Next.js data (R-292), read as JSON.
pub fn kakuyomu(site: &mut Site) -> Found {
    let id = site.parts(r"^/works/([0-9]{10,22})/?$")?.remove(1);
    let page = Page::new(site.page(&format!("https://kakuyomu.jp/works/{id}"))?);
    let state = page
        .blocks("script", 8 * 1024 * 1024)
        .find(|block| attribute(block.tag, "id").as_deref() == Some("__NEXT_DATA__"))
        .ok_or(source("format"))
        .and_then(|block| parse(block.inner))?;
    let state = &state["props"]["pageProps"]["__APOLLO_STATE__"];
    let work_data = &state[format!("Work:{id}")];
    found(work_data["title"].is_string())?;
    let author = &state[work_data["author"]["__ref"].as_str().unwrap_or("")];
    site.list("AUTHORS", &json!([given(&[&work_data["alternateAuthorName"], &author["activityName"]])]));
    site.text("CATCHPHRASE", &work_data["catchphrase"]);
    site.text("DESCRIPTION", &work_data["introduction"]);
    site.text("GENRES", &work_data["genre"]);
    site.list("TAGS", &work_data["tagLabels"]);
    let status = match work_data["serialStatus"].as_str() {
        Some("COMPLETED") => "完結",  // i18n-ignore: the site's own word
        Some("RUNNING") => "連載中", // i18n-ignore: the site's own word
        _ => "",
    };
    site.words("STATUS", status);
    site.number("CHAPTER_COUNT", &work_data["publicEpisodeCount"]);
    site.number("WORD_COUNT", &work_data["totalCharacterCount"]);
    site.text("RELEASE_DATE", &start(&work_data["publishedAt"], 10));
    work(clean(&work_data["title"]), format!("https://kakuyomu.jp/works/{id}"), address(&work_data["ogImageUrl"]))
}

// --- Music ---

pub fn itunes(site: &mut Site) -> Found {
    let parts = site.parts(r"(?i)^/([a-z]{2})/album/(?:[^/]+/)?(?:id)?([0-9]{1,15})/?$")?;
    let (country, id) = (parts[1].to_ascii_lowercase(), &parts[2]);
    let lang = language::itunes(site.languages).map_or(String::new(), |lang| format!("&lang={lang}"));
    let reply = site.json(&format!(
        "https://itunes.apple.com/lookup?id={id}&entity=song&limit=200&country={country}{lang}"
    ))?;
    let results = list(&reply["results"]);
    let album = results.iter().find(|r| r["wrapperType"] == "collection" && text(&r["collectionId"]) == *id);
    let album = album.ok_or(source("notFound"))?;
    site.list("ARTISTS", &json!([album["artistName"]]));
    site.list("GENRES", &json!([album["primaryGenreName"]]));
    site.text("RELEASE_DATE", &start(&album["releaseDate"], 10));
    site.number("TRACK_COUNT", &album["trackCount"]);
    site.text("COPYRIGHT", &album["copyright"]);
    let tracks = results.iter().filter(|r| r["wrapperType"] == "track");
    site.list("TRACKS", &tracks.map(|r| r["trackName"].clone()).collect());
    let art = album["artworkUrl100"].as_str();
    work(
        clean(&album["collectionName"]),
        format!("https://music.apple.com/{country}/album/{id}"),
        art.map(|url| pattern(r"/[0-9]+x[0-9]+bb\.(jpg|png)$").replace(url, "/600x600bb.$1").into_owned()),
    )
}

pub fn deezer(site: &mut Site) -> Found {
    let id = site.parts(r"(?i)^/(?:[a-z]{2}/)?album/([0-9]{1,15})/?$")?.remove(1);
    let data = site.json(&format!("https://api.deezer.com/album/{id}"))?;
    found(data["error"].is_null())?;
    if text(&data["id"]) != id {
        return Err(source("format"));
    }
    let others = list(&data["contributors"]).iter().map(|one| one["name"].clone());
    site.list("ARTISTS", &std::iter::once(data["artist"]["name"].clone()).chain(others).collect());
    site.list("GENRES", &each(&data["genres"]["data"], "name"));
    site.text("RELEASE_DATE", &data["release_date"]);
    site.text("LABEL", &data["label"]);
    site.text("BARCODE", &data["upc"]);
    site.number("TRACK_COUNT", &data["nb_tracks"]);
    site.list("TRACKS", &each(&data["tracks"]["data"], "title"));
    work(
        clean(&data["title"]),
        format!("https://www.deezer.com/album/{id}"),
        address(given(&[&data["cover_xl"], &data["cover_big"]])),
    )
}

// --- With the user's own key (R-285) ---

const TMDB_SEASONS_MAX: usize = 30;
const TMDB_EPISODES_MAX: usize = 500;

fn tmdb_get(site: &Site, path: &str) -> Result<Value, Failure> {
    let url = format!("https://api.themoviedb.org/3/{path}?language={}", language::tmdb(site.languages));
    tmdb_json(site, &url)
}

pub fn tmdb(site: &mut Site) -> Found {
    let parts = site.parts(r"^/(movie|tv)/([0-9]{1,10})(?:-[^/]*)?/?$")?;
    let (kind, id) = (&parts[1], &parts[2]);
    let data = tmdb_get(site, &format!("{kind}/{id}"))?;
    found(text(&data["id"]) == *id)?;
    site.text("TITLE_ORIGINAL", given(&[&data["original_title"], &data["original_name"]]));
    site.text("DESCRIPTION", &data["overview"]);
    site.text("RELEASE_DATE", given(&[&data["release_date"], &data["first_air_date"]]));
    site.list("GENRES", &each(&data["genres"], "name"));
    site.list("PUBLISHERS", &each(&data["production_companies"], "name"));
    site.number("RUNTIME", &data["runtime"]);
    site.number("EPISODE_COUNT", &data["number_of_episodes"]);
    site.words("SOURCE_CREDIT", "TMDB");
    if kind == "tv" {
        seasons(site, id, &data);
    }
    let poster = data["poster_path"].as_str().filter(|path| pattern("^/[A-Za-z0-9_.-]+$").is_match(path));
    work(
        clean(given(&[&data["title"], &data["name"]])),
        format!("https://www.themoviedb.org/{kind}/{id}"),
        poster.map(|path| format!("https://image.tmdb.org/t/p/w500{path}")),
    )
}

// R-419: a series' episodes ("S01E02 Title"), one request per season, all at once. A season that fails is left out;
// specials (season 0) are not listed.
fn seasons(site: &mut Site, id: &str, data: &Value) {
    site.number("SEASON_COUNT", &data["number_of_seasons"]);
    let mut numbers: Vec<i64> =
        list(&data["seasons"]).iter().filter_map(|season| whole(&season["season_number"])).filter(|n| *n >= 1).collect();
    numbers.sort_unstable();
    numbers.truncate(TMDB_SEASONS_MAX);
    let asked: &Site = site;
    let replies: Vec<(i64, Value)> = std::thread::scope(|scope| {
        let ask = |n: i64| scope.spawn(move || tmdb_get(asked, &format!("tv/{id}/season/{n}")).unwrap_or_default());
        let running: Vec<_> = numbers.iter().map(|n| (*n, ask(*n))).collect();
        running.into_iter().map(|(n, reply)| (n, reply.join().unwrap_or_default())).collect()
    });
    let episodes = replies.iter().flat_map(|(season, reply)| {
        list(&reply["episodes"]).iter().filter_map(move |episode| {
            let n = whole(&episode["episode_number"]).filter(|n| *n >= 0)?;
            let name = filled(&episode["name"]).map_or(String::new(), |name| format!(" {}", clean_text(name)));
            Some(json!(format!("S{season:02}E{n:02}{name}")))
        })
    });
    let episodes = episodes.collect();
    site.list_of("EPISODES", &episodes, TMDB_EPISODES_MAX);
}

// Only the name and the first grid picture.
pub fn steamgriddb(site: &mut Site) -> Found {
    let id = site.parts(r"^/game/([0-9]{1,10})(?:/[^/]*)?/?$")?.remove(1);
    let key = steamgriddb_auth(site);
    let game = site.json_with(&format!("https://www.steamgriddb.com/api/v2/games/id/{id}"), &key)?;
    let data = &game["data"];
    found(text(&data["id"]) == id)?;
    let grids = format!("https://www.steamgriddb.com/api/v2/grids/game/{id}?dimensions=600x900");
    let grids = site.json_with(&grids, &key).unwrap_or_default();
    if let Some(released) = data["release_date"].as_f64().and_then(utc) {
        site.words("RELEASE_DATE", &released[..10]);
    }
    work(clean(&data["name"]), format!("https://www.steamgriddb.com/game/{id}"), address(&grids["data"][0]["url"]))
}

// --- Wikimedia ---

fn commons_query(site: &Site, which: (&str, &str), wanted: &str) -> Result<Value, Failure> {
    let query = Serializer::new(String::new())
        .extend_pairs([("action", "query"), ("format", "json"), ("formatversion", "2"), ("prop", "imageinfo"), which])
        .extend_pairs([("iiprop", wanted), ("iiurlwidth", "400")])
        .finish();
    let mut reply = site.json(&format!("https://commons.wikimedia.org/w/api.php?{query}"))?;
    Ok(reply.pointer_mut("/query/pages/0").map(Value::take).unwrap_or_default())
}

pub fn commons(site: &mut Site) -> Found {
    let page_id = site.query("curid").filter(|id| pattern("^[1-9][0-9]{0,11}$").is_match(id));
    let which = match page_id {
        Some(id) => ("pageids", id),
        None => {
            let file = site.parts("^/wiki/(File:.+)$")?.remove(1);
            ("titles", unescape(&file).ok_or("請輸入此來源的完整作品網址")?)
        }
    };
    if length(&which.1) > 1000 {
        return Err("來源檔名過長".into());
    }
    let data = commons_query(site, (which.0, &which.1), "url|extmetadata")?;
    let id = whole(&data["pageid"]).filter(|id| *id >= 1).ok_or(source("notFound"))?;
    let spaced = |title: &str| title.replace('_', " ");
    found(match which.0 {
        "pageids" => id.to_string() == which.1,
        _ => data["title"].as_str().is_some_and(|title| spaced(title) == spaced(&which.1)),
    })?;
    let info = &data["imageinfo"][0];
    let meta = &info["extmetadata"];
    site.text("AUTHORS", &meta["Artist"]["value"]);
    site.text("DESCRIPTION", &meta["ImageDescription"]["value"]);
    site.text("LICENSE", &meta["LicenseShortName"]["value"]);
    site.text("RELEASE_DATE", &meta["DateTimeOriginal"]["value"]);
    let categories = meta["Categories"]["value"].as_str().unwrap_or("");
    site.list("TAGS", &categories.split('|').map(|name| json!(name)).collect());
    work(
        clean(first(&[&meta["ObjectName"]["value"], &data["title"]])),
        format!("https://commons.wikimedia.org/?curid={id}"),
        address(&info["thumburl"]),
    )
}

// R-418: a Wikidata item gives its label and description in the preferred languages, its picture through Wikimedia
// Commons, and its IDs on other sites as plain text (nothing is requested from those). Every ID is checked against
// the shape its site uses.
pub fn wikidata(site: &mut Site) -> Found {
    const NUMBER: &str = "^[1-9][0-9]{0,11}$";
    const IDS: [(&str, &str, &str); 6] = [
        ("MUSICBRAINZ_ARTIST_ID", "P434", super::UUID_PATTERN),
        ("VNDB_ID", "P3180", "^v?[1-9][0-9]{0,11}$"),
        ("STEAM_APP_ID", "P1733", "^[1-9][0-9]{0,9}$"),
        ("ANILIST_ID", "P8729", NUMBER),
        ("MAL_ID", "P4086", NUMBER),
        ("MAL_MANGA_ID", "P4087", NUMBER),
    ];
    let id = site.parts(r"^/(?:wiki|entity)/(Q[1-9][0-9]{0,11})/?$")?.remove(1);
    let reply = site.json(&format!("https://www.wikidata.org/wiki/Special:EntityData/{id}.json"))?;
    let data = &reply["entities"][&id];
    found(data["id"] == id.as_str())?;
    let texts = |key: &str| -> Vec<(&str, &str)> {
        let all = data[key].as_object().into_iter().flatten();
        all.filter_map(|(code, item)| Some((code.as_str(), item["value"].as_str()?))).collect()
    };
    let english = |texts: &[(&str, &str)]| texts.iter().find(|(code, _)| *code == "en").map(|(_, text)| text.to_string());
    let claim = |property: &str| {
        list(&data["claims"][property])
            .iter()
            .map(|claim| &claim["mainsnak"]["datavalue"]["value"])
            .find(|value| !value.is_null())
            .and_then(Value::as_str)
    };
    let (labels, descriptions) = (texts("labels"), texts("descriptions"));
    let title = language::pick(&labels, site.languages)
        .map(str::to_string)
        .or_else(|| english(&labels))
        .or_else(|| labels.first().map(|(_, label)| label.to_string()));
    site.words("WIKIDATA_ID", &id);
    let description = language::pick(&descriptions, site.languages).map(str::to_string);
    site.words("DESCRIPTION", &description.or_else(|| english(&descriptions)).unwrap_or_default());
    for (key, property, shape) in IDS {
        if let Some(value) = claim(property).filter(|value| pattern(shape).is_match(value)) {
            site.words(key, value);
        }
    }
    if let Some(url) = claim("P856").and_then(web_address) {
        site.words("OFFICIAL_URL", &url);
    }
    // The Commons file named by P18; a failed lookup leaves the item without a picture.
    let file = claim("P18").filter(|file| !trim(file).is_empty() && length(file) <= 300);
    let picture = file
        .and_then(|file| commons_query(site, ("titles", &format!("File:{file}")), "url").ok())
        .and_then(|page| address(&page["imageinfo"][0]["thumburl"]));
    work(clean_text(&title.unwrap_or(id.clone())), format!("https://www.wikidata.org/wiki/{id}"), picture)
}

/// A link to another site, kept as text: HTTP(S), with no name or password.
pub fn web_address(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    let fine = matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none();
    fine.then(|| cut(url.as_str(), 500).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_release_of_an_itch_game_is_read_from_its_page() {
        assert_eq!(written_day("11 November 2026 @ 17:48 UTC").as_deref(), Some("2026-11-11"));
        assert_eq!(written_day("Nov 3, 2019").as_deref(), Some("2019-11-03"));
        assert_eq!((written_day("yesterday"), written_day("40 May 2020"), written_day("")), (None, None, None));
        let rows = itch_table(
            "<tr><td>Genre</td><td><a href=\"x\">Visual Novel</a>, <a>Puzzle</a></td></tr>\
             <tr><td>Published</td><td><abbr title=\"1 May 2020 @ 10:00\">2 years ago</abbr></td></tr><tr><td>half",
        );
        assert_eq!((rows.len(), rows[0].text.as_str()), (2, "Visual Novel, Puzzle"));
        assert_eq!(rows[1].title.as_deref(), Some("1 May 2020 @ 10:00"));
        let rows = itch_table("<tr><td>Tags</td></tr><tr><td>Genre</td><td>Puzzle</td></tr>");
        assert_eq!((rows.len(), rows[1].label.as_str(), rows[1].text.as_str()), (2, "Genre", "Puzzle"));
        // A page full of half-open rows.
        assert!(itch_table(&"<tr><td>".repeat(200_000)).is_empty());
    }
}
