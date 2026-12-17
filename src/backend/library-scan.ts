import { createHash } from 'node:crypto'
import path from 'node:path'

import { fmt } from '../shared/message'
import {
  type FolderRecord,
  type FolderRow,
  type LinkedProject,
  type ScanProgress,
} from '../shared/model'
import { isNewerFormat } from '../shared/upgrade'

import {
  atomicJson,
  ensureFolder,
  exists,
  keyPath,
  legacyMetaDir,
  message,
  metaDir,
  missing,
  readFolder,
  resolveProjectFile,
  safePath,
  within,
} from './files'
import { GameProbeLimit, insideAppBundle, scanFolder } from './game-detection'
import { hideDirectories } from './hidden'
import type { Library } from './library'

export async function scan(ex: Library) {
  ex.cancelled = ex.ended
  const progress: ScanProgress = {
    visited: 0,
    created: 0,
    errors: 0,
    active: true,
    cancelled: false,
  }
  const rows: FolderRow[] = []
  const structure: FolderRow[] = []
  const projects: LinkedProject[] = []
  const problems: string[] = []
  const cache = new Map<string, { record?: FolderRecord; error?: string }>()
  ex.progress({ ...progress })
  for (const ref of ex.refs) {
    const linked: LinkedProject = { ...ref }
    projects.push(linked)
    try {
      linked.project = await ex.currentProject(linked)
      if (await ex.protectedAncestor(ref.root)) {
        throw new Error('專案在受保護的遊戲或 App 裡面；資料保留，請改用外層的專案')
      }
      const rootRecord = await readFolder(ref.root)
      if (rootRecord.folderId !== linked.project.rootFolderId) {
        throw new Error('根資料夾身分已改變，請重新連結')
      }
    } catch (e) {
      linked.error = message(e)
      problems.push(`${ref.root}: ${message(e)}`)
    }
  }
  const exclusions = new Set<string>()
  for (const linked of projects) {
    if (linked.project && !linked.error) {
      const p = linked.project
      const keep: string[] = []
      for (const rel of p.excludedRelativePaths) {
        const target = path.join(linked.root, rel)
        try {
          if (await exists(target)) {
            keep.push(rel)
            exclusions.add(keyPath(target))
          }
        } catch {
          keep.push(rel)
          exclusions.add(keyPath(target))
        }
      }
      if (keep.length !== p.excludedRelativePaths.length) {
        try {
          await atomicJson(
            await resolveProjectFile(linked.root, p.projectId),
            { ...p, revision: p.revision + 1, excludedRelativePaths: keep },
            p.revision
          )
          p.revision++
          p.excludedRelativePaths = keep
        } catch (e) {
          problems.push(message(e))
        }
      }
    }
  }
  for (const linked of projects) {
    const p = linked.project
    if (!p || linked.error || ex.cancelled) continue

    type ScanEntry = { dir: string; depth: number; readonly?: boolean }

    const walk = async ({ dir, depth, readonly = false }: ScanEntry): Promise<ScanEntry[]> => {
      if (ex.cancelled) return []
      const stopped = exclusions.has(keyPath(dir))
      const cacheKey = keyPath(dir)
      let boundary: FolderRow['boundary']
      let probeError = ''
      let looked: Awaited<ReturnType<typeof scanFolder>> = {}
      try {
        await safePath(linked.root, dir)
        const existing = await readFolder(dir).catch((e) => {
          if (missing(e)) return undefined
          throw e
        })
        if (insideAppBundle(dir)) readonly = true
        const saved = existing?.details?.boundary
        const judged = saved?.state !== 'not-game' || insideAppBundle(dir)
        const detect = judged && saved?.state !== 'root'
        // Asked together, so each folder is listed once. Without a game sign a saved boundary still stops here.
        const list =
          (!judged || !saved) && !insideAppBundle(dir) && (p.scanAll || depth < p.depth.level)
        if (detect || list) {
          const sources = keyPath(dir) !== keyPath(linked.root)
          looked = await scanFolder(dir, { detect, sources, list })
        }
        const detected = judged ? (looked.found ?? saved) : undefined
        if (detected) {
          boundary = { ...detected, state: saved?.state === 'root' ? 'root' : 'candidate' }
        }
      } catch (e) {
        if (e instanceof GameProbeLimit) {
          boundary = { state: 'candidate', engines: [], evidence: [e.message] }
        } else {
          probeError = message(e)
          // A folder a newer version manages is left as it is, children included, until the app is updated.
          problems.push(
            isNewerFormat(e)
              ? fmt('{0}: 含較新版本的資料，唯讀且不深入', dir)
              : fmt('{0}：無法確認是不是遊戲，這裡先不往下掃：{1}', dir, probeError)
          )
          progress.errors++
          progress.visited++
        }
      }
      let result = probeError ? { error: probeError } : readonly ? undefined : cache.get(cacheKey)
      if (!result) {
        try {
          await safePath(linked.root, dir)
          if (stopped || readonly) {
            result = {
              record: await readFolder(dir).catch((e) => {
                if (missing(e)) return undefined
                throw e
              }),
            }
          } else {
            const found = await ensureFolder(dir, false)
            result = { record: found.record }
            if (found.created) {
              progress.created++
              ex.hiddenKnown.delete(cacheKey)
            }
          }
        } catch (e) {
          result = { error: message(e) }
          progress.errors++
          problems.push(`${dir}: ${message(e)}`)
        }
        if (!readonly) cache.set(cacheKey, result)
        if (result.record && (await exists(metaDir(dir))) && (await exists(legacyMetaDir(dir)))) {
          problems.push(
            fmt(
              '{0}：同時存在 .morph 與舊版 .media-viewer，目前以 .morph 為準，舊資料夾保留未刪',
              dir
            )
          )
        }
        progress.visited++
        if (progress.visited % 20 === 0) ex.progress({ ...progress })
      }
      const row: FolderRow = {
        rowId: createHash('sha256').update(`${p.projectId}\0${cacheKey}`).digest('hex'),
        projectId: p.projectId,
        path: dir,
        name: path.basename(dir) || dir,
        depth,
        ...result,
        stopped,
        duplicate: false,
        readonly,
        boundary,
        structural: p.depth.mode === 'exact' && depth !== p.depth.level,
      }
      structure.push(row)
      if (!row.structural) rows.push(row)
      if (probeError) return []
      if (insideAppBundle(dir)) {
        problems.push(fmt('{0}：在 App 裡面，受保護，不往下讀', dir))
        return []
      }
      if (boundary) {
        problems.push(
          fmt(
            '{0}: {1} {2}，內部不寫入{3}',
            dir,
            boundary.engines.join('/'),
            boundary.state === 'root' ? fmt('遊戲根') : fmt('疑似遊戲'),
            row.structural ? fmt('；未達顯示深度') : ''
          )
        )
        // R-510: the inside of a game or tool is never scanned, not even read-only.
        return []
      }
      if ((!p.scanAll && depth >= p.depth.level) || ex.cancelled) return []
      if (looked.unread) {
        problems.push(`${dir}: ${looked.unread}`)
        progress.errors++
      }
      if (!looked.inside) return []
      row.contents = looked.inside.contents
      for (const name of looked.inside.links) {
        problems.push(fmt('{0}: 略過連結', path.join(dir, name)))
      }
      return looked.inside.folders.map((name) => ({
        dir: path.join(dir, name),
        depth: depth + 1,
        readonly,
      }))
    }
    const pending: ScanEntry[] = [{ dir: linked.root, depth: 1 }]
    // Eight independent directories at most; complete in-flight writes on cancellation.
    while (pending.length && !ex.cancelled) {
      pending.push(...(await Promise.all(pending.splice(0, 8).map(walk))).flat())
    }
  }
  if (ex.hide && !ex.ended) {
    const dirs = [...cache]
      .filter(([dir, value]) => value.record && !ex.hiddenKnown.has(dir))
      .map(([dir]) => dir)
    const failures = await hideDirectories(dirs)
    const failed = new Set(failures.map((f) => keyPath(f.dir)))
    for (const dir of dirs) if (!failed.has(keyPath(dir))) ex.hiddenKnown.add(dir)
    for (const failure of failures) {
      problems.push(fmt('{0}: 設定隱藏屬性失敗，下次掃描重試：{1}', failure.dir, failure.error))
      progress.errors++
    }
  }
  const ids = new Map<string, Set<string>>()
  for (const [dir, value] of cache) {
    if (value.record) {
      ids.set(value.record.folderId, new Set([...(ids.get(value.record.folderId) ?? []), dir]))
    }
  }
  for (const row of structure) {
    if (row.record && (ids.get(row.record.folderId)?.size ?? 0) > 1) {
      row.duplicate = true
      row.error = '重複 ID：暫停寫入，確認搬移或將副本分配新 ID'
    }
  }
  progress.active = false
  progress.cancelled = ex.cancelled
  ex.progress({ ...progress })
  ex.state = {
    projects,
    rows,
    structure,
    problems,
    progress,
  }
  return ex.snapshot()
}

// Navigation is read-only: missing records are reported, never initialized here.
export async function visit(ex: Library, rowId: string) {
  const row = ex.row(rowId)
  const root = ex.linked(row.projectId).root
  await safePath(root, row.path)
  if (
    row.readonly ||
    (await ex.protectedAncestor(row.path)) ||
    (ex.state.structure ?? []).some(
      (r) =>
        r.projectId === row.projectId &&
        r.path !== row.path &&
        r.boundary &&
        within(r.path, row.path)
    )
  ) {
    throw new Error('這是遊戲裡面的資料夾，受保護，不能加資訊')
  }
  if (row.stopped) throw new Error('此資料夾尚未建立資料或已停止記錄')
  let record: FolderRecord
  try {
    record = await readFolder(row.path)
  } catch (e) {
    if (missing(e)) throw new Error('此資料夾尚未建立資料，請先明確重新掃描或建立記錄')
    throw e
  }
  if (row.record && record.folderId !== row.record.folderId) {
    throw new Error('目前位置已是另一資料夾，請重新掃描')
  }
  if (row.error || row.duplicate) throw new Error(row.error ?? '記錄需要復原')
  row.record = record
  const saved = record.details?.boundary
  const judged = saved?.state !== 'not-game'
  let looked: Awaited<ReturnType<typeof scanFolder>> = {}
  // Set only once the folder could be judged: after an error the row keeps the protection it had.
  let boundary: FolderRow['boundary']
  try {
    const sources = keyPath(row.path) !== keyPath(root)
    const detect = judged && saved?.state !== 'root'
    if (detect || !judged) {
      looked = await scanFolder(row.path, { detect, sources, list: !judged || !saved })
    }
    const detected = judged ? (looked.found ?? saved) : undefined
    if (detected) {
      boundary = { ...detected, state: saved?.state === 'root' ? 'root' : 'candidate' }
    }
  } catch (error) {
    if (!(error instanceof GameProbeLimit)) throw error
    boundary = { state: 'candidate', engines: [], evidence: [error.message] }
  }
  row.boundary = boundary
  if (row.boundary) {
    const beneath = (item: FolderRow) =>
      item.projectId === row.projectId &&
      keyPath(item.path) !== keyPath(row.path) &&
      within(row.path, item.path)
    // A root visit must honor the same stopping rule as scan() (R-510: always). Do not expose
    // internal placeholders, including stale descendants from an earlier scan.
    ex.state.structure = (ex.state.structure ?? ex.state.rows).filter((item) => !beneath(item))
    ex.state.rows = ex.state.rows.filter((item) => !beneath(item))
    return ex.snapshot()
  }
  const structure = ex.state.structure ?? ex.state.rows
  if (looked.unread) throw new Error(looked.unread)
  for (const name of looked.inside?.folders ?? []) {
    const dir = path.join(row.path, name)
    if (structure.some((r) => r.projectId === row.projectId && keyPath(r.path) === keyPath(dir))) {
      continue
    }
    await safePath(root, dir)
    let childRecord: FolderRecord | undefined
    let error: string | undefined
    if (!row.boundary) {
      try {
        childRecord = await readFolder(dir)
      } catch (e) {
        if (!missing(e)) error = message(e)
      }
    }
    const duplicate =
      !!childRecord &&
      structure.some(
        (r) => r.record?.folderId === childRecord!.folderId && keyPath(r.path) !== keyPath(dir)
      )
    structure.push({
      rowId: createHash('sha256')
        .update(`${row.projectId}\0${keyPath(dir)}`)
        .digest('hex'),
      projectId: row.projectId,
      path: dir,
      name,
      depth: row.depth + 1,
      record: childRecord,
      error: duplicate ? '重複 ID：請先處理副本' : error,
      duplicate,
      stopped: false,
      readonly: !!row.boundary,
    })
  }
  ex.state.structure = structure
  return ex.snapshot()
}
