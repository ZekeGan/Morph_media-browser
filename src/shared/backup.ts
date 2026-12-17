// One backup folder holds the settings package and one project export per linked project, plus backup.json.
// The pieces keep their own formats (settings package, project export), so their upgrade rules still apply. Rust checks backup.json (rust/core/src/backup.rs).
export interface BackupManifest {
  kind: 'morph.backup'
  schemaVersion: number
  createdAt: string
  appVersion: string
  // 'auto' backups are made by the app before a restore; only the newest few are kept.
  label?: 'manual' | 'auto'
  settings?: string
  projects: { projectId: string; name: string; root: string; dir: string }[]
}

// One backup kept in the app's own data folder.
export interface BackupEntry {
  id: string
  createdAt: string
  label: 'manual' | 'auto'
  size: number
  projects: number
}

export interface BackupProjectPreview {
  projectId: string
  name: string
  root: string
  state: 'ready' | 'missing' | 'blocked'
  message?: string
  folders?: number
}

export interface BackupPreview {
  token: string
  createdAt: string
  settings?: { changes: number }
  projects: BackupProjectPreview[]
}
