import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, openPanel, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'
import { videoFixture } from './support/video-fixture'

// R-763: the queue opens inside the bar and the small window. R-768: the sizes of the player move into each other.
// R-779: the arrow of the queue only folds it away. R-797: a dialog does not stop its wheel.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'playback-queue-ui-'))
const place = path.join(root, 'Queue')
const local = path.join(root, 'local')
// A silent WAV (8 kHz, 8-bit mono).
const silence = (seconds: number) => {
  const samples = 8000 * seconds
  const wav = Buffer.alloc(44 + samples, 128)
  wav.write('RIFF')
  wav.writeUInt32LE(36 + samples, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples, 40)
  return wav
}
const songs = Array.from({ length: 9 }, (_, index) => `s${index + 1}`)
await fs.mkdir(path.join(place, 'Songs'), { recursive: true })
await fs.mkdir(path.join(place, 'Clips'))
for (const song of songs) {
  await fs.writeFile(path.join(place, 'Songs', song + '.wav'), silence(120))
}
await fs.copyFile(await videoFixture(), path.join(place, 'Clips', 'clip-1.mp4'))
await fs.copyFile(await videoFixture(), path.join(place, 'Clips', 'clip-2.mp4'))
const library = new Library(local, undefined, false)
await library.init()
await library.create(place, { name: 'Queue', scanAll: true, depth: { mode: 'through', level: 2 } })

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 900 })
page.setDefaultTimeout(8000)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const folder = (name: string) => page.locator('[data-row-id]').filter({ hasText: name }).first()
const player = page.locator('.global-playback')
const tray = page.locator('.playback-tray')
// Without the rows that are still fading out (R-788).
const rows = tray.locator('.playback-item:not([inert])')
const song = (name: string) => tray.getByRole('button', { name: name + '.wav', exact: true })
const order = () =>
  rows.evaluateAll((nodes) =>
    nodes.map((node) => node.querySelector('strong')!.textContent!).join(' ')
  )
// Until nothing of the player moves any more.
const settle = () =>
  page.waitForFunction(
    () =>
      !document.getAnimations().some((animation) => {
        const { target } = animation.effect as KeyframeEffect
        return (
          animation.playState === 'running' &&
          animation.effect!.getTiming().iterations !== Infinity &&
          !!target?.closest('.global-playback')
        )
      })
  )
const boxOf = async (selector: string) => {
  const box = await page.locator(selector).boundingBox()
  assert.ok(box, selector + ' is on screen')
  return box
}
const openQueue = async () => {
  await player.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  await tray.waitFor()
  await settle()
}
const closeQueue = async () => {
  await player.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  await tray.waitFor({ state: 'detached' })
  await settle()
}
// R-779: the player stays, and the focus goes to the button that opens the queue again.
const foldQueue = async () => {
  await tray.getByRole('button', { name: '收起佇列', exact: true }).click()
  await tray.waitFor({ state: 'detached' })
  await settle()
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    '切換媒體佇列'
  )
}
const plays = (name: string) =>
  page.waitForFunction((want) => {
    const audio = document.querySelector('audio')
    const row = document.querySelector('.playback-tray .playback-item.playing')
    return row?.querySelector('strong')?.textContent === want && !!audio && !audio.paused
  }, name)
const keepMedia = (kind: 'audio' | 'video') =>
  page.evaluate((kind) => {
    ;(window as any).kept = document.querySelector('.global-playback ' + kind)
  }, kind)
const isSameMedia = (what: string) =>
  page
    .evaluate(() => {
      const kept = (window as any).kept as HTMLMediaElement
      return kept.isConnected && !kept.paused && !!kept.getAttribute('src')
    })
    .then((isSame) => assert.ok(isSame, 'the same element plays on: ' + what))
let passed = false
try {
  await button('開啟專案 Queue').first().click()
  await folder('Songs').click()
  await openPanel(page)
  const height = await page.evaluate(() => window.innerHeight)
  await button('全部播放').first().click()
  await page.waitForFunction(() => document.querySelector('audio')?.paused === false)
  await keepMedia('audio')

  // R-797: with a dialog open the wheel still scrolls the queue of the small window.
  await settle()
  await openQueue()
  await tray.getByText('佇列 · 9 首', { exact: true }).waitFor()
  await button('應用程式設定').click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.waitFor()
  const smallList = await boxOf('.playback-tray-list')
  await page.mouse.move(smallList.x + 120, smallList.y + smallList.height / 2)
  await page.mouse.wheel(0, 120)
  await page.waitForFunction(() => document.querySelector('.playback-tray-list')!.scrollTop > 0)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'detached' })
  await foldQueue()
  await isSameMedia('the queue folded in the small window')

  // The bar: from the small window its cover flies to its place in the bar.
  await button('背景播放').click()
  await settle()
  const controls = await boxOf('.playback-bg-bar .playback-controls')
  const shell = await boxOf('.desktop-shell')
  await openQueue()
  assert.deepEqual(await boxOf('.playback-bg-bar .playback-controls'), controls, 'controls stay')
  assert.deepEqual(await boxOf('.desktop-shell'), shell, 'the page is not pushed')
  assert.equal((await boxOf('.playback-background')).height, 44)
  assert.equal(await rows.count(), 9)
  const full = await boxOf('.playback-tray')
  assert.ok(full.height > 200 && full.height < 372, 'about five rows: ' + full.height)
  assert.ok(Math.abs(full.y + full.height - (height - 43)) <= 1, 'the queue stands on the bar')
  const line = await boxOf('.playback-bg-bar .playback-progress-track')
  assert.ok(Math.abs(line.y - full.y) <= 3, 'the progress line is its top edge')
  const cover = await boxOf('.playback-tray-cover')
  assert.ok(cover.width > 200 && cover.x < full.x + 20, 'a large cover on the left')
  assert.ok((await rows.first().boundingBox())!.x > cover.x + cover.width, 'the queue beside it')
  await isSameMedia('the queue opened in the bar')
  await page.screenshot({ path: path.join(testBase, 'shot', 'r763-bar-queue.png') })

  // Choosing a song plays it and leaves the queue open.
  await song('s5').click()
  await plays('s5')
  assert.equal(await tray.count(), 1)

  // Opened again, it shows the song that plays.
  await song('s9').click()
  await plays('s9')
  await closeQueue()
  await openQueue()
  const list = await boxOf('.playback-tray-list')
  const playing = await boxOf('.playback-tray .playback-item.playing')
  assert.ok(
    playing.y >= list.y - 1 && playing.y + playing.height <= list.y + list.height + 1,
    'the playing song is in view'
  )

  // The keyboard: Alt and an arrow moves the row, which keeps the focus; the page does not go up a folder.
  await song('s9').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await page.waitForFunction(
    () => document.querySelectorAll('.playback-tray .playback-item strong')[7]?.textContent === 's9'
  )
  assert.equal(await order(), 's1 s2 s3 s4 s5 s6 s7 s9 s8')
  await page.keyboard.press('Alt+ArrowDown')
  assert.equal(await order(), songs.join(' '))
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    's9.wav'
  )

  // Dragging: from the first row to behind the last, which is out of sight; the list scrolls at its edge.
  const scroller = tray.locator('.playback-tray-list')
  await scroller.evaluate((node) => (node.scrollTop = 0))
  const first = (await rows.first().boundingBox())!
  await page.mouse.move(first.x + 100, first.y + first.height / 2)
  await page.mouse.down()
  await page.mouse.move(first.x + 100, first.y + first.height, { steps: 4 })
  const isAtEnd = () =>
    scroller.evaluate((node) => node.scrollTop + node.clientHeight >= node.scrollHeight - 2)
  for (let turn = 0; turn < 100 && !(await isAtEnd()); turn++) {
    await page.mouse.move(first.x + 100 + (turn % 2), list.y + list.height - 6)
    await page.waitForTimeout(50)
  }
  assert.ok(await isAtEnd(), 'the list scrolls while a row is held at its edge')
  const last = (await rows.last().boundingBox())!
  await page.mouse.move(first.x + 100, last.y + last.height - 8, { steps: 3 })
  assert.equal(await tray.locator('.playback-item.drop-after').count(), 1)
  await page.mouse.up()
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.playback-tray .playback-item strong')].at(-1)?.textContent ===
      's1'
  )
  assert.equal(await order(), 's2 s3 s4 s5 s6 s7 s8 s9 s1')

  // Removing with the keyboard goes on to the next row; fewer songs make the queue lower.
  const removeButton = (name: string) =>
    tray.getByRole('button', { name: '移除 ' + name + '.wav', exact: true })
  await removeButton('s2').focus()
  for (const name of ['s2', 's3', 's4', 's5', 's6']) {
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
      '移除 ' + name + '.wav'
    )
    await page.keyboard.press('Enter')
    await removeButton(name).waitFor({ state: 'detached' })
  }
  assert.equal(await order(), 's7 s8 s9 s1')
  await settle()
  const lower = await boxOf('.playback-tray')
  assert.ok(lower.height < full.height - 30, 'four songs are lower than five rows')
  assert.ok(Math.abs(lower.y + lower.height - (full.y + full.height)) <= 1)
  assert.deepEqual(await boxOf('.playback-bg-bar .playback-controls'), controls)

  // Esc closes it and gives the focus back to its button.
  await page.keyboard.press('Escape')
  await tray.waitFor({ state: 'detached' })
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    '切換媒體佇列'
  )
  await openQueue()
  await foldQueue()
  assert.equal(await page.locator('.playback-background').count(), 1, 'the bar stays')

  // The small window: pushed up so that the queue below its controls stays on screen, and back again.
  await keepMedia('audio')
  await button('小視窗').click()
  await settle()
  const small = await boxOf('.playback-mini')
  // R-814: the queue button is at the far right of the controls, and the play button stays in the middle of the window.
  assert.deepEqual([small.width, small.height], [380, 300])
  assert.equal(await page.locator('.playback-mini>header [data-queue-button]').count(), 0)
  const play = await boxOf('.playback-mini footer .playback-play')
  const queueToggle = await boxOf('.playback-mini footer [data-queue-button]')
  const rightSide = await boxOf('.playback-mini footer .playback-controls>div:last-child')
  assert.ok(
    Math.abs(play.x + play.width / 2 - (small.x + small.width / 2)) <= 1,
    'play in the middle'
  )
  assert.ok(
    Math.abs(queueToggle.y + queueToggle.height / 2 - (play.y + play.height / 2)) <= 1,
    'on the row of the controls'
  )
  assert.ok(queueToggle.x >= rightSide.x + rightSide.width, 'right of the controls, not over them')
  assert.ok(small.x + small.width - (queueToggle.x + queueToggle.width) <= 24, 'at the right')
  assert.ok(queueToggle.y + queueToggle.height <= small.y + small.height, 'inside')
  // Tab: the controls, then the queue button.
  await page.locator('.playback-mini footer .playback-controls button').last().focus()
  await page.keyboard.press('Tab')
  assert.ok(
    await page.evaluate(
      () => !!document.activeElement?.matches('.playback-mini [data-queue-button]')
    )
  )
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await settle()
  assert.deepEqual(await boxOf('.playback-mini'), small)
  await openQueue()
  const pushed = await boxOf('.playback-mini')
  const below = await boxOf('.playback-tray')
  const footer = await boxOf('.playback-mini footer')
  assert.equal(pushed.height, small.height)
  assert.ok(pushed.y < small.y, 'pushed up')
  assert.ok(below.y >= footer.y + footer.height - 2, 'the queue is below the controls')
  assert.ok(Math.abs(below.y + below.height - (height - 8)) <= 1, 'no further than needed')
  await page.screenshot({ path: path.join(testBase, 'shot', 'r763-small-queue.png') })
  await closeQueue()
  assert.deepEqual(await boxOf('.playback-mini'), small, 'back at its place')

  // Moved to where there is room below, it stays and the queue grows downward.
  const header = await boxOf('.playback-mini>header')
  await page.mouse.move(header.x + 25, header.y + 20)
  await page.mouse.down()
  await page.mouse.move(400, 90, { steps: 6 })
  await page.mouse.up()
  await settle()
  const moved = await boxOf('.playback-mini')
  assert.ok(moved.y < 100, 'moved to the top')
  await openQueue()
  assert.deepEqual(await boxOf('.playback-mini'), moved, 'room below: it does not move')
  await closeQueue()

  // Pressed again and again: the last press counts, and nothing stays shifted.
  await page.evaluate(async () => {
    const toggle = document.querySelector<HTMLElement>('[data-queue-button]')!
    for (let press = 0; press < 5; press++) {
      toggle.click()
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  })
  await tray.waitFor()
  await settle()
  assert.deepEqual(await boxOf('.playback-mini'), moved)
  assert.equal(await player.evaluate((node) => getComputedStyle(node).transform), 'none')
  await isSameMedia('small window, queue and moving')

  // Back to the large window by the name: its queue is closed.
  await page.locator('.playback-mini .playback-names strong').click()
  await page.locator('.playback-full').waitFor()
  await settle()
  assert.equal(await button('切換媒體佇列').getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('.playback-queue-open').count(), 0)
  await isSameMedia('large window')

  // R-768: the small window starts with its cover exactly where the large one had it.
  const start = await page.evaluate(async () => {
    const box = () => {
      const { x, y, width } = document.querySelector('.album-cover')!.getBoundingClientRect()
      return [x, y, width]
    }
    const before = box()
    document.querySelector<HTMLElement>('[aria-label="縮小播放"]')!.click()
    await new Promise((resolve) => setTimeout(resolve))
    const [motion] = document.querySelector('.playback-mini')!.getAnimations()
    motion?.pause()
    if (motion) motion.currentTime = 0
    const after = box()
    motion?.finish()
    return { before, after }
  })
  start.before.forEach((value, at) =>
    assert.ok(Math.abs(value - start.after[at]) <= 2, 'starts there: ' + JSON.stringify(start))
  )
  await button('回到大視窗').click()
  await page.locator('.playback-full').waitFor()
  assert.equal(await button('切換媒體佇列').getAttribute('aria-pressed'), 'false')
  // In the bar the name does it.
  await button('背景播放').click()
  await page.locator('.playback-bg-song').click()
  await page.locator('.playback-full').waitFor()
  assert.equal(await button('切換媒體佇列').getAttribute('aria-pressed'), 'false')
  await isSameMedia('all sizes')

  // Without motion everything is there at once.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button('縮小播放').click()
  assert.equal(await player.evaluate((node) => node.getAnimations().length), 0)
  await openQueue()
  await closeQueue()
  await page.emulateMedia({ reducedMotion: null })
  await button('關閉媒體檢視器').click()

  // A video: the picture keeps its size, and the video is never loaded anew.
  await folder('Clips').click()
  await button('播放影片').first().click()
  await page.waitForFunction(() => document.querySelector('video')?.paused === false)
  await page.evaluate(() => {
    document.querySelector('video')!.loop = true
  })
  await keepMedia('video')
  await button('縮小播放').click()
  await settle()
  const picture = await boxOf('.playback-mini video')
  await openQueue()
  assert.equal(await rows.count(), 2)
  const beside = await boxOf('.playback-mini video')
  assert.deepEqual([beside.width, beside.height], [picture.width, picture.height])
  await isSameMedia('video in the small window')
  await page.screenshot({ path: path.join(testBase, 'shot', 'r763-video-queue.png') })
  await button('只聽聲音').click()
  await settle()
  await isSameMedia('video in the bar')
  await player.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()

  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS queue in the small players ' + root)
} finally {
  if (!passed) await reportFailure(page, root)
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
