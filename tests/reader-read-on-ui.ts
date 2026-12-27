import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-372, R-373, R-374: reading on in the manga reader. The wheel turns the page (Ctrl + wheel zooms), Space and the
// Page keys finish a page larger than the window before turning it, and in two-page mode a page wider than tall
// gets the screen to itself.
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
  // The wheel turns the page; a second notch right after the first does not turn another.
  await page.mouse.wheel(0, 100)
  await page.waitForTimeout(40)
  await page.mouse.wheel(0, 100)
  await waitPages('2')
  await page.waitForTimeout(400)
  assert.equal(await shown(), '2', 'two quick notches turn one page')
  await page.mouse.wheel(0, -100)
  await waitPages('1')
  await page.waitForTimeout(300)
  // Ctrl + wheel zooms.
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -400)
  await page.keyboard.up('Control')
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
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, 200)
  await page.waitForTimeout(100)
  assert.ok((await offMiddle()) < 2, 'zooming out leaves it in the middle')
  await page.mouse.wheel(0, -200)
  await page.keyboard.up('Control')
  await page.waitForTimeout(600)
  await page.mouse.move(centre.x, centre.y)
  // The wheel now moves the enlarged page, and reaching its end does not turn it in the same spin.
  await page.mouse.wheel(0, 5000)
  await page.waitForFunction(() => document.querySelector('.reader-stage')!.scrollTop > 0)
  await page.mouse.wheel(0, 100)
  await page.waitForTimeout(100)
  assert.equal(await shown(), '1', 'the spin that reached the end does not turn the page')
  // R-738: however long the wheel keeps going, the page stays; after a rest the next notch turns it. Turning back
  // with the wheel shows the end of the page before.
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(300)
    await page.mouse.wheel(0, 100)
  }
  await page.waitForTimeout(100)
  assert.equal(await shown(), '1', 'a wheel that keeps going does not turn the page')
  await page.waitForTimeout(700)
  await watchPaints()
  await page.mouse.wheel(0, 100)
  await waitPages('2')
  // R-740: no picture in between shows the page being left somewhere else than at its end.
  const strayed = (await paints()).filter((paint) => paint.pages === '1' && !paint.atEnd)
  assert.deepEqual(strayed, [], 'the page being left does not jump before the next one appears')
  assert.equal(await scrollTop(), 0, 'the next page starts at its top')
  await page.waitForTimeout(700)
  await page.mouse.wheel(0, -100)
  await waitPages('1')
  assert.ok(await atEnd(), 'the page before shows its end')
  await reader()
    .locator('.reader-stage')
    .evaluate((element) => (element.scrollTop = 0))
  // R-739: the arrows move the page a notch at a time; held down, they stop at its end.
  await page.waitForTimeout(600)
  await page.keyboard.press('ArrowDown')
  assert.equal(Math.round(await scrollTop()), 100, 'one press moves a notch')
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(100)
  assert.ok(await atEnd())
  assert.equal(await shown(), '1', 'presses that reached the end do not turn the page')
  await page.waitForTimeout(600)
  await page.keyboard.press('ArrowDown')
  await waitPages('2')
  await page.waitForTimeout(600)
  await page.keyboard.press('ArrowUp')
  await waitPages('1')
  assert.ok(await atEnd())
  await reader()
    .locator('.reader-stage')
    .evaluate((element) => (element.scrollTop = 0))
  // Space reads the rest of the page first, then turns it; the new page starts at its top.
  await page.keyboard.press(' ')
  assert.ok((await scrollTop()) > 0, 'Space moves down the page')
  assert.equal(await shown(), '1')
  for (let i = 0; i < 12 && (await shown()) === '1'; i++) {
    await page.keyboard.press('PageDown')
    await page.waitForTimeout(60)
  }
  await waitPages('2')
  assert.equal(await scrollTop(), 0)
  await page.keyboard.press('PageUp')
  await waitPages('1')
  assert.ok(await atEnd(), 'reading back with the keys shows the end of the page before')
  await page.keyboard.press('PageDown')
  await waitPages('2')
  await page.keyboard.press('r')
  await page.keyboard.press('Shift+ ')
  await waitPages('1')
  // Two-page mode: the wide page 4 stands alone, and so does page 3 before it.
  await page.keyboard.press('d')
  await waitPages('1–2')
  await page.keyboard.press('ArrowDown')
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
  await page.keyboard.press('ArrowUp')
  await waitPages('3')
  // R-558: in non-immersive mode, clicking the middle keeps the toolbar visible and does not turn the page.
  const stage = (await reader().locator('.reader-stage').boundingBox())!
  await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2)
  await page.locator('.reader-toolbar').waitFor()
  assert.equal(await shown(), '3')
  // R-737: only a small area in the very middle is not for turning (right to left: the left side is onward).
  await page.mouse.click(stage.x + stage.width * 0.37, stage.y + stage.height / 2)
  await waitPages('4')
  await page.waitForTimeout(300)
  await page.mouse.click(stage.x + stage.width * 0.55, stage.y + stage.height * 0.2)
  await waitPages('3')
  await page.waitForTimeout(300)
  // R-392: dragging part of the way shows the page beside it coming in; letting go short puts both back.
  const middle = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 }
  await page.mouse.move(middle.x, middle.y)
  await page.mouse.down()
  await page.mouse.move(middle.x - 40, middle.y, { steps: 4 })
  await page.mouse.move(middle.x - 80, middle.y, { steps: 4 })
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
  await page.mouse.move(middle.x - 300, middle.y, { steps: 6 })
  await page.screenshot({ path: path.join(base, 'shot', 'r392-drag-peek.png') })
  await page.mouse.move(middle.x - 80, middle.y, { steps: 6 })
  // Held for a moment, so the release is not a quick flick (which turns the page).
  await page.waitForTimeout(300)
  await page.mouse.up()
  await page.waitForTimeout(400)
  assert.equal(await peek.evaluate((node) => getComputedStyle(node).visibility), 'hidden')
  assert.equal(await shown(), '3', 'a short drag does not turn')
  // R-378 / R-557: page-turn transition lives inside the Reading Settings popover (or toggled via 'a').
  const settingsBtn = reader().getByRole('button', { name: '閱讀設定', exact: true })
  const transition = page.getByRole('button', { name: /^翻頁過渡/ })
  await settingsBtn.click()
  assert.equal(await transition.getAttribute('aria-pressed'), 'true')
  await settingsBtn.click()
  const entering = () =>
    page.evaluate(() =>
      /enter-/.test(document.querySelector('.reader-frame-layer.is-active')?.className ?? '')
    )
  await page.keyboard.press('a')
  await settingsBtn.click()
  assert.equal(await transition.getAttribute('aria-pressed'), 'false')
  await settingsBtn.click()
  // R-392: with the transition off a drag does not move the page or show the one beside.
  await page.mouse.move(middle.x, middle.y)
  await page.mouse.down()
  await page.mouse.move(middle.x - 120, middle.y, { steps: 6 })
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
  await page.mouse.move(middle.x, middle.y, { steps: 3 })
  await page.waitForTimeout(300)
  await page.mouse.up()
  // Far enough, it still turns on release, both ways (right to left: a drag to the right is onward).
  // Not onto page 4, which is wider than the window and is panned instead.
  for (const [dx, pages] of [
    [-250, '1–2'],
    [250, '3'],
  ] as const) {
    await page.mouse.move(middle.x, middle.y)
    await page.mouse.down()
    await page.mouse.move(middle.x + dx, middle.y, { steps: 6 })
    await page.waitForTimeout(300)
    await page.mouse.up()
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
  await page.keyboard.press('t')
  await page.waitForFunction(() => !!document.fullscreenElement)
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
  await page.keyboard.press('t')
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
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS wheel turns and zooms, keys read on, wide pages stand alone. ' + root)
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
