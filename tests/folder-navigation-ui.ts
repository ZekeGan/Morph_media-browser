import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, resizeApp, zoomApp } from './support/app'
import { tinyPng, zipFixture } from './support/archive-fixture'
import { folderFile, projectFile } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'folder-navigation-'))
const media = path.join(root, 'Media')
const multi = path.join(root, 'Multi')
const numbered = path.join(root, 'Numbered')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'A', 'B'), { recursive: true })
await fs.mkdir(path.join(media, 'C'))
await fs.mkdir(path.join(multi, 'A', 'B'), { recursive: true })
// R-340: two works (B inside the category A, and C) so "all works" shows several cards.
await fs.mkdir(path.join(multi, 'C'))
// R-705: Windows lists these as 1, 10, 11, 2, 20, 3, 4.
for (const volume of [1, 2, 3, 4, 10, 11, 20]) {
  await fs.mkdir(path.join(numbered, 'Vol ' + volume), { recursive: true })
}
// A plain ZIP opens like a comic archive but does not make the folder a book (R-387), so Media keeps the mixed page.
await fs.writeFile(path.join(media, 'book.zip'), zipFixture([{ name: '001.png', bytes: tinyPng }]))
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Navigation',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
await library.create(multi, {
  name: 'Multi navigation',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
await library.create(numbered, {
  name: 'Numbered volumes',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
const snapshot = library.snapshot()
const projects = snapshot.projects.map((link) => link.project!)
const multiProject = projects.find((project) => project.name === 'Multi navigation')!
await fs.writeFile(
  projectFile(multi, multiProject.projectId),
  JSON.stringify({ ...multiProject, cardView: { mode: 'multi', level: 'all' } })
)
const originals = new Map<string, Buffer>()
for (const row of snapshot.structure ?? snapshot.rows) {
  if (row.record) originals.set(folderFile(row.path), await fs.readFile(folderFile(row.path)))
}
for (const project of projects) {
  const place = snapshot.projects.find((link) => link.project === project)!.root
  const file = projectFile(place, project.projectId)
  originals.set(file, await fs.readFile(file))
}
originals.set(path.join(media, 'book.zip'), await fs.readFile(path.join(media, 'book.zip')))
const store = new WorkspaceStore(local, ['zh-TW'])
await store.init()
await store.update(
  { action: 'appearance', theme: 'glass', locale: 'zh-TW' },
  projects.map((project) => project.projectId)
)
const errors: string[] = []
const { app, page } = await launchApp(local, errors)
page.setDefaultTimeout(12000)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const center = () => page.locator('.toolbar-nav')
const right = () => page.locator('.folder-panel-header')
const current = async (name: string) => {
  await page
    .waitForFunction(
      (name) => document.querySelector('.breadcrumb-current')?.textContent?.trim() === name,
      name
    )
    .catch(async (error) => {
      console.error(
        await page.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              '.reader,.media-viewer-shell,.document-viewer,.folder-panel-dock-settings,.mantine-Modal-content,.mantine-Menu-dropdown,.mantine-Select-dropdown,[role="dialog"]'
            )
          ).map((node) => ({
            tag: node.tagName,
            classes: node.className,
            display: getComputedStyle(node).display,
            visibility: getComputedStyle(node).visibility,
          }))
        )
      )
      throw error
    })
  assert.equal((await right().locator('strong').innerText()).trim(), name)
}
const buttons = async (back: boolean, forward: boolean) => {
  await page.waitForFunction(
    ({ back, forward }) =>
      ['.toolbar-nav', '.folder-panel-header'].every((selector) => {
        const buttons = Array.from(
          document.querySelectorAll<HTMLButtonElement>(selector + ' button')
        )
        return (
          buttons.find((button) => button.getAttribute('aria-label') === '返回')?.disabled ===
            !back &&
          buttons.find((button) => button.getAttribute('aria-label') === '前進')?.disabled ===
            !forward
        )
      }),
    { back, forward }
  )
  assert.equal(
    await center().getByRole('button', { name: '返回', exact: true }).isDisabled(),
    !back
  )
  assert.equal(
    await center().getByRole('button', { name: '前進', exact: true }).isDisabled(),
    !forward
  )
  // The panel's own copies are hidden unless it covers the center, so read them from the DOM.
  assert.equal(
    await page.locator('.folder-panel-header button[aria-label="返回"]').isDisabled(),
    !back
  )
  assert.equal(
    await page.locator('.folder-panel-header button[aria-label="前進"]').isDisabled(),
    !forward
  )
}
// The panel repeats back/forward only while it is expanded over the center.
// R-537: Back in an expanded panel exits full-width first; Forward still steps through history.
const viaPanel = async (name: '返回' | '前進') => {
  await button('放大內容區').click()
  await right().getByRole('button', { name, exact: true }).click()
  if (name === '返回') {
    await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })
    await center().getByRole('button', { name: '返回', exact: true }).click()
  } else {
    await button('還原內容區').click()
  }
}
const go = async (name: string) => {
  await page
    .locator('.folder-panel-body .media-subfolder')
    .getByRole('button', { name, exact: true })
    .click()
  await current(name)
}
const side = async (delta: -1 | 1, area = '.folder-panel-body') => {
  const bounds = await page.locator(area).first().boundingBox()
  assert.ok(bounds)
  const point = {
    x: bounds.x + Math.min(40, bounds.width / 2),
    y: bounds.y + Math.min(45, bounds.height / 2),
  }
  const prevented = await page.evaluate(
    ({ point, delta }) => {
      const target = document.elementFromPoint(point.x, point.y)!
      return ['mousedown', 'mouseup', 'auxclick'].map(
        (type) =>
          !target.dispatchEvent(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              button: delta === -1 ? 3 : 4,
              clientX: point.x,
              clientY: point.y,
            })
          )
      )
    },
    { point, delta }
  )
  assert.deepEqual(prevented, [true, true, true])
  await page.evaluate(() => window.desktop.workspace())
}
try {
  await resizeApp(app, { width: 1500, height: 950 })
  // The window opens before the backend's first scan, which would record this folder too.
  await button('開啟專案 Navigation').first().waitFor()
  await fs.mkdir(path.join(media, 'Untracked'))
  await button('開啟專案 Navigation').first().click()
  await button('切換詳情內容').click()
  await page.locator('.mixed-media-browser').waitFor()
  await current('Media')
  await buttons(false, false)
  // R-548: lower-frequency actions live in the ⋯ menu; opening in File Explorer stays there and never navigates inside.
  await right().getByRole('button', { name: '更多詳情操作', exact: true }).click()
  assert.equal(
    await page.getByRole('menuitem', { name: '在檔案總管開啟', exact: true }).isEnabled(),
    true
  )
  await page.keyboard.press('Escape')
  assert.equal(
    await right()
      .getByRole('button', { name: /^前往資料夾/ })
      .count(),
    0
  )
  await buttons(false, false)
  assert.equal(
    await page
      .locator('.media-subfolder')
      .getByRole('button', { name: 'Untracked', exact: true })
      .isDisabled(),
    true
  )
  await go('A')
  await go('B')
  await buttons(true, false)
  await current('B')
  await buttons(true, false)
  await side(-1)
  await current('A')
  await buttons(true, true)
  await side(1)
  await current('B')
  await buttons(true, false)
  await viaPanel('返回')
  await current('A')
  await center().getByRole('button', { name: '返回', exact: true }).click()
  await current('Media')
  await buttons(false, true)
  await viaPanel('前進')
  await current('A')
  await center().getByRole('button', { name: '前進', exact: true }).click()
  await current('B')
  await page.locator('.center-mode').getByText('表格', { exact: true }).click()
  await current('B')
  await side(-1, '.table-scroll')
  await current('A')
  await buttons(true, true)
  await page.locator('.content-switch').getByText('逐層瀏覽', { exact: true }).click()
  await page.locator('.center-mode').getByText('樹狀圖', { exact: true }).click()
  await page.locator('.react-flow').waitFor()
  await current('A')
  assert.ok((await page.locator('.react-flow__node').count()) > 1)
  await side(1)
  await current('B')
  await buttons(true, false)
  // Outside the folder workspace, the side buttons do not navigate it.
  await side(-1, '.sidebar-section')
  await current('B')
  await page
    .locator('.content-panel-slot')
    .getByRole('button', { name: /^排序：/ })
    .click()
  await page.getByRole('menu').waitFor()
  await side(-1, '.react-flow')
  await current('B')
  await page.keyboard.press('Escape')
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  await page.locator('.folder-panel-dock-settings').waitFor()
  // Settings are a panel tab, so history navigation still works and the settings follow the folder.
  await side(-1, '.react-flow')
  await page.waitForFunction(
    () => document.querySelector('.breadcrumb-current')?.textContent?.trim() !== 'B'
  )
  const moved = (await page.locator('.breadcrumb-current').innerText()).trim()
  await page.getByRole('region', { name: '資料夾設定 · ' + moved, exact: true }).waitFor()
  await side(1, '.react-flow')
  await current('B')
  await page.getByRole('region', { name: '資料夾設定 · B', exact: true }).waitFor()
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  await page.locator('.folder-panel-dock-settings').waitFor({ state: 'detached' })
  await page.locator('.breadcrumb-link').first().click()
  await current('Media')
  await page.locator('.media-thumbnail').filter({ hasText: 'book.zip' }).click()
  await page.locator('.media-viewer-shell .is-active').waitFor()
  // R-537: mouse Back while a viewer is open closes the viewer instead of changing folder history.
  await side(-1, '.react-flow')
  await page.locator('.media-viewer-shell').waitFor({ state: 'detached' })
  await current('Media')
  const missing = folderFile(path.join(media, 'A', 'B'))
  const backup = missing + '.navigation-test'
  await fs.rename(missing, backup)
  try {
    await side(-1, '.react-flow')
    await page
      .getByText(/此資料夾尚未建立資料/)
      .first()
      .waitFor()
    await current('Media')
    await buttons(true, false)
    await assert.rejects(fs.access(missing))
  } finally {
    await fs.rename(backup, missing)
  }
  await side(-1)
  await current('B')
  await viaPanel('返回')
  await current('A')
  await buttons(true, true)
  await page.locator('.breadcrumb-link').first().click()
  await current('Media')
  await go('C')
  await buttons(true, false)
  await zoomApp(app, 1.25)
  await side(-1)
  await current('Media')
  await page.screenshot({ path: path.join(root, 'history.png') })
  await zoomApp(app, 1)
  // R-410: a click on the folder that is already selected, then a double click, enters it. (The tree is still the
  // centre view from above; the cards are where folders are clicked and double-clicked.)
  await page.locator('.center-mode').getByText('卡片', { exact: true }).click()
  await current('Media')
  const cardA = page
    .locator('.folder-card')
    .filter({ has: page.getByText('A', { exact: true }) })
    .first()
  await cardA.click()
  await cardA.dblclick()
  await current('A')
  await side(-1)
  await current('Media')
  // R-410: entering B from the panel of a previewed A records A, so Back goes B, A, then the start.
  await cardA.click()
  await go('B')
  await side(-1)
  await current('A')
  await side(-1)
  await current('Media')
  await button('開啟專案 Multi navigation').first().click()
  // R-533: a fresh project starts with its detail panel closed; open it once, then test R-379 on switching back.
  await button('切換詳情內容').click()
  await page.locator('.media-subfolders, .content-subfolders').waitFor()
  await button('開啟專案 Navigation').first().click()
  await page.locator('.mixed-media-browser').waitFor()
  await button('開啟專案 Multi navigation').first().click()
  // R-379: the right panel of the project just opened is there at once; it does not slide open again.
  const panelWidths = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = []
        const start = performance.now()
        const tick = () => {
          const slot = document.querySelector('.content-panel-slot')
          if (slot) seen.push(Math.round(slot.getBoundingClientRect().width))
          if (performance.now() - start < 700) requestAnimationFrame(tick)
          else resolve(seen)
        }
        tick()
      })
  )
  const panelOpenWidth = Math.max(...panelWidths)
  assert.ok(
    panelOpenWidth > 0 && panelWidths.every((width) => width === 0 || width === panelOpenWidth),
    'the panel does not slide open after a project change: ' + [...new Set(panelWidths)].join(',')
  )
  await page.locator('.media-subfolders, .content-subfolders').waitFor()
  await current('Multi')
  await buttons(false, false)
  const cards = await page.locator('.folder-card').count()
  assert.ok(cards > 1)
  await go('A')
  assert.equal(await page.locator('.folder-card').count(), cards)
  await side(-1)
  await current('Multi')
  await buttons(false, true)
  // R-705: the tree follows the project's sort, as the cards and the table do.
  await button('開啟專案 Numbered volumes').first().click()
  // Its detail panel starts closed, so only the path tells the folder.
  await page.locator('.breadcrumb-current').getByText('Numbered', { exact: true }).waitFor()
  await page.locator('.content-switch').getByText('逐層瀏覽', { exact: true }).click()
  await page.locator('.center-mode').getByText('樹狀圖', { exact: true }).click()
  const treeOrder = (expected: number[]) =>
    page
      .waitForFunction(
        (wanted) => {
          const nodes = [...document.querySelectorAll('.react-flow__node.tree-leaf-item')]
            .map((node) => ({ box: node.getBoundingClientRect(), text: node.textContent ?? '' }))
            .sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)
            .map((node) => /Vol \d+/.exec(node.text)?.[0])
          return nodes.join() === wanted
        },
        expected.map((volume) => 'Vol ' + volume).join()
      )
      .catch(async (error) => {
        console.error(await page.locator('.react-flow__node').allInnerTexts())
        throw error
      })
  await treeOrder([1, 2, 3, 4, 10, 11, 20])
  await page.locator('.sort-menu-button').click()
  await button('新增排序條件').click()
  await page
    .locator('.sort-menu')
    .getByRole('button', { name: /：遞增$/ })
    .click()
  await treeOrder([20, 11, 10, 4, 3, 2, 1])
  await page.keyboard.press('Escape')
  // R-768: another view fades in; in the same view the rows and cards travel to their places in a new order.
  const during = (selector: string, property: string, act: () => Promise<unknown>) =>
    Promise.all([
      page.evaluate(
        async ({ selector, property }) => {
          const until = performance.now() + 5000
          while (performance.now() < until) {
            await new Promise((resolve) => requestAnimationFrame(resolve))
            const moving = [...document.querySelectorAll(selector)].filter((node) =>
              node
                .getAnimations()
                .some((animation) =>
                  (animation.effect as KeyframeEffect).getKeyframes().some((key) => property in key)
                )
            )
            if (moving.length) return moving.length
          }
          return 0
        },
        { selector, property }
      ),
      act(),
    ]).then(([count]) => count)
  const viewMode = (name: string) =>
    page.locator('.center-mode').getByText(name, { exact: true }).click()
  assert.equal(await during('.browse-main', 'opacity', () => viewMode('表格')), 1)
  await page.locator('.folder-table tbody tr').nth(6).waitFor()
  const byName = page.locator('.column-head').filter({ hasText: '資料夾名稱' })
  assert.ok(
    (await during('.folder-table tbody tr', 'transform', () => byName.click())) >= 6,
    'the rows travel to their new places'
  )
  assert.equal(await during('.browse-main', 'opacity', () => viewMode('卡片')), 1)
  await page.locator('.cards .folder-card').nth(6).waitFor()
  await page.locator('.sort-menu-button').click()
  assert.ok(
    (await during('.cards .folder-card', 'transform', () =>
      page
        .locator('.sort-menu')
        .getByRole('button', { name: /：遞(增|減)$/ })
        .click()
    )) >= 6,
    'the cards travel to their new places'
  )
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('[data-moving]'))
  for (const [file, bytes] of originals) assert.deepEqual(await fs.readFile(file), bytes)
  await assert.rejects(fs.access(folderFile(path.join(media, 'Untracked'))))
  assert.deepEqual(errors, [])
  console.log(
    'PASS shared center/right history, folder icons, native/DOM single dispatch, mode/zoom/project isolation, overlays, missing-record refusal and original-byte preservation. ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error(root)
  throw error
} finally {
  await closeApp(app)
}
