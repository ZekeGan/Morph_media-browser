import { fmt } from './message'

// Every stored format carries its own `schemaVersion`. Rust brings older data up to date when it reads a file
// (src-tauri/core/src/records/upgrade.rs), so the window sees only the present versions. Data written by a newer app is never
// treated as damaged: it raises NewerFormatError, stays read-only and is never restored over, cleaned or rewritten.
// Rules: docs/architecture/DATA_FORMAT.md#格式升級與相容規則.
export type FormatKind = 'folder' | 'details' | 'project'

// The version this build writes: the same as in src-tauri/core/src/format.rs.
export const FORMAT_VERSION: Record<FormatKind, number> = {
  folder: 2,
  details: 1,
  project: 4,
}

const NAMES: Record<FormatKind, string> = {
  folder: '資料夾資訊',
  details: '資料夾內容設定',
  project: '專案設定',
}

export class NewerFormatError extends Error {
  readonly format: FormatKind
  readonly version: number
  constructor(format: FormatKind, version: number) {
    super(
      fmt(
        '這份{0}來自較新版本的 M:orph（格式 v{1}，這個版本只認得到 v{2}）；請更新程式，在那之前只能查看，不會寫入或覆蓋。',
        NAMES[format],
        version,
        FORMAT_VERSION[format]
      )
    )
    this.format = format
    this.version = version
  }
}

// Errors cross the IPC boundary as text, so the window recognises the case by its wording.
export const isNewerFormat = (error: unknown) =>
  error instanceof NewerFormatError || /來自較新版本的 M:orph/.test(String(error))

const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

// Throws NewerFormatError when the value was written by a newer app; anything else is left to the validators.
export function checkNotNewer(format: FormatKind, value: unknown) {
  const version = plain(value) ? value.schemaVersion : undefined
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version > FORMAT_VERSION[format]
  ) {
    throw new NewerFormatError(format, version)
  }
}
