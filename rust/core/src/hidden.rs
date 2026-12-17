// The hidden attribute, which Node cannot read or set (R-632).
use std::os::windows::fs::MetadataExt;
use std::path::Path;

use serde_json::{json, Value};
use windows::core::HSTRING;
use windows::Win32::Storage::FileSystem::{
    SetFileAttributesW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_FLAGS_AND_ATTRIBUTES,
};

use crate::folder;
use crate::host::Failure;

/// The names directly in a folder that are hidden or system files.
pub fn names(path: &Path) -> Result<Value, Failure> {
    let mut names = Vec::new();
    for entry in folder::list(path)? {
        let entry = entry?;
        if entry.hidden {
            names.push(entry.name);
        }
    }
    Ok(json!(names))
}

/// Hides record folders; answers with those that could not be hidden. The backend has checked that they are inside a
/// linked project.
pub fn hide(args: &Value) -> Value {
    let mut failures = Vec::new();
    for path in args["paths"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Err(failure) = hide_one(Path::new(path)) {
            failures.push(json!({ "path": path, "error": failure.message }));
        }
    }
    json!(failures)
}

// Only .morph, or .media-viewer from older versions; never a link, never anything else.
fn hide_one(path: &Path) -> Result<(), Failure> {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if !path.is_absolute() || ![".morph", ".media-viewer"].contains(&name.as_str()) {
        return Err("invalid path".into());
    }
    let path = folder::exact(path);
    let attributes = std::fs::symlink_metadata(&path)?.file_attributes();
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || attributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0 {
        return Err("Metadata path is not a regular directory".into());
    }
    if attributes & FILE_ATTRIBUTE_HIDDEN.0 != 0 {
        return Ok(());
    }
    let hidden = FILE_FLAGS_AND_ATTRIBUTES(attributes) | FILE_ATTRIBUTE_HIDDEN;
    unsafe { SetFileAttributesW(&HSTRING::from(path.as_os_str()), hidden) }.map_err(|error| error.to_string().into())
}
