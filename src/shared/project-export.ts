// A project export is a folder that Rust writes and reads (rust/core/src/records/export.rs, library/export.rs):
// manifest.json plus files/<path relative to the project root> holding the project's managed files. It carries no media.
export interface ProjectExportResult {
  dir: string
  files: number
  skipped: number
}

export interface ProjectImportPreview {
  token: string
  bundle: string
  projectName: string
  root: string
  folders: number
  files: number
  added: number
  same: number
  conflicts: number
  missingFolders: number
  protectedSkipped: number
  fromVersion: number
  warnings: string[]
  // Set when the import cannot proceed (for example the same project is still linked at another root).
  blocker?: string
}
