// What the code of one website gets: the pasted address, requests to that site's fixed hosts, and helpers that collect
// the values of the preview. The requested addresses are built from checked IDs, never from links in a reply.
use serde_json::{json, Map, Value};
use url::Url;

use super::net::{self, Request};
use super::values::{clean, clean_text, numeric, parse, tags};
use super::{pattern, source, Failure};

const REPLY_LIMIT: usize = 2 * 1024 * 1024;

/// The network rules of a website. A request or cover outside these hosts is refused before anything is fetched.
#[derive(Default)]
pub struct Rules {
    pub hosts: &'static [&'static str],
    /// A site that gives every account its own host: what comes before this ending is one name.
    pub host_ending: Option<&'static str>,
    pub covers: &'static [&'static str],
    /// Covers may be redirected, at most three times, to archive.org and its hosts (the Cover Art Archive does).
    pub covers_from_archive: bool,
    /// The work page goes along as Referer: the pasted address with requests, the work's own with the cover.
    pub referer: bool,
    pub accept: Option<&'static str>,
    pub needs_key: bool,
}

impl Rules {
    fn allow(&self, url: &Url) -> bool {
        let host = url.host_str().unwrap_or("");
        let own = self.host_ending.and_then(|ending| host.strip_suffix(ending)).is_some_and(|name| {
            (1..=63).contains(&name.len())
                && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        });
        plain(url) && (own || self.hosts.contains(&host))
    }
}

/// HTTPS, with no port, name or password in the address.
pub fn plain(url: &Url) -> bool {
    url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && url.password().is_none()
}

pub struct Site<'a> {
    pub rules: &'a Rules,
    pub input: Url,
    pub agent: &'a str,
    /// The user's key values for this site.
    pub keys: &'a Map<String, Value>,
    /// The preferred languages, the first choice first; none: the site's own default.
    pub languages: &'a [String],
    /// MusicBrainz albums (R-449): the version asked for (null: the album alone; none: pick one), and how many music
    /// files the folder has.
    pub release: Option<&'a Value>,
    pub track_count: Option<i64>,
    pub values: Vec<Value>,
}

/// What a website answers besides the values.
#[derive(Default)]
pub struct Work {
    pub title: String,
    pub canonical: String,
    pub image: Option<String>,
    /// The album's own cover, offered beside the version's.
    pub album_image: Option<String>,
    /// More members of the preview: `related`, or `versions`, `version` and `versionPick`.
    pub more: Map<String, Value>,
}

impl Site<'_> {
    /// The parts of a work page's address; the user is asked for a whole one when it is none.
    pub fn parts(&self, expression: &str) -> Result<Vec<String>, Failure> {
        let found = pattern(expression).captures(self.input.path()).ok_or("請輸入此來源的完整作品網址")?;
        Ok((0..found.len()).map(|n| found.get(n).map_or(String::new(), |part| part.as_str().to_string())).collect())
    }

    pub fn query(&self, name: &str) -> Option<String> {
        self.input.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
    }

    pub fn key(&self, name: &str) -> &str {
        self.keys.get(name).and_then(Value::as_str).unwrap_or("")
    }

    fn send(
        &self,
        url: Url,
        body: Option<&Value>,
        extra: &[(&'static str, String)],
        redirects: bool,
    ) -> Result<net::Response, Failure> {
        if !self.rules.allow(&url) {
            return Err(format!("Request host not allowed for this source: {}", url.host_str().unwrap_or("")).into());
        }
        let mut headers = vec![
            ("accept", self.rules.accept.unwrap_or("application/json").to_string()),
            ("user-agent", self.agent.to_string()),
        ];
        if body.is_some() {
            headers.push(("content-type", "application/json".into()));
        }
        if self.rules.referer {
            headers.push(("referer", self.input.to_string()));
        }
        headers.extend_from_slice(extra);
        let mut request = Request::new(url, headers);
        request.body = body.map(Value::to_string);
        request.redirects = redirects;
        net::ask(&request).map_err(|failure| {
            // A refused key says so, instead of the general "needs access".
            let refused = !self.keys.is_empty() && failure.message == source("restricted").message;
            if refused {
                source("keyRejected")
            } else {
                failure
            }
        })
    }

    fn ask(&self, url: &str, body: Option<&Value>, extra: &[(&'static str, String)]) -> Result<String, Failure> {
        let url = Url::parse(url).map_err(|_| source("format"))?;
        let bytes = self.send(url, body, extra, false)?.bytes(REPLY_LIMIT)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub fn page(&self, url: &str) -> Result<String, Failure> {
        self.ask(url, None, &[])
    }

    pub fn json(&self, url: &str) -> Result<Value, Failure> {
        parse(&self.ask(url, None, &[])?)
    }

    pub fn json_with(&self, url: &str, extra: &[(&'static str, String)]) -> Result<Value, Failure> {
        parse(&self.ask(url, None, extra)?)
    }

    pub fn post(&self, url: &str, body: Value) -> Result<Value, Failure> {
        parse(&self.ask(url, Some(&body), &[])?)
    }

    pub fn post_with(&self, url: &str, body: Value, extra: &[(&'static str, String)]) -> Result<Value, Failure> {
        parse(&self.ask(url, Some(&body), extra)?)
    }

    /// Follows at most two redirects that stay on this site's hosts (R-523); answers where it ended, too.
    pub fn json_moved(&self, url: &str) -> Result<(Value, Url), Failure> {
        let mut url = Url::parse(url).map_err(|_| source("format"))?;
        for hop in 0.. {
            let response = self.send(url.clone(), None, &[], true)?;
            if !response.redirects() {
                let bytes = response.bytes(REPLY_LIMIT)?;
                return Ok((parse(&String::from_utf8_lossy(&bytes))?, url));
            }
            let next = response.header("location").and_then(|to| url.join(to).ok());
            url = next.filter(|_| hop < 2).ok_or(source("offline"))?;
        }
        unreachable!()
    }

    pub fn push(&mut self, key: &str, kind: &str, value: Value) {
        self.values.push(json!({ "key": key, "type": kind, "value": value }));
    }

    pub fn text(&mut self, key: &str, value: &Value) {
        let value = clean(value);
        if !value.is_empty() {
            self.push(key, "string", json!(value));
        }
    }

    pub fn words(&mut self, key: &str, value: &str) {
        let value = clean_text(value);
        if !value.is_empty() {
            self.push(key, "string", json!(value));
        }
    }

    pub fn list(&mut self, key: &str, value: &Value) {
        self.list_of(key, value, 200);
    }

    pub fn list_of(&mut self, key: &str, value: &Value, max: usize) {
        let value = tags(value, max);
        if !value.is_empty() {
            self.push(key, "tags", json!(value));
        }
    }

    pub fn number(&mut self, key: &str, value: &Value) {
        if let Some(value) = value.as_f64().filter(|value| *value >= 0.0) {
            self.push(key, "number", numeric(value));
        }
    }
}
