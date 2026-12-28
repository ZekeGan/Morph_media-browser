import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { type Locator } from 'playwright-core'

import { closeApp, finger, launchApp, maximizeApp, resizeApp, windowBox } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'reader-ui-'))
const comic = path.join(root, 'Comic')
const local = path.join(root, 'local')
await fs.mkdir(comic)
const exec = promisify(execFile)
for (let i = 1; i <= 3; i++) {
  await exec(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${['#526c85', '#ac997f', '#758576'][i - 1]}:s=100x160`,
      '-frames:v',
      '1',
      path.join(comic, String(i).padStart(3, '0') + '.png'),
    ],
    { windowsHide: true }
  )
}
for (let i = 4; i <= 24; i++) {
  await fs.copyFile(
    path.join(comic, '001.png'),
    path.join(comic, String(i).padStart(3, '0') + '.png')
  )
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(comic, {
  name: 'Reader test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1280, height: 850 })
page.setDefaultTimeout(12000)
// The panel's thumbnails are drawn only near the view, so first and last on screen depend on how far the panel is
// scrolled and how tall the layout above them is (R-469). A page is picked by its number: the panel is scrolled
// down from the top a screen at a time until that page's thumbnail is drawn, then it is clicked.
const thumbnail = async (index: number) => {
  const body = page.locator('.folder-panel-body')
  const target = page.locator(`.manga-gallery [data-index="${index}"] .media-thumbnail`)
  await body.evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }))
  for (let step = 0; step < 20 && !(await target.count()); step++) {
    await body.evaluate((element) =>
      element.scrollBy({ top: element.clientHeight * 0.8, behavior: 'instant' })
    )
    await page.waitForTimeout(50)
  }
  await target.scrollIntoViewIfNeeded()
  await target.click()
}
const waitPages = async (value: string) =>
  page.waitForFunction(
    (pages) =>
      document.querySelector('.reader-frame-layer.is-active')?.getAttribute('data-pages') === pages,
    value
  )
const reader = () => page.getByRole('dialog', { name: '漫畫閱讀器', exact: true })
// Whether an item sits inside its scrolled list's visible area.
const isInView = async (list: Locator, item: Locator) => {
  const outer = (await list.boundingBox())!
  const inner = (await item.boundingBox())!
  return inner.y >= outer.y - 1 && inner.y + inner.height <= outer.y + outer.height + 1
}
const fit = async () =>
  page.waitForFunction(() => {
    const stage = document.querySelector('.reader-stage')!
    const image = document.querySelector('.is-active .reader-spread')!
    const toolbar = document.querySelector('.reader-toolbar')
    const info = document.querySelector('.reader-info')
    const box = stage.getBoundingClientRect()
    const picture = image.getBoundingClientRect()
    return (
      Math.abs(picture.top - box.top) < 1 &&
      Math.abs(picture.bottom - box.bottom) < 1 &&
      (!toolbar || Math.abs(toolbar.getBoundingClientRect().bottom - box.top) < 1) &&
      (!info || Math.abs(info.getBoundingClientRect().top - box.bottom) < 1)
    )
  })
const native = () => windowBox(app)
const fullscreen = async (value: boolean) => {
  await page.waitForFunction((expected) => !!document.fullscreenElement === expected, value)
  // The page size is emulated and does not follow its window to the full screen.
  await resizeApp(app, value ? { width: 1920, height: 1080 } : { width: 1000, height: 760 })
  await page.waitForTimeout(100)
}
const sameBounds = (
  actual: { x: number; y: number; width: number; height: number },
  expected: typeof actual
) => {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) <= 2,
      `${key}: ${actual[key]} versus ${expected[key]}`
    )
  }
}
try {
  await page.getByRole('button', { name: '開啟專案 Reader test', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await resizeApp(app, { width: 1000, height: 760 })
  // R-327: a manga folder found by its pictures offers its layout button in the panel header.
  await page.locator('.manga-gallery .media-thumbnail').first().waitFor()
  // R-362: the book's cover is a component of its template (no picture drawn beside it), showing the first image.
  assert.equal(await page.locator('.media-info-template .manga-cover').count(), 0)
  await page.locator('.media-info-template .card-cell img').first().waitFor()
  await page.getByRole('button', { name: '更多詳情操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '詳情版面配置…', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  // R-363: a folder can make its own manga template; the editor opens on it, the folder keeps the choice.
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  await page.getByRole('tab', { name: '類型與版面', exact: true }).click()
  // R-409: the folder's layouts are shown there and made in the layout window, from the folder's row menu.
  const layouts = page.getByRole('group', { name: '此資料夾的版面', exact: true })
  await layouts.getByText('內建詳情', { exact: true }).waitFor()
  await layouts.getByRole('button', { name: '詳情版面配置…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '版面配置' })
  await dialog
    .locator('.layout-config-item.picked')
    .getByRole('button', { name: /的更多選項$/ })
    .click()
  await page.getByRole('menuitem', { name: '另做一份給這個資料夾…', exact: true }).click()
  const scheme = page.locator('.scheme-dropdown-button').first()
  await scheme.waitFor()
  const own = (await scheme.innerText()).trim()
  assert.ok(own && own !== '預設版面', 'the editor opens on the folder template: ' + own)
  await page.locator('.scheme-toolbar').waitFor()
  await page
    .getByRole('button', { name: /^(關閉|放棄變更)$/ })
    .first()
    .click()
  // Back in the panel, the folder settings show the folder's own template.
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  await page.getByRole('tab', { name: '類型與版面', exact: true }).click()
  await layouts.getByText(own, { exact: true }).waitFor()
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.locator('.manga-gallery .media-thumbnail').first().click()
  await waitPages('1')
  await fit()
  assert.ok((await reader().locator('.is-active img').first().boundingBox())!.height > 160)
  for (let i = 2; i <= 12; i++) {
    await reader().getByRole('button', { name: '下一頁', exact: true }).click()
    await waitPages(String(i))
  }
  // R-270: a page turn slides the new page in from the side it comes from (right to left by default: from the left).
  assert.equal(await reader().locator('.reader-frame-layer.is-active.enter-left').count(), 1)
  await reader().getByRole('button', { name: '上一頁', exact: true }).click()
  await waitPages('11')
  assert.equal(await reader().locator('.reader-frame-layer.is-active.enter-right').count(), 1)
  await reader().getByRole('button', { name: '下一頁', exact: true }).click()
  await waitPages('12')
  const input = reader().getByRole('textbox', { name: '頁碼', exact: true })
  const inputBox = (await input.boundingBox())!
  await page.mouse.click(inputBox.x + inputBox.width - 2, inputBox.y + inputBox.height / 2)
  await page.getByRole('listbox', { name: '頁碼', exact: true }).waitFor({ state: 'visible' })
  await page.getByRole('option', { name: '3', exact: true }).click()
  await waitPages('3')
  await page.keyboard.press('ArrowLeft')
  await waitPages('4')
  await reader().getByRole('button', { name: '上一頁', exact: true }).click()
  await waitPages('3')
  await page.keyboard.press('g')
  // R-520: the list holds every page (it stopped at 20) and opens scrolled to the current one.
  const pageList = page.getByRole('listbox', { name: '頁碼', exact: true })
  await pageList.waitFor({ state: 'visible' })
  assert.equal(await pageList.getByRole('option').count(), 24)
  await input.fill('22')
  await page.getByRole('option', { name: '22', exact: true }).click()
  await waitPages('22')
  await page.keyboard.press('g')
  await pageList.waitFor({ state: 'visible' })
  const current = page.getByRole('option', { name: '22', exact: true })
  await current.waitFor({ state: 'visible' })
  assert.ok(await isInView(pageList, current))
  await current.click()
  await waitPages('22')
  await page.keyboard.press('g')
  await input.fill('8')
  await page.getByRole('option', { name: '8', exact: true }).click()
  await waitPages('8')
  await page.keyboard.press('ArrowLeft')
  await waitPages('9')
  for (let i = 0; i < 3; i++) {
    await reader().getByRole('button', { name: '下一頁', exact: true }).click()
  }
  await waitPages('12')
  await reader().getByRole('button', { name: '雙頁', exact: true }).click()
  await waitPages('11–12')
  const prevPath = await reader()
    .locator('.reader-tool-group')
    .first()
    .getByRole('button')
    .first()
    .locator('path')
    .getAttribute('d')
  const nextPath = await reader()
    .locator('.reader-tool-group')
    .first()
    .getByRole('button')
    .last()
    .locator('path')
    .getAttribute('d')
  // R-553: reading direction, first-page-alone, page transition and open-folder live in the Reading Settings popover.
  await reader().getByRole('button', { name: '閱讀設定', exact: true }).click()
  await page.getByRole('button', { name: '由右至左', exact: true }).click()
  await page.getByRole('button', { name: '由左至右', exact: true }).waitFor()
  await reader().getByRole('button', { name: '閱讀設定', exact: true }).click()
  await page.keyboard.press('ArrowRight')
  await waitPages('13–14')
  await page.keyboard.press('ArrowLeft')
  await waitPages('11–12')
  assert.equal(
    await reader()
      .locator('.reader-tool-group')
      .first()
      .getByRole('button')
      .first()
      .locator('path')
      .getAttribute('d'),
    prevPath
  )
  assert.equal(
    await reader()
      .locator('.reader-tool-group')
      .first()
      .getByRole('button')
      .last()
      .locator('path')
      .getAttribute('d'),
    nextPath
  )
  assert.equal(
    await reader()
      .locator('.reader-stage')
      .evaluate((element) => getComputedStyle(element).outlineStyle),
    'none'
  )
  await fit()
  assert.equal(
    await reader().evaluate((element) =>
      getComputedStyle(element).getPropertyValue('--drags-window')
    ),
    ''
  )
  // R-725: the bar moves the window, what is used on it does not.
  assert.deepEqual(
    await reader()
      .locator('.reader-toolbar')
      .evaluate((bar) =>
        [bar, bar.querySelector('button')!, bar.querySelector('button svg')!].map((element) =>
          getComputedStyle(element).getPropertyValue('--drags-window').trim()
        )
      ),
    ['yes', 'no', 'no']
  )
  await reader()
    .getByRole('button', { name: '放大', exact: true })
    .click({ position: { x: 3, y: 3 } })
  await page.waitForFunction(
    () => document.querySelector('.reader-zoom-value')?.textContent === '125%'
  )
  await reader()
    .getByRole('button', { name: '縮小', exact: true })
    .click({ position: { x: 30, y: 30 } })
  await fit()
  // R-794: a key travels to the new size over several frames.
  const travel = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = []
        const next = () => {
          const spread = document.querySelector('.is-active .reader-spread')!
          seen.push(Math.round(spread.getBoundingClientRect().height))
          if (seen.length < 40) requestAnimationFrame(next)
          else resolve(seen)
        }
        requestAnimationFrame(next)
      })
  )
  await page.keyboard.press('+')
  const heights = [...new Set(await travel)]
  assert.ok(heights.length >= 3, 'the size changes smoothly: ' + heights)
  await page.keyboard.press('r')
  await fit()
  for (const reset of ['r', 'Control+0']) {
    await page.keyboard.press('+')
    await page.waitForFunction(
      () => document.querySelector('.reader-zoom-value')?.textContent !== '100%'
    )
    await page.keyboard.press(reset)
    await fit()
  }
  const clickStage = async (left: boolean) => {
    const box = (await reader().locator('.reader-stage').boundingBox())!
    await page.mouse.click(box.x + box.width * (left ? 0.2 : 0.8), box.y + box.height / 2)
  }
  await clickStage(false)
  await waitPages('13–14')
  await clickStage(true)
  await waitPages('11–12')
  await reader().locator('.reader-stage').hover()
  // R-742: the wheel zooms.
  await page.mouse.wheel(0, 400)
  await fit()
  await page.mouse.wheel(0, -400)
  await page.waitForFunction(
    () =>
      document.querySelector('.is-active .reader-spread')!.getBoundingClientRect().height >
      document.querySelector('.reader-stage')!.getBoundingClientRect().height * 1.5
  )
  const beforePan = await reader()
    .locator('.reader-stage')
    .evaluate((element) => element.scrollTop)
  const stageBox = (await reader().locator('.reader-stage').boundingBox())!
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height * 0.7)
  await page.mouse.down()
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height * 0.4)
  await page.mouse.up()
  assert.ok(
    (await reader()
      .locator('.reader-stage')
      .evaluate((element) => element.scrollTop)) > beforePan
  )
  await reader().getByRole('button', { name: '重設縮放', exact: true }).click()
  await fit()
  await page.keyboard.press('+')
  await page.waitForFunction(
    () =>
      document.querySelector('.is-active .reader-spread')!.getBoundingClientRect().height >
      document.querySelector('.reader-stage')!.getBoundingClientRect().height * 1.2
  )
  await reader().getByRole('button', { name: '重設縮放', exact: true }).click()
  await fit()
  await resizeApp(app, { width: 600, height: 700 })
  await fit()
  await page.screenshot({ path: path.join(root, 'reader-narrow.png') })
  await resizeApp(app, { width: 1000, height: 760 })
  await fit()
  await page.waitForTimeout(100)
  const before = await native()
  assert.equal(before.fullscreen, false)
  await reader().getByRole('button', { name: '沉浸閱讀', exact: true }).click()
  await fullscreen(true)
  assert.equal((await native()).fullscreen, true)
  assert.equal(await reader().locator('.reader-toolbar,.reader-info,.reader-close').count(), 0)
  await fit()
  await page.screenshot({ path: path.join(root, 'reader-fullscreen.png') })
  // R-558, R-743: the immersive panels open with the right button (never by moving to an edge).
  // The rail's opacity once its fade has ended, waiting at most three seconds.
  const railOpacity = async (wanted: string) => {
    const rail = reader().locator('.reader-rail')
    let opacity = ''
    for (const until = Date.now() + 3000; Date.now() < until; await page.waitForTimeout(50)) {
      opacity = await rail.evaluate((node) => getComputedStyle(node).opacity)
      if (opacity === wanted) return
    }
    assert.equal(opacity, wanted)
  }
  const viewportSize =
    page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
  await page.mouse.move(4, viewportSize.height / 2)
  await page.waitForTimeout(300)
  assert.equal(
    await reader()
      .locator('.reader-rail')
      .evaluate((rail) => getComputedStyle(rail).opacity),
    '0'
  )
  await page.mouse.click(viewportSize.width / 2, viewportSize.height / 2, { button: 'right' })
  // The rail fades; on a busy computer the fade can still be running after a fixed wait.
  await railOpacity('1')
  await page.screenshot({ path: path.join(root, 'reader-rail.png') })
  await reader()
    .getByRole('navigation', { name: '閱讀工具', exact: true })
    .getByRole('button', { name: '重設縮放', exact: true })
    .click()
  await page.mouse.click(viewportSize.width / 2, viewportSize.height / 2, { button: 'right' })
  await railOpacity('0')
  // R-269: the pointer hides after two seconds at rest and comes back on any movement.
  await page.waitForTimeout(2300)
  assert.equal(await reader().evaluate((node) => node.classList.contains('cursor-idle')), true)
  await page.mouse.move(viewportSize.width / 2 + 20, viewportSize.height / 2)
  assert.equal(await reader().evaluate((node) => node.classList.contains('cursor-idle')), false)
  // R-558: the tool rail and the progress bar do not open by moving to the edge.
  await page.mouse.move(viewportSize.width / 2, viewportSize.height - 4)
  await page.waitForTimeout(250)
  assert.equal(
    await reader()
      .locator('.reader-rail')
      .evaluate((rail) => getComputedStyle(rail).opacity),
    '0'
  )
  await page.mouse.click(viewportSize.width / 2, viewportSize.height / 2, { button: 'right' })
  await page.waitForTimeout(250)
  const progress = reader().getByRole('group', { name: '閱讀進度', exact: true })
  await progress.locator('.reader-progress-track').hover({ position: { x: 40, y: 10 } })
  await page.waitForTimeout(200)
  assert.equal(await progress.locator('.reader-progress-preview img').count(), 1)
  await page.screenshot({ path: path.join(root, 'reader-progress.png') })
  // Right to left, the bar starts at its right end: resting there previews the first pages.
  const direction = async (name: string) => {
    await reader()
      .getByRole('navigation', { name: '閱讀工具', exact: true })
      .getByRole('button', { name, exact: true })
      .click()
  }
  await direction('由左至右')
  const trackBox = (await progress.locator('.reader-progress-track').boundingBox())!
  await progress
    .locator('.reader-progress-track')
    .hover({ position: { x: trackBox.width - 2, y: 10 } })
  await page.waitForTimeout(200)
  assert.equal(await progress.locator('.reader-progress-preview span').textContent(), '1–2')
  await page.screenshot({ path: path.join(root, 'reader-progress-rtl.png') })
  await direction('由右至左')
  await page.mouse.move(viewportSize.width / 2, viewportSize.height / 2)
  await page.keyboard.press('Escape')
  await fullscreen(false)
  await reader().getByRole('button', { name: '沉浸閱讀', exact: true }).waitFor()
  await fit()
  sameBounds((await native()).bounds, before.bounds)
  // R-710: F11 does nothing any more.
  await page.keyboard.press('F11')
  await page.waitForTimeout(300)
  await fullscreen(false)
  await page.keyboard.press('f')
  await fullscreen(true)
  await page.mouse.move(10, 2)
  await page.waitForTimeout(300)
  assert.equal(await reader().locator('.reader-toolbar,.reader-info,.reader-close').count(), 0)
  await fit()
  await page.keyboard.press('f')
  await fullscreen(false)
  await reader().getByRole('button', { name: '退出閱讀器', exact: true }).click()
  await reader().waitFor({ state: 'hidden' })
  await fullscreen(false)
  sameBounds((await native()).bounds, before.bounds)
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
  // R-522: leaving saves reading prefs asynchronously without marking the status bar busy; wait for disk + snapshot.
  {
    const file = path.join(comic, '.morph', 'folder.json')
    for (let i = 0; i < 100; i++) {
      const text = await fs.readFile(file, 'utf8').catch(() => '')
      if (text && JSON.parse(text).details?.reading?.spread === true) break
      await page.waitForTimeout(50)
    }
    await page.waitForTimeout(150)
  }
  await maximizeApp(app)
  // R-272: images never start the browser's own drag (a ghost copy that swallows the pointer), on thumbnails or pages.
  await page.evaluate(() => {
    ;(window as any).__drags = 0
    document.addEventListener('dragstart', () => (window as any).__drags++, true)
  })
  const thumbBox = (await page.locator('.manga-gallery .media-thumbnail').first().boundingBox())!
  await page.mouse.move(thumbBox.x + thumbBox.width / 2, thumbBox.y + thumbBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(
    thumbBox.x + thumbBox.width / 2 + 60,
    thumbBox.y + thumbBox.height / 2 + 40,
    {
      steps: 6,
    }
  )
  await page.mouse.up()
  assert.equal(
    await page.evaluate(() => (window as any).__drags),
    0,
    'no native drag on a thumbnail'
  )
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  if (await reader().isVisible()) await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'hidden' })
  // R-517 / C-146: a picked page opens there and offers the saved page; C-145: leaving with ESC keeps the page that
  // was open as the new reading place. The steps above opened and left the reader too, so the place is set first.
  const leave = async () => {
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    if (await reader().isVisible()) await page.keyboard.press('Escape')
    await reader().waitFor({ state: 'hidden' })
  }
  // R-522: leaving saves the place without waiting for it, so the reader is opened again only once the record holds
  // that page.
  const savedPage = async (index: number) => {
    const file = path.join(comic, '.morph', 'folder.json')
    for (let i = 0; i < 100; i++) {
      const text = await fs.readFile(file, 'utf8').catch(() => '')
      if (text && JSON.parse(text).details?.reading?.page === index) break
      await page.waitForTimeout(50)
    }
    await page.waitForTimeout(150)
  }
  await thumbnail(4)
  const marked = await page.locator('.reader-frame-layer.is-active').getAttribute('data-pages')
  await leave()
  await savedPage(4)
  await thumbnail(12)
  const offer = reader().locator('.reader-notice')
  await offer.waitFor()
  assert.equal(
    ((await offer.textContent()) ?? '').match(/^上次讀到第 (\d+) 頁/)?.[1],
    String(marked).split('–')[0]
  )
  await offer.getByRole('button', { name: /^跳到第 \d+ 頁$/ }).waitFor()
  const picked = await page.locator('.reader-frame-layer.is-active').getAttribute('data-pages')
  assert.ok(picked?.startsWith('13'), 'the picked page opens: ' + picked)
  await leave()
  await savedPage(12)
  // Only "繼續閱讀" goes to the saved page, without a notice.
  await page.getByRole('button', { name: '繼續閱讀', exact: true }).first().click()
  await reader().waitFor()
  await waitPages(String(picked))
  await page.waitForTimeout(300)
  assert.equal(
    await reader().locator('.reader-notice').count(),
    0,
    'continue reading shows no notice'
  )
  await leave()
  // The first page opens the first page, and offers the saved one.
  await thumbnail(0)
  await waitPages('1–2')
  const first = reader().locator('.reader-notice')
  await first.waitFor()
  assert.match((await first.textContent()) ?? '', /^上次讀到第 13 頁/)
  const dragBox = (await reader().locator('.reader-stage').boundingBox())!
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(dragBox.x + dragBox.width / 2 + 30, dragBox.y + dragBox.height / 2 + 160, {
    steps: 8,
  })
  await page.screenshot({ path: path.join(root, 'reader-drag.png') })
  await page.mouse.up()
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(root, 'reader-after-drag.png') })
  assert.equal(await page.evaluate(() => (window as any).__drags), 0, 'no native drag on the page')
  // R-276: the first drag selects nothing, so pressing again and dragging cannot pick a selection up.
  assert.equal(await page.evaluate(() => getSelection()?.toString() ?? ''), '')
  await page.mouse.move(dragBox.x + dragBox.width / 2 + 30, dragBox.y + dragBox.height / 2 + 160)
  await page.mouse.down()
  await page.mouse.move(dragBox.x + dragBox.width / 2 - 20, dragBox.y + dragBox.height / 2 + 300, {
    steps: 8,
  })
  await page.mouse.up()
  assert.equal(
    await page.evaluate(() => (window as any).__drags),
    0,
    'no native drag on a second drag'
  )
  await waitPages('1–2')
  // R-264: a finger dragging a page that fits sideways turns it (left to right here: dragging left goes forward).
  const touch = await finger(page)
  const swipe = async (dx: number) => {
    await touch.down(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2)
    await touch.move(dragBox.x + dragBox.width / 2 + dx, dragBox.y + dragBox.height / 2 + 10, 10)
    await touch.up()
  }
  await swipe(-dragBox.width * 0.3)
  await waitPages('3–4')
  await swipe(dragBox.width * 0.3)
  await waitPages('1–2')
  await swipe(-30)
  await page.waitForTimeout(300)
  await waitPages('1–2')
  // R-255: past the last page the reader says so instead of doing nothing; Escape only closes the note.
  await page.keyboard.press('g')
  const pageOptions = page.getByRole('listbox', { name: '頁碼', exact: true }).getByRole('option')
  await pageOptions.first().waitFor()
  assert.equal(await pageOptions.count(), 12)
  await reader().getByRole('textbox', { name: '頁碼', exact: true }).fill('23')
  await page.getByRole('option', { name: '23–24', exact: true }).click()
  await waitPages('23–24')
  await reader().getByRole('button', { name: '下一頁', exact: true }).click()
  await reader().locator('.reader-end').waitFor()
  assert.match((await reader().locator('.reader-end').textContent()) ?? '', /已是最後一頁/)
  await page.keyboard.press('Escape')
  await reader().locator('.reader-end').waitFor({ state: 'detached' })
  await waitPages('23–24')
  await page.keyboard.press('f')
  await fullscreen(true)
  await page.keyboard.press('Escape')
  await fullscreen(false)
  assert.equal((await native()).maximized, true)
  await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'hidden' })
  // R-615: triggering card "繼續閱讀" opens the manga reader without opening the right panel when closed,
  // and also works when the same folder is already mounted in the open right panel.
  const closePanelBtn = page.getByRole('button', { name: '關閉資料夾內容', exact: true })
  if (await closePanelBtn.isVisible()) {
    await closePanelBtn.click()
    await page.locator('.folder-panel').waitFor({ state: 'hidden' })
  }
  const bookRowId = await page.evaluate(async () => {
    const snap = (await window.media.request({ action: 'snapshot' })).snapshot
    return snap.rows.find((row) => (row.contents?.images ?? 0) > 0)!.rowId
  })
  await page.evaluate((rowId) => {
    window.dispatchEvent(new CustomEvent('morph:card-read', { detail: { rowId } }))
  }, bookRowId)
  await reader().waitFor()
  assert.equal(
    await page.locator('.folder-panel').count(),
    0,
    'card continue-reading must not open the closed right panel'
  )
  await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.folder-panel').count(), 0)
  // Open the right panel on the same folder, then trigger card read again: must still open the reader.
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.folder-panel').waitFor()
  await page.evaluate((rowId) => {
    window.dispatchEvent(new CustomEvent('morph:card-read', { detail: { rowId } }))
  }, bookRowId)
  await reader().waitFor()
  await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  assert.equal(
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          navigator.geolocation.getCurrentPosition(
            () => resolve('allowed'),
            (error) => resolve(error.code === error.PERMISSION_DENIED ? 'denied' : error.message)
          )
        )
    ),
    'denied'
  )
  console.log(
    'PASS: windowed/maximized fullscreen restore; fit-height minimum, detail zoom and pan; immersive stays hidden on hover; stable RTL chevrons and stage focus; whole-select hit area; page selection followed by arrows, repeated next and spreads. Artifacts: ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error('Artifacts: ' + root)
  console.error(
    await page.evaluate(() => ({
      active: document.activeElement?.outerHTML?.slice(0, 250),
      details: document.querySelector('.media-info-template')?.outerHTML.slice(0, 1500),
      fullscreen: !!document.fullscreenElement,
      reader: document.querySelector('.reader')?.textContent,
      images: [...document.querySelectorAll('.reader-frame-layer')].map((element) => ({
        class: element.className,
        pages: element.getAttribute('data-pages'),
      })),
    }))
  )
  throw error
} finally {
  await closeApp(app)
}
