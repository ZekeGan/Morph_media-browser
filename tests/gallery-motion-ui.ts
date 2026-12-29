import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { closeApp, launchApp, openPanel, removeTestRoot, reportFailure } from './support/app'
import { readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { testBase } from './support/test-base'
import { videoFixture } from './support/video-fixture'

// R-767: thumbnails fade in once, cards and thumbnails answer the mouse without moving anything. R-818: a viewer comes
// out of the thumbnail that was pressed, picture and background as one, and goes back into it. R-782: the center after a
// side was made wider.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'gallery-motion-'))
const local = path.join(root, 'local')
const media = path.join(root, 'Pictures')
for (const name of ['One', 'Two', 'Three']) {
  await fs.mkdir(path.join(media, name), { recursive: true })
}
const source = path.join(root, 'source.png')
await promisify(execFile)(
  'ffmpeg',
  ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x480:rate=1', '-frames:v', '1', source],
  { windowsHide: true }
)
await fs.copyFile(await videoFixture(), path.join(media, '000.mp4'))
for (let i = 1; i <= 80; i++) {
  await fs.copyFile(source, path.join(media, String(i).padStart(3, '0') + '.png'))
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Motion',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
const record = await readFolder(media)
record.details = { ...(record.details ?? { schemaVersion: 1 }), kind: 'general' }
await saveFolder(media, record, record.revision)

type Rect = { left: number; top: number; width: number; height: number }
type Move = { name: string; alt: string; start: Rect; end: Rect }

// What one frame showed while a viewer opened.
interface Shown {
  copy?: Rect
  pane?: Rect
  paneColor?: string
  // Of the viewer with everything in it; none while it is not there.
  opacity?: number
  hasPicture: boolean
}

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 850 })
let passed = false
try {
  // Every animation started from code: what moved, and where it starts and ends.
  await page.evaluate(() => {
    const moves: Move[] = []
    ;(window as any).__moves = moves
    const original = Element.prototype.animate
    const rect = (node: Element) => {
      const { left, top, width, height } = node.getBoundingClientRect()
      return { left, top, width, height }
    }
    Element.prototype.animate = function (...args) {
      const animation = original.apply(this, args)
      const move = {
        name: this.matches('.thumbnail-image > img') ? 'thumbnail' : String(this.className),
        alt: this.getAttribute('alt') ?? '',
        start: rect(this),
        end: rect(this),
      }
      if (/thumb-flight|viewer-pane/.test(move.name)) {
        animation.currentTime = Number(animation.effect!.getComputedTiming().endTime) - 0.01
        move.end = rect(this)
        animation.currentTime = 0
      }
      moves.push(move)
      return animation
    }
  })
  const moves = (name: string): Promise<Move[]> =>
    page.evaluate(
      (wanted) => (window as any).__moves.filter((move: Move) => move.name.includes(wanted)),
      name
    )
  const forget = () => page.evaluate(() => void ((window as any).__moves.length = 0))
  const settled = () =>
    page.waitForFunction(() => !document.querySelector('.thumb-flight, .viewer-pane'), undefined, {
      timeout: 5000,
      polling: 50,
    })
  const near = (a: Rect, b: Rect, what: string) => {
    for (const side of ['left', 'top', 'width', 'height'] as const) {
      assert.ok(Math.abs(a[side] - b[side]) <= 6, `${what} ${side}: ${a[side]} / ${b[side]}`)
    }
  }

  // Notes every frame until it is stopped. Read after the frame was drawn, when all its callbacks have run.
  const watchFrames = () =>
    page.evaluate(() => {
      const frames: Shown[] = []
      const watch = { frames, isOn: true }
      ;(window as any).__watch = watch
      const rect = (node: Element | null) => {
        if (!node) return undefined
        const { left, top, width, height } = node.getBoundingClientRect()
        return { left, top, width, height }
      }
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        const viewer = document.querySelector('.overlay-frame')
        const pane = document.querySelector('.viewer-pane')
        const page = document.querySelector(
          '.reader-frame-layer.is-active .reader-spread img, .reader-loading-thumb'
        )
        const video = document.querySelector<HTMLVideoElement>('.overlay-frame video')
        frames.push({
          copy: rect(document.querySelector('.thumb-flight')),
          pane: rect(pane),
          paneColor: pane ? getComputedStyle(pane).backgroundColor : undefined,
          opacity: viewer ? Number(getComputedStyle(viewer).opacity) : undefined,
          hasPicture: (rect(page)?.width ?? 0) > 1 || (video?.readyState ?? 0) >= 2,
        })
      }
      const next = () => {
        if (!watch.isOn) return
        channel.port2.postMessage(0)
        requestAnimationFrame(next)
      }
      next()
    })
  const watchedFrames = (): Promise<Shown[]> =>
    page.evaluate(() => {
      const { __watch: watch } = window as any
      watch.isOn = false
      return watch.frames
    })
  const windowBox = await page.evaluate(() => ({
    left: 0,
    top: 0,
    width: innerWidth,
    height: innerHeight,
  }))
  // The copy and the background grow together from the thumbnail; nothing of the viewer is seen before they are there,
  // and afterwards there is always the copy or the picture.
  const checkOpening = (frames: Shown[], from: Rect, place: Rect, what: string) => {
    const seen = frames.slice(frames.findIndex((frame) => frame.copy))
    const way = seen.filter((frame) => frame.copy)
    assert.ok(way.length > 2, what + ': frames on the way: ' + way.length)
    const end = way.at(-1)!.copy!
    near(end, place, what + ' lands on the picture')
    const grown = (box: Rect, last: Rect) => (box.width - from.width) / (last.width - from.width)
    for (const { copy, pane, opacity } of way) {
      assert.ok(copy && pane, what + ': the background is there as long as the copy')
      const isThere = Math.abs(copy.width / end.width - 1) < 0.02
      assert.ok(isThere || opacity === 0, what + ': the viewer waits for the copy: ' + opacity)
      const apart = grown(copy, end) - grown(pane, windowBox)
      assert.ok(Math.abs(apart) < 0.05, what + ': copy and background grow alike: ' + apart)
    }
    assert.equal(way[0].opacity, 0, what)
    let last = 0
    for (const { copy, opacity = 0, hasPicture } of seen) {
      assert.ok(opacity >= last, what + ': the viewer only comes')
      last = opacity
      assert.ok(copy || (opacity === 1 && hasPicture), what + ': a frame without a picture')
    }
    assert.equal(last, 1, what)
  }
  const checkNothingLeft = async (selector: string) => {
    const left = await page.locator(selector).evaluate((node) => ({
      parts: document.querySelectorAll('.thumb-flight, .viewer-pane').length,
      style: node.getAttribute('style') ?? '',
      animations: node.getAnimations().length,
      opacity: getComputedStyle(node).opacity,
      isSolid: !getComputedStyle(node).backgroundColor.includes('rgba'),
    }))
    assert.deepEqual(left, { parts: 0, style: '', animations: 0, opacity: '1', isSolid: true })
  }

  await page.getByRole('button', { name: '開啟專案 Motion', exact: true }).first().click()
  await openPanel(page)
  const tile = (name: string) =>
    page
      .locator('.gallery-tile')
      .filter({ has: page.getByText(name, { exact: true }) })
      .locator('.media-thumbnail')
  const isLoaded = (alt: string) =>
    page.waitForFunction((name) => {
      const image = document.querySelector<HTMLImageElement>(
        `.thumbnail-image > img[alt="${name}"]`
      )
      return !!image?.complete && image.naturalWidth > 0
    }, alt)
  const scrollTo = (top: number) =>
    page.evaluate((value) => {
      document.querySelector('.gallery')!.closest('.folder-panel-body')!.scrollTop = value
    }, top)

  // 1. A thumbnail fades in when it arrives, and is simply there when it comes back.
  await isLoaded('001.png')
  await page.waitForFunction(() =>
    (window as any).__moves.some((move: Move) => move.name === 'thumbnail')
  )
  const fades = async () =>
    (await moves('thumbnail')).filter((move) => move.alt === '001.png').length
  assert.ok((await fades()) <= 1)
  const before = await fades()
  await scrollTo(100000)
  await page.waitForFunction(() => !document.querySelector('.thumbnail-image > img[alt="001.png"]'))
  await scrollTo(0)
  await isLoaded('001.png')
  await page.waitForTimeout(200)
  assert.equal(await fades(), before, 'a picture seen before does not fade in again')
  assert.equal(
    await page
      .locator('.thumbnail-image > img[alt="001.png"]')
      .evaluate((node) => getComputedStyle(node).opacity),
    '1'
  )

  // 2. Under the mouse and pressed: nothing around it moves, and a button on a card does not press the card.
  const places = (selector: string) =>
    page.locator(selector).evaluateAll((nodes) =>
      nodes.map((node) => {
        const { left, top, width, height } = node.getBoundingClientRect()
        return { left, top, width, height }
      })
    )
  const scaleOf = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => getComputedStyle(node).scale)
  const pressAt = async (box: Rect | null, x: number, y: number) => {
    await page.mouse.move(box!.left + x, box!.top + y)
    await page.mouse.down()
    await page.waitForTimeout(250)
  }
  // Released somewhere else, so that it is not a click.
  const release = async () => {
    await page.mouse.move(700, 5)
    await page.mouse.up()
    await page.waitForTimeout(250)
  }
  const cards = await places('.cards .folder-card')
  assert.equal(cards.length, 3)
  const edge = (index: number) =>
    page
      .locator('.cards .folder-card')
      .nth(index)
      .evaluate((node) => getComputedStyle(node).borderTopColor)
  const plain = await edge(1)
  await page.mouse.move(cards[1].left + 20, cards[1].top + cards[1].height - 8)
  await page.waitForTimeout(250)
  assert.notEqual(await edge(1), plain, 'the frame of the card under the mouse is lighter')
  assert.deepEqual(await places('.cards .folder-card'), cards, 'and nothing moved')
  await pressAt(cards[0], 20, cards[0].height - 8)
  assert.equal(await scaleOf('.cards .folder-card'), '0.985')
  assert.deepEqual((await places('.cards .folder-card')).slice(1), cards.slice(1))
  await release()
  const badge = (await places('.cards .folder-card .kind-badge'))[0]
  await pressAt(badge, badge.width / 2, badge.height / 2)
  assert.equal(await scaleOf('.cards .folder-card'), 'none', 'a button does not press its card')
  await release()
  const tiles = await places('.gallery-tile')
  const first = (await places('.gallery-tile .media-thumbnail'))[1]
  await pressAt(first, first.width / 2, first.height / 2)
  assert.equal((await places('.gallery-tile .media-thumbnail'))[1].width < first.width, true)
  assert.deepEqual(await places('.gallery-tile'), tiles, 'the other thumbnails stay')
  await release()

  // 3. R-818: opened with the mouse, picture and background come out of the thumbnail, and closing goes back there.
  const viewer = page.locator('.media-viewer-shell')
  const activePage = page.locator('.reader-frame-layer.is-active .reader-spread img')
  const picture = () => places('.thumbnail-image > img[alt="001.png"]').then((all) => all[0])
  // Once before, so that the reader's code has been read.
  await tile('001.png').click()
  await activePage.waitFor()
  await settled()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  await settled()
  await page.mouse.move(700, 5)
  let from = await picture()
  await forget()
  await watchFrames()
  await tile('001.png').click()
  await activePage.waitFor()
  await settled()
  const frames = await watchedFrames()
  let flights = await moves('thumb-flight')
  let panes = await moves('viewer-pane')
  assert.equal(flights.length, 1)
  assert.equal(panes.length, 1)
  near(flights[0].start, from, 'opens from')
  near(panes[0].start, from, 'the background opens from')
  const place = (await places('.reader-frame-layer.is-active .reader-spread img'))[0]
  assert.ok(place.height > from.height * 1.5)
  checkOpening(frames, from, place, 'picture')
  await checkNothingLeft('.media-viewer-shell')
  assert.equal(
    frames.find((frame) => frame.paneColor)!.paneColor,
    await viewer.evaluate((node) => getComputedStyle(node).backgroundColor)
  )
  await forget()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  flights = await moves('thumb-flight')
  panes = await moves('viewer-pane')
  assert.equal(flights.length, 1)
  assert.equal(panes.length, 1)
  from = await picture()
  near(flights[0].start, place, 'closes from')
  near(flights[0].end, from, 'closes to')
  near(panes[0].start, windowBox, 'the background closes from')
  near(panes[0].end, from, 'the background closes to')
  await settled()

  // 4. The thumbnail is out of sight when the viewer closes: it only fades.
  await tile('001.png').click()
  await viewer.waitFor()
  await settled()
  await scrollTo(100000)
  await forget()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  assert.equal((await moves('thumb-flight')).length, 0)
  assert.equal((await moves('viewer-pane')).length, 1)
  await settled()
  await scrollTo(0)
  await isLoaded('001.png')

  // 5. Opened with the keyboard it fades in.
  await tile('001.png').focus()
  await forget()
  await page.keyboard.press('Enter')
  await viewer.waitFor()
  assert.equal((await moves('thumb-flight')).length, 0)
  assert.equal((await moves('media-viewer-shell')).length, 1)
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  await settled()

  // 6. Escape works while the viewer is still opening, and everything goes back from where it is.
  // Scrolled since it was measured.
  from = await picture()
  await forget()
  const turned = page.evaluate(
    (small) =>
      new Promise<Rect>((resolve, reject) => {
        const limit = performance.now() + 10000
        const look = () => {
          const box = document.querySelector('.thumb-flight')?.getBoundingClientRect()
          if (performance.now() > limit) {
            reject(new Error('No copy of the thumbnail on its way'))
          } else if (box && box.width > small * 1.1) {
            document.body.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
            )
            const { left, top, width, height } = box
            resolve({ left, top, width, height })
          } else requestAnimationFrame(look)
        }
        look()
      }),
    from.width
  )
  await tile('001.png').click()
  const turnedAt = await turned
  await viewer.waitFor({ state: 'detached' })
  flights = await moves('thumb-flight')
  assert.equal(flights.length, 2)
  near(flights[1].start, turnedAt, 'turns back from')
  near(flights[1].end, from, 'turns back to')
  assert.equal((await moves('viewer-pane')).length, 2)
  await settled()

  // Closed again at once, and opened again: the last one wins and nothing is left behind.
  for (let i = 0; i < 3; i++) {
    await tile('002.png').click()
    await viewer.waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'detached' })
  }
  await tile('002.png').click()
  await activePage.waitFor()
  await settled()
  await checkNothingLeft('.media-viewer-shell')
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  await settled()
  // In a window that draws no frames the picture does not come: the copy still goes.
  await page.evaluate(() => {
    ;(window as any).__draw = window.requestAnimationFrame
    window.requestAnimationFrame = () => 0
  })
  await tile('003.png').click()
  await viewer.waitFor()
  await settled()
  await checkNothingLeft('.media-viewer-shell')
  await page.evaluate(() => void (window.requestAnimationFrame = (window as any).__draw))
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  await settled()

  // 7. The player's window does the same for a video, which plays on. The copy waits for its first picture.
  const videoThumb = '.gallery-tile[data-index="0"] .thumbnail-image > img'
  const hasPicture = await page
    .waitForFunction(
      (selector) => !!document.querySelector<HTMLImageElement>(selector)?.naturalWidth,
      videoThumb,
      { timeout: 5000 }
    )
    .then(
      () => 1,
      () => 0
    )
  await forget()
  await watchFrames()
  await tile('000.mp4').click()
  const player = page.locator('.playback-full')
  await player.locator('video').waitFor()
  await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0.3)
  await settled()
  const videoFrames = await watchedFrames()
  assert.equal((await moves('thumb-flight')).length, hasPicture)
  // The viewer's background, and the black around a video.
  assert.equal((await moves('viewer-pane')).length, 2 * hasPicture)
  if (hasPicture) {
    const stage = (await places('.video-stage'))[0]
    const width = Math.min(stage.width, (stage.height * 480) / 270)
    const height = (width * 270) / 480
    const videoPlace = {
      left: stage.left + (stage.width - width) / 2,
      top: stage.top + (stage.height - height) / 2,
      width,
      height,
    }
    const start = (await moves('thumb-flight'))[0].start
    checkOpening(videoFrames, start, videoPlace, 'video')
  }
  await checkNothingLeft('.playback-full')
  await forget()
  await player.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()
  await player.waitFor({ state: 'detached' })
  assert.equal((await moves('viewer-pane')).length, hasPicture ? 2 : 1)
  assert.equal((await moves('thumb-flight')).length, hasPicture, 'and shrinks back into it')
  await settled()

  // 8. R-782: while the edge of a side is dragged the center stays as it is; let go, it is laid out once and the cards
  // travel from their old places.
  const still = () => page.waitForFunction(() => !document.querySelector('[data-moving]'))
  const centerWidth = () =>
    page.locator('.center-pane').evaluate((node) => (node as HTMLElement).offsetWidth)
  const dragEdge = async (edge: string, by: number) => {
    await still()
    const wasAt = await places('.cards .folder-card')
    const width = await centerWidth()
    const box = (await page.locator(edge).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 300)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + by, box.y + 300, { steps: 4 })
    assert.equal(await centerWidth(), width, edge + ': not laid out while dragging')
    assert.deepEqual(await places('.cards .folder-card'), wasAt)
    await forget()
    await page.mouse.up()
    await page.waitForFunction(
      (old) => document.querySelector<HTMLElement>('.center-pane')!.offsetWidth !== old,
      width
    )
    const travelled = await moves('folder-card')
    await still()
    return { wasAt, travelled }
  }
  for (const [edge, by] of [
    ['.sidebar-resizer', 60],
    ['.panel-resizer', -90],
  ] as const) {
    const { wasAt, travelled } = await dragEdge(edge, by)
    assert.ok(travelled.length > 0, edge + ': the cards travel')
    for (const { start } of travelled) {
      assert.ok(
        wasAt.some((old) => Math.hypot(old.left - start.left, old.top - start.top) < 2),
        edge + ', from an old place: ' + JSON.stringify(start)
      )
    }
  }

  // 9. R-795: the bar for chosen folders comes and goes, and the cards make room.
  const cardAt = page.locator('.cards .folder-card')
  const top = (await places('.cards .folder-card'))[0].top
  for (const index of [0, 1]) {
    const box = (await cardAt.nth(index).boundingBox())!
    await cardAt
      .nth(index)
      .click({ modifiers: ['Control'], position: { x: 20, y: box.height - 8 } })
  }
  const chosen = page.getByRole('region', { name: '批次指定資料夾類型', exact: true })
  await chosen.getByText('已選 2 個資料夾', { exact: true }).waitFor()
  await page.waitForFunction(
    (old) => document.querySelector('.cards .folder-card')!.getBoundingClientRect().top > old,
    top
  )
  await chosen.getByRole('button', { name: '取消選取', exact: true }).click()
  await chosen.waitFor({ state: 'detached' })
  assert.equal((await places('.cards .folder-card'))[0].top, top)

  // 10. With reduced motion everything is simply there and gone.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal((await dragEdge('.panel-resizer', 90)).travelled.length, 0)
  await forget()
  await tile('001.png').click()
  await viewer.waitFor()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  for (const name of ['thumb-flight', 'viewer-pane', 'media-viewer-shell']) {
    assert.equal((await moves(name)).length, 0, name)
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS thumbnails, cards and viewers in motion. ' + root)
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
