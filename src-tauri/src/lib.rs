// R-628 / R-660..R-663: the Tauri host. All backend logic (collection, explorer, settings, backups, HTTP media
// server, thumbnail queue, and idle warming) runs directly in Rust (`morph_core`). The page talks to Rust over Tauri
// commands (commands.rs) and loopback HTTP; native.rs has the dialogs, shell operations and video thumbnails.
mod commands;
mod media_panel;
mod native;
#[cfg(windows)]
mod sleep;
mod startup;
mod window;

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Manager};

// The dialog plugin replaces the page's alert() and confirm() with ones that answer later, so every
// `if (confirm(...))` in the app would count as accepted at once. Registered before it, this keeps the browser's own
// while the page's first scripts run; the app itself never replaces them, only UI tests do.
const KEEP_NATIVE_DIALOGS: &str = "for (const name of ['alert', 'confirm']) {
  let current = window[name].bind(window)
  Object.defineProperty(window, name, {
    get: () => current,
    set(value) { if (document.readyState !== 'loading') current = value },
  })
}";

/// Runs the app until its window closes.
pub fn run() {
    // R-640: this copy was started only to read an archive, apart from the window.
    if morph_core::run_as_reader() {
        return;
    }
    morph_core::error_log::watch_panics();
    #[cfg(windows)]
    window::require_webview2();
    let test_data = window::test_data();
    let mut builder = tauri::Builder::default();
    // One copy for the person; UI tests run several copies, each with its own data.
    if test_data.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }
    builder
        .plugin(tauri::plugin::Builder::<tauri::Wry>::new("native-dialogs").js_init_script(KEEP_NATIVE_DIALOGS).build())
        .plugin(tauri_plugin_dialog::init())
        // Links are the app's business; the plugin would otherwise catch clicks on them in the page.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Mutex::new(window::Closing::default()))
        .manage(native::AppBackend::default())
        .invoke_handler(tauri::generate_handler![
            commands::backend_ready,
            commands::close_seen,
            commands::close_window,
            commands::window_close,
            commands::workspace_read,
            commands::workspace_update,
            commands::library_request,
            commands::explorer_request,
            commands::explorer_subtitle_drop,
            commands::page_decode_reply,
            commands::memory_level,
            commands::now_playing,
            commands::note_error,
            commands::show_error_log,
            commands::check_update,
            commands::open_releases_page,
            commands::test_host
        ])
        .setup(move |app| {
            let media_token = uuid::Uuid::new_v4().simple().to_string();
            let dev = app.config().build.dev_url.clone().filter(|_| cfg!(debug_assertions));
            let mut allowed_origins = vec!["http://tauri.localhost".to_string()];
            if let Some(dev_url) = &dev {
                allowed_origins.push(dev_url.origin().ascii_serialization());
            }
            let app_for_media = app.handle().clone();
            let store_provider = Arc::new(move || app_for_media.state::<native::AppBackend>().store_pair());
            let media_host = Arc::new(native::TauriMediaHost { app: app.handle().clone() });
            let media_server = morph_core::media_server::MediaServer::start(
                media_token.clone(),
                allowed_origins,
                store_provider,
                media_host,
            )
            .map_err(|e| std::io::Error::other(e.message))?;
            let media_port = media_server.media_port();
            let decode_port = media_server.decode_port();
            let view_port = media_server.view_port();
            let media_base = media_server.media_base();
            app.state::<native::AppBackend>().set_media_base(media_base);
            app.manage(media_server);

            let backend_ready = startup::start_backend(app, test_data.clone());
            app.manage(backend_ready);

            window::open(
                app,
                test_data.as_deref(),
                dev,
                window::MediaAddress { token: media_token, media_port, decode_port, view_port },
            )?;
            Ok(())
        })
        .on_window_event(window::on_event)
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app: &AppHandle, event| {
            if let tauri::RunEvent::Exit = event {
                let ready = app.state::<startup::BackendReady>();
                ready.ending.store(true, Ordering::SeqCst);
                // A second start from here on is told that the data is in use until shutdown writes finish.
                #[cfg(desktop)]
                tauri_plugin_single_instance::destroy(app);
                // Stop active scans and wait for in-flight record/settings/key writes + startup thread before releasing lockfile.
                morph_core::library::finish(Duration::from_secs(60));
                ready.wait_done(Duration::from_secs(10));
                native::clear_page_decode();
                let backend = app.state::<native::AppBackend>();
                backend.close();
                app.state::<morph_core::media_server::MediaServer>().stop();
                backend.release_lock();
            }
        });
}
