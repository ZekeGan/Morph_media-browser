// C-155: what the Node backend hands over piece by piece: work on files and data that needs neither the window nor
// Tauri, so its tests compile in seconds (`pnpm test:rust`). rust/src/native.rs calls it.
pub mod thumbnail;
