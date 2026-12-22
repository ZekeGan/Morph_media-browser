import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-699: the program tells the window only what is new; what the page puts together from it is the whole snapshot the
// program has, after every kind of change, when answers overtake each other, and after the page was loaded again.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'snapshot-news-ui-'))
const media = path.join(root, 'Shelf')
const local = path.join(root, 'local')
for (const name of ['A', 'B/C', 'D/E/F']) {
  await fs.mkdir(path.join(media, name), { recursive: true })
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, { name: 'News', depth: { mode: 'through', level: 3 } })

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 News', exact: true }).first().waitFor()
  await page.waitForFunction(async () => {
    const { snapshot } = await window.media.request({ action: 'snapshot' })
    return !snapshot.progress.active && snapshot.rows.length > 0
  })
  // Sends a request, then compares what the page holds with the whole of it. Answers the kinds of the parts it was sent.
  const step = (name: string, request?: Record<string, unknown>, of?: string) =>
    page.evaluate(
      async ({ name, request, of }) => {
        const { invoke } = (window as any).__TAURI__.core
        const plain = ({ generation: _, ...rest }: any) => rest
        // The same keys in the same order, so that the texts can be compared.
        const text = (value: unknown): string =>
          JSON.stringify(value, (_, item) =>
            item && typeof item === 'object' && !Array.isArray(item)
              ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
              : item
          )
        const api: any = of === undefined ? window.media : window.explorer
        if (request) {
          const { snapshot } = await window.media.request({ action: 'snapshot' })
          const row = snapshot.structure!.find((row) => row.name === of)
          const more = row && { rowId: row.rowId, revision: row.record?.revision }
          const answer = await api.request(
            request.action === 'visit' ? { ...request, rowId: row!.rowId } : { ...more, ...request }
          )
          if (!answer.snapshot) throw new Error(`${name}: no snapshot`)
        }
        const [held, whole] = [
          await window.media.request({ action: 'snapshot' }),
          await invoke('library_request', { request: { action: 'snapshot' }, since: null }),
        ]
        if (whole.snapshot.from !== null) throw new Error(`${name}: not the whole`)
        const structure = whole.snapshot.structure
        const expected = {
          projects: whole.snapshot.projects.map((item: any) => item.project),
          rows: structure.filter((item: any) => item.listed).map((item: any) => item.row),
          structure: structure.map((item: any) => item.row),
          problems: whole.snapshot.problems,
          progress: whole.snapshot.progress,
        }
        return { same: text(plain(held.snapshot)) === text(expected), rows: expected.rows.length }
      },
      { name, request, of }
    )
  const same = async (name: string, request?: Record<string, unknown>, of?: string) => {
    const { same } = await step(name, request, of)
    assert.ok(same, `${name}: the page holds what the program has`)
  }
  await same('start')
  await same('visit', { action: 'visit' }, 'D')
  await same('visit deeper', { action: 'visit' }, 'E')
  await same('kind', { action: 'folderKind', kind: 'book' }, 'A')
  await fs.mkdir(path.join(media, 'Added'))
  await fs.rm(path.join(media, 'B', 'C'), { recursive: true })
  await same('scan', { action: 'scan', onlyChanged: true })
  await same('nothing new', { action: 'scan', onlyChanged: true })

  // What one opened folder costs on the way: nothing but the parts that changed.
  const parts = await page.evaluate(async () => {
    const core = (window as any).__TAURI__.core
    const { snapshot } = await window.media.request({ action: 'snapshot' })
    const row = snapshot.structure!.find((row) => row.name === 'A')!
    const first = await core.invoke('library_request', {
      request: { action: 'snapshot' },
      since: null,
    })
    const answer = await core.invoke('explorer_request', {
      request: { action: 'visit', rowId: row.rowId },
      since: first.snapshot.version,
    })
    return answer.snapshot.structure.filter((part: unknown) => !Array.isArray(part)).length
  })
  assert.equal(parts, 0, 'opening an unchanged folder sends no folder again')

  // The page's version is behind what the program last told: all of it comes.
  await same('after an answer the page never saw')

  // Several at once: whichever answer comes first, the newest one is what counts.
  await page.evaluate(async () => {
    const { snapshot } = await window.media.request({ action: 'snapshot' })
    const rows = snapshot.structure!.filter((row) => row.record)
    const all = await Promise.all(
      rows.map((row) => window.explorer.request({ action: 'visit', rowId: row.rowId }))
    )
    const last = Math.max(...all.map((answer) => answer.snapshot!.generation!))
    const { snapshot: now } = await window.media.request({ action: 'snapshot' })
    if (now.generation! <= last) throw new Error('generation went back')
  })
  await same('several at once')

  await page.reload()
  await page.getByRole('button', { name: '開啟專案 News', exact: true }).first().waitFor()
  await same('page loaded again')
  assert.deepEqual(errors, [])
  passed = true
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
