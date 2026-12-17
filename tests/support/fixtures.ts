// Shared test data builders for unit and UI tests (R-583).
// Reduces boilerplate for creating temp workspaces under .test-output, writing sample PNG/files, and initializing Library.
import fs from 'node:fs/promises'
import path from 'node:path'

import { Library } from '../../src/backend/library'
import { removeTestRoot, withoutFlush } from './app'
import { testBase } from './test-base'

export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9X8AAAAASUVORK5CYII=',
  'base64'
)

export async function makeTestRoot(prefix: string) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, `${prefix}-`))
  return {
    root,
    media: path.join(root, 'Media'),
    local: path.join(root, 'local'),
    cleanup: () => removeTestRoot(root),
  }
}

export async function seedFolders(
  media: string,
  folders: Record<string, string[] | Record<string, string | Buffer>>
) {
  await fs.mkdir(media, { recursive: true })
  for (const [folder, files] of Object.entries(folders)) {
    const dir = path.join(media, folder)
    await fs.mkdir(dir, { recursive: true })
    if (Array.isArray(files)) {
      for (const file of files) {
        const target = path.join(dir, file)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, file.endsWith('.png') ? TINY_PNG : 'x')
      }
    } else {
      for (const [file, content] of Object.entries(files)) {
        const target = path.join(dir, file)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, content)
      }
    }
  }
}

export async function createTestLibrary(
  local: string,
  media: string,
  options: { name?: string; level?: number; scanAll?: boolean } = {}
) {
  const library = new Library(local, undefined, false)
  await library.init()
  const created = await withoutFlush(() =>
    library.create(media, {
      name: options.name ?? 'Test',
      scanAll: options.scanAll ?? true,
      depth: { mode: 'through', level: options.level ?? 1 },
    })
  )
  return { library, created }
}
