// R-654: opens the app once before the UI tests and waits until its start screen lists a project, then closes it.
// The first start after a build (or after the computer sat idle) reads the program, Node and WebView2 from a cold
// disk: it took 2.5 s more after the window was there, and tests that ran first waited out their 15 s there.
// scripts/run-ui-tests.mjs runs this; its failure is only reported, the tests run anyway.
import fs from 'node:fs/promises'
import path from 'node:path'

import { Library } from '../../src/backend/library'
import { closeApp, launchApp, removeTestRoot } from './app'
import { testBase } from './test-base'

const started = Date.now()
const root = await fs.mkdtemp(path.join(testBase, 'warm-up-'))
const media = path.join(root, 'Media')
const local = path.join(root, 'local')
await fs.mkdir(media, { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Warm up',
  scanAll: true,
  depth: { mode: 'through', level: 1 },
})
const { app, page } = await launchApp(local, [])
try {
  await page
    .getByRole('button', { name: '開啟專案 Warm up', exact: true })
    .first()
    .waitFor({ timeout: 60_000 })
} finally {
  await closeApp(app)
}
await removeTestRoot(root)
console.log(`The app started once in ${((Date.now() - started) / 1000).toFixed(1)} s.`)
