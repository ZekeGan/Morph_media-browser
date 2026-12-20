// Game launch/actions, external players, file open/reveal/probe, and program pickers (R-661 / R-667).
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use crate::host::Failure;
use crate::library::{self, Library};
use crate::probe;
use crate::settings;

use super::{js_number, parse_http_url, str_arg, ExplorerDispatcher, ExplorerHost};

pub(super) fn external_player_args(program: &str, file: &str, time: Option<f64>) -> Vec<String> {
    let name = program.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase();
    let kind = if name.starts_with("potplayer") && name.ends_with(".exe") {
        "potplayer"
    } else if name == "mpv.exe" {
        "mpv"
    } else {
        "other"
    };
    let valid_time = time.filter(|t| t.is_finite() && *t > 0.0 && *t < 1e9);
    let (Some(seconds), true) = (valid_time, kind != "other") else {
        return vec![file.to_string()];
    };
    if kind == "potplayer" {
        let whole = seconds.floor() as u64;
        let h = whole / 3600;
        let m = (whole / 60) % 60;
        let s = whole % 60;
        vec![file.to_string(), format!("/seek={h:02}:{m:02}:{s:02}")]
    } else {
        let rounded = (seconds * 1000.0).round() / 1000.0;
        vec![format!("--start={}", js_number(rounded)), file.to_string()]
    }
}

impl ExplorerDispatcher {
    fn carry_out(&self, plan: &Value, host: &dyn ExplorerHost) -> Result<(), Failure> {
        if let Some(url) = plan["external"].as_str() {
            host.open_external(url)?;
        } else if let Some(file) = plan["open"].as_str() {
            let err = host.open_path(file)?;
            if !err.is_empty() {
                return Err(err.into());
            }
        } else if let Some(file) = plan["launch"].as_str() {
            let args: Vec<String> = plan["args"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(String::from))
                .collect();
            let played = plan["played"].as_str().map(String::from);
            host.launch(file, &args, played, self.settings_store.clone())?;
        }
        Ok(())
    }

    fn choose_program(
        &self,
        kind: &str,
        clear: bool,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        if clear {
            settings::set_program(&self.settings_store, kind, None)?;
            return Ok(json!({}));
        }
        let Some(chosen) = host.choose("exe", None)? else {
            return Ok(json!({ "cancelled": true }));
        };
        let checked = library::program(&PathBuf::from(chosen), kind)?;
        let checked_str = checked.as_str().unwrap_or("");
        settings::set_program(&self.settings_store, kind, Some(checked_str))?;
        Ok(json!({ kind: checked }))
    }

    pub(super) fn dispatch_file_open(
        &self,
        action: &str,
        req: &Value,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        if action == "openExternal" {
            let Some(normalized) = parse_http_url(str_arg(req, "url")) else {
                return Err("網址無法開啟".into());
            };
            host.open_external(&normalized)?;
            return Ok(json!({}));
        }
        let served = self.served_file(str_arg(req, "rowId"), str_arg(req, "fileId"))?;
        let file_str = served["file"].as_str().unwrap_or("");
        let mime = served["mime"].as_str().unwrap_or("");
        match action {
            "openFile" => {
                if !(mime.starts_with("video/") || mime.starts_with("audio/")) {
                    return Err("只能用系統預設程式開啟影音檔案".into());
                }
                let err = host.open_path(file_str)?;
                if !err.is_empty() {
                    return Err(err.into());
                }
                Ok(json!({}))
            }
            "revealFile" => {
                host.reveal(file_str)?;
                Ok(json!({}))
            }
            "fileProbe" => {
                let kind = probe::probe(Path::new(file_str))?;
                Ok(json!({ "probe": { "kind": kind } }))
            }
            "openExternalPlayer" => {
                if !(mime.starts_with("video/") || mime.starts_with("audio/")) {
                    return Err("只能用外部播放器開啟影音檔案".into());
                }
                let Some(player) = settings::get_program(&self.settings_store, "videoPlayer") else {
                    let err = host.open_path(file_str)?;
                    if !err.is_empty() {
                        return Err(err.into());
                    }
                    return Ok(json!({}));
                };
                if !probe::is_file(Path::new(&player)) {
                    return Err("找不到外部播放器；請到應用程式設定重新指定".into());
                }
                let args = external_player_args(&player, file_str, req.get("time").and_then(Value::as_f64));
                host.launch(&player, &args, None, self.settings_store.clone())?;
                Ok(json!({}))
            }
            _ => Err("不支援的操作".into()),
        }
    }

    pub(super) fn dispatch_game(
        self: &Arc<Self>,
        action: &str,
        req: &Value,
        lib: &Arc<Library>,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let noop = |_: Value| {};
        match action {
            "bindTarget" | "chooseSaveFolder" => {
                if action == "chooseSaveFolder" && req["clear"] == true {
                    lib.run_op(
                        "edit",
                        &json!({
                            "rowId": str_arg(req, "rowId"),
                            "revision": req["revision"],
                            "request": req.to_string(),
                            "file": "",
                        }),
                        &noop,
                    )?;
                    return Ok(self.after(lib.snapshot()));
                }
                let mut chosen: Vec<String> = Vec::new();
                loop {
                    let next = lib.run_op(
                        "pick",
                        &json!({
                            "rowId": str_arg(req, "rowId"),
                            "revision": req["revision"],
                            "request": req.to_string(),
                            "chosen": serde_json::to_string(&chosen).unwrap_or_else(|_| "[]".into()),
                        }),
                        &noop,
                    )?;
                    if next.is_null() {
                        break;
                    }
                    let kind = next["choose"].as_str().unwrap_or("file");
                    let at = next["at"].as_str().filter(|s| !s.is_empty());
                    let Some(picked) = host.choose(kind, at)? else {
                        return Ok(json!({ "cancelled": true }));
                    };
                    chosen.push(picked);
                }
                Ok(self.after(lib.snapshot()))
            }
            "runTarget" => {
                let mut args = json!({
                    "rowId": str_arg(req, "rowId"),
                    "templateId": str_arg(req, "templateId"),
                });
                if let Some(p) = settings::get_program(&self.settings_store, "flashPlayer") {
                    args["flashPlayer"] = json!(p);
                }
                if let Some(p) = settings::get_program(&self.settings_store, "localeEmulator") {
                    args["localeEmulator"] = json!(p);
                }
                let plan = lib.run_op("launch", &args, &noop)?;
                self.carry_out(&plan, host)?;
                Ok(json!({ "notice": { "level": "success", "message": "已開啟指定目標" } }))
            }
            "gameExtras" => {
                let mut args = json!({
                    "rowId": str_arg(req, "rowId"),
                    "steamReady": host.protocol_ready("steam"),
                    "flashPlayer": settings::get_program(&self.settings_store, "flashPlayer").is_some(),
                    "home": host.home_dir(),
                });
                if let Some(p) = settings::get_program(&self.settings_store, "localeEmulator") {
                    args["localeEmulator"] = json!(p);
                }
                let extras = lib.run_op("extras", &args, &noop)?;
                Ok(json!({ "extras": extras }))
            }
            "gameAvailability" => {
                let ids = serde_json::to_string(&req["rowIds"]).unwrap_or_else(|_| "[]".into());
                let availability = lib.run_op(
                    "availability",
                    &json!({
                        "rowIds": ids,
                        "steamReady": host.protocol_ready("steam"),
                        "home": host.home_dir(),
                    }),
                    &noop,
                )?;
                Ok(json!({ "availability": availability }))
            }
            "runExtra" => {
                let plan = lib.run_op(
                    "extra",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "extra": str_arg(req, "extra"),
                        "steamReady": host.protocol_ready("steam"),
                        "home": host.home_dir(),
                    }),
                    &noop,
                )?;
                self.carry_out(&plan, host)?;
                Ok(json!({}))
            }
            "addSuggestion" => {
                lib.run_op(
                    "addSuggestion",
                    &json!({
                        "rowId": str_arg(req, "rowId"),
                        "revision": req["revision"],
                        "name": req["name"].to_string(),
                    }),
                    &noop,
                )?;
                Ok(self.after(lib.snapshot()))
            }
            "listShortcuts" => {
                let shortcuts = lib.run_op("shortcuts", &json!({ "rowId": str_arg(req, "rowId") }), &noop)?;
                Ok(json!({ "shortcuts": shortcuts }))
            }
            "chooseLocaleEmulator" => self.choose_program("localeEmulator", req["clear"] == true, host),
            "chooseFlashPlayer" => self.choose_program("flashPlayer", req["clear"] == true, host),
            "chooseVideoPlayer" => self.choose_program("videoPlayer", req["clear"] == true, host),
            _ => Err("不支援的操作".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_player_args_for_potplayer_mpv_and_others() {
        let file = r"D:\Videos\Show 01.mkv";
        assert_eq!(
            external_player_args(r"C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe", file, Some(3725.9)),
            vec![file, "/seek=01:02:05"]
        );
        assert_eq!(
            external_player_args(r"C:\p\PotPlayerMini.exe", file, Some(65.0)),
            vec![file, "/seek=00:01:05"]
        );
        assert_eq!(
            external_player_args(r"C:\p\potplayer.exe", file, Some(5.0)),
            vec![file, "/seek=00:00:05"]
        );
        assert_eq!(
            external_player_args(r"C:\tools\mpv\mpv.exe", file, Some(90.5)),
            vec!["--start=90.5", file]
        );
        assert_eq!(external_player_args(r"C:\Program Files\VLC\vlc.exe", file, Some(90.0)), vec![file]);
        assert_eq!(external_player_args(r"C:\tools\mpv\mpvnet.exe", file, Some(90.0)), vec![file]);
        assert_eq!(external_player_args(r"D:\x\mpv.exe.bat", file, Some(90.0)), vec![file]);
    }

    #[test]
    fn external_player_args_rejects_bad_positions_and_preserves_special_filenames() {
        let file = r#"D:\Videos\a & b "c".mkv"#;
        for bad in [None, Some(0.0), Some(-1.0), Some(f64::NAN), Some(f64::INFINITY), Some(1e9)] {
            for prog in [r"C:\p\PotPlayerMini64.exe", r"C:\p\mpv.exe"] {
                assert_eq!(external_player_args(prog, file, bad), vec![file]);
            }
        }
        assert_eq!(external_player_args(r"C:\p\mpv.exe", file, Some(10.0))[1], file);
    }
}
