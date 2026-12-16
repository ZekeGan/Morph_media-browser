// R-628: what only the window host can do, asked for by the Node sidecar. The sidecar writes one line
// `MORPH_HOST {"id","op","args"}` to its stdout; the answer goes back as one JSON line on its stdin. The page
// never reaches these operations: dialogs, the shell, the clipboard and encryption stay out of its permissions.
use std::io::Write;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::process::ChildStdin;
use std::sync::{Arc, Mutex};

use base64::Engine;
use morph_core::thumbnail;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

pub type Replies = Arc<Mutex<Option<ChildStdin>>>;

/// One JSON message to the sidecar's stdin.
pub fn send(replies: &Replies, message: &Value) {
    if let Some(stdin) = replies.lock().unwrap().as_mut() {
        let _ = writeln!(stdin, "{message}");
        let _ = stdin.flush();
    }
}

pub fn handle_line(app: &AppHandle, replies: &Replies, line: &str) {
    let Some(body) = line.strip_prefix("MORPH_HOST ") else { return };
    let Ok(request) = serde_json::from_str::<Value>(body) else { return };
    let app = app.clone();
    let replies = replies.clone();
    let (id, unanswered) = (request["id"].clone(), replies.clone());
    // Dialogs block until answered; every operation gets its own thread so the others keep going.
    let started = std::thread::Builder::new().spawn(move || {
        let id = request["id"].clone();
        let op = request["op"].as_str().unwrap_or("");
        // A panic (a decoder's bug on a strange file) is an error for the sidecar too, or it would wait for ever.
        let result = catch_unwind(AssertUnwindSafe(|| run(&app, op, &request["args"])))
            .unwrap_or_else(|_| Err(format!("{op} failed")));
        let reply = match result {
            Ok(value) => json!({ "id": id, "ok": true, "value": value }),
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        };
        send(&replies, &reply);
    });
    if let Err(error) = started {
        send(&unanswered, &json!({ "id": id, "ok": false, "error": error.to_string() }));
    }
}

fn text(args: &Value, key: &str) -> String {
    args[key].as_str().unwrap_or("").to_string()
}

fn path_arg(args: &Value, key: &str) -> Result<PathBuf, String> {
    let value = text(args, key);
    let path = PathBuf::from(&value);
    if value.is_empty() || !path.is_absolute() {
        return Err("無效的路徑".into());
    }
    Ok(path)
}

fn file_dialog(app: &AppHandle, args: &Value) -> FileDialogBuilder<tauri::Wry> {
    let mut dialog = app.dialog().file();
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let title = text(args, "title");
    if !title.is_empty() {
        dialog = dialog.set_title(title);
    }
    let start = text(args, "defaultPath");
    if !start.is_empty() {
        let start = Path::new(&start);
        if start.is_dir() {
            dialog = dialog.set_directory(start);
        } else if let Some(parent) = start.parent().filter(|parent| parent.is_dir()) {
            dialog = dialog.set_directory(parent);
        }
    }
    if let Some(filters) = args["filters"].as_array() {
        for filter in filters {
            let extensions: Vec<&str> = filter["extensions"]
                .as_array()
                .map(|list| list.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            dialog = dialog.add_filter(filter["name"].as_str().unwrap_or(""), &extensions);
        }
    }
    dialog
}

fn chosen(path: Option<tauri_plugin_dialog::FilePath>) -> Value {
    path.and_then(|path| path.into_path().ok())
        .map(|path| json!(path.to_string_lossy()))
        .unwrap_or(Value::Null)
}

fn message(app: &AppHandle, args: &Value, buttons: MessageDialogButtons) -> bool {
    let body = [text(args, "message"), text(args, "detail")]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut dialog = app.dialog().message(body).title("M:orph").buttons(buttons);
    dialog = dialog.kind(if args["question"].as_bool() == Some(true) {
        MessageDialogKind::Warning
    } else {
        MessageDialogKind::Info
    });
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog.blocking_show()
}

fn run(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    let b64 = base64::engine::general_purpose::STANDARD;
    if crate::quiet_test() {
        // Nobody can answer a dialog in a UI test: choosing is cancelled, "discard changes?" is accepted.
        match op {
            "chooseFolder" | "chooseFile" | "notice" | "reveal" | "openUrl" | "clipboard" => return Ok(Value::Null),
            "openPath" => return Ok(json!("")),
            "confirm" => return Ok(json!(true)),
            _ => {}
        }
    }
    match op {
        "chooseFolder" => Ok(chosen(file_dialog(app, args).blocking_pick_folder())),
        "chooseFile" => Ok(chosen(file_dialog(app, args).blocking_pick_file())),
        "clipboard" => app.clipboard().write_text(text(args, "text")).map(|_| Value::Null).map_err(|e| e.to_string()),
        // Electron's shell.openPath answers with an error message instead of failing.
        "openPath" => Ok(json!(match app.opener().open_path(path_arg(args, "path")?.to_string_lossy(), None::<&str>) {
            Ok(()) => String::new(),
            Err(error) => error.to_string(),
        })),
        "reveal" => app.opener().reveal_item_in_dir(path_arg(args, "path")?).map(|_| Value::Null).map_err(|e| e.to_string()),
        "openUrl" => {
            let url = text(args, "url");
            let scheme = url.split(':').next().unwrap_or("").to_ascii_lowercase();
            // The sidecar only opens web pages and Steam (R-307); nothing else reaches the shell from here.
            if !["http", "https", "steam"].contains(&scheme.as_str()) {
                return Err("網址無法開啟".into());
            }
            app.opener().open_url(url, None::<&str>).map(|_| Value::Null).map_err(|e| e.to_string())
        }
        "protect" | "unprotect" => {
            let data = b64.decode(text(args, "data")).map_err(|e| e.to_string())?;
            Ok(json!(b64.encode(windows_native::dpapi(&data, op == "protect")?)))
        }
        "videoThumbnail" => {
            let (width, height, bgra) = windows_native::shell_thumbnail(&path_arg(args, "path")?, 480)?;
            Ok(json!(b64.encode(thumbnail::jpeg_from_bgra(&bgra, width as u32, height as u32)?)))
        }
        // R-639: the sidecar has checked the file and keeps the result.
        "pictureThumbnail" => {
            let edge = args["edge"].as_u64().filter(|edge| (16..=4096).contains(edge)).ok_or("無效的尺寸")?;
            Ok(json!(b64.encode(thumbnail::thumbnail(&path_arg(args, "path")?, edge as u32)?)))
        }
        "hiddenNames" => Ok(json!(windows_native::hidden_names(&path_arg(args, "path")?)?)),
        // Only the app's own record folders; the sidecar has checked that they are inside a linked project.
        "hideFolders" => {
            let mut failures = Vec::new();
            for path in args["paths"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                if let Err(error) = windows_native::hide_folder(Path::new(path)) {
                    failures.push(json!({ "path": path, "error": error }));
                }
            }
            Ok(json!(failures))
        }
        // The page has to act, though its window may be minimized and asleep.
        "wake" => {
            if let Some(window) = app.get_webview_window("main") {
                crate::sleep::wake(&window);
            }
            Ok(Value::Null)
        }
        "notice" => {
            message(app, args, MessageDialogButtons::OkCustom(text(args, "button")));
            Ok(Value::Null)
        }
        // true when the first (accepting) button was chosen.
        "confirm" => Ok(json!(message(
            app,
            args,
            MessageDialogButtons::OkCancelCustom(text(args, "accept"), text(args, "cancel"))
        ))),
        _ => Err(format!("unknown host operation {op}")),
    }
}

#[cfg(windows)]
pub mod windows_native {
    use std::os::windows::fs::MetadataExt;
    use std::path::Path;

    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::{HLOCAL, LocalFree, SIZE};
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
        BI_RGB, DIB_RGB_COLORS, HGDIOBJ,
    };
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB,
    };
    use windows::Win32::Storage::FileSystem::{
        SetFileAttributesW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_ATTRIBUTE_SYSTEM, FILE_FLAGS_AND_ATTRIBUTES,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY,
    };

    /// The names directly in a folder that are hidden or system files (R-632).
    pub fn hidden_names(folder: &Path) -> Result<Vec<String>, String> {
        let mut names = Vec::new();
        for entry in std::fs::read_dir(folder).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            // The listing already carries the attributes; this opens no file and follows no link.
            let attributes = entry.metadata().map_err(|e| e.to_string())?.file_attributes();
            if attributes & (FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0) != 0 {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        Ok(names)
    }

    /// Hides one record folder (.morph, or .media-viewer from older versions); never a link, never anything else.
    pub fn hide_folder(folder: &Path) -> Result<(), String> {
        let name = folder.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
        if !folder.is_absolute() || ![".morph", ".media-viewer"].contains(&name.as_str()) {
            return Err("無效的路徑".into());
        }
        let attributes = std::fs::symlink_metadata(folder).map_err(|e| e.to_string())?.file_attributes();
        if attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 || attributes & FILE_ATTRIBUTE_DIRECTORY.0 == 0 {
            return Err("Metadata path is not a regular directory".into());
        }
        if attributes & FILE_ATTRIBUTE_HIDDEN.0 != 0 {
            return Ok(());
        }
        // Unlike std, SetFileAttributesW needs the \\?\ form for a path over 260 characters.
        let text = folder.to_string_lossy();
        let long = match text.strip_prefix(r"\\") {
            _ if text.len() < 240 || text.starts_with(r"\\?\") => folder.as_os_str().to_owned(),
            Some(share) => format!(r"\\?\UNC\{share}").into(),
            None => format!(r"\\?\{text}").into(),
        };
        unsafe { SetFileAttributesW(&HSTRING::from(long.as_os_str()), FILE_FLAGS_AND_ATTRIBUTES(attributes) | FILE_ATTRIBUTE_HIDDEN) }
            .map_err(|e| e.to_string())
    }

    // The same protection Chromium gives its os_crypt key: the current user's DPAPI, no extra entropy.
    pub fn dpapi(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
        unsafe {
            let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
            let mut output = CRYPT_INTEGER_BLOB::default();
            let result = if protect {
                CryptProtectData(&input, PCWSTR::null(), None, None, None, 0, &mut output)
            } else {
                CryptUnprotectData(&input, None, None, None, None, 0, &mut output)
            };
            result.map_err(|e| e.to_string())?;
            let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
            let _ = LocalFree(Some(HLOCAL(output.pbData as _)));
            Ok(bytes)
        }
    }

    // The shell's thumbnail (what Explorer shows), fitted in edge x edge; never the file type's icon.
    pub fn shell_thumbnail(file: &Path, edge: i32) -> Result<(i32, i32, Vec<u8>), String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let result = (|| {
                let factory: IShellItemImageFactory =
                    SHCreateItemFromParsingName(&HSTRING::from(file.as_os_str()), None)
                        .map_err(|e| e.to_string())?;
                let bitmap = factory
                    .GetImage(SIZE { cx: edge, cy: edge }, SIIGBF_THUMBNAILONLY)
                    .map_err(|_| "無影片縮圖".to_string())?;
                let mut info = BITMAP::default();
                GetObjectW(
                    HGDIOBJ(bitmap.0),
                    std::mem::size_of::<BITMAP>() as i32,
                    Some(&mut info as *mut _ as *mut _),
                );
                let (width, height) = (info.bmWidth, info.bmHeight);
                let mut header = BITMAPINFO::default();
                header.bmiHeader = BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width,
                    biHeight: -height,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                };
                let mut pixels = vec![0u8; (width * height * 4) as usize];
                let dc = GetDC(None);
                let lines = GetDIBits(
                    dc,
                    bitmap,
                    0,
                    height as u32,
                    Some(pixels.as_mut_ptr() as *mut _),
                    &mut header,
                    DIB_RGB_COLORS,
                );
                ReleaseDC(None, dc);
                let _ = DeleteObject(HGDIOBJ(bitmap.0));
                if lines == 0 || width <= 0 || height <= 0 {
                    return Err("無影片縮圖".to_string());
                }
                Ok((width, height, pixels))
            })();
            CoUninitialize();
            result
        }
    }
}
