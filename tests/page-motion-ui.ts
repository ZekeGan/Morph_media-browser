// R-819, R-821 to R-824: the details over the whole page, the page on its way to another project or the home page, and
// what must not move meanwhile.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'page-motion-'))
const local = path.join(root, 'local')
const picture = await sharp({
  create: { width: 40, height: 50, channels: 3, background: '#467' },
})
  .png()
  .toBuffer()
const library = new Library(local, undefined, false)
await library.init()
for (const name of ['Alpha', 'Beta', 'Gamma']) {
  const media = path.join(root, name)
  for (const folder of ['One', 'Two']) {
    await fs.mkdir(path.join(media, folder), { recursive: true })
    for (let index = 0; index < 30; index++) {
      await fs.writeFile(path.join(media, folder, `picture ${index}.png`), picture)
    }
  }
  if (name === 'Beta') {
    await fs.mkdir(path.join(media, 'Game', 'Play_Data'), { recursive: true })
    for (const file of ['Play.exe', 'UnityPlayer.dll']) {
      await fs.writeFile(path.join(media, 'Game', file), 'x')
    }
  }
  await library.create(media, { name, scanAll: true, depth: { mode: 'through', level: 1 } })
}
// Shared values can be told apart from a project's own only in a folder that two projects show.
await library.create(path.join(root, 'Beta', 'One'), {
  name: 'Zeta',
  scanAll: true,
  depth: { mode: 'through', level: 1 },
})

interface Frame {
  left: number
  right: number
  // The button at the end of the header.
  close: number
}

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 850 })
let passed = false
try {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const project = (name: string) =>
    page.locator('.sidebar-project').getByRole('button', { name: '開啟專案 ' + name, exact: true })

  // The names of the animations the old and the new page get, for each way.
  await page.evaluate(() => {
    const ways: string[][] = []
    ;(window as any).__ways = ways
    ;(window as any).__heavy = 0
    const original = document.startViewTransition.bind(document)
    document.startViewTransition = ((update: () => void) => {
      const transition = original(update)
      void transition.ready.then(() => {
        // R-826: it moves before the folders of the new page are drawn.
        if (document.querySelector('.content .folder-card')) (window as any).__heavy++
        ways.push(
          document
            .getAnimations()
            .filter((one) => (one.effect as KeyframeEffect).pseudoElement?.endsWith('(page)'))
            .map((one) => (one as CSSAnimation).animationName)
            .sort()
        )
      })
      return transition
    }) as typeof document.startViewTransition
  })
  const way = async () => {
    const seen = await (
      await page.waitForFunction(() => {
        const all = (window as any).__ways as string[][]
        return all.length ? all.splice(0) : undefined
      })
    ).jsonValue()
    await page.waitForFunction(() => !document.documentElement.dataset.travel)
    const named = await page
      .locator('.content')
      .evaluate((node) => (node as HTMLElement).style.viewTransitionName)
    assert.equal(named, '', 'nothing is left of the way')
    return seen![0]
  }
  await page.getByRole('button', { name: '開啟專案 Beta', exact: true }).first().click()
  assert.deepEqual(await way(), ['page-from-right'], 'from the home page')
  await page.locator('.folder-card').first().waitFor()
  await project('Alpha').click()
  assert.deepEqual(await way(), ['page-from-top', 'page-to-bottom'], 'to the one above')
  await project('Gamma').click()
  assert.deepEqual(await way(), ['page-from-bottom', 'page-to-top'], 'to the one below')
  await button('首頁').click()
  assert.deepEqual(await way(), ['page-to-right'], 'to the home page')
  assert.equal(await page.evaluate(() => (window as any).__heavy), 0, 'the page moves first')
  await page.locator('.home-page').waitFor()

  // The details over the whole page.
  await project('Alpha').click()
  await way()
  await page.locator('.folder-card', { hasText: 'One' }).first().click()
  const toggle = button('切換詳情內容')
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  await page.locator('.gallery-tile').first().waitFor()
  const atRest = () =>
    page.waitForFunction(
      () =>
        !document.querySelector('.content-panel-slot:is([data-unfolding], [data-sliding])') &&
        !document.querySelector('.content-panel-slot[data-instant]') &&
        !document.querySelector('[data-moving]')
    )
  await atRest()
  const place = () =>
    page.evaluate((): Frame => {
      const pane = document.querySelector('.folder-panel')!.getBoundingClientRect()
      const buttons = document.querySelectorAll('.folder-panel-header button')
      return {
        left: pane.left,
        right: pane.right,
        close: [...buttons].at(-1)!.getBoundingClientRect().right,
      }
    })
  // Where the panel is at five points of its way, whatever the frame rate; then it goes on by itself.
  const watch = (name: string) =>
    page.evaluate(async (label): Promise<Frame[]> => {
      const press = `.folder-panel-header button[aria-label="${label}"]`
      document.querySelector<HTMLElement>(press)!.click()
      const until = performance.now() + 5000
      let slot: HTMLElement | null = null
      while (!(slot = document.querySelector('.content-panel-slot[data-unfolding]'))) {
        if (performance.now() > until) throw new Error('The panel does not move: ' + label)
        await new Promise((done) => requestAnimationFrame(done))
      }
      const pane = slot.querySelector<HTMLElement>('.folder-panel')!
      const buttons = slot.querySelectorAll('.folder-panel-header button')
      const ways = [pane, pane.querySelector('.folder-panel-header')!].flatMap((one) =>
        one.getAnimations().filter((way) => !(way instanceof CSSTransition))
      )
      const frames = [0, 45, 90, 135, 179].map((time) => {
        for (const way of ways) {
          way.pause()
          way.currentTime = time
        }
        const { left, right } = pane.getBoundingClientRect()
        return { left, right, close: [...buttons].at(-1)!.getBoundingClientRect().right }
      })
      for (const way of ways) way.play()
      return frames
    }, name)
  const side = await place()
  const goes = (frames: Frame[], way: 1 | -1, what: string) => {
    const said = what + ': ' + JSON.stringify(frames)
    assert.ok(
      frames.every(({ left }, index) => !index || (left - frames[index - 1].left) * way > 0),
      'one way only, ' + said
    )
  }

  const opening = await watch('放大內容區')
  goes(opening, -1, 'grows')
  assert.ok(Math.abs(opening[0].left - side.left) < 60, 'from the side: ' + opening[0].left)
  await atRest()
  const full = await place()
  assert.ok(full.left < side.left - 300, 'over the whole page')
  for (const { close } of opening) {
    assert.ok(Math.abs(close - side.close) < 3, 'its buttons stay: ' + JSON.stringify(opening))
  }

  const closing = await watch('還原內容區')
  goes(closing, 1, 'shrinks')
  for (const { close } of closing) {
    assert.ok(Math.abs(close - side.close) < 3, 'its buttons stay: ' + JSON.stringify(closing))
  }
  await atRest()
  const back = await place()
  assert.ok(Math.abs(back.left - side.left) < 1, JSON.stringify({ back, side }))

  // Turned round half way, it goes on from there.
  await button('放大內容區').click()
  const turned = await page.evaluate(async () => {
    const pane = document.querySelector<HTMLElement>('.folder-panel')!
    for (const one of document
      .querySelector('.content-panel-slot')!
      .getAnimations({ subtree: true })) {
      one.pause()
      one.currentTime = 40
    }
    const before = pane.getBoundingClientRect().left
    document
      .querySelector<HTMLElement>('.folder-panel-header button[aria-label="還原內容區"]')!
      .click()
    await new Promise((done) => requestAnimationFrame(done))
    return { before, after: pane.getBoundingClientRect().left }
  })
  assert.ok(turned.after >= turned.before - 2, 'no jump to full width: ' + JSON.stringify(turned))
  await atRest()

  // Closed from there, it leaves as a whole.
  await button('放大內容區').click()
  await page.locator('.content-expanded').waitFor()
  await atRest()
  const leaving = await watch('關閉資料夾內容')
  goes(leaving, 1, 'slides out')
  assert.ok(leaving.at(-1)!.left > full.left + 300, JSON.stringify(leaving.at(-1)))
  await atRest()
  assert.equal(await page.locator('.content-panel-slot').getAttribute('data-open'), 'false')

  // R-823: between content and settings only the slide moves; what it brings is where it stays.
  await project('Beta').click()
  await way()
  const panelTab = (name: string) =>
    page.locator('.folder-panel-dock-tabs').getByText(name, { exact: true }).click()
  await page.locator('.folder-card', { hasText: 'One' }).first().click()
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  await page.locator('.gallery-tile').first().waitFor()
  await atRest()
  const isLong = await page
    .locator('.folder-panel-body')
    .evaluate((body) => body.scrollHeight > body.clientHeight)
  assert.ok(isLong, 'the content has a scrollbar, the settings have none')
  const settled = page.evaluate(
    () =>
      new Promise<number[]>((resolve, reject) => {
        const until = performance.now() + 8000
        const places: number[] = []
        let still = 0
        const step = () => {
          const row = document.querySelector<HTMLElement>('.data-scope-switch')
          const view = row?.closest<HTMLElement>('.panel-view')
          if (row && view) {
            const slid = new DOMMatrixReadOnly(getComputedStyle(view).transform).m41
            places.push(Math.round((row.getBoundingClientRect().left - slid) * 10) / 10)
            if (!document.querySelector('.panel-views[data-sliding]')) still++
          }
          if (still > 10) resolve(places)
          else if (performance.now() > until) reject(new Error('The settings did not come'))
          else requestAnimationFrame(step)
        }
        step()
      })
  )
  await panelTab('設定')
  const places = await settled
  const last = places.at(-1)!
  assert.ok(
    places.every((left) => Math.abs(left - last) <= 1),
    'the row stays where it comes to: ' + JSON.stringify(places)
  )
  await panelTab('內容')
  await page.waitForFunction(() => !document.querySelector('.panel-views[data-sliding]'))

  // R-824: while the app settings are read, what a folder still lacks stays listed.
  await page.locator('.folder-card', { hasText: 'Game' }).first().click()
  await panelTab('設定')
  await page.locator('.folder-todo-bar').waitFor()
  await page.waitForFunction(() => !document.querySelector('.panel-views[data-sliding]'))
  await page.evaluate(() => {
    const bar = document.querySelector('.folder-todo-bar')!
    ;(window as any).__gone = 0
    new MutationObserver(() => {
      if (!bar.isConnected) (window as any).__gone++
    }).observe(document.body, { childList: true, subtree: true })
  })
  await button('應用程式設定').click()
  await page.locator('.mantine-Modal-content').waitFor()
  await page.waitForTimeout(600)
  assert.equal(await page.evaluate(() => (window as any).__gone), 0, 'the bar stays')
  await page.keyboard.press('Escape')
  await page.locator('.mantine-Modal-content').waitFor({ state: 'hidden' })

  // Reduced motion: everything is simply there.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await project('Gamma').click()
  await page.locator('.folder-card').first().waitFor()
  assert.equal(await page.evaluate(() => (window as any).__ways.length), 0)

  assert.deepEqual(errors, [])
  passed = true
  console.log('Page motion passed')
} finally {
  if (!passed) await reportFailure(page, root)
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
