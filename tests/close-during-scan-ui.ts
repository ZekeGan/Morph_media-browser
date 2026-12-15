import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { Library } from '../src/backend/library'
import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'

// R-618: closing the window while a scan runs (the one started on coming back to the window) cancels the scan, lets
// the records already being written finish, then closes; it used to refuse with "operation in progress".
const base = path.resolve('.test-output')
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'close-during-scan-ui-'))
const media = path.join(root, 'Media')
const local = path.join(root, 'local')
await fs.mkdir(media, { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Closing',
  scanAll: false,
  depth: { mode: 'through', level: 2 },
})
// Folders without a record yet, so the scan writes one into each and takes long enough to close in the middle. They
// are made once the window is open: starting the app scans too, before the window appears.
const count = 2000
const folders = Array.from({ length: count }, (_, i) =>
  path.join(media, `f_${String(i).padStart(4, '0')}`)
)
const recorded = async () => {
  let n = 0
  for (const dir of folders) {
    const file = path.join(dir, '.morph', 'folder.json')
    const found = await fs.stat(file).then(
      () => true,
      () => false
    )
    if (found) n++
  }
  return n
}

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
let passed = false
let closed = false
try {
  await page.getByRole('button', { name: '開啟專案 Closing', exact: true }).first().click()
  for (const dir of folders) await fs.mkdir(dir)
  // Coming back to the window starts a scan; it is skipped while the page is busy, so ask until records appear.
  const started = Date.now()
  while ((await recorded()) === 0) {
    assert.ok(Date.now() - started < 15000, 'the scan never started writing records')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const exited = app.waitForEvent('close', { timeout: 20000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await exited
  closed = true
  const done = await recorded()
  assert.ok(
    done < count,
    `the scan ended before the close (${done}/${count}), so nothing was cut short`
  )
  const leftovers: string[] = []
  for (const dir of folders) {
    const meta = path.join(dir, '.morph')
    const names = await fs.readdir(meta).catch(() => [] as string[])
    if (names.some((name) => name.endsWith('.tmp'))) leftovers.push(dir)
    if (names.includes('folder.json')) {
      JSON.parse(await fs.readFile(path.join(meta, 'folder.json'), 'utf8'))
    } else if (
      names.length ||
      (await fs.stat(meta).then(
        () => true,
        () => false
      ))
    ) {
      leftovers.push(meta)
    }
  }
  assert.deepEqual(leftovers, [], 'the close left half-written records behind')
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    `PASS closing during a scan cancels it and closes (${done}/${count} recorded). ${root}`
  )
} catch (error) {
  if (!closed) await reportFailure(page, root)
  throw error
} finally {
  if (!closed) await closeApp(app)
  if (passed) await removeTestRoot(root)
}
