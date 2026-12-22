// Every stored format carries its own `schemaVersion`. Rust brings older data up to date when it reads a file
// (src-tauri/core/src/records/upgrade.rs), so the window sees only the present versions. Data written by a newer app is
// never treated as damaged: it stays read-only and is never restored over, cleaned or rewritten (format.rs).
// Rules: docs/architecture/DATA_FORMAT.md#格式升級與相容規則.

// Errors cross the IPC boundary as text, so the window recognises the case by its wording.
export const isNewerFormat = (error: unknown) => /來自較新版本的 M:orph/.test(String(error))
