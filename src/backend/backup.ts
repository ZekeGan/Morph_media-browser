// Backup and restore: one folder with the settings package and an export of every linked project. Rust makes, lists, copies
// and deletes the folders and reads their list (rust/core/src/backup.rs, R-644); the projects in them are exported and
// imported by the library (rust/core/src/library/export.rs: preview, checksums, rollback).
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type {
  BackupEntry,
  BackupManifest,
  BackupPreview,
  BackupProjectPreview,
} from '../shared/backup'
import { fmt } from '../shared/message'
import type { ProjectImportPreview } from '../shared/project-export'

import { coreOperation } from './core'
import { exists, message, resolveProjectFile, safePath } from './files'
import type { Library } from './library'
import type { WorkspaceStore } from './workspace'

interface BackupPlan {
  dir: string
  manifest: BackupManifest
  settingsToken?: string
  imports: Map<string, ProjectImportPreview>
  projects: BackupProjectPreview[]
  expires: number
}

const plans = new Map<string, BackupPlan>()

const roots = (library: Library) => library.snapshot().projects.map((linked) => linked.root)

export async function createBackup(
  library: Library,
  workspace: WorkspaceStore,
  ids: string[],
  parent: string,
  appVersion: string
) {
  const started = await workspace.use<{
    dir: string
    projects: string
    settings: boolean
    skipped: string[]
  }>(ids, 'backupStart', { path: path.resolve(parent), roots: roots(library) })
  const projects: BackupManifest['projects'] = []
  const skipped = started.skipped
  for (const linked of library.snapshot().projects) {
    const name = linked.project?.name ?? linked.root
    if (!linked.project || linked.error) {
      skipped.push(name)
      continue
    }
    try {
      const result = await library.exportProject(linked.projectId, started.projects, appVersion)
      projects.push({
        projectId: linked.projectId,
        name: linked.project.name,
        root: linked.root,
        dir: path.relative(started.dir, result.dir).split(path.sep).join('/'),
      })
    } catch (error) {
      skipped.push(`${name}：${message(error)}`)
    }
  }
  const finished = await coreOperation<{ dir: string; id: string }>('backupFinish', {
    path: started.dir,
    appVersion,
    settings: started.settings,
    projects,
  }).catch(async (error) => {
    // The window was ended meanwhile. Without its list the folder is no backup and would never be listed.
    if (!(await exists(path.join(started.dir, 'backup.json')))) {
      await fs.rm(started.dir, { recursive: true, force: true })
    }
    throw error
  })
  return { ...finished, projects: projects.length, skipped }
}

const isDirectory = async (dir: string) =>
  (await fs.stat(dir).catch(() => undefined))?.isDirectory()

async function previewProject(
  library: Library,
  plan: BackupPlan,
  index: number,
  root: string,
  chosen: boolean
) {
  const entry = plan.manifest.projects[index]
  const bundle = path.join(plan.dir, ...entry.dir.split('/'))
  await safePath(plan.dir, bundle)
  const base = { projectId: entry.projectId, name: entry.name, root }
  plan.imports.delete(entry.projectId)
  // A root written in backup.json is only a hint: network or device paths are never probed, and a local folder
  // counts as found only when this project's own definition is already there. Anything else needs "locate".
  if (!chosen) {
    if (!path.isAbsolute(root) || /^[\\/]{2}/.test(root) || !(await isDirectory(root))) {
      return { ...base, state: 'missing' } as BackupProjectPreview
    }
    const definition = await resolveProjectFile(root, entry.projectId)
    if (!(await exists(definition))) return { ...base, state: 'missing' } as BackupProjectPreview
  } else if (!(await isDirectory(root))) {
    return { ...base, state: 'missing' } as BackupProjectPreview
  }
  try {
    const preview = await library.previewProjectImport(bundle, root)
    plan.imports.set(entry.projectId, preview)
    return {
      ...base,
      root: preview.root,
      state: preview.blocker ? 'blocked' : 'ready',
      message: preview.blocker ?? preview.warnings.join(' '),
      folders: preview.folders,
    } as BackupProjectPreview
  } catch (error) {
    return { ...base, state: 'blocked', message: message(error) } as BackupProjectPreview
  }
}

const view = (token: string, plan: BackupPlan, changes?: number): BackupPreview => ({
  token,
  createdAt: plan.manifest.createdAt,
  settings: changes === undefined ? undefined : { changes },
  projects: plan.projects,
})

export async function previewBackup(
  library: Library,
  workspace: WorkspaceStore,
  ids: string[],
  chosen: string
): Promise<BackupPreview> {
  const { dir, manifest, settings } = await workspace.use<{
    dir: string
    manifest: BackupManifest
    settings?: { token: string; changes: number }
  }>(ids, 'backupOpen', { path: path.resolve(chosen) })
  const plan: BackupPlan = {
    dir,
    manifest,
    settingsToken: settings?.token,
    imports: new Map(),
    projects: [],
    expires: Date.now() + 3600000,
  }
  for (let index = 0; index < manifest.projects.length; index++) {
    plan.projects.push(
      await previewProject(library, plan, index, manifest.projects[index].root, false)
    )
  }
  const token = randomUUID()
  for (const [id, old] of plans) if (old.expires < Date.now()) plans.delete(id)
  plans.set(token, plan)
  return view(token, plan, settings?.changes)
}

const live = (token: string) => {
  const plan = plans.get(token)
  if (!plan || plan.expires < Date.now()) throw new Error('還原預覽已過期，請重新選擇備份')
  return plan
}

// The user picks where a project's folder is now (moved drive, new computer).
export async function locateBackupProject(
  library: Library,
  token: string,
  projectId: string,
  root: string
): Promise<BackupPreview> {
  const plan = live(token)
  const index = plan.manifest.projects.findIndex((p) => p.projectId === projectId)
  if (index < 0) throw new Error('備份裡沒有這個專案')
  plan.projects[index] = await previewProject(library, plan, index, root, true)
  return view(token, plan, plan.settingsToken === undefined ? undefined : 0)
}

export async function applyBackup(
  library: Library,
  workspace: WorkspaceStore,
  ids: () => string[],
  token: string,
  settings: boolean,
  projectIds: string[]
) {
  const plan = live(token)
  plans.delete(token)
  const restored: string[] = []
  const failed: string[] = []
  for (const projectId of projectIds) {
    const entry = plan.projects.find((p) => p.projectId === projectId)
    const preview = plan.imports.get(projectId)
    if (!entry || !preview || entry.state !== 'ready') {
      failed.push(fmt('{0}：找不到可還原的位置', entry?.name ?? projectId))
      continue
    }
    try {
      await library.applyProjectImport(preview.token, false)
      restored.push(entry.name)
    } catch (error) {
      failed.push(`${entry.name}：${message(error)}`)
    }
  }
  // Settings go last so groups and favourites can refer to the projects restored above.
  // Restoring projects only fills in what is missing, so only the settings can be undone: the settings
  // package saves the current settings first, and its id lets the window offer "back to before the restore".
  let settingsUndo: string | undefined
  if (settings && plan.settingsToken) {
    try {
      const state = await workspace.update(
        { action: 'applyPackage', token: plan.settingsToken, mode: 'replace' },
        ids()
      )
      settingsUndo = state.backupId
    } catch (error) {
      failed.push(fmt('設定：{0}', message(error)))
    }
  }
  return { projects: restored, failed, settings: !!settingsUndo, settingsUndo }
}

// Backups kept in the app's own data folder: one list for manual and automatic backups. (Those labelled 'auto' were made
// before restores by an earlier version; they stay listed until the user deletes them.)
const kept = <T>(library: Library, op: string, args: object = {}) =>
  coreOperation<T>(op, { path: path.resolve(library.userData), ...args })

// The folder of a kept backup.
export const keptBackup = (library: Library, id: string) =>
  kept<string>(library, 'backupFind', { id })

export const listBackups = (library: Library) => kept<BackupEntry[]>(library, 'backupList')

export async function deleteBackup(library: Library, id: string) {
  await kept(library, 'backupDelete', { id })
}

// Copies a kept backup to another place (another disk, another computer).
export const exportBackup = (library: Library, id: string, to: string) =>
  kept<string>(library, 'backupExport', { id, to: path.resolve(to), roots: roots(library) })

export const createKeptBackup = (
  library: Library,
  workspace: WorkspaceStore,
  ids: string[],
  appVersion: string
) => createBackup(library, workspace, ids, path.join(library.userData, 'backups'), appVersion)
