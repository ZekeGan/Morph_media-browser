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

// R-767: thumbnails fade in once, cards and thumbnails answer the mouse without moving anything, and a viewer grows
// out of the thumbnail that was pressed and shrinks back into it. R-782: the center after a side was made wider.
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
      if (move.name === 'thumb-flight') {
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
    page.waitForFunction(() => !document.querySelector('.thumb-flight, .viewer-leaving'))
  const near = (a: Rect, b: Rect, what: string) => {
    for (const side of ['left', 'top', 'width', 'height'] as const) {
      assert.ok(Math.abs(a[side] - b[side]) <= 6, `${what} ${side}: ${a[side]} / ${b[side]}`)
    }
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

  // 3. Opened with the mouse it starts at the thumbnail, and closing goes back there.
  const viewer = page.locator('.media-viewer-shell')
  const picture = () => places('.thumbnail-image > img[alt="001.png"]').then((all) => all[0])
  await forget()
  let from = await picture()
  await tile('001.png').click()
  await viewer.waitFor()
  let flights = await moves('thumb-flight')
  assert.equal(flights.length, 1)
  near(flights[0].start, from, 'opens from')
  assert.ok(flights[0].end.height > from.height * 1.5)
  await settled()
  await page.locator('.reader-frame-layer.is-active').waitFor()
  await forget()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  flights = await moves('thumb-flight')
  assert.equal(flights.length, 1)
  from = await picture()
  near(flights[0].end, from, 'closes to')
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
  assert.equal((await moves('viewer-leaving')).length, 1)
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

  // 6. Closed again at once, and opened again: the last one wins and nothing is left behind.
  for (let i = 0; i < 3; i++) {
    await tile('002.png').click()
    await viewer.waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'detached' })
  }
  await settled()

  // 7. The player's window does the same for a video, which plays on.
  await forget()
  await tile('000.mp4').click()
  const player = page.locator('.playback-full')
  await player.locator('video').waitFor()
  const hasPicture = await page
    .locator('.gallery-tile[data-index="0"] .thumbnail-image > img')
    .count()
  assert.equal((await moves('playback-full')).length, 1)
  assert.equal((await moves('thumb-flight')).length, hasPicture)
  await settled()
  await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0.3)
  await forget()
  await player.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()
  await player.waitFor({ state: 'detached' })
  assert.equal((await moves('viewer-leaving')).length, 1)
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
  for (const name of ['thumb-flight', 'viewer-leaving', 'media-viewer-shell']) {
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
