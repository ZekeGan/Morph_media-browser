// The versions of the stored formats. An older file is brought up to date when it is read; one of a newer app is never
// changed. The steps of the collection's records are in records/upgrade.rs. Rules:
// docs/architecture/DATA_FORMAT.md#格式升級與相容規則.
use serde_json::{json, Value};

use crate::host::{words, Failure};
use crate::records::upgrade as steps;

pub type Step = fn(Value) -> Value;

pub struct Format {
    name: &'static str,
    pub version: f64,
    // The step at n makes version n + 1 of version n, counted from 1.
    steps: &'static [Step],
}

impl Format {
    /// Every version from 1 on needs its step, so the number of steps gives the version.
    pub const fn new(name: &'static str, steps: &'static [Step]) -> Self {
        Format { name, version: 1.0 + steps.len() as f64, steps }
    }
}

pub static WORKSPACE: Format = Format::new("應用程式設定", &[]);
pub static PACKAGE: Format = Format::new("設定包", &[]);
pub static FOLDER: Format = Format::new("資料夾資訊", &[steps::folder_1]);
pub static DETAILS: Format = Format::new("資料夾內容設定", &[]);
pub static PROJECT: Format = Format::new("專案設定", &[steps::project_1, steps::project_2, steps::project_3]);

pub fn not_newer(format: &Format, value: &Value) -> Result<(), Failure> {
    let version = value["schemaVersion"].as_f64().unwrap_or(0.0);
    if version.fract() != 0.0 || version <= format.version {
        return Ok(());
    }
    Err(words(
        "這份{0}來自較新版本的 M:orph（格式 v{1}，這個版本只認得到 v{2}）；請更新程式，在那之前只能查看，不會寫入或覆蓋。",
        &[format.name, &version.to_string(), &format.version.to_string()],
    ))
}

pub fn is_newer(failure: &Failure) -> bool {
    failure.message.contains("來自較新版本的 M:orph") // i18n-ignore: part of the sentence above
}

/// The value in the present version, and whether it was an older one.
pub fn upgrade(format: &Format, mut value: Value) -> Result<(Value, bool), Failure> {
    not_newer(format, &value)?;
    let from = value["schemaVersion"].as_f64().filter(|version| version.fract() == 0.0 && *version >= 1.0);
    let Some(from) = from else { return Ok((value, false)) };
    let missing = &format.steps[from as usize - 1..];
    for (done, step) in missing.iter().enumerate() {
        value = step(value);
        value["schemaVersion"] = json!(from as usize + done + 1);
    }
    Ok((value, !missing.is_empty()))
}
