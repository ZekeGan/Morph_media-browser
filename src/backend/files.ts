import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { fmt } from '../shared/message'
import {
  DATA_DIR,
  type FolderRecord,
  LEGACY_DATA_DIR,
  validateFolder,
  validateProject,
} from '../shared/model'
import { upgradeStored } from '../shared/upgrade'

export const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const metaDir = (dir: string) => path.join(dir, DATA_DIR)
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

export const resolveFolderFile = async (dir: string) =>
  path.join(await resolveMetaDir(dir), 'folder.json')

export const resolveProjectFile = async (root: string, id: string) =>
  path.join(await resolveMetaDir(root), 'projects', `${id}.json`)

// R-587: safely promote a legacy .media-viewer directory to .morph on a verified writable folder.
// Atomic same-directory rename preserves folder.json, .bak, projects/, assets/, subtitles/ and any
// unknown user files together. Never overwrites an existing .morph directory and never follows links.
export async function migrateMetaDir(dir: string, hide = true): Promise<string> {
  const target = metaDir(dir)
  if (await exists(target)) {
    await safePath(dir, target)
    return target
  }
  const legacy = legacyMetaDir(dir)
  if (!(await exists(legacy))) return target
  await safePath(dir, legacy)
  await safePath(dir, target)
  const stat = await fs.lstat(legacy)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('舊版資料夾資訊位置不是一般資料夾，未遷移')
  }
  let first: unknown
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(legacy, target)
      break
    } catch (error) {
      first ??= error
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' && (await exists(target))) break
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) throw first
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt))
    }
  }
  await safePath(dir, target)
  if (hide && process.platform === 'win32') {
    await promisify(execFile)('attrib.exe', ['+H', target], { windowsHide: true }).catch(() => {})
  }
  return target
}

export const keyPath = (p: string) =>
  process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p)

export function within(root: string, target: string) {
  const rel = path.relative(keyPath(root), keyPath(target))
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

export const relPath = (root: string, target: string) =>
  path.relative(root, target).split(path.sep).join('/')

// Removes a folder this operation has just emptied. On Windows a deleted file stays in its folder until every handle
// on it closes (an antivirus scan, the search indexer), so the folder can briefly report ENOTEMPTY. Retry only while
// everything still listed is something this operation itself deleted; anything else is real content and the original
// error is thrown at once, so callers keep their rules for folders that are not empty.
export async function removeEmptiedDir(
  dir: string,
  deleted: Iterable<string>,
  {
    attempts = 8,
    rmdir = fs.rmdir,
  }: { attempts?: number; rmdir?: (dir: string) => Promise<void> } = {}
) {
  const ours = new Set([...deleted].map(keyPath))
  let first: unknown
  for (let attempt = 1; ; attempt++) {
    try {
      return await rmdir(dir)
    } catch (error) {
      first ??= error
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= attempts || !['ENOTEMPTY', 'EPERM', 'EBUSY'].includes(code ?? '')) throw first
      // What is left must be listed and be ours; a folder that cannot be listed is not waited for either.
      const left = await fs.readdir(dir).catch(() => undefined)
      if (!left || left.some((name) => !ours.has(keyPath(path.join(dir, name))))) throw first
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt))
    }
  }
}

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

// Folder and project records (and their .bak copies) come back upgraded to the current format, so every reader
// validates the current shape; a record from a newer version throws NewerFormatError. Other JSON is returned as is.
export async function readJson(file: string): Promise<unknown> {
  return upgradeStored(JSON.parse(await fs.readFile(file, 'utf8')))
}

export async function atomicJson(file: string, value: unknown, expected?: number) {
  const old = await fs.readFile(file).catch((e) => {
    if (missing(e)) return undefined
    throw e
  })
  if (expected !== undefined && (!old || JSON.parse(old.toString()).revision !== expected)) {
    throw new Error('版本衝突：資料已在別處改變，你還沒保存的修改保留，請重新載入後比較')
  }
  const tmp = `${file}.${randomUUID()}.tmp`
  const handle = await fs.open(tmp, 'wx')
  try {
    await handle.writeFile(JSON.stringify(value, null, 2))
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    const now = await fs.readFile(file).catch((e) => {
      if (missing(e)) return undefined
      throw e
    })
    if ((old && (!now || !old.equals(now))) || (!old && now)) {
      throw new Error('版本衝突：寫入期間檔案已改變')
    }
    {
      const backup = `${file}.bak`
      const backupTmp = `${tmp}.bak`
      const stat = await fs.lstat(backup).catch((e) => {
        if (missing(e)) return undefined
        throw e
      })
      if (stat?.isSymbolicLink()) throw new Error('備份路徑不能是符號連結')
      await fs.writeFile(backupTmp, old ?? JSON.stringify(value, null, 2), { flag: 'wx' })
      await fs.rename(backupTmp, backup)
    }
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}

export async function readFolder(dir: string): Promise<FolderRecord> {
  const file = await resolveFolderFile(dir)
  await safePath(dir, file)
  // An older record is upgraded in memory only; it is written in the new format when it is next saved.
  const record = await readJson(file)
  validateFolder(record)
  return record
}

// A directory can remain after cleanup because removed-project archives are kept.
// Only empty metadata or verified archives are safe to pair with a fresh identity.
async function reusableMetadata(dir: string, meta = metaDir(dir)): Promise<boolean> {
  await safePath(dir, meta)
  for (const entry of await fs.readdir(meta, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isDirectory() || entry.name.toLowerCase() !== 'projects') {
      return false
    }
    const projects = path.join(meta, entry.name)
    await safePath(dir, projects)
    for (const archive of await fs.readdir(projects, { withFileTypes: true })) {
      const name = /^([\w-]+)\.json(?:\.bak)?\.removed-([\w-]+)$/.exec(archive.name)
      if (!archive.isFile() || archive.isSymbolicLink() || !name) return false
      const file = path.join(projects, archive.name)
      await safePath(dir, file)
      let project: unknown
      try {
        project = await readJson(file)
      } catch (error) {
        if (error instanceof SyntaxError) return false
        throw error
      }
      try {
        validateProject(project)
      } catch {
        return false
      }
      if (project.projectId !== name[1]) return false
    }
  }
  return true
}

export async function ensureFolder(
  dir: string,
  hide = true
): Promise<{ record: FolderRecord; created: boolean }> {
  let meta = await resolveMetaDir(dir)
  const reuse = await exists(meta)
  if (reuse) {
    try {
      return { record: await readFolder(dir), created: false }
    } catch (error) {
      if (!missing(error)) throw error
    }
    const existingFile = path.join(meta, 'folder.json')
    if (await exists(`${existingFile}.bak`)) {
      throw new Error('資料夾記錄遺失，但復原備份仍存在；請重新連結並從備份復原，未建立新身分')
    }
    if (!(await reusableMetadata(dir, meta))) {
      throw new Error(
        '資料夾資訊不見了，但還有專案、圖片或認不得的資料；原檔保留，請先復原資料夾資訊再試'
      )
    }
    // Recheck after inspecting archives; never intentionally replace a new record.
    if (await exists(existingFile)) return { record: await readFolder(dir), created: false }
    // Never shadow a populated legacy .media-viewer by minting a blank folder.json inside an empty .morph.
    if (keyPath(meta) === keyPath(metaDir(dir)) && (await exists(legacyMetaDir(dir)))) {
      throw new Error('資料夾資訊不見了，但還有舊版 .media-viewer 資料；原檔保留，請先檢查再試')
    }
    // About to write a fresh folder.json into a reusable archive-only directory: promote legacy dir first.
    meta = await migrateMetaDir(dir, hide)
  }
  const record: FolderRecord = {
    kind: 'media-viewer.folder',
    schemaVersion: 2,
    folderId: randomUUID(),
    revision: 1,
    attributes: [],
    projectOverrides: {},
    assets: [],
  }
  await safePath(dir, meta)
  if (!reuse) {
    try {
      await fs.mkdir(meta)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        return { record: await readFolder(dir), created: false }
      }
      throw e
    }
  }
  try {
    await atomicJson(folderFile(dir), record)
    if (hide && process.platform === 'win32') {
      await promisify(execFile)('attrib.exe', ['+H', meta], { windowsHide: true })
    }
  } catch (e) {
    throw new Error(fmt('建立資料夾資訊失敗：{0}', message(e)))
  }
  return { record, created: true }
}

export async function fingerprint(file: string) {
  return createHash('sha256')
    .update(await fs.readFile(file))
    .digest('hex')
}

// Preserve both the damaged original and known-good backup during recovery.
export async function restoreJson<T extends { revision: number }>(
  root: string,
  file: string,
  validate: (value: unknown) => asserts value is T,
  identity: (value: T) => boolean
) {
  await safePath(root, file)
  await safePath(root, `${file}.bak`)
  const backupBytes = await fs.readFile(`${file}.bak`)
  const backup: unknown = upgradeStored(JSON.parse(backupBytes.toString()))
  validate(backup)
  if (!identity(backup)) throw new Error('備份身分與目前專案不符，未復原')
  const original = await fs.readFile(file).catch((error) => {
    if (missing(error)) return undefined
    throw error
  })
  if (original) {
    let current: unknown
    try {
      current = JSON.parse(original.toString())
    } catch {
      current = undefined
    }
    upgradeStored(current)
  }
  if (original) await fs.writeFile(`${file}.${randomUUID()}.damaged`, original, { flag: 'wx' })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    const handle = await fs.open(temp, 'wx')
    try {
      await handle.writeFile(JSON.stringify({ ...backup, revision: backup.revision + 1 }, null, 2))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await safePath(root, file)
    await safePath(root, `${file}.bak`)
    const current = await fs.readFile(file).catch((error) => {
      if (missing(error)) return undefined
      throw error
    })
    if (
      (original ? !current?.equals(original) : !!current) ||
      !(await fs.readFile(`${file}.bak`)).equals(backupBytes)
    ) {
      throw new Error('復原期間資料已變更，請重新檢查')
    }
    await fs.rename(temp, file)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}

export async function saveFolder(
  dir: string,
  next: FolderRecord,
  revision: number,
  options: { hide?: boolean; migrate?: boolean } = {}
) {
  validateFolder(next)
  const existing = await resolveFolderFile(dir)
  await safePath(dir, existing)
  const current = await readFolder(dir)
  if (current.folderId !== next.folderId || current.revision !== revision) {
    throw new Error('資料夾身分或版本已改變，請重新掃描')
  }
  let target = existing
  if (options.migrate !== false) {
    await migrateMetaDir(dir, options.hide ?? true)
    target = folderFile(dir)
  }
  await atomicJson(target, { ...next, revision: revision + 1 }, revision)
}
