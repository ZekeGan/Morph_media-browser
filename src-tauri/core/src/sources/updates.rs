// R-696: is there a newer version? Asked only when the person presses the button: one GET without a key to the list of
// releases on GitHub. Nothing is downloaded or installed, and of the answer only a well-formed version number is used.
use serde_json::{json, Value};
use url::Url;

use super::net::{self, Request};
use super::{pattern, source, Failure};

pub const RELEASES_PAGE: &str = "https://github.com/ZekeGan/Morph_media-browser/releases";
const RELEASES: &str = "https://api.github.com/repos/ZekeGan/Morph_media-browser/releases?per_page=30";
const LIMIT: usize = 2 * 1024 * 1024;

// 1.2.3 or 1.2.3-beta.4; a finished version comes after its betas.
fn order(version: &str) -> Option<(u32, u32, u32, u32)> {
    let parts = pattern(r"^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-beta\.(\d{1,5}))?$").captures(version)?;
    let number = |at: usize| parts.get(at).and_then(|part| part.as_str().parse().ok());
    Some((number(1)?, number(2)?, number(3)?, number(4).unwrap_or(u32::MAX)))
}

fn newest(releases: &Value) -> Option<&str> {
    releases
        .as_array()?
        .iter()
        .filter(|release| release["draft"] != true)
        .filter_map(|release| release["tag_name"].as_str()?.strip_prefix('v'))
        .filter(|version| order(version).is_some())
        .max_by_key(|version| order(version))
}

/// `{ latest, newer }`: the newest published version, and whether it is newer than `version`.
pub fn check(version: &str) -> Result<Value, Failure> {
    let url = Url::parse(RELEASES).map_err(|_| source("format"))?;
    let headers = vec![
        ("accept", "application/vnd.github+json".to_string()),
        ("user-agent", format!("Morph/{version} ({RELEASES_PAGE})")),
    ];
    let response = net::ask(&Request::new(url, headers))?;
    if !response.ok() {
        return Err(source(net::kind_of(response.status)));
    }
    let releases: Value = serde_json::from_slice(&response.bytes(LIMIT)?).map_err(|_| source("format"))?;
    let latest = newest(&releases).ok_or_else(|| source("format"))?;
    Ok(json!({ "latest": latest, "newer": order(latest) > order(version) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_compared_by_number_and_a_beta_comes_before_its_version() {
        assert!(order("0.46.0-beta.1") > order("0.45.9"));
        assert!(order("0.45.0-beta.10") > order("0.45.0-beta.9"));
        assert!(order("0.45.0") > order("0.45.0-beta.10"));
        for odd in ["", "1.2", "1.2.3-rc.1", "1.2.3/../x", "v1.2.3", "999999.0.0", "1.2.3 "] {
            assert_eq!(order(odd), None, "{odd}");
        }
    }

    #[test]
    fn drafts_and_odd_names_are_never_offered() {
        let releases = json!([
            { "tag_name": "v9.0.0", "draft": true },
            { "tag_name": "nightly" },
            { "tag_name": "v8.0.0<script>" },
            { "tag_name": 5 },
            { "tag_name": "v0.44.0-beta.1", "draft": false },
            { "tag_name": "v0.45.0-beta.2", "draft": false }
        ]);
        assert_eq!(newest(&releases), Some("0.45.0-beta.2"));
        assert_eq!(newest(&json!([])), None);
        assert_eq!(newest(&json!({ "message": "rate limit" })), None);
    }
}
