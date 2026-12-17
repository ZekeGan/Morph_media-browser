// Steam store pages. The store text follows the first preferred language (R-418); pictures come only from Steam's
// picture hosts and only from the folder of the same app.
use serde_json::{json, Value};
use url::Url;

use super::ehentai::short;
use super::site::{plain, Site, Work};
use super::values::{clean, cut, each, filled, list, text, trim};
use super::works::Found;
use super::{language, pattern};

pub const PICTURE_HOSTS: &[&str] = &[
    "shared.fastly.steamstatic.com",
    "shared.akamai.steamstatic.com",
    "cdn.akamai.steamstatic.com",
    "cdn.cloudflare.steamstatic.com",
    "cdn.fastly.steamstatic.com",
];

/// The store page of a bare App ID.
pub fn address(id: &str) -> Result<Url, url::ParseError> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(url::ParseError::RelativeUrlWithoutBase);
    }
    Url::parse(&format!("https://store.steampowered.com/app/{id}/"))
}

pub fn steam(site: &mut Site) -> Found {
    let found = pattern("^/app/([1-9][0-9]{0,9})(?:/[^/]*)?/?$").captures(site.input.path());
    let id = found.filter(|_| plain(&site.input)).ok_or("只接受 Steam 官方 /app/ 商店網址或 App ID")?[1].to_string();
    let number: u32 = id.parse().map_err(|_| "Steam App ID 超出範圍")?;
    let reply = site.json(&format!(
        "https://store.steampowered.com/api/appdetails?appids={id}&l={}",
        language::steam(site.languages)
    ))?;
    let item = &reply[&id];
    let data = &item["data"];
    if item["success"] != true || text(&data["steam_appid"]) != id || filled(&data["name"]).is_none() {
        return Err("無法取得 Steam 商店資料：遊戲可能尚未公開、已下架或此地區無法查看".into());
    }
    let own_picture = |address: &Value| {
        let url = Url::parse(address.as_str()?).ok()?;
        let folders = [format!("/store_item_assets/steam/apps/{id}/"), format!("/steam/apps/{id}/")];
        let own = plain(&url)
            && PICTURE_HOSTS.contains(&url.host_str().unwrap_or(""))
            && folders.iter().any(|folder| url.path().starts_with(folder));
        own.then(|| cut(url.as_str(), 500).to_string())
    };
    let title = clean(&data["name"]);
    let page = format!("https://store.steampowered.com/app/{id}/");
    let genres = each(&data["genres"], "description");
    for (key, kind, value) in [
        ("TITLE", "string", json!(title)),
        ("APP_ID", "number", json!(number)),
        ("STORE_URL", "string", json!(page)),
        ("PRODUCT_TYPE", "string", json!(clean(&data["type"]))),
        ("DESCRIPTION", "string", json!(clean(&data["short_description"]))),
        ("DEVELOPERS", "tags", json!(short(&data["developers"]))),
        ("PUBLISHERS", "tags", json!(short(&data["publishers"]))),
        ("GENRES", "tags", json!(short(&genres))),
    ] {
        site.push(key, kind, value);
    }
    let release = &data["release_date"];
    if release["date"].as_str().is_some_and(|date| !trim(date).is_empty()) {
        site.text("STORE_RELEASE_DATE", &release["date"]);
    }
    let shots = list(&data["screenshots"]).iter().filter_map(|shot| own_picture(&shot["path_full"]));
    let shots: Vec<_> = shots.take(super::SCREENSHOTS_MAX).collect();
    if !shots.is_empty() {
        site.push("SCREENSHOTS", "tags", json!(shots));
    }
    if release["coming_soon"] == true {
        site.push("RELEASE_STATUS", "string", json!("尚未發售"));
    }
    // A picture elsewhere counts as one that cannot be had; it is not asked for.
    let image = data["header_image"].as_str().map(|_| own_picture(&data["header_image"]).unwrap_or_default());
    Ok(Work { title, canonical: page, image, ..Work::default() })
}
