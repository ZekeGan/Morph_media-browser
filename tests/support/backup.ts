// R-660: test client for src-tauri/core/src/backup orchestration, calling morph-core.exe directly through tests/support/core.ts.
import path from 'node:path'

import type { BackupEntry, BackupPreview } from '../../src/shared/backup'

import { coreOperation } from './core'
import type { Library } from './library'
import type { WorkspaceStore } from './settings'

const roots = (library: Library) => library.snapshot().projects.map((linked) => linked.root)

export async function createBackup(
  library: Library,
  workspace: WorkspaceStore,
  _ids: string[],
  parent: string,
  appVersion: string
) {
  return coreOperation<{ dir: string; id: string; projects: number; skipped: string[] }>(
    'backupCreate',
    {
      libraryStore: await library.opened(),
      settingsStore: workspace.storeId(),
      path: path.resolve(parent),
      appVersion,
    }
  )
}

export async function createKeptBackup(
  library: Library,
  workspace: WorkspaceStore,
  _ids: string[],
  appVersion: string
) {
  return coreOperation<{ dir: string; id: string; projects: number; skipped: string[] }>(
    'backupCreate',
    {
      libraryStore: await library.opened(),
      settingsStore: workspace.storeId(),
      appVersion,
    }
  )
}

export async function previewBackup(
  library: Library,
  workspace: WorkspaceStore,
  _ids: string[],
  chosen: string
): Promise<BackupPreview> {
  return coreOperation<BackupPreview>('backupPreview', {
    libraryStore: await library.opened(),
    settingsStore: workspace.storeId(),
    path: path.resolve(chosen),
  })
}

export async function locateBackupProject(
  library: Library,
  token: string,
  projectId: string,
  root: string
): Promise<BackupPreview> {
  return coreOperation<BackupPreview>('backupLocate', {
    libraryStore: await library.opened(),
    token,
    projectId,
    root: path.resolve(root),
  })
}

export async function applyBackup(
  library: Library,
  workspace: WorkspaceStore,
  _ids: () => string[],
  token: string,
  settings: boolean,
  projectIds: string[]
) {
  const result = await coreOperation<{
    projects: string[]
    failed: string[]
    settings: boolean
    settingsUndo?: string
  }>('backupApply', {
    libraryStore: await library.opened(),
    settingsStore: workspace.storeId(),
    token,
    settings,
    projects: projectIds,
  })
  // Pull any project/row changes written by Rust during restore into the test's Library mirror.
  await library.sync()
  return result
}

const kept = <T>(library: Library, op: string, args: object = {}) =>
  coreOperation<T>(op, { path: path.resolve(library.userData), ...args })

export const keptBackup = (library: Library, id: string) =>
  kept<string>(library, 'backupFind', { id })

export const listBackups = (library: Library) => kept<BackupEntry[]>(library, 'backupList')

export async function deleteBackup(library: Library, id: string) {
  await kept(library, 'backupDelete', { id })
}

export const exportBackup = (library: Library, id: string, to: string) =>
  kept<string>(library, 'backupExport', { id, to: path.resolve(to), roots: roots(library) })
