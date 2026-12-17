import fs from 'node:fs/promises'
import path from 'node:path'

import { DATA_DIR, type FolderRecord, LEGACY_DATA_DIR } from '../shared/model'

import { coreOperation, unanswered } from './core'

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const metaDir = (dir: string) => path.join(dir, DATA_DIR)
export const legacyMetaDir = (dir: string) => path.join(dir, LEGACY_DATA_DIR)
export const folderFile = (dir: string) => path.join(dir, DATA_DIR, 'folder.json')

export const projectFile = (root: string, id: string) =>
  path.join(root, DATA_DIR, 'projects', `${id}.json`)

// R-587: read-only metadata directory resolution. Prefers .morph; falls back to legacy .media-viewer
// without writing or renaming. Symlinks/junctions are still rejected by callers' safePath() checks.
export async function resolveMetaDir(dir: string): Promise<string> {
  const current = metaDir(dir)
  if (await exists(current)) return current
  const legacy = legacyMetaDir(dir)
  if (await exists(legacy)) return legacy
  return current
}

export const resolveProjectFile = async (root: string, id: string) =>
  path.join(await resolveMetaDir(root), 'projects', `${id}.json`)

const keyPath = (p: string) =>
  process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)

export function within(root: string, target: string) {
  const rel = path.relative(keyPath(root), keyPath(target))
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

export const relPath = (root: string, target: string) =>
  path.relative(root, target).split(path.sep).join('/')

export async function exists(file: string) {
  try {
    await fs.lstat(file)
    return true
  } catch (e) {
    if (missing(e)) return false
    throw e
  }
}

// Every path segment below the trusted root is checked, including metadata/assets.
export async function safePath(root: string, target: string) {
  if (!within(root, target)) throw new Error('路徑超出受管範圍')
  const realRoot = await fs.realpath(root)
  if (keyPath(realRoot) !== keyPath(root)) throw new Error('不跟隨符號連結或 junction')
  let current = root
  for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('不跟隨符號連結或 junction')
    } catch (e) {
      if (missing(e)) return
      throw e
    }
  }
}

// R-645: the records are read and written by rust/core/src/library/record_files.rs. These are the single steps that the
// explorer's own changes still put together here (R-646).
const recordFile = <T>(dir: string, what: string, args: object = {}) =>
  coreOperation<T>('recordFile', { path: path.resolve(dir), do: what, ...args })

// A folder without a record is an error with the code ENOENT.
export const readFolder = (dir: string) => recordFile<FolderRecord>(dir, 'read')

// Makes a legacy .media-viewer folder .morph, with everything in it; answers with the folder to write to.
export const migrateMetaDir = (dir: string, hide = true) =>
  recordFile<string>(dir, 'migrate', { hide })

// For the tests: the folder's record, made when it has none.
export const ensureFolder = (dir: string, hide = true) =>
  recordFile<{ record: FolderRecord; created: boolean }>(dir, 'ensure', { hide })

export async function saveFolder(
  dir: string,
  next: FolderRecord,
  revision: number,
  options: { hide?: boolean; migrate?: boolean } = {}
) {
  const { hide = true, migrate = true } = options
  await recordFile(dir, 'save', { record: JSON.stringify(next), revision, hide, migrate })
}

// The files that were written for a record that could not be saved. When nobody could say whether it was, they stay: the
// record may name them, and a file too many does no harm.
export async function dropAdded(files: string[], error: unknown) {
  if (unanswered(error)) return
  for (const file of files) await fs.unlink(file).catch(() => {})
}
