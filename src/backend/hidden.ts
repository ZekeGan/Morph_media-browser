import path from 'node:path'

import { coreOperation } from './core'

// R-632: the hidden attribute, which Node cannot read or set (rust/core/src/hidden.rs).

// A network share that no longer answers must not hold up a listing for good.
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
