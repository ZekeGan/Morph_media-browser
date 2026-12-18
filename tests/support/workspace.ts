// The controlled folder of a test with its library and explorer, opened and closed in one place (R-651).
//   const root = await testFolder(t, 'name')
//   const lib = await openLibrary(root)
//   const explorer = openExplorer(root, lib, { choose: async () => file })
// When the test ends, the explorers are closed and then the folder goes: Windows will not delete an open file.
import fs from 'node:fs/promises'
import path from 'node:path'

import type { WorkspacePrefs } from '../../src/shared/workspace'

import { coreOperation } from '../../src/backend/core'
import { type DesktopOperations, Explorer } from '../../src/backend/explorer'
import { Library } from '../../src/backend/library'
import { testBase } from './test-base'

const base = testBase
const opened = new Map<string, Explorer[]>()

export async function testFolder(
  t: { after: (fn: () => Promise<void>) => void },
  name: string
): Promise<string> {
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, name + '-'))
  opened.set(root, [])
  t.after(async () => {
    for (const explorer of opened.get(root)!) await explorer.close()
    opened.delete(root)
    const target = await fs.realpath(root)
    if (!target.startsWith(base + path.sep)) throw new Error('Unsafe cleanup')
    await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return root
}

// Its local data is in <root>/local.
export async function openLibrary(root: string): Promise<Library> {
  const library = new Library(path.join(root, 'local'), undefined, false)
  await library.init()
  return library
}

// What `desktop` leaves out does nothing.
export function openExplorer(
  root: string,
  library: Library,
  desktop: Partial<DesktopOperations> = {}
): Explorer {
  const explorer = new Explorer(library, library.userData, {
    choose: async () => undefined,
    open: async () => {},
    launch: async () => {},
    thumbnail: async () => Buffer.from('thumbnail'),
    ...desktop,
  })
  opened.get(root)!.push(explorer)
  return explorer
}

// The names directly in a folder that have the Hidden or System attribute (rust/core/src/hidden.rs).
export const hiddenNames = async (dir: string) =>
  new Set(await coreOperation<string[]>('hiddenNames', { path: path.resolve(dir) }))

// A settings package as another computer would have exported it.
export const settingsPackage = (prefs: Partial<WorkspacePrefs>) => ({
  kind: 'media-viewer.settings' as const,
  schemaVersion: 1 as const,
  exportedAt: new Date().toISOString(),
  prefs,
})
