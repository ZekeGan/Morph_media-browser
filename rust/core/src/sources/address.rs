// Which website an address belongs to (src/shared/sources.ts sourceForUrl), for what a record says a value came from
// (R-646). The window keeps its own copy to name the source before it asks.
use url::Url;

const HOSTS: [(&str, &str); 49] = [
    ("e-hentai.org", "eh"),
    ("exhentai.org", "exh"),
    ("hitomi.la", "hitomi"),
    ("bgm.tv", "bangumi"),
    ("bangumi.tv", "bangumi"),
    ("chii.in", "bangumi"),
    ("anilist.co", "anilist"),
    ("store.steampowered.com", "steam"),
    ("vndb.org", "vndb"),
    // R-293, R-672: store pages of games (including DMM/FANZA) are looked up through the links VNDB keeps for each release.
    ("www.getchu.com", "vndb"),
    ("getchu.com", "vndb"),
    ("dl.getchu.com", "vndb"),
    ("erogamescape.dyndns.org", "vndb"),
    ("erogamescape.org", "vndb"),
    ("www.melonbooks.co.jp", "vndb"),
    ("ec.toranoana.shop", "vndb"),
    ("ec.toranoana.jp", "vndb"),
    ("www.dmm.co.jp", "vndb"),
    ("dlsoft.dmm.co.jp", "vndb"),
    ("book.dmm.co.jp", "vndb"),
    ("www.dmm.com", "vndb"),
    ("dlsoft.dmm.com", "vndb"),
    ("book.dmm.com", "vndb"),
    ("musicbrainz.org", "musicbrainz"),
    ("openlibrary.org", "openlibrary"),
    ("www.pixiv.net", "pixiv"),
    ("pixiv.net", "pixiv"),
    ("commons.wikimedia.org", "commons"),
    ("www.wikidata.org", "wikidata"),
    ("wikidata.org", "wikidata"),
    ("www.dlsite.com", "dlsite"),
    ("mangadex.org", "mangadex"),
    ("kitsu.app", "kitsu"),
    ("kitsu.io", "kitsu"),
    ("www.mangaupdates.com", "mangaupdates"),
    ("mangaupdates.com", "mangaupdates"),
    ("ncode.syosetu.com", "narou"),
    ("novel18.syosetu.com", "narou"),
    ("music.apple.com", "itunes"),
    ("www.deezer.com", "deezer"),
    ("deezer.com", "deezer"),
    ("danbooru.donmai.us", "danbooru"),
    ("books.google.com", "googlebooks"),
    ("booth.pm", "booth"),
    ("nhentai.net", "nhentai"),
    ("kakuyomu.jp", "kakuyomu"),
    ("www.themoviedb.org", "tmdb"),
    ("themoviedb.org", "tmdb"),
    ("www.steamgriddb.com", "steamgriddb"),
];

/// A name of a subdomain: letters, digits and -.
fn label(text: &str) -> bool {
    (1..=63).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The website of an address; "web" for any other HTTPS page.
pub fn provider_of(source: &str) -> Option<&'static str> {
    let trimmed = crate::sources::values::trim(source);
    if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Some("steam");
    }
    let url = Url::parse(source).ok()?;
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str().unwrap_or("");
    if host == "www.google.com" && url.path().starts_with("/books/") {
        return Some("googlebooks");
    }
    if host.strip_suffix(".booth.pm").is_some_and(label) {
        return Some("booth");
    }
    if host.strip_suffix(".itch.io").is_some_and(label) {
        return Some("itch");
    }
    Some(HOSTS.iter().find(|(known, _)| *known == host).map_or("web", |(_, id)| id))
}

/// E-Hentai and ExHentai are one site with the same galleries: they share stored field ids (eh-…).
pub fn family(id: Option<&str>) -> Option<&str> {
    id.map(|id| if id == "exh" { "eh" } else { id })
}
