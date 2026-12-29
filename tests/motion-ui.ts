import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, openPanel, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-786, R-787, R-789, R-798: what slides, which way, and that nothing does with reduced motion. R-807, R-809: frame by
// frame, a closing dialog is seen on its way and folding never shows what is already covered.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'motion-'))
const local = path.join(root, 'local')
const media = path.join(root, 'Folders')
for (const name of ['One', 'Two', 'Three']) {
  await fs.mkdir(path.join(media, name), { recursive: true })
}
// A folder inside one, for the list of subfolders in its panel.
await fs.mkdir(path.join(media, 'One', 'Inner'), { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Motion',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})

// What one frame shows of a dialog: how much of it, and where its middle lies.
interface Seen {
  opacity: number
  width: number
  x: number
  y: number
}

interface Move {
  name: string
  view: string
  from: string
  to: string
}

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 850 })
let passed = false
try {
  await page.evaluate(() => {
    const moves: Move[] = []
    ;(window as any).__moves = moves
    const original = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = original.apply(this, args)
      const frames = (animation.effect as KeyframeEffect).getKeyframes()
      moves.push({
        name: String(this.className),
        view: (this as HTMLElement).dataset.view ?? '',
        from: String(frames[0]?.transform ?? ''),
        to: String(frames.at(-1)?.transform ?? ''),
      })
      return animation
    }
  })
  // What moved since the last call.
  const moves = (part: string) =>
    page.evaluate((name) => {
      const all = (window as any).__moves as Move[]
      return all.splice(0).filter((move) => move.name.includes(name))
    }, part)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const selected = (name: string) =>
    page.getByRole('tab', { name, exact: true, selected: true }).waitFor()
  const still = () => page.waitForFunction(() => !document.querySelector('[data-leaving]'))
  const comesFromRight = async (view: string) => {
    const entering = (await moves('ui-slide-view')).find((move) => move.view === view)
    assert.equal(entering?.from, 'translateX(100%)', view + ' comes from the right')
  }
  const comesFromLeft = async (view: string) => {
    const entering = (await moves('ui-slide-view')).find((move) => move.view === view)
    assert.equal(entering?.from, 'translateX(-100%)', view + ' comes from the left')
  }

  // Every frame of the dialog that is there, until it is gone.
  const watchDialog = () =>
    page.evaluate(
      () =>
        new Promise<Seen[]>((resolve, reject) => {
          const dialog = document.querySelector<HTMLElement>('.mantine-Modal-content')!
          const seen: Seen[] = []
          const until = performance.now() + 3000
          const frame = () => {
            if (!dialog.isConnected) return resolve(seen)
            if (performance.now() > until) return reject(new Error('The dialog did not go'))
            const box = dialog.getBoundingClientRect()
            seen.push({
              opacity: Number(getComputedStyle(dialog).opacity),
              width: box.width,
              x: box.left + box.width / 2,
              y: box.top + box.height / 2,
            })
            requestAnimationFrame(frame)
          }
          frame()
        })
    )
  // How much of the content of a fold is seen, from 0 to 1: what its clip leaves of it.
  await page.evaluate(() => {
    ;(window as any).__shown = (fold: HTMLElement) => {
      if (!fold.isConnected || fold.hidden || !fold.checkVisibility()) return 0
      const body = fold.firstElementChild as HTMLElement
      const inset = /^inset\((.*)\)$/.exec(getComputedStyle(body).clipPath)?.[1]
      if (!inset) return 1
      const parts = inset.match(/calc\([^)]*\)|\S+/g)!
      let hidden = 0
      const bottom = parts[2] ?? parts[0]
      for (const [, sign, value, unit] of bottom.matchAll(/([-+])?\s*([\d.]+)(px|%)/g)) {
        const pixels = unit === '%' ? (Number(value) * body.offsetHeight) / 100 : Number(value)
        hidden += sign === '-' ? -pixels : pixels
      }
      return Math.max(0, 1 - hidden / body.offsetHeight)
    }
  })
  // Closes a <details> and gives what each frame showed of its content, a few frames past its end.
  const foldAway = (details: string) =>
    page.evaluate(
      (selector) =>
        new Promise<number[]>((resolve, reject) => {
          const fold = document.querySelector<HTMLElement>(selector + ' > .ui-fold')!
          const shown = () => (window as any).__shown(fold) as number
          const seen = [shown()]
          const until = performance.now() + 3000
          let after = 0
          const frame = () => {
            seen.push(shown())
            if (fold.hidden) after++
            if (after > 3) return resolve(seen)
            if (performance.now() > until) return reject(new Error('The fold did not close'))
            requestAnimationFrame(frame)
          }
          document.querySelector<HTMLElement>(selector + ' > summary')!.click()
          requestAnimationFrame(frame)
        }),
      details
    )
  const assertFoldsAway = async (details: string) => {
    const seen = await foldAway(details)
    seen.forEach((now, index) => {
      assert.ok(
        !index || now <= seen[index - 1] + 0.01,
        details + ' shows again: ' + seen.join(' ')
      )
    })
    assert.ok(
      seen.some((now) => now > 0.01 && now < 0.99),
      'on its way: ' + seen
    )
    assert.equal(seen.at(-1), 0)
  }
  // Opens a <details> and turns it round twice, each time stopped in the middle of the way. Gives what was there right
  // before and right after each turn: how much of the content, and where what follows lies.
  const turnRound = (details: string) =>
    page.evaluate(async (selector) => {
      const owner = document.querySelector<HTMLElement>(selector)!
      const fold = owner.querySelector<HTMLElement>(':scope > .ui-fold')!
      const summary = owner.querySelector<HTMLElement>(':scope > summary')!
      // React answers a click before the next microtask of the page's own.
      const click = async () => {
        summary.click()
        await new Promise<void>((resolve) => queueMicrotask(resolve))
      }
      const now = () => ({
        shown: (window as any).__shown(fold) as number,
        top: owner.nextElementSibling!.getBoundingClientRect().top,
      })
      const turn = async () => {
        for (const one of document.getAnimations()) {
          if (one instanceof CSSTransition || one instanceof CSSAnimation) continue
          one.pause()
          one.currentTime = 40
        }
        const before = now()
        await click()
        return { before, after: now() }
      }
      await click()
      return [await turn(), await turn()]
    }, details)
  // Nothing of a fold is left on the page once it is over.
  const atRest = async (details: string) => {
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((one) => one instanceof CSSTransition || one instanceof CSSAnimation)
    )
    const left = await page.locator(details + ' > .ui-fold').evaluate((fold) => ({
      style: fold.getAttribute('style') ?? '',
      isFolding: fold.hasAttribute('data-folding'),
      clip: getComputedStyle(fold.firstElementChild!).clipPath,
    }))
    assert.deepEqual(left, { style: '', isFolding: false, clip: 'none' })
  }

  await button('開啟專案 Motion').first().click()

  // The mark of a row of segments starts where the last choice was.
  const modes = page.getByRole('radiogroup', { name: '瀏覽模式', exact: true })
  await modes.waitFor()
  await page.locator('.folder-card').first().waitFor()
  await moves('')
  await modes.getByText('表格', { exact: true }).click()
  await modes.getByRole('radio', { name: '表格', exact: true, checked: true }).waitFor()
  const [right] = await moves('ui-mark')
  assert.match(right.from, /^translateX\(-\d/, 'the mark comes from the segment on the left')
  await modes.getByText('卡片', { exact: true }).click()
  await modes.getByRole('radio', { name: '卡片', exact: true, checked: true }).waitFor()
  const [left] = await moves('ui-mark')
  assert.match(left.from, /^translateX\(\d/, 'and from the one on the right')

  // Content and settings of the right panel.
  await openPanel(page)
  await page.locator('.folder-card').filter({ hasText: 'One' }).first().click()
  await tab('設定').waitFor()
  await moves('')
  await tab('設定').click()
  await selected('設定')
  await page.locator('.folder-settings').waitFor()
  const panel = (await moves('ui-slide-view')).filter((move) => move.from.includes('100%'))
  assert.equal(panel[0]?.from, 'translateX(100%)', 'the settings come from the right')
  await still()
  await tab('進階').click()
  await selected('進階')
  await comesFromRight('advanced')
  await still()
  await tab('資料').click()
  await selected('資料')
  await comesFromLeft('fields')
  await still()

  // A dialog grows out of its button, its tabs slide, and it shrinks back into the button.
  await moves('')
  await button('應用程式設定').click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.waitFor()
  await page.waitForFunction(() =>
    ((window as any).__moves as Move[]).some((move) => move.name.includes('Modal-content'))
  )
  const [grown] = await moves('Modal-content')
  assert.match(grown.from, /^translate\(.+\) scale\(0\.\d+\)$/, 'grows out of the button')
  await tab('備份與還原').click()
  await selected('備份與還原')
  await comesFromRight('data')
  // Quickly on: the last one chosen is there, and only one tab is left behind at a time.
  await tab('外部工具').click()
  await tab('外觀與語言').click()
  await selected('外觀與語言')
  assert.ok((await page.locator('[data-leaving]').count()) <= 2)
  await still()
  assert.equal(await settings.getByRole('tabpanel').count(), 1)
  await moves('')
  const opener = (await button('應用程式設定').boundingBox())!
  const toButton = (seen: Seen) =>
    Math.hypot(seen.x - opener.x - opener.width / 2, seen.y - opener.y - opener.height / 2)
  const closing = watchDialog()
  await settings.getByRole('button', { name: '關閉應用程式設定', exact: true }).click()
  const frames = await closing
  await settings.waitFor({ state: 'hidden' })
  const [shrunk] = await moves('Modal-content')
  assert.match(shrunk.to, /^translate\(.+\) scale\(0\.\d+\)$/, 'shrinks back into it')
  const [full] = frames
  const onItsWay = frames.filter((seen) => seen.opacity > 0.5 && seen.width < full.width * 0.95)
  assert.ok(onItsWay.length >= 2, 'seen while it shrinks: ' + JSON.stringify(frames))
  assert.ok(toButton(onItsWay.at(-1)!) < toButton(full), 'toward its button')
  assert.ok(
    frames.every((seen) => seen.width < full.width * 0.3 || seen.opacity > 0.5),
    'not gone before it is small: ' + JSON.stringify(frames)
  )

  // R-820: the search comes out of its field and goes back into it, with the mouse and with the keyboard.
  const search = page.locator('.folder-search-dialog')
  const field = (await page.locator('.search-launcher').boundingBox())!
  for (const byKey of [false, true]) {
    if (byKey) await page.keyboard.press('Control+k')
    else await page.locator('.search-launcher').click()
    await search.waitFor()
    const said = byKey ? 'with the keyboard' : 'with the mouse'
    // Where its first and its last frame lie on the screen: what the clip leaves of the dialog.
    const ways = () =>
      page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>('.mantine-Modal-content')!
        const way = dialog.getAnimations().find((one) => !(one instanceof CSSTransition))!
        const time = way.currentTime
        way.pause()
        const at = (when: number) => {
          way.currentTime = when
          const { left, top, width, height } = dialog.getBoundingClientRect()
          const cut = getComputedStyle(dialog)
            .clipPath.split('round')[0]
            .match(/-?[\d.]+(?=px)/g)!
            .map(Number)
          const [up, right, down, side] = [cut[0], cut[1], cut[2] ?? cut[0], cut[3] ?? cut[1]]
          return {
            x: left + side,
            y: top + up,
            width: width - side - right,
            height: height - up - down,
          }
        }
        const seen = { first: at(0), last: at(180) }
        way.currentTime = time
        way.play()
        return seen
      })
    const isField = (box: { x: number; y: number; width: number; height: number }) =>
      (['x', 'y', 'width', 'height'] as const).every(
        (side) => Math.abs(box[side] - field[side]) < 2
      )
    const opening = (await ways()).first
    assert.ok(isField(opening), said + ' out of the field: ' + JSON.stringify({ opening, field }))
    await page.waitForFunction(() =>
      document
        .querySelector('.mantine-Modal-content')!
        .getAnimations()
        .every((one) => one.playState === 'finished')
    )
    await moves('')
    await page.keyboard.press('Escape')
    const [back] = await moves('Modal-content')
    assert.match(back?.to ?? '', /^translate\([^)]+\)$/, said + ' back, without getting smaller')
    await search.waitFor({ state: 'hidden' })
  }
  await moves('')

  // Another one opened with the keyboard has no button to come from.
  await page.keyboard.press('F1')
  const keys = page.locator('.shortcuts-body')
  await keys.waitFor()
  await page.waitForFunction(() => {
    const dialog = document.querySelector('.mantine-Modal-content')!
    return getComputedStyle(dialog).opacity === '1' && !dialog.getAnimations().length
  })
  await moves('')
  const fading = watchDialog()
  await page.keyboard.press('Escape')
  const faded = await fading
  await keys.waitFor({ state: 'hidden' })
  assert.deepEqual(await moves('Modal-content'), [])
  assert.ok(
    faded.filter((seen) => seen.opacity > 0.05 && seen.opacity < 0.95).length >= 2,
    'fades: ' + JSON.stringify(faded)
  )

  // Closed while it grows, it goes back from where it is.
  await button('應用程式設定').click()
  await page.waitForFunction(() => {
    const way = document
      .querySelector('.mantine-Modal-content')
      ?.getAnimations()
      .find((one) => !(one instanceof CSSTransition))
    if (!way) return false
    way.pause()
    way.currentTime = 30
    return true
  })
  const turned = watchDialog()
  await settings
    .getByRole('button', { name: '關閉應用程式設定', exact: true })
    .evaluate((node: HTMLElement) => node.click())
  const back = await turned
  await settings.waitFor({ state: 'hidden' })
  assert.ok(
    back.every((seen) => seen.width <= back[0].width + 2),
    'no jump to full size: ' + JSON.stringify(back)
  )
  assert.ok(
    back.some((seen) => seen.opacity > 0.5 && seen.width < back[0].width * 0.95),
    'seen on the way back: ' + JSON.stringify(back)
  )

  // Folding, frame by frame: the details of the folder and the list of its subfolders.
  await tab('內容').click()
  await selected('內容')
  await still()
  const details = '.folder-details'
  const subfolders = '.media-subfolders'
  await page.locator(subfolders + ' > summary').waitFor()
  await page.locator(details + ' > summary').click()
  await page.locator(details + ' dl').waitFor()
  await atRest(details)
  await assertFoldsAway(details)
  await atRest(details)
  await assertFoldsAway(subfolders)
  await atRest(subfolders)

  // Turned round half way, it goes on from there, both ways, and ends as last chosen: open.
  for (const { before, after } of await turnRound(details)) {
    const said = JSON.stringify({ before, after })
    assert.ok(before.shown > 0.05 && before.shown < 0.95, 'stopped half way: ' + said)
    assert.ok(Math.abs(after.shown - before.shown) < 0.05, 'content goes on: ' + said)
    assert.ok(Math.abs(after.top - before.top) < 3, 'and what follows: ' + said)
  }
  await atRest(details)
  assert.equal(await page.locator(details + ' > summary').getAttribute('aria-expanded'), 'true')
  await tab('設定').click()
  await selected('設定')
  await still()

  // Reduced motion: everything is simply in its new place.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await moves('')
  await tab('進階').click()
  await selected('進階')
  await modes.getByText('表格', { exact: true }).click()
  await modes.getByRole('radio', { name: '表格', exact: true, checked: true }).waitFor()
  await button('應用程式設定').click()
  await settings.waitFor()
  const left0 = (await moves('')).filter((move) => /ui-|Modal/.test(move.name))
  assert.deepEqual(left0, [], 'nothing slides with reduced motion')

  assert.deepEqual(errors, [])
  passed = true
  console.log('Motion passed')
} finally {
  if (!passed) await reportFailure(page, root)
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
