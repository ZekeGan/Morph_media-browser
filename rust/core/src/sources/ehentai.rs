// E-Hentai and ExHentai galleries, through E-Hentai's own API. Tags are "namespace:name"; besides the full list, each
// namespace becomes its own field, so that artist, parody, language… can be shown and filtered on their own.
use serde_json::{json, Value};

use super::site::{plain, Site, Work};
use super::values::{cut, entities, length, list, number, numeric, text, trim, utc};
use super::works::Found;
use super::{pattern, source};

const NAMESPACES: [&str; 11] = [
    "language", "parody", "character", "artist", "group", "cosplayer", "female", "male", "mixed", "other", "reclass",
];

/// The texts of a list that are of a fair length, as they are.
pub fn short(values: &Value) -> Vec<&str> {
    let all = list(values).iter().filter_map(Value::as_str);
    all.filter(|one| (1..=100).contains(&length(one))).take(200).collect()
}

pub fn ehentai(site: &mut Site) -> Found {
    let found = pattern(r"(?i)^/g/([0-9]{1,12})/([0-9a-f]{10})/?$").captures(site.input.path());
    let found = found
        .filter(|_| plain(&site.input))
        .ok_or("只接受 E-Hentai／ExHentai 的完整公開圖庫網址（/g/ID/token/）；其他頁面連結未支援")?;
    let (id, token) = (found[1].to_string(), found[2].to_string());
    let gid: u64 = id.parse().map_err(|_| source("notFound"))?;
    let reply = site.post(
        "https://api.e-hentai.org/api.php",
        json!({ "method": "gdata", "gidlist": [[gid, token]], "namespace": 1 }),
    )?;
    let data = &reply["gmetadata"][0];
    let error = text(&data["error"]);
    let same = number(&data["gid"]) == Some(gid as f64) && text(&data["token"]).eq_ignore_ascii_case(&token);
    if !error.is_empty() || !same {
        // "Key missing, or incorrect key provided" means a wrong gallery token; other errors are access limits.
        let wrong = error.is_empty() || pattern(r"(?i)\bkey\b").is_match(&error);
        return Err(source(if wrong { "notFound" } else { "restricted" }));
    }
    let decoded = |value: &Value, max| cut(&entities(&text(value), false), max).to_string();
    let title = decoded(&data["title"], 10_000);
    let page = format!("https://{}/g/{id}/{token}/", site.input.host_str().unwrap_or(""));
    site.push("TITLE", "string", json!(title));
    site.push("TITLE_ORIGINAL", "string", json!(decoded(&data["title_jpn"], 10_000)));
    site.push("TAGS", "tags", json!(short(&data["tags"])));
    for space in NAMESPACES {
        let mut names: Vec<&str> = Vec::new();
        let own = list(&data["tags"]).iter().filter_map(|tag| tag.as_str()?.split_once(':'));
        for name in own.filter(|(of, _)| *of == space).map(|(_, name)| trim(name)) {
            if (1..=100).contains(&length(name)) && names.len() < 200 && !names.contains(&name) {
                names.push(name);
            }
        }
        if !names.is_empty() {
            site.push(&space.to_ascii_uppercase(), "tags", json!(names));
        }
    }
    site.push("GALLERY_CATEGORY", "string", json!(decoded(&data["category"], 100)));
    site.push("UPLOADER", "string", json!(decoded(&data["uploader"], 100)));
    site.push("GALLERY_URL", "string", json!(page));
    if let Some(posted) = number(&data["posted"]).filter(|posted| *posted > 0.0).and_then(utc) {
        site.push("GALLERY_POSTED_UTC", "string", json!(posted));
    }
    if let Some(pages) = number(&data["filecount"]).filter(|pages| (0.0..1e9).contains(pages) && pages.fract() == 0.0) {
        site.push("PAGE_COUNT", "number", numeric(pages));
    }
    Ok(Work { title, canonical: page, image: data["thumb"].as_str().map(str::to_string), ..Work::default() })
}
