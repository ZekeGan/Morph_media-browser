import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, removeTestRoot, reportFailure, resizeApp } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-718: a project opens at once when the browser's code is there; while it is held back, the grey shape of the
// folders stands in, and only after a moment.
const shots = path.join(testBase, 'shot')
await fs.mkdir(shots, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'project-open-ui-'))
const media = path.join(root, 'Library')
const local = path.join(root, 'local')
for (const name of ['A1', 'A2', 'A3']) await fs.mkdir(path.join(media, name), { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, { name: 'Open', scanAll: true, depth: { mode: 'through', level: 2 } })

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 900 })
const project = page.getByRole('button', { name: '開啟專案 Open', exact: true }).first()
const skeleton = page.locator('.toolbar-skeleton')
let passed = false
try {
  await project.waitFor()
  let release = () => {}
  const held = new Promise<void>((done) => (release = done))
  await page.route('**/BrowseWorkspace*.js', async (route) => {
    await held
    await route.continue()
  })
  await page.reload()
  await project.waitFor()
  // Right after the click nothing shows, then the skeleton does; no line of text at any time.
  const opacity = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('[aria-label="開啟專案 Open"]')!.click()
    await new Promise((done) => setTimeout(done, 100))
    return getComputedStyle(document.querySelector('.cards-skeleton')!).opacity
  })
  assert.equal(opacity, '0', 'a short wait shows nothing')
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.cards-skeleton')!).opacity === '1'
  )
  assert.equal(await page.getByText('載入內容…').count(), 0)
  for (const theme of ['dark', 'glass', 'paper']) {
    await page.evaluate((name) => document.documentElement.setAttribute('data-theme', name), theme)
    await page.screenshot({ path: path.join(shots, 'project-open-' + theme + '.png') })
  }
  await resizeApp(app, { width: 900, height: 700 })
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the skeleton fits a narrow window'
  )
  await page.screenshot({ path: path.join(shots, 'project-open-narrow.png') })
  release()
  await page.locator('.folder-card').first().waitFor()
  assert.equal(await page.locator('.cards-skeleton,.toolbar-skeleton').count(), 0)

  // The code is there now: opening again goes past the skeleton of the page.
  await page.unroute('**/BrowseWorkspace*.js')
  await page.reload()
  await project.waitFor()
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((entry) => entry.name.includes('BrowseWorkspace'))
  )
  await page.waitForTimeout(1000)
  const shown = await page.evaluate(async () => {
    // R-826: its shape may stand there unseen while the page comes in; it waits a moment before it shows.
    let seen = false
    document.querySelector<HTMLElement>('[aria-label="開啟專案 Open"]')!.click()
    while (!document.querySelector('.folder-card')) {
      await new Promise((done) => requestAnimationFrame(done))
      const shape = document.querySelector('.toolbar-skeleton')
      seen ||= !!shape && getComputedStyle(shape).opacity !== '0'
    }
    return seen
  })
  assert.equal(shown, false, 'no skeleton when the code is ready')
  assert.equal(await skeleton.count(), 0)
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS opening a project: straight in when ready, the skeleton when it takes a while. ' + root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
