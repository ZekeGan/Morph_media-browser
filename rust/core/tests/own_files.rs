// What the app writes of its own, where a test needs more than the backend can ask for: the next version's upgrade and a
// rename that fails. Alone in this program, because a unit test of the library gives up the right to write files.
use std::cell::Cell;
use std::io::{Error, ErrorKind};
use std::path::PathBuf;

use morph_core::app_data;
use morph_core::format::Format;
use morph_core::settings::Settings;
use serde_json::{json, Value};

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("morph-core-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        // As Windows writes it: a short name in TEMP would count as a link.
        let real = path.canonicalize().unwrap().to_string_lossy().replace(r"\\?\", "");
        Folder(real.into())
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

static NEXT: Format = Format::new(
    "應用程式設定",
    &[|mut value: Value| {
        value["extra"] = json!(true);
        value
    }],
);

#[test]
fn settings_are_upgraded_once_after_the_old_file_is_kept() {
    let root = Folder::new("upgrade");
    let file = root.0.join("workspace-ui.json");
    Settings::open(&root.0, Some(&["ja"])).unwrap();
    let old = std::fs::read(&file).unwrap();

    let read = || serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap();
    for _ in 0..2 {
        Settings::open_as(&root.0, None, &NEXT).unwrap();
        assert_eq!(
            (&read()["schemaVersion"], &read()["extra"], &read()["locale"]),
            (&json!(2), &json!(true), &json!("ja"))
        );
        assert_eq!(read()["revision"], json!(2));
    }
    let kept: Vec<_> = std::fs::read_dir(root.0.join("workspace-backups")).unwrap().flatten().collect();
    assert_eq!(kept.len(), 1);
    assert!(kept[0].file_name().to_string_lossy().starts_with("before-upgrade-"));
    assert_eq!(std::fs::read(kept[0].path()).unwrap(), old);

    // The version before it only looks.
    let newer = std::fs::read(&file).unwrap();
    let mut settings = Settings::open(&root.0, None).unwrap();
    assert!(settings.state()["error"].as_str().unwrap().contains("來自較新版本的 M:orph"));
    assert!(settings.update(&json!({ "action": "createGroup", "name": "G" }), &[]).is_err());
    assert_eq!(std::fs::read(&file).unwrap(), newer);
}

#[test]
fn the_old_data_folder_is_used_when_it_cannot_be_renamed() {
    let root = Folder::new("app-data");
    let (old, new) = (root.0.join("media-viewer"), root.0.join("morph"));
    std::fs::create_dir(&old).unwrap();
    let busy = |_: &std::path::Path, _: &std::path::Path| Err(Error::new(ErrorKind::ResourceBusy, "busy"));
    let found = app_data::find_with(&root.0, busy);
    assert_eq!(found, json!({ "dir": old, "migrated": false, "fallbackReason": "busy" }));

    // Another copy of the program finished the rename first.
    let found = app_data::find_with(&root.0, |from, to| {
        std::fs::rename(from, to)?;
        Err(Error::from_raw_os_error(2))
    });
    assert_eq!(found, json!({ "dir": new, "migrated": false }));

    // Something came into the new folder meanwhile: both stay.
    std::fs::create_dir(&old).unwrap();
    let asked = Cell::new(false);
    let found = app_data::find_with(&root.0, |_, to| {
        asked.set(true);
        std::fs::create_dir(to)?;
        Err(Error::from_raw_os_error(5))
    });
    assert!(asked.get());
    assert_eq!(found, json!({ "dir": new, "migrated": false, "conflict": true }));
}
