// VNDB: works (/v…), releases (/r…, R-393), and the store pages of games (R-293). A store address (Getchu,
// ErogameScape, Melonbooks, Toranoana, DMM/FANZA) names the game by the link VNDB keeps for each release, so the work
// is found through VNDB's API instead of reading the store's own pages. The link is rebuilt from checked IDs only.
use serde_json::{json, Value};
use url::Url;

use super::site::{Site, Work};
use super::values::{clean, clean_text, each, filled, list, numeric, trim};
use super::works::{web_address, Found};
use super::{language, pattern, source};

const STORE_MISSING: &str = "VNDB 沒有這個商店網址的作品；可以改貼 VNDB 或 DLsite 的作品網址";
const FIRST_WORK: &str = "這個版本屬於多部作品；簡介、封面與開發商取自第一部作品";
const EXTRA_FIELDS: &str = "length_minutes,rating,votecount,tags{name,rating,spoiler,lie},extlinks{name,url},\
                            screenshots{url,sexual,violence}";
const TAGS_MAX: usize = 30;
const SCREENSHOTS_MAX: usize = 12;

fn is_work(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| pattern("^v[1-9][0-9]{0,11}$").is_match(id))
}

/// The kind of store and the product's ID there, as VNDB writes them.
fn store_link(url: &Url) -> Option<Value> {
    let query = |name: &str| url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
    let in_path = |expression: &str| pattern(expression).captures(url.path()).map(|found| found[1].to_string());
    let id = |kind: &str, text: Option<String>, digits: usize| {
        let text = text.filter(|text| !text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit()))?;
        let id: u64 = text.parse().ok().filter(|_| text.len() <= digits)?;
        Some(json!([kind, id]))
    };
    let host = url.host_str()?;
    match host {
        "www.getchu.com" | "getchu.com" => {
            id("getchu", query("id").filter(|_| url.path() == "/soft.phtml"), 10)
        }
        "dl.getchu.com" => id("getchudl", in_path("^/i/item([0-9]+)/?$"), 10),
        "erogamescape.dyndns.org" | "erogamescape.org" => {
            id("egs", query("game").filter(|_| url.path().ends_with("/toukei_kaiseki/game.php")), 10)
        }
        "www.melonbooks.co.jp" => {
            id("melonjp", query("product_id").filter(|_| url.path() == "/detail/detail.php"), 10)
        }
        "ec.toranoana.shop" | "ec.toranoana.jp" => {
            id("toranoana", in_path("^/(?:tora|joshi)/ec/item/0*([0-9]{1,12})/?$"), 12)
        }
        // VNDB keeps DMM links as host and path, with the slash at the end.
        _ if pattern(r"^(www|dlsoft|book)\.dmm\.(co\.jp|com)$").is_match(host)
            && pattern(r"^/[A-Za-z0-9_/=.%-]{1,300}$").is_match(url.path()) =>
        {
            let path = url.path().strip_suffix('/').unwrap_or(url.path());
            Some(json!(["dmm", format!("{host}{path}/")]))
        }
        _ => None,
    }
}

// Links are kept only as text for the preview, never requested.
fn links(site: &mut Site, all: &Value) {
    let pick = |name: &str, host: Option<&str>| {
        list(all).iter().filter(|link| link["name"] == name).find_map(|link| {
            let url = web_address(link["url"].as_str()?)?;
            let own = host.is_none() || Url::parse(&url).ok()?.host_str() == host;
            own.then_some(url)
        })
    };
    let found = [
        ("STEAM_URL", pick("steam", Some("store.steampowered.com"))),
        ("DLSITE_URL", pick("dlsite", Some("www.dlsite.com"))),
        ("OFFICIAL_URL", pick("website", None)),
    ];
    for (key, url) in found {
        site.words(key, url.as_deref().unwrap_or(""));
    }
}

// R-418: what VNDB knows beyond the description. Tags that spoil the story or are lies are left out.
fn extras(site: &mut Site, vn: &Value) {
    site.number("PLAY_MINUTES", &vn["length_minutes"]);
    // VNDB rates 10 to 100; shown on a 10-point scale with one decimal.
    if let Some(rating) = vn["rating"].as_f64() {
        site.number("RATING", &numeric((rating + 0.5).floor() / 10.0));
    }
    site.number("RATING_COUNT", &vn["votecount"]);
    let mut tags: Vec<&Value> = list(&vn["tags"])
        .iter()
        .filter(|tag| tag["name"].is_string() && tag["spoiler"].as_f64() == Some(0.0) && tag["lie"] != true)
        .collect();
    let rating = |tag: &Value| tag["rating"].as_f64().unwrap_or(0.0);
    tags.sort_by(|a, b| rating(b).total_cmp(&rating(a)));
    site.list("TAGS", &tags.iter().take(TAGS_MAX).map(|tag| tag["name"].clone()).collect());
    links(site, &vn["extlinks"]);
    // Only the unrated ones (no sexual or violence level), as addresses.
    let shots = list(&vn["screenshots"]).iter().filter(|shot| {
        let unrated = ["sexual", "violence"].iter().all(|key| shot[*key].as_f64() == Some(0.0));
        unrated && shot["url"].as_str().is_some_and(|url| url.starts_with("https://t.vndb.org/"))
    });
    site.list("SCREENSHOTS", &shots.take(SCREENSHOTS_MAX).map(|shot| shot["url"].clone()).collect());
}

// R-381: the title in the first preferred language that has one, else the title VNDB shows by default.
fn title_in(site: &Site, titles: &Value, default: &Value) -> String {
    let own: Vec<_> =
        list(titles).iter().filter_map(|title| Some((title["lang"].as_str()?, filled(&title["title"])?))).collect();
    language::pick(&own, site.languages).map_or_else(|| clean(default), clean_text)
}

// The release gives its own title, date, platforms and languages; the work it belongs to gives the description, cover
// and developers. A release of several works takes the first and says so.
fn release(site: &mut Site, id: &str) -> Found {
    let reply = site.post(
        "https://api.vndb.org/kana/release",
        json!({
            "filters": ["id", "=", id],
            "fields": "title,alttitle,released,platforms,engine,extlinks{name,url},\
                       languages{lang,title,latin,main},vns{id,title}",
            "results": 1,
        }),
    )?;
    let data = &reply["results"][0];
    if data["id"] != id {
        return Err(source("notFound"));
    }
    site.text("TITLE_ORIGINAL", &data["alttitle"]);
    site.text("RELEASE_DATE", &data["released"]);
    site.list("PLATFORMS", &data["platforms"]);
    site.text("ENGINE", &data["engine"]);
    links(site, &data["extlinks"]);
    site.list("LANGUAGES", &each(&data["languages"], "lang"));
    let works: Vec<_> = list(&data["vns"]).iter().filter(|vn| is_work(&vn["id"]).is_some()).collect();
    let mut image = None;
    if let Some(first) = works.first() {
        if works.len() > 1 {
            site.words("WORK_NOTE", FIRST_WORK);
            site.text("FIRST_WORK", &first["title"]);
        }
        let reply = site.post(
            "https://api.vndb.org/kana/vn",
            json!({
                "filters": ["id", "=", first["id"]],
                "fields": format!("description,image.url,developers.name,{EXTRA_FIELDS}"),
                "results": 1,
            }),
        );
        // The work only adds to the release; a failed lookup keeps the release's own data.
        let reply = reply.unwrap_or_default();
        let vn = &reply["results"][0];
        if vn["id"] == first["id"] {
            site.text("DESCRIPTION", &vn["description"]);
            site.list("DEVELOPERS", &each(&vn["developers"], "name"));
            image = vn["image"]["url"].as_str().map(str::to_string);
            extras(site, vn);
        }
    }
    let title = title_in(site, &data["languages"], &data["title"]);
    Ok(Work { title, canonical: format!("https://vndb.org/{id}"), image, ..Work::default() })
}

// The most used engine among the releases; of two used as often, the first.
fn engine(releases: &Value) -> Option<String> {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for name in list(releases).iter().filter_map(|release| filled(&release["engine"])).map(trim) {
        match counts.iter_mut().find(|(known, _)| *known == name) {
            Some((_, count)) => *count += 1,
            None => counts.push((name, 1)),
        }
    }
    let most = counts.iter().map(|(_, count)| *count).max()?;
    counts.iter().find(|(_, count)| *count == most).map(|(name, _)| name.to_string())
}

pub fn vndb(site: &mut Site) -> Found {
    // A store host only ever gives a store link; a "/v97" path there is not taken as a VNDB ID.
    let store = if site.input.host_str() == Some("vndb.org") {
        None
    } else {
        Some(store_link(&site.input).ok_or(STORE_MISSING)?)
    };
    let id = if store.is_some() {
        String::new()
    } else {
        site.parts("^/([vr][1-9][0-9]{0,11})/?$")?.remove(1)
    };
    if id.starts_with('r') {
        return release(site, &id);
    }
    let filters = match &store {
        Some(link) => json!(["release", "=", ["extlink", "=", link]]),
        None => json!(["id", "=", id]),
    };
    let fields = "title,alttitle,description,released,languages,platforms,developers.name,image.url,titles{lang,title}";
    let reply = site.post(
        "https://api.vndb.org/kana/vn",
        json!({ "filters": filters, "fields": format!("{fields},{EXTRA_FIELDS}"), "results": 1 }),
    )?;
    let data = &reply["results"][0];
    let Some(own) = is_work(&data["id"]).filter(|own| store.is_some() || *own == id) else {
        return Err(if store.is_some() { STORE_MISSING.into() } else { source("notFound") });
    };
    site.text("TITLE_ORIGINAL", &data["alttitle"]);
    site.text("DESCRIPTION", &data["description"]);
    site.text("RELEASE_DATE", &data["released"]);
    site.list("LANGUAGES", &data["languages"]);
    site.list("PLATFORMS", &data["platforms"]);
    site.list("DEVELOPERS", &each(&data["developers"], "name"));
    extras(site, data);
    // A failed lookup of the releases only leaves out the engine.
    let releases = site.post(
        "https://api.vndb.org/kana/release",
        json!({ "filters": ["vn", "=", ["id", "=", own]], "fields": "engine", "results": 100 }),
    );
    site.words("ENGINE", &engine(&releases.unwrap_or_default()["results"]).unwrap_or_default());
    Ok(Work {
        title: title_in(site, &data["titles"], &data["title"]),
        canonical: format!("https://vndb.org/{own}"),
        // The work's picture is taken whatever its rating (the rating is not asked for).
        image: data["image"]["url"].as_str().map(str::to_string),
        ..Work::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn store_addresses_become_the_release_links_vndb_keeps() {
        let link = |url: &str| store_link(&Url::parse(url).unwrap());
        for (url, kind, id) in [
            ("https://www.getchu.com/soft.phtml?id=36221", "getchu", json!(36221)),
            ("https://dl.getchu.com/i/item4012345", "getchudl", json!(4012345)),
            ("https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=3193", "egs", json!(3193)),
            ("https://www.melonbooks.co.jp/detail/detail.php?product_id=50460", "melonjp", json!(50460)),
            ("https://ec.toranoana.shop/tora/ec/item/040030123456/", "toranoana", json!(40030123456_u64)),
            ("https://dlsoft.dmm.co.jp/detail/sai_0071", "dmm", json!("dlsoft.dmm.co.jp/detail/sai_0071/")),
        ] {
            assert_eq!(link(url), Some(json!([kind, id])), "{url}");
        }
        // Pages that are not a work page, or IDs that are not numbers, give no link.
        for url in [
            "https://www.getchu.com/top.html",
            "https://www.getchu.com/soft.phtml?id=abc",
            "https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=0",
            "https://www.melonbooks.co.jp/detail/detail.php?product_id=1;drop",
            "https://www.getchu.com/v97",
        ] {
            assert_eq!(link(url), None, "{url}");
        }
    }

    #[test]
    fn the_engine_most_releases_use_is_taken() {
        assert_eq!(engine(&json!([{ "engine": "A" }, { "engine": " B " }, { "engine": "B" }, {}])).as_deref(), Some("B"));
        assert_eq!(engine(&json!([{ "engine": "A" }, { "engine": "B" }])).as_deref(), Some("A"));
        assert_eq!(engine(&Value::Null), None);
    }
}
