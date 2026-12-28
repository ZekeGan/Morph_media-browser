import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, resizeApp } from './support/app'
import { tinyPng } from './support/archive-fixture'
import { folderFile, projectFile } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'media-scope-'))
const media = path.join(root, 'Media')
const local = path.join(root, 'local')
for (const folder of ['A', 'B']) {
  await fs.mkdir(path.join(media, folder), { recursive: true })
  for (const name of ['001.png', '002.png']) {
    await fs.writeFile(path.join(media, folder, name), tinyPng)
  }
}
await fs.writeFile(path.join(media, 'root.png'), tinyPng)
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Media scope',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
const snapshot = library.snapshot()
const project = snapshot.projects[0].project!
const originals = new Map<string, Buffer>()
for (const row of snapshot.structure ?? snapshot.rows) {
  originals.set(folderFile(row.path), await fs.readFile(folderFile(row.path)))
  for (const name of await fs.readdir(row.path)) {
    if (name.endsWith('.png')) {
      originals.set(path.join(row.path, name), await fs.readFile(path.join(row.path, name)))
    }
  }
}
originals.set(
  projectFile(media, project.projectId),
  await fs.readFile(projectFile(media, project.projectId))
)
const store = new WorkspaceStore(local, ['zh-TW'])
await store.init()
await store.update({ action: 'appearance', theme: 'glass', locale: 'zh-TW' }, [project.projectId])
const errors: string[] = []
const { app, page } = await launchApp(local, errors)
// R-556: scope and source grouping live inside the media toolbar's "檢視選項" Popover, with a quick-dismiss pill when active.
const mediaOptions = () =>
  page.locator('.mixed-media-toolbar').getByRole('button', { name: '檢視選項', exact: true })
const openOptions = async () => {
  if (!(await page.getByRole('switch', { name: '包含子資料夾', exact: true }).isVisible())) {
    await mediaOptions().click()
    await page.getByRole('switch', { name: '包含子資料夾', exact: true }).waitFor()
  }
}
const closeOptions = async () => {
  if (await page.getByRole('switch', { name: '包含子資料夾', exact: true }).isVisible()) {
    await mediaOptions().click()
    await page
      .getByRole('switch', { name: '包含子資料夾', exact: true })
      .waitFor({ state: 'hidden' })
  }
}
const scopeSwitch = () => page.getByRole('switch', { name: '包含子資料夾', exact: true })
const groupSwitch = () => page.getByRole('switch', { name: '依來源分組', exact: true })
const grouped = async () => {
  await openOptions()
  await groupSwitch().check()
  await closeOptions()
}
const layout = async (name: string) => {
  await page
    .getByRole('radiogroup', { name: '檔案展示方式', exact: true })
    .getByText(name, { exact: true })
    .click()
}
try {
  await resizeApp(app, { width: 1500, height: 950 })
  await page.getByRole('button', { name: '開啟專案 Media scope', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.media-thumbnail').waitFor()
  await openOptions()
  assert.equal(await scopeSwitch().isChecked(), false)
  assert.equal(await page.locator('.media-thumbnail').count(), 1)
  await scopeSwitch().check()
  await closeOptions()
  await page.waitForFunction(() => document.querySelectorAll('.media-thumbnail').length === 5)
  // R-556: active scope shows a quick-dismiss pill beside the type filters.
  await page.getByRole('button', { name: '取消包含子資料夾', exact: true }).waitFor()
  // R-486: the sort button orders the files by one field and a direction (name, ascending, until it is changed).
  const fileNames = () =>
    page
      .locator('.media-thumbnail')
      .evaluateAll((nodes) =>
        nodes.map((node) => (node.getAttribute('title') ?? '').split(/[\\/]/).pop()!)
      )
  const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' })
  await page.getByRole('button', { name: '排序：名稱 ↑', exact: true }).click()
  await page.getByRole('menuitem', { name: '由大到小（↓）', exact: true }).click()
  await page.getByRole('button', { name: '排序：名稱 ↓', exact: true }).waitFor()
  const down = await fileNames()
  assert.deepEqual(
    down,
    [...down].sort((a, b) => collator.compare(b, a))
  )
  await page.getByRole('button', { name: '排序：名稱 ↓', exact: true }).click()
  await page.getByRole('menuitem', { name: '由小到大（↑）', exact: true }).click()
  await page.getByRole('button', { name: '排序：名稱 ↑', exact: true }).waitFor()
  const up = await fileNames()
  assert.deepEqual(up, [...up].sort(collator.compare))
  await grouped()
  for (const view of ['瀑布流', '縮圖', '列表']) {
    await layout(view)
    await page.locator('.gallery-source-header').first().waitFor()
    assert.equal(await page.locator('.gallery-source-header').count(), 3)
    const a = page
      .locator('.gallery-source-header')
      .filter({ has: page.getByText('A', { exact: true }) })
    // Files that leave fade for a moment (R-792).
    const files = (count: number) =>
      page.waitForFunction(
        (wanted) => document.querySelectorAll('.media-thumbnail').length === wanted,
        count
      )
    await a.locator('button[aria-expanded]').click()
    await files(3)
    await a.locator('button[aria-expanded]').click()
    await files(5)
  }
  // Grouping is by source folder: dismissing the scope pill turns off grouping and disables it in the popover;
  // including subfolders again brings the grouping back.
  await page.getByRole('button', { name: '取消包含子資料夾', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.media-thumbnail').length === 1)
  assert.equal(await page.locator('.gallery-source-header').count(), 0)
  await openOptions()
  assert.equal(await groupSwitch().isChecked(), false)
  assert.equal(await groupSwitch().isDisabled(), true)
  await scopeSwitch().check()
  await page.locator('.gallery-source-header').first().waitFor()
  assert.equal(await groupSwitch().isChecked(), true)
  await closeOptions()
  const sourcePath = path.join(media, 'A') + '/001.png'
  await page
    .locator('.media-thumbnail')
    .filter({ hasText: '001.png' })
    .filter({ has: page.locator('small') })
    .evaluateAll((nodes, title) => {
      if (!nodes.some((node) => node.getAttribute('title') === title)) {
        throw new Error('Missing source identity')
      }
    }, sourcePath)
  await page
    .locator('.media-thumbnail')
    .and(page.locator('[title=' + JSON.stringify(sourcePath) + ']'))
    .click()
  await page.locator('.media-viewer-shell .is-active').waitFor()
  await page.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  // R-559: when "Include subfolders" is active, image viewer browses all 5 filtered images across subfolders continuously.
  assert.equal(await page.locator('.media-queue-scroll button').count(), 5)
  // Close the overlay queue drawer before clicking the right third of the stage (the drawer overlays the right 280px).
  await page.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  await page.locator('.media-queue-slot:not(.queue-open)').waitFor({ state: 'attached' })
  // R-559: clicking the right/left third of the image viewer turns to the next/previous image.
  const stage = page.locator('.media-viewer-shell .reader-stage')
  const box = await stage.boundingBox()
  assert.ok(box)
  const beforeCounter = (
    await page.locator('.media-viewer-shell .reader-page-total').innerText()
  ).trim()
  await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.5)
  await page.waitForFunction(
    (prev) =>
      document.querySelector('.media-viewer-shell .reader-page-total')?.textContent?.trim() !==
      prev,
    beforeCounter
  )
  await page.mouse.click(box.x + box.width * 0.15, box.y + box.height * 0.5)
  await page.waitForFunction(
    (prev) =>
      document.querySelector('.media-viewer-shell .reader-page-total')?.textContent?.trim() ===
      prev,
    beforeCounter
  )
  // R-721: on and straight back again stays back, whenever the second press comes.
  const undone = await page.evaluate(async () => {
    const total = () =>
      document.querySelector('.media-viewer-shell .reader-page-total')?.textContent?.trim()
    const key = (name: string) =>
      document
        .querySelector('.media-viewer-shell .reader-stage')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name, bubbles: true }))
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
    const first = total()
    const late: number[] = []
    for (let delay = 1; delay <= 60; delay++) {
      key('ArrowRight')
      const until = performance.now() + delay
      while (performance.now() < until) {
        await wait(0)
      }
      key('ArrowLeft')
      await wait(120)
      if (total() !== first) {
        late.push(delay)
        key('ArrowLeft')
        await wait(300)
      }
    }
    return { late, back: total() === first }
  })
  assert.deepEqual(undone, { late: [], back: true })
  // The viewer's queue follows the list's order: sorted from large to small, 002 comes before 001 (R-486).
  await page.getByRole('button', { name: '退出閱讀器', exact: true }).click()
  await page.locator('.media-viewer-shell').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '排序：名稱 ↑', exact: true }).click()
  await page.getByRole('menuitem', { name: '由大到小（↓）', exact: true }).click()
  await page.getByRole('button', { name: '排序：名稱 ↓', exact: true }).waitFor()
  await page
    .locator('.media-thumbnail')
    .and(page.locator('[title=' + JSON.stringify(sourcePath) + ']'))
    .click()
  await page.locator('.media-viewer-shell .is-active').waitFor()
  await page.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  const queued = await page
    .locator('.media-queue-scroll button')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? ''))
  assert.ok(
    queued.findIndex((t) => t.includes('002.png')) < queued.findIndex((t) => t.includes('001.png'))
  )
  await page.getByRole('button', { name: '退出閱讀器', exact: true }).click()
  await page.locator('.media-viewer-shell').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '排序：名稱 ↓', exact: true }).click()
  await page.getByRole('menuitem', { name: '由小到大（↑）', exact: true }).click()
  await page.getByRole('button', { name: '排序：名稱 ↑', exact: true }).waitFor()
  await page
    .locator('.media-thumbnail')
    .and(page.locator('[title=' + JSON.stringify(sourcePath) + ']'))
    .click()
  await page.locator('.media-viewer-shell .is-active').waitFor()
  await page.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  await page.getByRole('button', { name: '退出閱讀器', exact: true }).click()
  await page.locator('.media-viewer-shell').waitFor({ state: 'detached' })
  assert.equal((await page.locator('.breadcrumb-current').innerText()).trim(), 'Media')
  await page.getByRole('button', { name: '取消包含子資料夾', exact: true }).waitFor()
  assert.equal(await page.locator('.media-thumbnail').count(), 5)
  // The panel's own back button is hidden while the center is visible; read its state from the DOM.
  assert.equal(
    await page.locator('.folder-panel-header button[aria-label="返回"]').isDisabled(),
    true
  )
  await page.screenshot({ path: path.join(root, 'grouped.png') })
  await fs.mkdir(path.resolve('.test-output', 'shot'), { recursive: true })
  await page.screenshot({ path: path.resolve('.test-output', 'shot', 'r488-file-toolbar.png') })
  // Scope, layout and grouping are remembered per project after leaving and reopening it.
  await page.getByRole('button', { name: '返回首頁', exact: true }).click()
  await page.getByRole('button', { name: '開啟專案 Media scope', exact: true }).first().click()
  await page.locator('.media-thumbnail').first().waitFor()
  await page.getByRole('button', { name: '取消包含子資料夾', exact: true }).waitFor()
  assert.equal(await page.locator('.gallery-source-header').count(), 3)
  assert.equal(await page.locator('.media-thumbnail').count(), 5)
  await page
    .locator('.gallery-source-header')
    .filter({ has: page.getByText('B', { exact: true }) })
    .getByRole('button', { name: '前往資料夾 B', exact: true })
    .click()
  await page.waitForFunction(
    () => document.querySelector('.breadcrumb-current')?.textContent?.trim() === 'B'
  )
  await page.waitForFunction(() => !document.querySelector('.gallery-loading'))
  const divider = await page
    .getByRole('separator', { name: '調整資料夾內容寬度', exact: true })
    .boundingBox()
  assert.ok(divider)
  await page.mouse.move(divider.x + 2, divider.y + 50)
  await page.mouse.down()
  await page.mouse.move(divider.x + 102, divider.y + 50, { steps: 5 })
  await page.mouse.up()
  await resizeApp(app, { width: 700, height: 780 })
  assert.ok(
    await page
      .locator('.mixed-media-toolbar')
      .evaluate((node) => node.scrollWidth <= node.clientWidth + 1)
  )
  await layout('縮圖')
  await page.screenshot({ path: path.join(root, 'narrow.png') })
  for (const [file, bytes] of originals) {
    if (file === folderFile(path.join(media, 'A'))) {
      const before = JSON.parse(bytes.toString())
      const after = JSON.parse(await fs.readFile(file, 'utf8'))
      assert.equal(after.folderId, before.folderId)
      delete after.revision
      delete before.revision
      delete after.details?.reading
      if (after.details && Object.keys(after.details).every((key) => key === 'schemaVersion')) {
        delete after.details
      }
      assert.deepEqual(after, before)
    } else assert.deepEqual(await fs.readFile(file), bytes)
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS current/descendant scope, source grouping in all presentations, duplicate filenames and source-only viewer queue, return-state/history and explicit source navigation. ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error(root)
  throw error
} finally {
  await closeApp(app)
}
