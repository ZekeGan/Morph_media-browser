import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'

import { Library } from '../src/backend/library'
import { closeApp } from './support/app'

const base = path.resolve('.test-output')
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
const env = Object.fromEntries(
  Object.entries({ ...process.env, MEDIA_VIEWER_TEST_DATA: local }).filter(
    (entry): entry is [string, string] => entry[1] !== undefined
  )
)
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env, timeout: 30000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15000)
await page.evaluate('window.__name=(target)=>target')
const button = (name: string) => page.getByRole('button', { name, exact: true })
try {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.setMinimumSize(500, 400)
    w.setBounds({ width: 1440, height: 900 })
  })
  await button('開啟專案 Toolbar').first().click()
  // One refresh control lives in the top bar next to the application settings; the old rescan / panel buttons are gone.
  assert.equal(await button('重新整理').count(), 1)
  assert.equal(await page.locator('.titlebar').getByRole('button', { name: '重新整理' }).count(), 1)
  assert.equal(await button('重新掃描').count(), 0)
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
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 560, height: 900 })
  )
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
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1440, height: 900 })
  )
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
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  await page.locator('.workspace-toolbar').getByText('檔案總覽', { exact: true }).click()
  await page.locator('.workspace-file-scope [aria-label="檔案總覽範圍設定"]').waitFor()
  // R-402, R-446: the first time the scope switch opens (in a popover still appearing), the chosen item is marked by
  // its own background; the sliding indicator, which was measured too early, is not drawn.
  await page.locator('.workspace-file-scope [aria-label="檔案總覽範圍設定"]').click()
  await page.getByRole('radiogroup', { name: '檔案總覽範圍' }).waitFor()
  const mark = await page.evaluate(() => {
    const group = document.querySelector('[aria-label="檔案總覽範圍"]')!
    const indicator = group.querySelector('.mantine-SegmentedControl-indicator')
    const active = group.querySelector('.mantine-SegmentedControl-label[data-active]')!
    return {
      indicator: indicator ? getComputedStyle(indicator).display : 'none',
      mark: getComputedStyle(active, '::before').display,
    }
  })
  assert.deepEqual(mark, { indicator: 'none', mark: 'block' }, 'the chosen item is marked itself')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.file-overview .file-overview-toolbar').count(), 0)
  assert.equal(await button('檢視選項').count(), 0)
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 700, height: 760 })
  )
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
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) {
      w.removeAllListeners('close')
      w.webContents.on('will-prevent-unload', (e) => e.preventDefault())
    }
  })
  await closeApp(app)
}
