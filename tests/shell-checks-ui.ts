// R-333 / R-360 / R-483 / R-531 / R-534 / R-545:
// Consolidated shell, panel preview, layout breadcrumb, problems dialog, and uncaught error recovery checks in one session.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  closeApp,
  launchApp,
  openLayoutConfig,
  removeTestRoot,
  reportFailure,
  windowBox,
} from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'shell-checks-ui-'))
const local = path.join(root, 'local')

const peekMedia = path.join(root, 'PeekLib')
await fs.mkdir(path.join(peekMedia, 'A'), { recursive: true })

const problemsMedia = path.join(root, 'ProblemsLib')
await fs.mkdir(path.join(problemsMedia, 'Game A', 'Game_Data'), { recursive: true })
await fs.writeFile(path.join(problemsMedia, 'Game A', 'Game.exe'), 'x')

const previewMedia = path.join(root, 'Games')
for (const name of ['Game A', 'Game B']) {
  await fs.mkdir(path.join(previewMedia, name), { recursive: true })
  await fs.writeFile(path.join(previewMedia, name, 'readme.txt'), 'x')
}
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9X8AAAAASUVORK5CYII=',
  'base64'
)
// R-566: work with direct media + auxiliary subfolder, and a pure volume series.
await fs.mkdir(path.join(previewMedia, 'Artbook', 'Extras'), { recursive: true })
for (const n of ['01.png', '02.png', '03.png']) {
  await fs.writeFile(path.join(previewMedia, 'Artbook', n), png)
}
for (const vol of ['Vol.1', 'Vol.2']) {
  await fs.mkdir(path.join(previewMedia, 'Series', vol), { recursive: true })
  for (const n of ['01.png', '02.png', '03.png']) {
    await fs.writeFile(path.join(previewMedia, 'Series', vol, n), png)
  }
}

const crumbsMedia = path.join(root, 'Library')
for (const dir of ['Artist/Album', 'Other/Single']) {
  await fs.mkdir(path.join(crumbsMedia, dir), { recursive: true })
}
await fs.writeFile(path.join(crumbsMedia, 'Artist', 'Album', '01.mp3'), 'not audio')

const library = new Library(local, undefined, false)
await library.init()
await library.create(peekMedia, { name: 'Peek', depth: { mode: 'through', level: 2 } })
await library.create(problemsMedia, { name: 'Problems', depth: { mode: 'through', level: 2 } })
// The same folder in a second project: its candidate is listed and counted once (R-832).
await library.create(problemsMedia, { name: 'Overlap', depth: { mode: 'through', level: 2 } })
await library.create(previewMedia, {
  name: 'Preview',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
await library.create(crumbsMedia, {
  name: 'Crumbs',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
let passed = false
try {
  // 0. The title bar drags the window (R-715), but never as a region of WebView2: that is some 30 native windows.
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((node) => getComputedStyle(node).getPropertyValue('app-region') === 'drag')
        .map((node) => node.className)
    ),
    []
  )
  const press = (selector: string) =>
    page.locator(selector).first().dispatchEvent('mousedown', { button: 0, detail: 2 })
  assert.equal((await windowBox(app)).maximized, false)
  await press('.titlebar .search-launcher')
  await page.waitForTimeout(300)
  assert.equal((await windowBox(app)).maximized, false, 'a button in the title bar is no handle')
  for (const maximized of [true, false]) {
    await press('.titlebar')
    const until = Date.now() + 5000
    while ((await windowBox(app)).maximized !== maximized) {
      assert.ok(Date.now() < until, 'a double click on the title bar: maximized ' + maximized)
      await page.waitForTimeout(50)
    }
  }

  // 1. Sidebar hover peek (R-333 / R-360).
  await page.getByRole('button', { name: '切換專案欄', exact: true }).click()
  const slot = page.locator('.sidebar-slot')
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')?.getAttribute('data-open') === 'false'
  )
  assert.equal(await slot.getAttribute('data-peek'), 'false')
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')!.getBoundingClientRect().width === 0
  )
  await page.mouse.move(2, 500)
  await page.mouse.move(1, 520)
  await page.waitForTimeout(400)
  assert.equal(await slot.getAttribute('data-peek'), 'false', 'the left edge does not open it')
  assert.equal(await page.locator('.sidebar-edge').count(), 0)
  const toggle = page.getByRole('button', { name: '切換專案欄', exact: true })
  const before = await page
    .locator('.desktop-body > .center-pane, .project-workspace, .home-page')
    .first()
    .boundingBox()
  await toggle.hover()
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')?.getAttribute('data-peek') === 'true'
  )
  assert.ok((await page.locator('.project-sidebar').boundingBox())!.width > 150)
  const after = await page
    .locator('.desktop-body > .center-pane, .project-workspace, .home-page')
    .first()
    .boundingBox()
  assert.equal(Math.round(after!.x), Math.round(before!.x), 'the page does not move')
  await page.keyboard.press('Escape')
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')?.getAttribute('data-peek') === 'false'
  )
  const closed = await page
    .locator('.desktop-body > .center-pane, .project-workspace, .home-page')
    .first()
    .boundingBox()
  assert.equal(
    Math.round(closed!.x),
    Math.round(before!.x),
    'the page does not move when it closes'
  )
  await page.mouse.move(900, 500)
  await toggle.hover()
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')?.getAttribute('data-peek') === 'true'
  )
  await page.getByRole('button', { name: '開啟專案 Peek', exact: true }).first().click()
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')?.getAttribute('data-peek') === 'false'
  )
  assert.equal(await slot.getAttribute('data-open'), 'false')
  await page.mouse.move(900, 500)
  await toggle.hover()
  assert.equal(await page.getByRole('button', { name: '固定展開專案欄', exact: true }).count(), 0) // ui-names: ignore
  // Re-open sidebar for the remaining sub-tests.
  await toggle.click()
  await page.waitForFunction(
    () => document.querySelector('.sidebar-slot')?.getAttribute('data-open') === 'true'
  )

  // R-790: a sidebar group folds away, its arrow turns, and it unfolds again.
  const group = page.locator('.sidebar-section[data-group-id="unclassified"]')
  await group.getByRole('button', { name: '收合 未分類', exact: true }).click()
  await group.locator('.section-projects').waitFor({ state: 'detached' })
  assert.equal(await group.locator('.ui-fold-arrow[data-open]').count(), 0)
  await group.getByRole('button', { name: '展開 未分類', exact: true }).click()
  await group.locator('.section-projects .sidebar-project').first().waitFor()
  assert.equal(await group.locator('.ui-fold-arrow[data-open]').count(), 1)

  // 2. Problems dialog: candidate games are confirmed without counting as problems.
  await page.getByRole('button', { name: '開啟專案 Problems', exact: true }).first().click()
  await page.locator('.project-workspace').waitFor()
  await page.waitForFunction(
    () => document.querySelector('.status-problems')?.textContent === '沒有問題'
  )
  await page.getByRole('button', { name: '查看待確認項目', exact: true }).click()
  const problemsDialog = page.getByRole('dialog', { name: '問題與復原', exact: true })
  await problemsDialog.getByText('待確認的遊戲', { exact: true }).waitFor()
  const pendingFilter = problemsDialog.getByRole('button', { name: /^待確認/ })
  assert.equal(await pendingFilter.getAttribute('aria-pressed'), 'true')
  assert.equal(await pendingFilter.locator('.problems-filter-count').textContent(), '1')
  assert.equal(await problemsDialog.locator('.problems-row').count(), 1)
  assert.deepEqual(await problemsDialog.locator('.problems-project-tag').allTextContents(), [
    'Problems',
    'Overlap',
  ])
  const evidenceToggle = problemsDialog.getByRole('button', { name: '偵測依據（1）', exact: true })
  await evidenceToggle.click()
  assert.equal(await evidenceToggle.getAttribute('aria-expanded'), 'true')
  await problemsDialog
    .getByRole('button', { name: /^確認為遊戲/ })
    .first()
    .click()
  await problemsDialog.getByText('待確認的遊戲', { exact: true }).waitFor({ state: 'detached' })
  await problemsDialog.getByText('目前沒有需要處理的問題。').waitFor()
  await problemsDialog.getByRole('button', { name: /遊戲資料夾的保護提示/ }).click()
  const notesText = (await problemsDialog.textContent()) ?? ''
  assert.ok(!notesText.includes('{1}') && !notesText.includes('\u001e'), notesText)
  await page.keyboard.press('Escape')
  await problemsDialog.waitFor({ state: 'hidden' })

  // 3. Single-click panel preview & R-534 double-click leaf work expands full-width details.
  await page.getByRole('button', { name: '開啟專案 Preview', exact: true }).first().click()
  const card = (name: string) =>
    page
      .locator('.folder-card')
      .filter({ has: page.locator('.cell-name').getByText(name, { exact: true }) })
  const title = () => page.locator('.folder-panel-header strong')
  const crumb = async () => (await page.locator('.toolbar-nav').innerText()).replace(/\s+/g, ' ')
  await card('Game B').waitFor()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('.folder-panel-header strong')?.textContent === 'Games'
  )
  await card('Game B').click()
  await page.waitForFunction(
    () => document.querySelector('.folder-panel-header strong')?.textContent === 'Game B'
  )
  assert.match(await crumb(), /^Games\b/)
  assert.doesNotMatch(await crumb(), /Game B/, 'the center did not enter the folder')
  await card('Game A').click()
  await page.waitForFunction(
    () => document.querySelector('.folder-panel-header strong')?.textContent === 'Game A'
  )
  assert.doesNotMatch(await crumb(), /Game A/)
  await card('Game A').click()
  await page.waitForFunction(
    () => document.querySelector('.folder-panel-header strong')?.textContent === 'Games'
  )
  await card('Game A').click()
  await page.waitForFunction(
    () => document.querySelector('.folder-panel-header strong')?.textContent === 'Game A'
  )
  await page.keyboard.press('Escape')
  await page.waitForFunction(
    () => document.querySelector('.folder-panel-header strong')?.textContent === 'Games'
  )
  await card('Game B').dblclick()
  await page.locator('.project-workspace.content-expanded').waitFor()
  assert.equal((await title().innerText()).trim(), 'Game B')
  await page.keyboard.press('Escape')
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })

  // Full-screen expand/collapse motion:
  // 1) Half-open -> expand keeps .center-pane at its half-open width (overlay, no reflow).
  await page.waitForFunction(() => !document.querySelector('.content-panel-slot[data-unfolding]'))
  const halfCenterWidth = await page.evaluate(() =>
    Math.round(document.querySelector('.center-pane')!.getBoundingClientRect().width)
  )
  await page.getByRole('button', { name: '放大內容區', exact: true }).click()
  await page.locator('.project-workspace.content-expanded').waitFor()
  const expandedCenterWidth = await page.evaluate(() =>
    Math.round(document.querySelector('.center-pane')!.getBoundingClientRect().width)
  )
  assert.ok(
    Math.abs(expandedCenterWidth - halfCenterWidth) <= 2,
    `expected center-pane width to stay stable during overlay expand (${halfCenterWidth} vs ${expandedCenterWidth})`
  )
  await page.getByRole('button', { name: '還原內容區', exact: true }).click()
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })
  await page.waitForFunction(() => !document.querySelector('.content-panel-slot[data-unfolding]'))

  // 2) Panel closed -> double-click opens full-screen instantaneously, Escape closes instantaneously without sliding;
  //    clicking 還原內容區 instead restores to half-open.
  await page.getByRole('button', { name: '關閉資料夾內容', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('.content-panel-slot')?.getAttribute('data-open') === 'false'
  )
  // The cards are still on their way to their new places while the panel closes.
  await page.waitForFunction(
    () =>
      !document
        .querySelector('.project-workspace')!
        .getAnimations({ subtree: true })
        .some((animation) => animation.playState === 'running')
  )
  await card('Game B').dblclick()
  await page.locator('.project-workspace.content-expanded').waitFor()
  // Escape returns directly to closed panel without a width transition flash.
  await page.evaluate(() => {
    const slot = document.querySelector('.content-panel-slot')!
    ;(window as unknown as { __panelTransitionStarted?: boolean }).__panelTransitionStarted = false
    slot.addEventListener(
      'transitionstart',
      (e) => {
        if (e.target === slot && (e as TransitionEvent).propertyName === 'width') {
          ;(window as unknown as { __panelTransitionStarted?: boolean }).__panelTransitionStarted =
            true
        }
      },
      { once: true }
    )
  })
  await page.keyboard.press('Escape')
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })
  await page.waitForFunction(
    () => document.querySelector('.content-panel-slot')?.getAttribute('data-open') === 'false'
  )
  assert.equal(
    await page.evaluate(
      () => (window as unknown as { __panelTransitionStarted?: boolean }).__panelTransitionStarted
    ),
    false,
    'closing full-screen back to hidden panel must not animate width'
  )
  // Double-click from closed -> click 還原內容區 -> returns to half-open (not closed).
  await card('Game B').dblclick()
  await page.locator('.project-workspace.content-expanded').waitFor()
  await page.getByRole('button', { name: '還原內容區', exact: true }).click()
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })
  await page.waitForFunction(() => !document.querySelector('.content-panel-slot[data-unfolding]'))
  assert.equal(
    await page.locator('.content-panel-slot').getAttribute('data-open'),
    'true',
    'clicking restore from double-click full-screen should return to half-open panel'
  )

  // R-566: in step-by-step view (default for new projects), a work holding direct media + auxiliary subfolder
  // expands full-width, while a pure volume series without direct media drills down into its subfolders.
  await card('Artbook').dblclick()
  await page.locator('.project-workspace.content-expanded').waitFor()
  assert.equal((await title().innerText()).trim(), 'Artbook')
  await page.keyboard.press('Escape')
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })

  await card('Series').dblclick()
  await card('Vol.1').waitFor()
  assert.equal(await page.locator('.project-workspace.content-expanded').count(), 0)

  // R-566: in "all works" view, double-clicking a volume series expands full-width.
  await page.locator('[aria-label="展示內容"]').getByText('所有作品', { exact: true }).click()
  await card('Series').waitFor()
  await card('Series').dblclick()
  await page.locator('.project-workspace.content-expanded').waitFor()
  assert.equal((await title().innerText()).trim(), 'Series')
  await page.keyboard.press('Escape')
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })

  // 4. Layout config breadcrumb (R-483 / R-545).
  await page.getByRole('button', { name: '開啟專案 Crumbs', exact: true }).first().click()
  await page.getByRole('navigation', { name: '資料夾路徑' }).getByText('Library').waitFor()
  await page.locator('.folder-card').filter({ hasText: 'Artist' }).first().dblclick()
  await page.getByRole('navigation', { name: '資料夾路徑' }).getByText('Artist').waitFor()
  await card('Album').waitFor()
  await openLayoutConfig(page)
  const layoutDialog = page.getByRole('dialog', { name: '版面配置' })
  await layoutDialog.waitFor()
  await layoutDialog.locator('.layout-config-single-hint').waitFor()
  assert.equal(
    await layoutDialog
      .getByRole('button', { name: '依層級', exact: true })
      .getAttribute('aria-expanded'),
    'false'
  )
  const item = (name: string) =>
    layoutDialog
      .locator('.layout-config-item')
      .filter({ has: page.getByText(name, { exact: true }) })
  const crumbs = layoutDialog.getByRole('navigation', { name: '清單從哪個資料夾開始' })
  await item('Album').first().waitFor()
  assert.equal(await item('Other').count(), 0, 'the list starts at the folder being browsed')
  assert.equal((await crumbs.innerText()).replace(/\s+/g, ' '), 'Library \\ Artist')
  await crumbs.getByRole('button', { name: 'Library', exact: true }).click()
  await item('Other').first().waitFor()
  await item('Album').first().waitFor()
  assert.equal(await layoutDialog.isVisible(), true)
  await crumbs.locator('[aria-current="page"]').getByText('Library').waitFor()
  await page.screenshot({ path: path.join(base, 'shot', 'r483-layout-breadcrumb.png') })
  await layoutDialog.getByRole('button', { name: '取消' }).click()
  await layoutDialog.waitFor({ state: 'hidden' })
  await openLayoutConfig(page)
  await item('Album').first().waitFor()
  assert.equal(await item('Other').count(), 0)
  await layoutDialog.getByRole('button', { name: '取消' }).click()
  await layoutDialog.waitFor({ state: 'hidden' })

  assert.deepEqual(errors, [])

  // 5. Uncaught failure toast with technical detail; AbortError stays quiet.
  await page.evaluate(() => {
    void Promise.reject(new Error("EPERM: operation not permitted, open 'C:\\data\\a.json'"))
  })
  const toast = page.locator('.app-toasts [role=alert]')
  await toast.waitFor()
  assert.match(await toast.innerText(), /沒有權限完成這個操作/)
  assert.match(await toast.innerText(), /沒有設為唯讀/)
  await toast.getByText('技術細節').click()
  assert.match(await toast.innerText(), /EPERM: operation not permitted/)
  await toast.getByRole('button').first().click()
  await toast.waitFor({ state: 'detached' })
  await page.evaluate(() => {
    void Promise.reject(new DOMException('The operation was aborted', 'AbortError'))
  })
  await page.waitForTimeout(400)
  assert.equal(await toast.count(), 0)

  passed = true
  console.log(
    'PASS shell checks (sidebar peek, problems, panel preview, layout breadcrumb, error recovery). ' +
      root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
