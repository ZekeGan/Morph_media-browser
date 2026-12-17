import path from 'node:path'

import { coreOperation } from './core'
import { message, resolveMetaDir, safePath } from './files'

// R-632: the hidden attribute, which Node cannot read or set (rust/core/src/hidden.rs).

// A network share that no longer answers must not hold up a listing or a scan for good.
function inTime<T>(answer: Promise<T>, ms: number, text: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(text)), ms)
    answer.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

export async function hiddenFileNames(directory: string): Promise<Set<string>> {
  if (process.platform !== 'win32') return new Set()
  const names = coreOperation<string[]>('hiddenNames', { path: path.resolve(directory) })
  return new Set(await inTime(names, 15000, '讀取隱藏屬性逾時'))
}

// One request must not hold up a listing for long.
const HIDE_BATCH = 200

export async function hideDirectories(dirs: string[]): Promise<{ dir: string; error: string }[]> {
  if (process.platform !== 'win32' || !dirs.length) return []
  const failures: { dir: string; error: string }[] = []
  const paths: string[] = []
  for (const dir of dirs) {
    try {
      const meta = await resolveMetaDir(dir)
      await safePath(dir, meta)
      paths.push(path.resolve(meta))
    } catch (error) {
      failures.push({ dir, error: message(error) })
    }
  }
  for (let at = 0; at < paths.length; at += HIDE_BATCH) {
    const batch = paths.slice(at, at + HIDE_BATCH)
    try {
      const hiding = coreOperation<{ path: string; error: string }[]>('hideFolders', {
        paths: batch,
      })
      const reported = await inTime(hiding, 30000, '設定隱藏屬性逾時')
      failures.push(
        ...reported.map((item) => ({ dir: path.dirname(item.path), error: item.error }))
      )
    } catch (error) {
      failures.push(...batch.map((meta) => ({ dir: path.dirname(meta), error: message(error) })))
    }
  }
  return failures
}
