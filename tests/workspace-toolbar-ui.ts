import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, resizeApp } from './support/app'
import { projectFile } from './support/files'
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
const created = await library.create(media, {
  name: 'Toolbar',
  scanAll: true,
  depth: { mode: 'through', level: 5 },
})
const savedProject = projectFile(media, created.projects[0].projectId)
const original = await fs.readFile(path.join(media, '.morph', 'folder.json'))
const { app, page } = await launchApp(local, [])
const button = (name: string) => page.getByRole('button', { name, exact: true })
try {
  await resizeApp(app, { width: 1440, height: 900 })
  await button('開啟專案 Toolbar').first().click()
  await page.locator('.workspace-toolbar').waitFor()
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
  // R-812: whatever is shown, and however wide the window is, the switch of the views stays in its place.
  const views = page.locator('[aria-label="展示內容"]')
  const chooseView = async (name: string) => {
    if (await views.isVisible()) {
      const mode = page.locator('.center-mode').getByText(name, { exact: true })
      const isMode = ['卡片', '表格', '樹狀圖'].includes(name)
      await (isMode ? mode : views.getByText(name, { exact: true })).click()
      return
    }
    await button('瀏覽方式').click()
    await page.getByRole('menuitem', { name, exact: true }).click()
    await page.locator('.mantine-Menu-dropdown').waitFor({ state: 'hidden' })
  }
  // Read once it has been the same for a few frames.
  const switchLeft = () =>
    page.evaluate(async () => {
      let left = NaN
      for (let frame = 0, same = 0; frame < 120 && same < 4; frame++) {
        await new Promise((done) => requestAnimationFrame(done))
        const shown = [...document.querySelectorAll('.content-switch, .toolbar-views-menu')].find(
          (node) => node.getBoundingClientRect().width
        )!
        const now = shown.getBoundingClientRect().left
        same = now === left ? same + 1 : 0
        left = now
      }
      return left
    })
  for (const width of [1440, 900, 700, 560]) {
    await resizeApp(app, { width, height: 900 })
    await page.waitForFunction((most) => innerWidth <= most && innerWidth > most - 100, width)
    await chooseView('逐層瀏覽')
    const lefts: Record<string, number> = {}
    for (const name of ['表格', '樹狀圖', '卡片', '檔案總覽']) {
      await chooseView(name)
      await page
        .locator(
          {
            表格: '.folder-table',
            樹狀圖: '.tree-canvas',
            卡片: '.folder-card',
            檔案總覽: '.file-overview',
          }[name]!
        )
        .first()
        .waitFor()
      lefts[name] = await switchLeft()
    }
    const all = Object.values(lefts)
    assert.ok(
      Math.max(...all) - Math.min(...all) < 0.5,
      width + ' px, the switch stays: ' + JSON.stringify(lefts)
    )
    // The controls not in use are neither announced nor reached.
    assert.equal(await page.getByRole('radiogroup', { name: '瀏覽模式', exact: true }).count(), 0)
    await chooseView('逐層瀏覽')
    await page.locator('.folder-card').first().waitFor()
    assert.equal(await page.getByRole('textbox', { name: '檔案類型', exact: true }).count(), 0)
    assert.equal(
      await page.evaluate(() => {
        const unused = document.querySelector<HTMLElement>('.toolbar-set[inert] button')!
        unused.focus()
        return document.activeElement === unused
      }),
      false,
      'an unused control takes no focus'
    )
  }
  await resizeApp(app, { width: 1440, height: 900 })
  await page.waitForFunction(() => innerWidth > 1300)
  // The table does not use card layouts: its button stays, says why and opens nothing.
  await chooseView('表格')
  await page.locator('.folder-table').waitFor()
  assert.equal(await button('版面').getAttribute('aria-disabled'), 'true')
  // With the keyboard: focus that comes from a script shows no tooltip.
  await button('檢視選項').focus()
  await page.keyboard.press('Shift+Tab')
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    '版面',
    'the keyboard still reaches it'
  )
  await page.getByText('表格不使用卡片版面', { exact: true }).waitFor()
  await page.keyboard.press('Enter')
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)))
  assert.equal(await page.locator('.layout-popover').count(), 0)
  await chooseView('卡片')
  await page.locator('.folder-card').first().waitFor()

  // R-811: another view is one step. Every change of the page is looked at, not only what was painted.
  await page.evaluate(() => {
    const seen = { views: [] as string[], marks: 0, places: [] as string[] }
    ;(window as any).__seen = seen
    const look = () => {
      const view = document.querySelector<HTMLElement>('.content-switch [data-active]')?.dataset
        .value
      if (view && seen.views.at(-1) !== view) seen.views.push(view)
    }
    new MutationObserver(look).observe(document.querySelector('.center-pane')!, {
      attributes: true,
      childList: true,
      subtree: true,
    })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      if (this.matches('.content-switch .ui-mark')) {
        seen.marks++
        seen.places.push(
          String((animation.effect as KeyframeEffect).getKeyframes()[0]?.transform ?? '')
        )
      }
      return animation
    }
  })
  const seen = () =>
    page.evaluate(() => {
      const state = (window as any).__seen
      const { views, marks, places } = state
      Object.assign(state, { views: [], marks: 0, places: [] })
      return { views, marks, places } as { views: string[]; marks: number; places: string[] }
    })
  const isShown = (name: string) =>
    page
      .getByRole('radiogroup', { name: '展示內容', exact: true })
      .getByRole('radio', { name, exact: true, checked: true })
      .waitFor()
  await chooseView('檔案總覽')
  await isShown('檔案總覽')
  await page.locator('.file-overview').waitFor()
  await seen()
  await chooseView('所有作品')
  await isShown('所有作品')
  await page.locator('.folder-card').first().waitFor()
  const oneStep = await seen()
  // The page may still change in the view that is left, before the click arrives.
  if (oneStep.views[0] === 'files') oneStep.views.shift()
  assert.deepEqual(oneStep.views, ['works'], 'nothing is shown on the way')
  assert.equal(oneStep.marks, 1, 'the mark travels once')

  // R-825: how the folders are shown never changes which are listed.
  const works = await page.locator('.folder-card .cell-name').allTextContents()
  assert.ok(works.length)
  await chooseView('表格')
  await page.locator('.folder-table tbody tr').first().waitFor()
  await isShown('所有作品')
  assert.equal(await page.locator('.folder-table tbody tr').count(), works.length)
  const modes = page.getByRole('radiogroup', { name: '瀏覽模式', exact: true })
  const tree = modes.getByRole('radio', { name: '樹狀圖', exact: true })
  assert.ok(await tree.isDisabled(), 'the tree has no works to list')
  await modes.locator('[data-value="TREE"]').hover()
  await page.getByText('樹狀圖顯示整個階層，請先切換到「逐層瀏覽」', { exact: true }).waitFor()
  await page.keyboard.press('Control+3')
  await isShown('所有作品')
  await chooseView('卡片')
  await page.locator('.folder-card').first().waitFor()
  await isShown('所有作品')
  await chooseView('逐層瀏覽')
  await isShown('逐層瀏覽')
  await chooseView('樹狀圖')
  await page.locator('.tree-canvas').waitFor()
  await isShown('逐層瀏覽')
  // From the tree the works come as cards, from the table as a table.
  await chooseView('所有作品')
  await page.locator('.folder-card').first().waitFor()
  await chooseView('表格')
  await chooseView('逐層瀏覽')
  await chooseView('所有作品')
  await isShown('所有作品')
  await page.locator('.folder-table').waitFor()
  await chooseView('卡片')
  await page.locator('.folder-card').first().waitFor()

  // R-811: a choice made while the mark travels goes on from where the mark is, not from the end of its way.
  const turned = await page.evaluate(async () => {
    const root = document.querySelector('.content-switch')!
    const choose = async (value: string) => {
      root.querySelector<HTMLInputElement>(`[data-value="${value}"] input`)!.click()
      await new Promise((done) => setTimeout(done))
    }
    const mark = () => root.querySelector('.ui-mark')!
    for (let frame = 0; frame < 60 && mark().getAnimations().length; frame++) {
      await new Promise((done) => requestAnimationFrame(done))
    }
    await choose('files')
    // Held at a quarter of its way, so that the moment does not depend on how fast the computer is.
    const [running] = mark().getAnimations()
    running.pause()
    running.currentTime = 45
    const drawn = mark().getBoundingClientRect().left
    await choose('step')
    const next = mark().getAnimations()[0]
    next.pause()
    next.currentTime = 0
    return { drawn, from: mark().getBoundingClientRect().left }
  })
  assert.ok(Math.abs(turned.drawn - turned.from) < 1, 'goes on from its place: ' + turned.from)
  await isShown('逐層瀏覽')

  // Saved as step by step, so that choosing all works below is something to save.
  for (let tries = 0; ; tries++) {
    const saved = JSON.parse(await fs.readFile(savedProject, 'utf8'))
    if (saved.cardView?.works === false) break
    assert.ok(tries < 100, 'step by step was not saved')
    await page.waitForTimeout(50)
  }

  // R-811: the choice is saved in the background. While that save waits, everything can be used, and the view chosen
  // last stays, also when a folder is selected and visited on the way.
  await page.locator('.sort-menu-button:enabled').waitFor()
  await page.evaluate(() => {
    const hold = { saving: 0, release: () => {} }
    ;(window as any).__hold = hold
    const released = new Promise<void>((done) => (hold.release = done))
    const request = window.media.request
    window.media.request = async (sent) => {
      if (sent.action === 'saveProject') {
        hold.saving++
        await released
      }
      return request(sent)
    }
  })
  await chooseView('所有作品')
  await isShown('所有作品')
  await page.waitForFunction(() => (window as any).__hold.saving > 0)
  // The save is still held, so a toolbar it disables would stay disabled.
  await page.waitForFunction(
    () =>
      !document.querySelector(
        ':is(.toolbar-left, .toolbar-right) :is([data-disabled], :disabled:not([data-off] > input))'
      )
  )
  const last = await page.evaluate(async () => {
    const root = document.querySelector('.content-switch')!
    for (const value of ['files', 'step', 'works', 'files', 'step', 'files', 'works']) {
      root.querySelector<HTMLInputElement>(`[data-value="${value}"] input`)!.click()
      await new Promise((done) => requestAnimationFrame(done))
    }
    return root.querySelector<HTMLInputElement>('input:checked')!.value
  })
  assert.equal(last, 'works', 'the last of quick clicks')
  await page.evaluate(() => (window as any).__hold.release())
  let stored: { cardView?: { works?: boolean } } = {}
  for (let round = 0; round < 100 && !stored.cardView?.works; round++) {
    await page.waitForTimeout(50)
    // The file is replaced while it is saved.
    stored = JSON.parse(await fs.readFile(savedProject, 'utf8').catch(() => '{}'))
  }
  assert.equal(stored.cardView?.works, true, 'the view is saved')
  await isShown('所有作品')
  // With a folder selected the files view goes there, and a click right after still wins.
  await chooseView('逐層瀏覽')
  await page.locator('.folder-card').filter({ hasText: 'Child' }).first().click()
  await page.locator('.folder-card.selected').waitFor()
  await page.locator('.sort-menu-button:enabled').waitFor()
  await page.evaluate(async () => {
    const root = document.querySelector('.content-switch')!
    for (const value of ['files', 'works']) {
      root.querySelector<HTMLInputElement>(`[data-value="${value}"] input`)!.click()
      await new Promise((done) => requestAnimationFrame(done))
    }
  })
  await page.locator('.sort-menu-button:enabled').waitFor()
  await isShown('所有作品')
  assert.equal(await page.locator('.file-overview').count(), 0)
  await chooseView('逐層瀏覽')
  await crumbPath.getByRole('button', { name: 'Media', exact: true }).click()
  await page.waitForFunction(
    () => document.querySelector('.breadcrumb-current')?.textContent?.trim() === 'Media'
  )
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
