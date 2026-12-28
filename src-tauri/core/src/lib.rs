// C-155: what the Node backend hands over piece by piece: work on files and data that needs neither the window nor
// Tauri, so its tests compile in seconds (`pnpm test:rust`). The window host (src-tauri/src/native.rs) answers the
// backend's requests through `host`; unit tests talk to the same code in the small program of main.rs.
pub mod app_data;
mod audio;
pub mod backup;
pub mod content;
mod embedded_subtitles;
pub mod error_log;
pub mod explorer_dispatch;
mod facts;
mod file_names;
mod files;
mod folder;
mod foreign;
pub mod format;
mod game;
mod game_extras;
mod hidden;
pub mod host;
mod json;
mod keys;
pub mod library;
pub mod library_dispatch;
pub mod media_server;
mod mkv;
mod mkv_tracks;
pub mod native_text;
mod novel;
mod packed;
mod picture_type;
mod probe;
mod query;
mod records;
mod renpy;
pub mod requests;
mod scan;
mod search;
pub mod settings;
mod shape;
pub mod sources;
pub mod stream;
pub mod subtitle_files;
mod subtitles_text;
pub mod thumb_cache;
pub mod thumbnail;
mod zip;

pub use foreign::run_as_reader;
