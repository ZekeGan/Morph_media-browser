// Everything the page can ask of the app (adapter.js calls these). Each one first checks who is asking.
use std::sync::{Arc, Mutex};

use morph_core::requests::{self, NowPlaying};
use morph_core::sources::updates;
use morph_core::{error_log, library};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::media_panel;
use crate::native;
#[cfg(windows)]
use crate::sleep;
use crate::startup::{on_idle_notify, BackendReady};
use crate::window::{verify_main_window, Closing};

// The page gets the failure; the error log keeps it (R-690).
fn noted(from: &str, message: String) -> String {
    error_log::note(from, &message);
    message
}

/// Resolves once the Rust backend has acquired the data lock and opened the collection & settings stores.
#[tauri::command]
pub async fn backend_ready(window: tauri::WebviewWindow, state: tauri::State<'_, BackendReady>) -> Result<(), String> {
    verify_main_window(&window)?;
    let mut rx = state.ready.clone();
    let ready = rx.wait_for(Option::is_some).await.map_err(|e| e.to_string())?;
    match ready.as_ref() {
        Some(Ok(())) => Ok(()),
        Some(Err(err)) => Err(err.clone()),
        None => Err("後端尚未就緒".into()),
    }
}

// The page received the close request: from here it may take as long as its dialogs do.
#[tauri::command]
pub fn close_seen(window: tauri::WebviewWindow, closing: tauri::State<Mutex<Closing>>) -> Result<(), String> {
    verify_main_window(&window)?;
    closing.lock().unwrap_or_else(|e| e.into_inner()).asked = None;
    Ok(())
}

// The page's answer to a close request (adapter.js __MORPH_CLOSE_REQUESTED__): close, or keep the window.
#[tauri::command]
pub fn close_window(
    window: tauri::WebviewWindow,
    closing: tauri::State<Mutex<Closing>>,
    allow: bool,
) -> Result<(), String> {
    verify_main_window(&window)?;
    let mut closing = closing.lock().unwrap_or_else(|e| e.into_inner());
    closing.asked = None;
    if allow {
        closing.allowed = true;
        drop(closing);
        let _ = window.close();
    }
    Ok(())
}

/// R-663: decides whether the window may close now, wait for a cancelled scan, or prompt the user.
#[tauri::command]
pub async fn window_close(window: tauri::WebviewWindow, app: AppHandle, unsaved: bool) -> Result<bool, String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let backend = app.state::<native::AppBackend>();
        let decision = backend.close_request();
        if decision == "wait" {
            return Ok(false);
        }
        let loc = backend.locale();
        if decision == "busy" {
            let _ = native::run(
                &app,
                "notice",
                &json!({
                    "message": morph_core::native_text::text("操作仍在進行", &loc),
                    "detail": morph_core::native_text::text("請等候目前的操作完成，再關閉程式。", &loc),
                    "button": morph_core::native_text::text("繼續等待", &loc),
                }),
            );
            return Ok(false);
        }
        if !unsaved {
            return Ok(true);
        }
        let val = native::run(
            &app,
            "confirm",
            &json!({
                "question": true,
                "message": morph_core::native_text::text("要放棄尚未保存的變更嗎？", &loc),
                "detail": morph_core::native_text::text("返回可繼續編輯；放棄後會關閉或重新載入畫面。", &loc),
                "accept": morph_core::native_text::text("放棄變更", &loc),
                "cancel": morph_core::native_text::text("返回編輯", &loc),
            }),
        )?;
        Ok(val.as_bool() == Some(true))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-663: answers `workspace:read` directly from Rust settings.
#[tauri::command]
pub async fn workspace_read(window: tauri::WebviewWindow, app: AppHandle) -> Result<Value, String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let backend = app.state::<native::AppBackend>();
        let on_idle = || on_idle_notify(&app);
        backend.workspace_read(&on_idle).map_err(|message| noted("settings", message))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-663: answers `workspace:update` directly from Rust settings once it reads as a WorkspaceCommand.
#[tauri::command]
pub async fn workspace_update(window: tauri::WebviewWindow, app: AppHandle, command: Value) -> Result<Value, String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || {
        let backend = app.state::<native::AppBackend>();
        let on_idle = || on_idle_notify(&app);
        backend.workspace_update(&command, &on_idle).map_err(|message| noted("settings", message))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-660: answers `library:request` directly from the Rust shell.
#[tauri::command]
pub async fn library_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    request: Value,
    since: Option<u64>,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    let dispatcher = backend.dispatcher()?;
    let host = native::TauriLibraryHost { app: app.clone(), settings_store: dispatcher.settings_store().to_string() };
    tokio::task::spawn_blocking(move || {
        let on_progress = |progress: Value| {
            let _ = app.emit_to("main", "library:progress", progress);
        };
        let on_idle = || on_idle_notify(&app);
        dispatcher
            .dispatch(&request, &host, &on_progress, &on_idle)
            .and_then(|answer| Ok(library::get(dispatcher.library_store())?.with_news(answer, since)))
            .map_err(|failure| noted("library", failure.message))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-661 / R-663: answers `explorer:request` (including `warmThumbnails`) directly from the Rust shell.
#[tauri::command]
pub async fn explorer_request(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    media: tauri::State<'_, morph_core::media_server::MediaServer>,
    request: Value,
    since: Option<u64>,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    let (explorer, settings_store, media_base) = backend.explorer()?;
    let host =
        Arc::new(native::TauriExplorerHost { app: app.clone(), settings_store, media_base, warm: media.warm_handle() });
    tokio::task::spawn_blocking(move || {
        let on_idle = || on_idle_notify(&app);
        explorer
            .dispatch(&request, host, &on_idle)
            .and_then(|answer| Ok(library::get(explorer.library_store())?.with_news(answer, since)))
            .map_err(|failure| noted("explorer", failure.message))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-661: answers `explorer:subtitleDrop` using the OS path handed directly to Rust by WebView2.
#[tauri::command]
pub async fn explorer_subtitle_drop(
    window: tauri::WebviewWindow,
    app: AppHandle,
    backend: tauri::State<'_, native::AppBackend>,
    media: tauri::State<'_, morph_core::media_server::MediaServer>,
    row_id: String,
    drop_id: String,
    since: Option<u64>,
) -> Result<Value, String> {
    verify_main_window(&window)?;
    if drop_id.is_empty() || drop_id.len() > 64 || !drop_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("需由檔案總管拖入實際字幕檔".to_string());
    }
    let (explorer, settings_store, media_base) = backend.explorer()?;
    let host = native::TauriExplorerHost { app: app.clone(), settings_store, media_base, warm: media.warm_handle() };
    tokio::task::spawn_blocking(move || {
        let file = native::take_drop(&drop_id);
        if file.is_empty() {
            return Err("需由檔案總管拖入實際字幕檔".to_string());
        }
        let on_idle = || on_idle_notify(&app);
        explorer
            .dropped_subtitle(&row_id, &file, &host, &on_idle)
            .and_then(|answer| Ok(library::get(explorer.library_store())?.with_news(answer, since)))
            .map_err(|failure| noted("explorer", failure.message))
    })
    .await
    .map_err(|err| err.to_string())?
}

/// R-662: receives the page's decoded thumbnail JPEG for AVIF/BMP/ICO fallback.
#[tauri::command]
pub fn page_decode_reply(
    window: tauri::WebviewWindow,
    id: String,
    value: Option<String>,
    error: Option<String>,
) -> Result<(), String> {
    verify_main_window(&window)?;
    native::page_decode_reply(&id, value.as_deref(), error.as_deref());
    Ok(())
}

/// R-634 / R-669: lets the page raise or lower WebView2's memory target around heavy media viewers.
#[tauri::command]
pub fn memory_level(
    window: tauri::WebviewWindow,
    media: tauri::State<'_, morph_core::media_server::MediaServer>,
    low: bool,
) -> Result<(), String> {
    verify_main_window(&window)?;
    if low {
        media.clear_view_cache();
    }
    #[cfg(windows)]
    sleep::set_memory_level(&window, low);
    Ok(())
}

/// R-707: what the playback queue plays, for Windows' media panel; null when nothing does.
#[tauri::command(async)]
pub fn now_playing(window: tauri::WebviewWindow, playing: Value) -> Result<(), String> {
    verify_main_window(&window)?;
    let playing = if playing.is_null() {
        None
    } else {
        Some(requests::read::<NowPlaying>(&playing).map_err(|failure| failure.message)?)
    };
    media_panel::show(&window, playing).map_err(|message| noted("media panel", message))
}

/// R-690: a failure of the page itself, for the error log.
#[tauri::command(async)]
pub fn note_error(window: tauri::WebviewWindow, message: String) -> Result<(), String> {
    verify_main_window(&window)?;
    error_log::note("page", &message);
    Ok(())
}

/// R-690: shows the error log in Explorer. False when nothing was written yet.
#[tauri::command]
pub async fn show_error_log(window: tauri::WebviewWindow, app: AppHandle) -> Result<bool, String> {
    verify_main_window(&window)?;
    let Some(file) = error_log::file() else { return Ok(false) };
    tokio::task::spawn_blocking(move || native::run(&app, "reveal", &json!({ "path": file })))
        .await
        .map_err(|err| err.to_string())??;
    Ok(true)
}

/// R-696: asks GitHub for the newest version; only the button in the settings does this.
#[tauri::command]
pub async fn check_update(window: tauri::WebviewWindow, app: AppHandle) -> Result<Value, String> {
    verify_main_window(&window)?;
    let version = app.package_info().version.to_string();
    tokio::task::spawn_blocking(move || updates::check(&version))
        .await
        .map_err(|err| err.to_string())?
        .map_err(|_| "update".to_string())
}

/// R-696: the page with the downloads, in the browser. The address is always this one.
#[tauri::command]
pub async fn open_releases_page(window: tauri::WebviewWindow, app: AppHandle) -> Result<(), String> {
    verify_main_window(&window)?;
    tokio::task::spawn_blocking(move || native::run(&app, "openUrl", &json!({ "url": updates::RELEASES_PAGE })))
        .await
        .map_err(|err| err.to_string())??;
    Ok(())
}

/// UI test helper: sets host dialog/fetch overrides and returns the recorded host calls (MEDIA_VIEWER_TEST_DATA only).
#[tauri::command]
pub fn test_host(window: tauri::WebviewWindow, answers: Option<Value>) -> Result<Value, String> {
    verify_main_window(&window)?;
    native::test_host(answers)
}
