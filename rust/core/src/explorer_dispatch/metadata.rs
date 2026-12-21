// Website metadata search, preview, image-URL preview, and website API keys (R-661 / R-667).
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Map, Value};

use crate::host::{sentence, Failure, Reply};
use crate::keys;
use crate::library;
use crate::settings;
use crate::sources::{self, address};

use super::{as_int_u64, opt_str, str_arg, ExplorerDispatcher, ExplorerHost};

const KEY_MISSING: &str = "這個網站需要你自己的金鑰；請到「應用程式設定 → 網站金鑰」填入";
const KEY_MAYBE_NSFW: &str = "找不到作品，或是需要權杖的成人作品；可到「應用程式設定 → 網站金鑰」填入權杖";
const KEY_REJECTED: &str = "網站拒絕了你的金鑰；請到「應用程式設定 → 網站金鑰」確認";

fn user_agent(version: &str) -> String {
    format!("Morph/{version} (https://github.com/ZekeGan/Morph_media-browser)")
}

fn map_source_error(err: Failure) -> (Option<&'static str>, Failure) {
    let Some(kind) = err.message.strip_prefix("source:") else {
        return (None, err);
    };
    match kind {
        "offline" => (Some("offline"), "無法連線到來源網站；網站可能暫時無法使用或已更換網址".into()),
        "busy" => (Some("busy"), "來源網站暫時拒絕過多的請求；請稍等一下再試".into()),
        other if other.starts_with("busy:") => {
            if let Some(secs) = other
                .strip_prefix("busy:")
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|n| (1..=60).contains(n))
            {
                (Some("busy"), sentence("來源網站暫時拒絕過多的請求；請等約 {0} 秒後再試", &secs.to_string()))
            } else {
                (Some("busy"), "來源網站暫時拒絕過多的請求；請稍等一下再試".into())
            }
        }
        "slow" => (Some("slow"), "來源網站回應太慢，已逾時；請稍後再試".into()),
        "notFound" => (Some("notFound"), "來源找不到這個作品；請確認網址或 ID 是否正確".into()),
        "restricted" => (Some("restricted"), "來源需要金鑰、登入或成人內容權限才能取得這個作品".into()),
        "format" => (Some("format"), "來源資料格式已變更，無法解析；未執行遠端程式".into()),
        "keyMissing" => (Some("keyMissing"), KEY_MISSING.into()),
        "keyRejected" => (Some("keyRejected"), KEY_REJECTED.into()),
        "keyMaybeNsfw" => (Some("keyMaybeNsfw"), KEY_MAYBE_NSFW.into()),
        _ => (None, err),
    }
}

fn key_site_sample(site: &str) -> Option<&'static str> {
    match site {
        "tmdb" => Some("https://www.themoviedb.org/movie/603"),
        "steamgriddb" => Some("https://www.steamgriddb.com/game/1254"),
        "bangumi" => Some("https://bgm.tv/subject/253"),
        "danbooru" => Some("https://danbooru.donmai.us/posts/1"),
        "googlebooks" => Some("https://books.google.com/books?id=zyTCAlFPjgYC"),
        _ => None,
    }
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", B64.encode(bytes))
}

impl ExplorerDispatcher {
    fn key_for(&self, site: &str) -> Value {
        keys::request(&self.user_data, &json!({ "do": "get", "site": site }))
            .ok()
            .filter(|v| v.is_object())
            .unwrap_or_else(|| json!({}))
    }

    fn fetch_metadata_preview(
        &self,
        source_url: &str,
        expected: Option<&str>,
        release: Option<&Value>,
        track_count: Option<u64>,
        hold: bool,
        bypass_cache: bool,
        host: &dyn ExplorerHost,
    ) -> Result<Value, (Option<&'static str>, Failure)> {
        if source_url.len() > 2048 {
            return Err((None, "來源網址不合法".into()));
        }
        let trimmed = source_url.trim();
        let Some(provider) = address::provider_of(trimmed) else {
            return Err((None, "來源網址與選定來源不符或未支援".into()));
        };
        if let Some(exp) = expected {
            if exp != provider {
                return Err((None, "來源網址與選定來源不符或未支援".into()));
            }
        }
        let site_keys = if key_site_sample(provider).is_some() {
            self.key_for(provider)
        } else {
            json!({})
        };
        let mut args = json!({
            "source": trimmed,
            "provider": provider,
            "keys": site_keys,
            "languages": settings::source_languages(&self.settings_store),
            "agent": user_agent(&host.version()),
        });
        if let Some(rel) = release {
            args["release"] = rel.clone();
        }
        if let Some(tc) = track_count {
            args["trackCount"] = json!(tc);
        }
        if bypass_cache {
            args["bypassCache"] = json!(true);
        }
        let reply = if hold {
            library::hold_preview(&args)
        } else {
            sources::preview(&args)
        }
        .map_err(map_source_error)?;

        let (value, bytes) = match reply {
            Reply::Both(v, b) => (v, b),
            Reply::Json(v) => (v, Vec::new()),
            Reply::Bytes(_) => return Err((None, "來源資料格式已變更，無法解析；未執行遠端程式".into())),
        };
        let mut at = 0usize;
        let mut take_pic = |named: &Value| -> Option<(String, Value)> {
            let size = named["size"].as_u64()? as usize;
            if at + size > bytes.len() {
                return None;
            }
            let slice = &bytes[at..at + size];
            at += size;
            let mime = named["mime"].as_str().unwrap_or("image/jpeg");
            Some((data_url(mime, slice), named.clone()))
        };

        let mut preview = value["preview"].clone();
        if let Some(token) = value["token"].as_str() {
            preview["token"] = json!(token);
        }
        if !value["cover"].is_null() {
            if let Some((url, _)) = take_pic(&value["cover"]) {
                preview["image"] = json!(url);
            }
        }
        if !value["albumCover"].is_null() {
            if let Some((url, _)) = take_pic(&value["albumCover"]) {
                preview["albumImage"] = json!(url);
            }
        }
        if let Some(imgs) = value["images"].as_array() {
            let mut out_imgs = Vec::new();
            for item in imgs {
                if let Some((url, named)) = take_pic(item) {
                    let mut entry = json!({ "role": named["role"], "image": url });
                    if let Some(n) = named.get("n").filter(|n| !n.is_null() && n.as_u64() != Some(0)) {
                        entry["n"] = n.clone();
                    }
                    out_imgs.push(entry);
                }
            }
            if !out_imgs.is_empty() {
                preview["images"] = json!(out_imgs);
            }
        }
        Ok(preview)
    }

    pub(super) fn dispatch_metadata_search(
        &self,
        req: &Value,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let mut keys_map = Map::new();
        for site in ["tmdb", "bangumi", "steamgriddb", "googlebooks"] {
            keys_map.insert(site.into(), self.key_for(site));
        }
        let mut args = json!({
            "query": req["query"],
            "languages": settings::source_languages(&self.settings_store),
            "keys": Value::Object(keys_map),
            "agent": user_agent(&host.version()),
        });
        if let Some(src) = req.get("sources") {
            args["sources"] = src.clone();
        }
        let reply = sources::search(&args).map_err(|e| map_source_error(e).1)?;
        match reply {
            Reply::Json(val) => Ok(val),
            _ => Err("來源資料格式已變更，無法解析；未執行遠端程式".into()),
        }
    }

    pub(super) fn dispatch_keys(
        &self,
        action: &str,
        req: &Value,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        match action {
            "keyStatus" => {
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            "setKey" => {
                keys::request(
                    &self.user_data,
                    &json!({ "do": "set", "site": str_arg(req, "site"), "values": req["values"] }),
                )?;
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            "clearKey" => {
                keys::request(&self.user_data, &json!({ "do": "clear", "site": str_arg(req, "site") }))?;
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            "testKey" => {
                let site = str_arg(req, "site");
                let Some(sample) = key_site_sample(site) else {
                    return Err("沒有這個網站".into());
                };
                let mut result = "ok";
                if let Err((kind, err)) =
                    self.fetch_metadata_preview(sample, None, None, None, false, true, host)
                {
                    if matches!(kind, Some("restricted") | Some("keyRejected")) || err.message == KEY_REJECTED {
                        result = "failed";
                    } else if matches!(kind, Some("offline") | Some("busy") | Some("slow")) {
                        return Err(err);
                    }
                }
                keys::request(&self.user_data, &json!({ "do": "mark", "site": site, "test": result }))?;
                let status = keys::request(&self.user_data, &json!({ "do": "status" }))?;
                Ok(json!({ "keys": status }))
            }
            _ => Err("不支援的操作".into()),
        }
    }

    pub(super) fn dispatch_image_url_preview(
        &self,
        req: &Value,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let args = json!({
            "url": str_arg(req, "url"),
            "agent": user_agent(&host.version()),
        });
        let reply = library::hold_picture(&args).map_err(|e| map_source_error(e).1)?;
        let (value, bytes) = match reply {
            Reply::Both(v, b) => (v, b),
            _ => return Err("圖片格式未支援".into()),
        };
        let mime = value["mime"].as_str().unwrap_or("image/jpeg");
        Ok(json!({
            "imagePreview": {
                "token": value["token"],
                "image": data_url(mime, &bytes),
                "name": value["name"],
                "size": bytes.len(),
            }
        }))
    }

    pub(super) fn dispatch_metadata_preview(
        &self,
        req: &Value,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let preview = self
            .fetch_metadata_preview(
                str_arg(req, "source"),
                opt_str(req, "provider"),
                req.get("release"),
                req.get("trackCount").and_then(as_int_u64),
                true,
                false,
                host,
            )
            .map_err(|(_, e)| e)?;
        Ok(json!({ "preview": preview }))
    }
}
