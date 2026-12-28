// Game launch/actions, external players, file open/reveal/probe, and program pickers (R-661 / R-667).
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use crate::host::Failure;
use crate::library::{self, Library};
use crate::probe;
use crate::requests::{Int, Ref};
use crate::settings;
use crate::thumb_cache;

use super::{ExplorerDispatcher, ExplorerHost};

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
        vec![format!("--start={}", thumb_cache::js_number(rounded)), file.to_string()]
    }
}

impl ExplorerDispatcher {
    pub(super) fn carry_out(&self, plan: &Value, host: &dyn ExplorerHost) -> Result<(), Failure> {
        if let Some(url) = plan["external"].as_str() {
            host.open_external(url)?;
        } else if let Some(file) = plan["open"].as_str() {
            let err = host.open_path(file)?;
            if !err.is_empty() {
                return Err(err.into());
            }
        } else if let Some(file) = plan["launch"].as_str() {
            let args: Vec<String> =
                plan["args"].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
            let played = plan["played"].as_str().map(String::from);
            host.launch(file, &args, played, self.settings_store.clone())?;
        }
        Ok(())
    }

    pub(super) fn choose_program(
        &self,
        kind: &str,
        clear: Option<bool>,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        if clear == Some(true) {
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

    // Only films and sound are handed to other programs, never something that could run.
    fn served_media(&self, row_id: &Ref, file_id: &Ref, refusal: &'static str) -> Result<String, Failure> {
        let served = self.served_file(row_id, file_id)?;
        let mime = served["mime"].as_str().unwrap_or("");
        if !(mime.starts_with("video/") || mime.starts_with("audio/")) {
            return Err(refusal.into());
        }
        Ok(served["file"].as_str().unwrap_or("").to_string())
    }

    fn open_by_default(file: &str, host: &dyn ExplorerHost) -> Result<Value, Failure> {
        let error = host.open_path(file)?;
        if !error.is_empty() {
            return Err(error.into());
        }
        Ok(json!({}))
    }

    pub(super) fn open_file(&self, row_id: &Ref, file_id: &Ref, host: &dyn ExplorerHost) -> Result<Value, Failure> {
        let file = self.served_media(row_id, file_id, "只能用系統預設程式開啟影音檔案")?;
        Self::open_by_default(&file, host)
    }

    pub(super) fn open_in_player(
        &self,
        row_id: &Ref,
        file_id: &Ref,
        time: Option<f64>,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let file = self.served_media(row_id, file_id, "只能用外部播放器開啟影音檔案")?;
        let Some(player) = settings::get_program(&self.settings_store, "videoPlayer") else {
            return Self::open_by_default(&file, host);
        };
        if !probe::is_file(Path::new(&player)) {
            return Err("找不到外部播放器；請到應用程式設定重新指定".into());
        }
        let args = external_player_args(&player, &file, time);
        host.launch(&player, &args, None, self.settings_store.clone())?;
        Ok(json!({}))
    }

    // Asks for one file or folder after another until the library has all that the change needs.
    pub(super) fn pick_for_game(
        self: &Arc<Self>,
        lib: &Arc<Library>,
        row_id: &Ref,
        revision: Int,
        request: &Value,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let mut chosen: Vec<String> = Vec::new();
        loop {
            let args = json!({
                "rowId": row_id,
                "revision": revision,
                "request": request.to_string(),
                "chosen": json!(chosen).to_string(),
            });
            let next = lib.run_op("pick", &args, &|_| {})?;
            if next.is_null() {
                return Ok(json!({ "snapshot": library::SNAPSHOT }));
            }
            let kind = next["choose"].as_str().unwrap_or("file");
            let at = next["at"].as_str().filter(|s| !s.is_empty());
            let Some(picked) = host.choose(kind, at)? else {
                return Ok(json!({ "cancelled": true }));
            };
            chosen.push(picked);
        }
    }

    pub(super) fn run_target(
        &self,
        lib: &Arc<Library>,
        row_id: &Ref,
        template_id: &Ref,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let mut args = json!({ "rowId": row_id, "templateId": template_id });
        for program in ["flashPlayer", "localeEmulator"] {
            if let Some(path) = settings::get_program(&self.settings_store, program) {
                args[program] = json!(path);
            }
        }
        let plan = lib.run_op("launch", &args, &|_| {})?;
        self.carry_out(&plan, host)?;
        Ok(json!({ "notice": { "level": "success", "message": "已開啟指定目標" } }))
    }

    pub(super) fn game_extras(
        &self,
        lib: &Arc<Library>,
        row_id: &Ref,
        host: &dyn ExplorerHost,
    ) -> Result<Value, Failure> {
        let mut args = json!({
            "rowId": row_id,
            "steamReady": host.protocol_ready("steam"),
            "flashPlayer": settings::get_program(&self.settings_store, "flashPlayer").is_some(),
            "home": host.home_dir(),
        });
        if let Some(path) = settings::get_program(&self.settings_store, "localeEmulator") {
            args["localeEmulator"] = json!(path);
        }
        Ok(json!({ "extras": lib.run_op("extras", &args, &|_| {})? }))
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
        assert_eq!(external_player_args(r"C:\p\PotPlayerMini.exe", file, Some(65.0)), vec![file, "/seek=00:01:05"]);
        assert_eq!(external_player_args(r"C:\p\potplayer.exe", file, Some(5.0)), vec![file, "/seek=00:00:05"]);
        assert_eq!(external_player_args(r"C:\tools\mpv\mpv.exe", file, Some(90.5)), vec!["--start=90.5", file]);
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
