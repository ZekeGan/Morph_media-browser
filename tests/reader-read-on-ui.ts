import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { closeApp, finger, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-372, R-374, R-742 to R-744: reading on in the manga reader. The wheel only zooms, a click turns the page, the
// arrows only move it, Space and the Page keys finish a page larger than the window before turning it, and in two-page
// mode a page wider than tall gets the screen to itself.
const base = testBase
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'reader-read-on-ui-'))
const comic = path.join(root, 'Book')
const local = path.join(root, 'local')
await fs.mkdir(comic)
const exec = promisify(execFile)
// Page 4 is a spread drawn as one picture.
for (let i = 1; i <= 8; i++) {
  await exec(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${i % 2 ? '#526c85' : '#ac997f'}:s=${i === 4 ? '320x160' : '100x160'}`,
      '-frames:v',
      '1',
      path.join(comic, String(i).padStart(3, '0') + '.png'),
    ],
    { windowsHide: true }
  )
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(comic, {
  name: 'Read on test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1100, height: 800 })
const reader = () => page.getByRole('dialog', { name: '漫畫閱讀器', exact: true })
const waitPages = (value: string) =>
  page.waitForFunction(
    (pages) =>
      document.querySelector('.reader-frame-layer.is-active')?.getAttribute('data-pages') === pages,
    value
  )
const shown = () =>
  page.evaluate(() =>
    document.querySelector('.reader-frame-layer.is-active')?.getAttribute('data-pages')
  )
const scrollTop = () =>
  reader()
    .locator('.reader-stage')
    .evaluate((element) => element.scrollTop)
const atEnd = () =>
  reader()
    .locator('.reader-stage')
    .evaluate(
      (element) =>
        element.scrollTop > 0 &&
        element.scrollTop >= element.scrollHeight - element.clientHeight - 1
    )
// What every painted frame shows. A resize observer runs after all animation frame callbacks and the layout, right
// before painting, so a box that changes its size in every frame reports each of them.
const watchPaints = () =>
  page.evaluate(() => {
    const paints: { pages: string | null | undefined; atEnd: boolean }[] = []
    Object.assign(window, { paints })
    const box = document.createElement('div')
    box.style.cssText = 'position:fixed;left:0;top:0;height:1px;visibility:hidden'
    document.body.append(box)
    new ResizeObserver(() => {
      const stage = document.querySelector('.reader-stage')!
      paints.push({
        pages: document.querySelector('.reader-frame-layer.is-active')?.getAttribute('data-pages'),
        atEnd: stage.scrollTop >= stage.scrollHeight - stage.clientHeight - 1,
      })
    }).observe(box)
    let width = 1
    const next = () => {
      if (paints.length > 600) return box.remove()
      box.style.width = (width = width === 1 ? 2 : 1) + 'px'
      requestAnimationFrame(next)
    }
    next()
  })
const paints = () =>
  page.evaluate(() => (window as unknown as { paints: { pages: string; atEnd: boolean }[] }).paints)
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 Read on test', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.manga-gallery .media-thumbnail').first().click()
  await reader().waitFor()
  await waitPages('1')
  await reader().locator('.reader-stage').hover()
  // R-742: the wheel zooms, stops at the whole page and never turns it.
  await page.mouse.wheel(0, 300)
  await page.waitForTimeout(150)
  assert.equal(await page.locator('.reader-zoom-value').textContent(), '100%')
  await page.mouse.wheel(0, -400)
  await page.waitForFunction(
    () =>
      document.querySelector('.is-active .reader-spread')!.getBoundingClientRect().height >
      document.querySelector('.reader-stage')!.getBoundingClientRect().height * 1.5
  )
  assert.equal(await shown(), '1')
  // R-736: the enlarged page is still narrower than the window, so it stays in the middle: neither a drag nor a
  // sideways wheel moves it left or right, and zooming out away from the middle leaves it there.
  const offMiddle = () =>
    page.evaluate(() => {
      const middleOf = (selector: string) => {
        const bounds = document.querySelector(selector)!.getBoundingClientRect()
        return bounds.left + bounds.width / 2
      }
      return Math.abs(middleOf('.is-active .reader-spread') - middleOf('.reader-stage'))
    })
  const area = (await reader().locator('.reader-stage').boundingBox())!
  const centre = { x: area.x + area.width / 2, y: area.y + area.height / 2 }
  assert.ok((await offMiddle()) < 2, 'enlarged in the middle')
  for (const dx of [-200, 200]) {
    await page.mouse.move(centre.x, centre.y)
    await page.mouse.down()
    await page.mouse.move(centre.x + dx, centre.y, { steps: 5 })
    await page.mouse.up()
    assert.ok((await offMiddle()) < 2, 'a drag sideways leaves it in the middle: ' + dx)
  }
  await page.mouse.wheel(300, 0)
  await page.waitForTimeout(100)
  assert.ok((await offMiddle()) < 2, 'a sideways wheel leaves it in the middle')
  await page.mouse.move(area.x + area.width * 0.2, centre.y)
  await page.mouse.wheel(0, 200)
  await page.waitForTimeout(100)
  assert.ok((await offMiddle()) < 2, 'zooming out leaves it in the middle')
  // Ctrl + wheel, which is also what a pinch on a touchpad sends, does the same.
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -200)
  await page.keyboard.up('Control')
  await page.waitForTimeout(100)
  await page.mouse.move(centre.x, centre.y)
  // Where the page is once it no longer slides.
  const settled = async () => {
    let last = -1
    for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(60)) {
      const now = await scrollTop()
      if (now === last) return Math.round(now)
      last = now
    }
    throw new Error('the page keeps moving')
  }
  const toTop = () =>
    reader()
      .locator('.reader-stage')
      .evaluate((element) => (element.scrollTop = 0))
  // Holds a key as a keyboard does, with repeated presses.
  const hold = async (key: string, presses: number) => {
    for (let i = 0; i < presses; i++) {
      await page.keyboard.down(key)
      await page.waitForTimeout(30)
    }
    await page.keyboard.up(key)
  }
  // R-744: the arrows slide the page a little and never turn it, not even after a rest at its end.
  await toTop()
  const trail = page.evaluate(
    () =>
      new Promise<number[]>((done) => {
        const seen: number[] = []
        const next = () => {
          seen.push(document.querySelector('.reader-stage')!.scrollTop)
          if (seen.length < 60) requestAnimationFrame(next)
          else done(seen)
        }
        next()
      })
  )
  await page.keyboard.press('ArrowDown')
  assert.ok(new Set(await trail).size >= 4, 'the page slides: ' + [...new Set(await trail)])
  assert.equal(await settled(), 100, 'one press moves a little')
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown')
  await settled()
  assert.ok(await atEnd())
  await page.waitForTimeout(700)
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(200)
  assert.equal(await shown(), '1', 'the arrows do not turn the page')
  // Space moves the same way; held down it stops at the end of the page.
  await toTop()
  await page.keyboard.press(' ')
  assert.equal(await settled(), 100, 'Space moves a little')
  await hold(' ', 70)
  await settled()
  assert.ok(await atEnd())
  assert.equal(await shown(), '1', 'a held Space does not turn the page')
  // Pressed again right after reaching the end it still stays; after a rest it turns the page.
  await toTop()
  await page.waitForTimeout(100)
  for (let i = 0; i < 20; i++) await page.keyboard.press(' ')
  await page.waitForFunction(() => {
    const stage = document.querySelector('.reader-stage')!
    return stage.scrollTop >= stage.scrollHeight - stage.clientHeight - 1
  })
  await page.keyboard.press(' ')
  await page.waitForTimeout(100)
  assert.equal(await shown(), '1', 'the end of the page is not run past')
  await page.waitForTimeout(700)
  await watchPaints()
  await page.keyboard.press(' ')
  await waitPages('2')
  // R-740: no picture in between shows the page being left somewhere else than at its end.
  const strayed = (await paints()).filter((paint) => paint.pages === '1' && !paint.atEnd)
  assert.deepEqual(strayed, [], 'the page being left does not jump before the next one appears')
  assert.equal(await scrollTop(), 0, 'the next page starts at its top')
  await page.keyboard.press('PageUp')
  await waitPages('1')
  assert.ok(await atEnd(), 'reading back shows the end of the page before')
  await page.keyboard.press('PageDown')
  await waitPages('2')
  await page.keyboard.press('r')
  await page.keyboard.press('Shift+ ')
  await waitPages('1')
  // The whole page is on screen: nothing to move.
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(200)
  assert.equal(await shown(), '1')
  // Two-page mode: the wide page 4 stands alone, and so does page 3 before it.
  await page.keyboard.press('d')
  await waitPages('1–2')
  await page.keyboard.press(' ')
  await waitPages('3')
  await page.keyboard.press(' ')
  await waitPages('4')
  // Let the page turn finish sliding.
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(base, 'shot', 'r374-reader-wide-page.png') })
  await page.keyboard.press(' ')
  await waitPages('5–6')
  await page.keyboard.press('PageUp')
  await waitPages('4')
  await page.keyboard.press('PageUp')
  await waitPages('3')
  const stage = (await reader().locator('.reader-stage').boundingBox())!
  // R-742: each half turns the page, right up to the middle (right to left: the left side is onward).
  await page.mouse.click(stage.x + stage.width * 0.47, stage.y + stage.height / 2)
  await waitPages('4')
  await page.waitForTimeout(300)
  await page.mouse.click(stage.x + stage.width * 0.53, stage.y + stage.height / 2)
  await waitPages('3')
  await page.waitForTimeout(300)
  // The click that brings the window to the front does not turn the page; the next one does.
  await page.evaluate(() =>
    window.addEventListener('pointerdown', () => window.dispatchEvent(new Event('focus')), {
      capture: true,
      once: true,
    })
  )
  await page.mouse.click(stage.x + stage.width * 0.8, stage.y + stage.height / 2)
  await page.waitForTimeout(300)
  assert.equal(await shown(), '3', 'coming back to the window does not turn the page')
  await page.mouse.click(stage.x + stage.width * 0.8, stage.y + stage.height / 2)
  await waitPages('1–2')
  await page.waitForTimeout(300)
  await page.mouse.click(stage.x + stage.width * 0.2, stage.y + stage.height / 2)
  await waitPages('3')
  await page.waitForTimeout(300)
  // Dragging with the mouse turns nothing.
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2)
  await page.mouse.down()
  await page.mouse.move(stage.x + stage.width / 2 - 250, stage.y + stage.height / 2, { steps: 6 })
  await page.mouse.up()
  await page.waitForTimeout(300)
  assert.equal(await shown(), '3', 'a mouse drag does not turn the page')
  const touch = await finger(page)
  // R-392: a finger dragging part of the way shows the page beside it coming in; letting go short puts both back.
  const middle = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 }
  await touch.down(middle.x, middle.y)
  await touch.move(middle.x - 80, middle.y)
  await page.waitForTimeout(100)
  const peek = page.locator('.reader-peek-right')
  assert.equal(await peek.evaluate((node) => getComputedStyle(node).visibility), 'visible')
  assert.ok((await peek.locator('img').count()) >= 1, 'the next page is drawn beside')
  // R-392: every page has the whole window; the one beside waits exactly one window away and moves with the drag.
  const slot = await peek.evaluate((node) => node.getBoundingClientRect().left)
  const current = await page
    .locator('.reader-frame-layer.is-active')
    .evaluate((node) => node.getBoundingClientRect().left)
  assert.ok(Math.abs(slot - current - stage.width) < 2, `one window apart: ${current} → ${slot}`)
  assert.ok(current < stage.x - 40, 'the strip has moved with the pointer: ' + current)
  await touch.move(middle.x - 300, middle.y)
  await page.screenshot({ path: path.join(base, 'shot', 'r392-drag-peek.png') })
  await touch.move(middle.x - 80, middle.y)
  // Held for a moment, so the release is not a quick flick (which turns the page).
  await page.waitForTimeout(300)
  await touch.up()
  await page.waitForTimeout(400)
  assert.equal(await peek.evaluate((node) => getComputedStyle(node).visibility), 'hidden')
  assert.equal(await shown(), '3', 'a short drag does not turn')
  // R-378 / R-557: page-turn transition lives inside the Reading Settings popover.
  const settingsBtn = reader().getByRole('button', { name: '閱讀設定', exact: true })
  const transition = page.getByRole('button', { name: /^翻頁過渡/ })
  await settingsBtn.click()
  assert.equal(await transition.getAttribute('aria-pressed'), 'true')
  await settingsBtn.click()
  const entering = () =>
    page.evaluate(() =>
      /enter-/.test(document.querySelector('.reader-frame-layer.is-active')?.className ?? '')
    )
  await settingsBtn.click()
  await transition.click()
  assert.equal(await transition.getAttribute('aria-pressed'), 'false')
  await settingsBtn.click()
  // R-392: with the transition off a drag does not move the page or show the one beside.
  await touch.down(middle.x, middle.y)
  await touch.move(middle.x - 120, middle.y)
  assert.equal(
    await page
      .locator('.reader-frame-layer.is-active')
      .evaluate((node) => (node as HTMLElement).style.transform),
    ''
  )
  assert.equal(
    await page.locator('.reader-peek-right').evaluate((node) => getComputedStyle(node).visibility),
    'hidden'
  )
  await touch.move(middle.x, middle.y, 3)
  await page.waitForTimeout(300)
  await touch.up()
  // Far enough, it still turns on release, both ways (right to left: a drag to the right is onward).
  // Not onto page 4, which is wider than the window and is panned instead.
  for (const [dx, pages] of [
    [-250, '1–2'],
    [250, '3'],
  ] as const) {
    await touch.down(middle.x, middle.y)
    await touch.move(middle.x + dx, middle.y)
    await page.waitForTimeout(300)
    await touch.up()
    await waitPages(pages)
  }
  await reader().locator('.reader-stage').focus()
  await page.keyboard.press(' ')
  await waitPages('4')
  assert.equal(await entering(), false, 'no slide with the transition off')
  await settingsBtn.click()
  await transition.click()
  assert.equal(await transition.getAttribute('aria-pressed'), 'true')
  await settingsBtn.click()
  await reader().locator('.reader-stage').focus()
  await page.keyboard.press('PageUp')
  await waitPages('3')
  assert.equal(await entering(), true, 'the slide is back')
  // R-376: in immersive reading Tab on the page does not walk into the hidden tool rail.
  await page.keyboard.press('f')
  await page.waitForFunction(() => !!document.fullscreenElement)
  // R-743: a note says how to bring the panels out; the right button does, and hides them again.
  await page.locator('.reader-hint', { hasText: '按滑鼠右鍵可以顯示工具列' }).waitFor()
  const bars = (count: number) =>
    page.waitForFunction(
      (wanted) => document.querySelectorAll('.reader-bars').length === wanted,
      count
    )
  const rightClick = () => page.mouse.click(middle.x, middle.y, { button: 'right' })
  const before = await shown()
  await rightClick()
  await bars(1)
  await page.locator('.reader-hint').waitFor({ state: 'detached' })
  await rightClick()
  await bars(0)
  // For a finger it is a tap in the middle of the screen.
  const screenSize = await page.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 }))
  for (const count of [1, 0]) {
    await touch.down(screenSize.x, screenSize.y)
    await touch.up()
    await bars(count)
  }
  assert.equal(await shown(), before, 'the panels come and go without turning the page')
  // R-742: without the toolbar the size is shown for a moment while it changes.
  await page.keyboard.press('+')
  await page.locator('.reader-zoom-note', { hasText: '125%' }).waitFor()
  await page.locator('.reader-zoom-note').waitFor({ state: 'detached' })
  await page.keyboard.press('r')
  // Webtoon mode has the same panels.
  await page.keyboard.press('v')
  await page.locator('.reader-webtoon').waitFor()
  await rightClick()
  await bars(1)
  // R-765: the same zoom buttons change the width of the column; the place in the middle of the window stays.
  const rail = page.locator('.reader-rail')
  const railButton = (name: string) => rail.getByRole('button', { name, exact: true })
  const note = (text: string) => page.locator('.reader-zoom-note', { hasText: text }).waitFor()
  const column = () =>
    page.locator('.reader-webtoon-column').evaluate((node) => Number.parseFloat(node.style.width))
  const middlePlace = () =>
    page.locator('.reader-webtoon').evaluate((node) => {
      const middle = node.getBoundingClientRect().top + node.clientHeight / 2
      const pages = [...node.querySelectorAll('.reader-webtoon-page')]
      const index = pages.findIndex((entry) => entry.getBoundingClientRect().bottom > middle)
      const box = pages[index].getBoundingClientRect()
      return index + (middle - box.top) / box.height
    })
  await railButton('重設縮放').click()
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>('.reader-webtoon-column')?.style.width === '100%'
  )
  assert.equal(await railButton('放大').isDisabled(), true)
  const place = await middlePlace()
  await railButton('縮小').click()
  await note('95%')
  assert.equal(await column(), 95)
  assert.ok(Math.abs((await middlePlace()) - place) < 0.02, 'the place read stays in the middle')
  await railButton('放大').click()
  await note('100%')
  // Every dividing line has a button on both sides.
  assert.equal(await rail.locator('.reader-rail-gap').count(), 2)
  assert.equal(await rail.locator('.reader-rail-gap + button').count(), 2)
  assert.equal(await rail.locator('button + .reader-rail-gap').count(), 2)
  await rightClick()
  await bars(0)
  await page.keyboard.press('v')
  await page.locator('.reader-webtoon').waitFor({ state: 'detached' })
  await reader().locator('.reader-stage').focus()
  await page.waitForFunction(() => document.activeElement?.matches('.reader-stage'))
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(150)
  assert.ok(
    await page.evaluate(() => document.activeElement?.matches('.reader-stage')),
    'Tab leaves the focus on the page'
  )
  assert.equal(await page.locator('.reader-rail:has(:focus-visible)').count(), 0)
  // R-741: Q brings out the queue alone in immersive reading, and hides it again.
  const queueOut = (out: boolean) =>
    page.waitForFunction((wanted) => {
      const queue = document.querySelector('.media-queue-slot>.media-queue')
      const style = queue && getComputedStyle(queue)
      const shown =
        style?.opacity === '1' && getComputedStyle(queue!.parentElement!).opacity === '1'
      return shown === wanted
    }, out)
  await queueOut(false)
  await page.keyboard.press('q')
  await queueOut(true)
  assert.equal(await page.locator('.reader-bars').count(), 0, 'the other panels stay hidden')
  await page.keyboard.press('q')
  await queueOut(false)
  // R-744: T and A do nothing any more.
  await page.keyboard.press('t')
  await page.keyboard.press('a')
  await page.waitForTimeout(200)
  assert.ok(await page.evaluate(() => !!document.fullscreenElement))
  await page.keyboard.press('f')
  await page.waitForFunction(() => !document.fullscreenElement)
  await page.keyboard.press('q')
  await queueOut(true)
  await page.keyboard.press('q')
  await queueOut(false)
  await reader().locator('.reader-stage').focus()
  // Outside immersive reading Tab moves through the toolbar as before.
  await page.waitForFunction(() => document.activeElement?.matches('.reader-stage'))
  // The toolbar comes back with the window leaving fullscreen; Tab goes into it once it is there.
  await page.locator('.reader-toolbar').waitFor()
  await page.keyboard.press('Tab')
  await page.waitForFunction(() => !document.activeElement?.matches('.reader-stage'))
  // R-747: pages shown together stand in one frame of the queue, the first one on the right; page 4 is wide and alone.
  await page.keyboard.press('q')
  await queueOut(true)
  const spreadButton = reader().getByRole('button', { name: '雙頁', exact: true })
  if ((await spreadButton.getAttribute('aria-pressed')) !== 'true') await spreadButton.click()
  await page.locator('.media-queue').getByRole('button', { name: '001.png', exact: true }).click()
  await waitPages('1–2')
  await page.locator('.media-queue-row.together.current').waitFor()
  const queueRowsNow = await page.locator('.media-queue-row').evaluateAll((rows) =>
    rows.map((row) =>
      [...row.querySelectorAll('button')]
        .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
        .map((button) => button.textContent)
        .join(' ')
    )
  )
  assert.deepEqual(queueRowsNow, ['2 1', '3', '4', '6 5', '8 7'])
  assert.equal(await page.locator('.media-queue button.active').count(), 2)
  assert.equal(await page.locator('.media-queue>header strong').innerText(), '第 1–2 頁 / 共 8 頁')
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS wheel zooms, clicks turn, keys read on, right button shows the panels, wide pages stand alone. ' +
      root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
