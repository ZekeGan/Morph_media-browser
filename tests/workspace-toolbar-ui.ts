import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, resizeApp } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'toolbar-ui-'))
const media = path.join(root, 'Media')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'Child', 'Sub', 'Deep', 'Leaf'), { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Toolbar',
  scanAll: true,
  depth: { mode: 'through', level: 5 },
})
const original = await fs.readFile(path.join(media, '.morph', 'folder.json'))
const { app, page } = await launchApp(local, [])
const button = (name: string) => page.getByRole('button', { name, exact: true })
try {
  await resizeApp(app, { width: 1440, height: 900 })
  await button('開啟專案 Toolbar').first().click()
  // One refresh control lives in the top bar next to the application settings; the old rescan / panel buttons are gone.
  assert.equal(await button('重新整理').count(), 1)
  assert.equal(await page.locator('.titlebar').getByRole('button', { name: '重新整理' }).count(), 1)
  assert.equal(await button('重新掃描').count(), 0)
  // Coming back to the window rescans. Closing one of the app's own questions ("start this game?") does not, although
  // WebView2 then reports the focus lost and back within a millisecond (R-638).
  const scansAfter = (away: number) =>
    page.evaluate(async (away) => {
      const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
      const request = window.media.request
      let scans = 0
      window.media.request = (sent) => {
        if (sent.action === 'scan') scans++
        return request(sent)
      }
      window.dispatchEvent(new Event('blur'))
      if (away) await pause(away)
      window.dispatchEvent(new Event('focus'))
      await pause(300)
      window.media.request = request
      return scans
    }, away)
  await page.locator('.folder-card').first().waitFor()
  assert.equal(await scansAfter(0), 0)
  assert.equal(await scansAfter(500), 1)
  // R-547: at root on a wide window, navigation merges into the main toolbar (no separate breadcrumb bar).
  assert.equal(await page.locator('.toolbar-nav').count(), 1)
  // R-578: deeper down the path stays in the toolbar. Where it fits, every folder is a button of its own, side by
  // side without overlapping; only when it does not fit do the folders after the root fold into a "…" menu.
  const enter = async (name: string) => {
    await page.locator('.folder-card').filter({ hasText: name }).first().dblclick()
    await page.waitForFunction(
      (name) => document.querySelector('.breadcrumb-current')?.textContent?.trim() === name,
      name
    )
  }
  await enter('Child')
  await enter('Sub')
  await enter('Deep')
  assert.equal(await page.locator('.workspace-toolbar').count(), 1)
  const crumbPath = page.getByRole('navigation', { name: '資料夾路徑' })
  const more = crumbPath.getByRole('button', { name: '完整路徑', exact: true })
  // The cards opened the right panel on the way; with it closed the whole path fits.
  await button('關閉資料夾內容').click()
  await page.locator('.content-panel-slot[data-open="true"]').waitFor({ state: 'detached' })
  await crumbPath.getByRole('button', { name: 'Child', exact: true }).waitFor()
  assert.equal(await more.count(), 0)
  const boxes = await crumbPath
    .locator('.breadcrumb-link, .breadcrumb-current')
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()))
  for (let i = 1; i < boxes.length; i++) {
    assert.ok(boxes[i - 1].right <= boxes[i].left + 0.5, 'path names do not overlap')
  }
  await resizeApp(app, { width: 560, height: 900 })
  // Too narrow: the folders fold away while the current one stays; clicking it lists the whole path.
  await crumbPath.getByRole('button', { name: 'Child', exact: true }).waitFor({ state: 'detached' })
  const current = crumbPath.locator('.breadcrumb-current')
  assert.ok((await current.boundingBox())!.width >= 30, 'the current folder stays readable')
  await page.screenshot({
    path: 'C:/Users/User/AppData/Local/Temp/claude/bab1d416634e6735/47a74f13-5e12-4bfe-8206-8c08a87d2328/scratchpad/r578-narrow-deep.png',
  })
  await current.click()
  for (const name of ['Media', 'Child', 'Sub', 'Deep']) {
    await page.getByRole('menuitem', { name, exact: true }).waitFor()
  }
  await page.getByRole('menuitem', { name: 'Child', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('.breadcrumb-current')?.textContent?.trim() === 'Child'
  )
  await resizeApp(app, { width: 1440, height: 900 })
  await crumbPath.getByRole('button', { name: 'Media', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('.breadcrumb-current')?.textContent?.trim() === 'Media'
  )
  // Clicking the cards on the way opened the right panel; the checks below start without it.
  const closePanel = button('關閉資料夾內容')
  if (await closePanel.isVisible()) await closePanel.click()
  await page.locator('.content-panel-slot[data-open="true"]').waitFor({ state: 'detached' })
  // Display settings live in one View Options popover button instead of a permanent row; no pagination bar or pageSize input (R-600).
  assert.equal(await page.locator('.card-inline-controls').count(), 0)
  assert.equal(await page.locator('.browse-pagination').count(), 0)
  await button('檢視選項').click()
  await page.locator('.card-inline-controls').waitFor()
  assert.equal(await page.getByLabel('每列卡片數', { exact: true }).count(), 1)
  await button('檢視選項').click()
  await page.locator('.card-inline-controls').waitFor({ state: 'detached' })
  await page.locator('.center-mode').getByText('表格', { exact: true }).click()
  await button('檢視選項').click()
  await page.getByRole('checkbox', { name: '目前路徑', exact: true }).uncheck()
  assert.equal(
    await page.getByRole('checkbox', { name: '資料夾名稱', exact: true }).isDisabled(),
    true
  )
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.folder-table th').filter({ hasText: '目前路徑' }).count(), 0)
  await page
    .locator('.folder-table th')
    .filter({ hasText: '資料夾名稱' })
    .dragTo(page.locator('.folder-table th').filter({ hasText: '層級' }), {
      targetPosition: { x: 2, y: 8 },
    })
  assert.equal(await page.locator('.folder-table th').count(), 2)
  // R-500: a column follows its resizer while dragged and keeps the width when let go.
  const levelHead = page.locator('.folder-table th').filter({ hasText: '層級' })
  const headWidth = async () => (await levelHead.boundingBox())!.width
  const before = await headWidth()
  const grip = (await levelHead.locator('.column-resizer').boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2 + 60, grip.y + grip.height / 2, { steps: 4 })
  await page.waitForFunction(
    (width) =>
      [...document.querySelectorAll<HTMLElement>('.folder-table th')]
        .find((th) => th.textContent?.includes('層級'))!
        .getBoundingClientRect().width >
      width + 40,
    before
  )
  await page.mouse.up()
  await page.waitForTimeout(200)
  assert.ok((await headWidth()) > before + 40)
  await page.keyboard.press('Alt+Enter')
  await page.locator('.folder-panel-dock-settings').waitFor()
  // R-783: the toolbar and the header of the panel end in one line, which goes on over the resizer between them.
  const bars = () =>
    page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
      const line = (selector: string, pseudo?: string) => {
        const style = getComputedStyle(document.querySelector(selector)!, pseudo)
        return [style.height, style.borderBottomWidth, style.borderBottomColor].join(' ')
      }
      const toolbar = box('.workspace-toolbar')
      const header = box('.folder-panel-header')
      return {
        bottoms: [toolbar.bottom, header.bottom],
        gap: header.left - toolbar.right - box('.panel-resizer').width,
        lines: [
          line('.workspace-toolbar'),
          line('.folder-panel-header'),
          line('.panel-resizer', '::before'),
        ],
      }
    })
  // The panel slides in first (R-778).
  await page.waitForFunction(() => !document.querySelector('[data-sliding]'))
  const ownTheme = await page.evaluate(() => document.documentElement.dataset.theme!)
  for (const theme of ['dark', 'glass', 'paper']) {
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme)
    const { bottoms, gap, lines } = await bars()
    assert.equal(bottoms[0], bottoms[1], theme)
    assert.ok(Math.abs(gap) < 0.5, theme + ', the line has no hole: ' + gap)
    assert.equal(new Set(lines).size, 1, theme + ': ' + lines.join(' / '))
  }
  await page.evaluate((name) => (document.documentElement.dataset.theme = name), ownTheme)
  await resizeApp(app, { width: 900, height: 900 })
  await page.waitForFunction(() => innerWidth <= 900)
  const narrow = (await bars()).bottoms
  assert.equal(narrow[0], narrow[1], '900 px')
  await resizeApp(app, { width: 1440, height: 900 })
  await page.waitForFunction(() => innerWidth > 1100)
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  await page.locator('.workspace-toolbar').getByText('檔案總覽', { exact: true }).click()
  await page.locator('.workspace-file-scope [aria-label="檔案總覽範圍設定"]').waitFor()
  // R-402, R-446: the first time the scope switch opens (in a popover still appearing), the mark is in its place: it
  // lies inside the chosen item and is not measured.
  await page.locator('.workspace-file-scope [aria-label="檔案總覽範圍設定"]').click()
  await page.getByRole('radiogroup', { name: '檔案總覽範圍' }).waitFor()
  const mark = await page.evaluate(() => {
    const active = document.querySelector('[aria-label="檔案總覽範圍"] .ui-segment[data-active]')!
    const own = active.getBoundingClientRect()
    const mark = active.querySelector('.ui-mark')!.getBoundingClientRect()
    return [mark.left - own.left, mark.width - own.width]
  })
  assert.ok(
    mark.every((off) => Math.abs(off) < 1),
    'the mark covers the chosen item: ' + mark
  )
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.file-overview .file-overview-toolbar').count(), 0)
  assert.equal(await button('檢視選項').count(), 0)
  await resizeApp(app, { width: 700, height: 760 })
  // R-578: in a narrow window the toolbar stays one row; the switches fold into one menu, nothing is cut off.
  await page.getByRole('button', { name: '瀏覽方式', exact: true }).waitFor()
  const bar = (await page.locator('.workspace-toolbar').boundingBox())!
  assert.ok(bar.height < 56, 'one row: ' + bar.height)
  const settings = (await button('目前資料夾設定').boundingBox())!
  assert.ok(settings.x + settings.width <= bar.x + bar.width, 'the last button is not cut off')
  await page.screenshot({ path: path.join(root, 'narrow.png') })
  assert.ok((await page.locator('.workspace-file-tools').boundingBox())!.width < 700)
  assert.deepEqual(await fs.readFile(path.join(media, '.morph', 'folder.json')), original)
  console.log(
    'PASS: inline CARD controls, TABLE visibility, accessible setting shortcut, theme headers and top file controls. Artifacts: ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error(root)
  throw error
} finally {
  await closeApp(app)
}
