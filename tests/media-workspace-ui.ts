import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateSync } from 'node:zlib'

import {
  closeApp,
  hostCalls,
  launchApp,
  minimizeApp,
  openPanel,
  reportFailure,
  resizeApp,
  restoreApp,
} from './support/app'
import { tinyPng, zipFixture } from './support/archive-fixture'
import { folderFile, readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'
import { videoFixture } from './support/video-fixture'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'mixed-ui-'))
const media = path.join(root, 'Media')
const child = path.join(media, 'Child')
const local = path.join(root, 'local')
await fs.mkdir(child, { recursive: true })
for (let i = 1; i <= 241; i++) {
  await fs.writeFile(path.join(media, `image-${String(i).padStart(3, '0')}.png`), tinyPng)
}
await fs.writeFile(path.join(child, 'child-only.png'), tinyPng)
await fs.writeFile(path.join(media, 'normal.ini'), 'ORIGINAL CONFIG')
await fs.writeFile(path.join(media, 'launch.exe'), 'UNSUPPORTED ORIGINAL')
await fs.writeFile(path.join(media, 'notes.srt'), '1\n00:00:00,000 --> 00:00:01,000\nSubtitle')
await fs.writeFile(path.join(media, 'corrupt.mp4'), 'CORRUPT CONTROLLED VIDEO')
await fs.writeFile(path.join(media, '.note'), 'ORIGINAL DOTFILE')
const wave = Buffer.alloc(44 + 44100 * 2 * 10)
wave.write('RIFF')
wave.writeUInt32LE(wave.length - 8, 4)
wave.write('WAVEfmt ', 8)
wave.writeUInt32LE(16, 16)
wave.writeUInt16LE(1, 20)
wave.writeUInt16LE(1, 22)
wave.writeUInt32LE(44100, 24)
wave.writeUInt32LE(88200, 28)
wave.writeUInt16LE(2, 32)
wave.writeUInt16LE(16, 34)
wave.write('data', 36)
wave.writeUInt32LE(wave.length - 44, 40)
await fs.writeFile(path.join(media, 'track-1.wav'), wave)
await fs.writeFile(path.join(media, 'track-2.wav'), wave)
await fs.copyFile(await videoFixture(), path.join(media, 'video-1.mp4'))
await fs.copyFile(await videoFixture(), path.join(media, 'video-2.mp4'))
// Long enough for its place to be remembered (R-405).
await promisify(execFile)(
  'ffmpeg',
  ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=#526c85:s=160x90:r=1', '-t', '400'].concat([
    '-g',
    '10',
    '-pix_fmt',
    'yuv420p',
    path.join(media, 'video-long.mp4'),
  ]),
  { windowsHide: true }
)
await fs.writeFile(
  path.join(media, 'book.cbz'),
  zipFixture([
    { name: '001.png', bytes: tinyPng },
    { name: '002.png', bytes: tinyPng },
  ])
)
const objects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Length 44 >>\nstream\nBT /F1 24 Tf 40 400 Td (MEDIA VIEWER QA) Tj ET\nendstream',
]
let pdf = '%PDF-1.4\n'
const offsets = [0]
for (let i = 0; i < objects.length; i++) {
  offsets.push(Buffer.byteLength(pdf))
  pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
}
const xref = Buffer.byteLength(pdf)
pdf +=
  `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
  offsets
    .slice(1)
    .map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n')
    .join('') +
  `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
await fs.writeFile(path.join(media, 'document.pdf'), pdf)
const originals = new Map<string, Buffer>()
for (const name of await fs.readdir(media)) {
  const file = path.join(media, name)
  if ((await fs.stat(file)).isFile()) originals.set(file, await fs.readFile(file))
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Mixed QA',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
// Folder types are detected from the files; this fixture is mixed media, so say so.
for (const dir of [media, child]) {
  const record = await readFolder(dir)
  record.details = { ...(record.details ?? { schemaVersion: 1 }), kind: 'video' }
  await saveFolder(dir, record, record.revision)
}
const project = library.snapshot().projects[0].project!
const recordBefore = await fs.readFile(folderFile(media))
const childBefore = await fs.readFile(folderFile(child))
const store = new WorkspaceStore(local, ['zh-TW'])
await store.init()
await store.update({ action: 'appearance', theme: 'glass', locale: 'zh-TW' }, [project.projectId])
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1280, height: 850 })
page.setDefaultTimeout(15000)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const filter = async (name: string) => {
  await page
    .locator('.media-type-chips')
    .getByRole('button', { name: new RegExp('^' + name) })
    .click()
}
const openFile = async (name: string) => {
  await page
    .locator('.mixed-media-browser .media-thumbnail')
    .filter({ has: page.getByText(name, { exact: true }) })
    .click()
  await page.locator('.media-viewer-shell').waitFor()
}
const close = async () => {
  const reader = page.locator('.reader')
  if (await reader.count()) await button('退出閱讀器').click()
  else await button('關閉媒體檢視器').click()
  await page.locator('.media-viewer-shell').waitFor({ state: 'detached' })
}
const segment = (label: string, name: string) =>
  page
    .getByRole('radiogroup', { name: label, exact: true })
    .getByText(name, { exact: true })
    .click()
const toggleQueue = async (open: boolean) => {
  await button('切換媒體佇列').click()
  await page.waitForFunction((value) => {
    const node = document.querySelector('.media-queue-slot') as HTMLElement
    return !!node && node.inert === !value && node.getAttribute('aria-hidden') === String(!value)
  }, open)
  if (open) await page.locator('.media-queue').waitFor({ state: 'visible' })
}
try {
  await resizeApp(app, { width: 1500, height: 950 })
  await button('開啟專案 Mixed QA').first().click()
  await button('切換詳情內容').click()
  await page.locator('.mixed-media-browser').waitFor()
  await page.locator('.gallery-loading').waitFor({ state: 'detached' })
  assert.equal(await button('套用').count(), 0)
  await page
    .locator('.workspace-toolbar')
    .getByRole('button', { name: '檢視選項', exact: true })
    .click()
  assert.equal(await page.getByLabel('每列卡片數', { exact: true }).inputValue(), '3')
  assert.equal(await page.locator('.browse-pagination').count(), 0)
  await page.getByLabel('每列卡片數', { exact: true }).fill('4')
  await page.waitForFunction(async () => {
    const result = await window.media.request({ action: 'snapshot' })
    const p = result.snapshot.projects[0].project
    return p?.list.itemsPerRow === 4
  })
  assert.equal(await page.getByLabel('展示內容', { exact: true }).count(), 1)
  assert.equal(await page.locator('video,audio').count(), 0)
  assert.equal(
    await page.locator('.media-subfolders button').filter({ hasText: 'Child' }).isDisabled(),
    false
  )
  await page.screenshot({ path: path.join(root, 'browser.png') })
  await filter('其他')
  for (const presentation of ['瀑布流', '縮圖', '列表']) {
    await segment('檔案展示方式', presentation)
    for (const name of ['normal.ini', 'launch.exe', 'notes.srt']) {
      const tile = page
        .locator('.gallery-tile')
        .filter({ has: page.locator('.media-thumbnail').filter({ hasText: name }) })
      await tile.locator('.media-thumbnail').click()
      assert.equal(await page.locator('.media-viewer-shell').count(), 0)
      assert.ok((await tile.innerText()).includes('不支援內建預覽'))
      assert.equal(
        await tile.getByRole('button', { name: '開啟所在資料夾', exact: true }).count(),
        1
      )
    }
  }
  // Intercept only the controlled fixture's OS-open action; never launch Explorer.
  await page
    .locator('.gallery-tile')
    .filter({ hasText: 'normal.ini' })
    .getByRole('button', { name: '開啟所在資料夾', exact: true })
    .click()
  await page.evaluate(() => window.media.request({ action: 'snapshot' }))
  assert.equal(
    (await hostCalls(app)).filter(({ op }) => op === 'openPath').at(-1)?.args.path,
    media
  )
  await filter('圖片')
  await openFile('image-001.png')
  await page.locator('.is-active').waitFor()
  assert.equal(await button('切換媒體佇列').getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('.media-queue').count(), 0)
  await button('放大').click()
  const zoom = await page.locator('.reader-zoom-value').innerText()
  const readerBefore = await page.locator('.reader-stage').boundingBox()
  await toggleQueue(true)
  assert.ok(
    await page
      .locator('.media-queue-slot')
      .evaluate((node) => getComputedStyle(node).transitionDuration.includes('0.18s'))
  )
  assert.equal((await page.locator('.media-queue-scroll button').count()) < 30, true)
  assert.equal(await page.locator('.media-queue>header strong').innerText(), '第 1 頁 / 共 241 頁')
  // R-747: pictures are a grid of two with their numbers; the list has one short line each.
  assert.deepEqual(
    await page
      .locator('.media-queue-grid .media-queue-row')
      .first()
      .locator('small')
      .allInnerTexts(),
    ['1', '2']
  )
  await segment('影片佇列展示', '清單模式')
  const line = page.locator('.media-queue-pages .media-queue-row').first()
  assert.equal(await line.evaluate((node) => node.clientHeight), 30)
  assert.equal(await line.locator('small').innerText(), '1')
  assert.equal(await line.locator('span').innerText(), 'image-001.png')
  await segment('影片佇列展示', '圖片模式')
  assert.equal(await page.evaluate(() => !!document.fullscreenElement), false)
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() =>
    document
      .querySelector('.media-queue button.active')
      ?.getAttribute('aria-label')
      ?.includes('image-002')
  )
  await page
    .locator('.media-queue')
    .getByRole('button', { name: 'image-002.png', exact: true })
    .focus()
  await toggleQueue(false)
  assert.equal(
    await button('切換媒體佇列').evaluate((node) => node === document.activeElement),
    true
  )
  assert.equal(await page.locator('.reader-zoom-value').innerText(), zoom)
  assert.deepEqual(await page.locator('.reader-stage').boundingBox(), readerBefore)
  await toggleQueue(true)
  await page.screenshot({ path: path.join(root, 'image-queue.png') })
  await close()
  await page.waitForFunction(async () => {
    const result = await window.media.request({ action: 'snapshot' })
    return (
      result.snapshot.structure?.find((row) => row.depth === 1)?.record?.details?.reading?.page ===
      1
    )
  })
  await filter('音樂')
  await page
    .locator('.mixed-media-browser .media-thumbnail')
    .filter({ has: page.getByText('track-2.wav', { exact: true }) })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: '加入播放佇列', exact: true }).click()
  // R-799: without a player the bar shows the queue; adding does not start playback.
  const bar = page.locator('.playback-bg-bar')
  await bar.getByRole('button', { name: '切換媒體佇列', exact: true }).waitFor()
  await bar.getByRole('button', { name: '播放', exact: true }).waitFor()
  assert.equal(
    await page.locator('audio').evaluate((node: HTMLAudioElement) => node.paused),
    true,
    'adding to the queue does not start playback'
  )
  // Opening the queued file plays that entry of the queue.
  await openFile('track-2.wav')
  await page.waitForFunction(() => {
    const audio = document.querySelector('audio')
    return !!audio && !audio.paused && audio.currentTime > 0
  })
  await page.evaluate(() => {
    ;(window as any).oldAudio = document.querySelector('audio')
  })
  await close()
  assert.equal(
    await page.evaluate(() => {
      const node = (window as any).oldAudio as HTMLAudioElement
      return node.paused && !node.getAttribute('src')
    }),
    true
  )
  await openFile('track-1.wav')
  await page.waitForFunction(() => {
    const audio = document.querySelector('audio')
    return !!audio && !audio.paused
  })
  await minimizeApp(app)
  await page.waitForFunction(() => document.querySelector('audio')?.paused === true)
  await restoreApp(app)
  assert.equal(
    await page.locator('audio').evaluate((node) => (node as HTMLAudioElement).paused),
    true
  )
  await page.screenshot({ path: path.join(root, 'music.png') })
  await close()
  await filter('影片')
  assert.equal(await page.locator('video').count(), 0)
  await openFile('video-1.mp4')
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return !!video && !video.paused && video.currentTime > 0
  })
  assert.equal(await page.locator('.video-strip').count(), 0)
  await page.evaluate(() => {
    ;(window as any).oldVideo = document.querySelector('video')
  })
  await close()
  assert.equal(
    await page.evaluate(() => {
      const video = (window as any).oldVideo as HTMLVideoElement
      return video.paused && !video.getAttribute('src')
    }),
    true
  )
  await openFile('corrupt.mp4')
  await page.locator('.video-error').waitFor()
  await close()
  await filter('其他')
  await openFile('document.pdf')
  await page.locator('.document-viewer iframe').waitFor()
  assert.equal(await button('切換媒體佇列').getAttribute('aria-pressed'), 'false')
  await page.evaluate(() => {
    ;(window as any).queuePdf = document.querySelector('.document-viewer iframe')
  })
  await toggleQueue(true)
  await toggleQueue(false)
  assert.equal(
    await page.evaluate(
      () => document.querySelector('.document-viewer iframe') === (window as any).queuePdf
    ),
    true
  )
  const bounds = await page.locator('.media-viewer-shell').boundingBox()
  assert.ok(bounds && bounds.x === 0 && bounds.width > 1400)
  await page.screenshot({ path: path.join(root, 'pdf-glass.png') })
  await close()
  await openFile('book.cbz')
  await page.locator('.is-active').waitFor()
  assert.equal(await button('切換媒體佇列').getAttribute('aria-pressed'), 'false')
  await toggleQueue(true)
  assert.equal(await page.locator('.media-queue button').count(), 1)
  await close()
  await resizeApp(app, { width: 700, height: 780 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await filter('影片')
  await openFile('video-1.mp4')
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    return !!video && !video.paused
  })
  // R-747: a video watched before shows its length and how far it was watched in the lists of the player.
  const longVideo = page.locator('.playback-item:visible').filter({ hasText: 'video-long' })
  const folderTab = page.getByRole('tab', { name: '目前資料夾' })
  if (!(await folderTab.isVisible())) await button('切換媒體佇列').click()
  await folderTab.click()
  assert.equal(await longVideo.locator('.playback-item-sub, .video-place').count(), 0)
  await longVideo.getByRole('button').first().click()
  await page.waitForFunction(() => document.querySelector('video')?.duration === 400)
  const watchTo = (time: number) =>
    page.evaluate(async (seconds) => {
      const video = document.querySelector('video')!
      video.currentTime = seconds
      await video.play()
      video.pause()
    }, time)
  await watchTo(100)
  await longVideo.locator('.playback-item-sub', { hasText: '看到 1:4' }).waitFor()
  assert.equal(await longVideo.locator('.video-place small').innerText(), '6:40')
  assert.equal(
    await longVideo.locator('.video-place i').evaluate((node) => (node as HTMLElement).style.width),
    '25%'
  )
  await page.screenshot({ path: path.join(root, 'video-places.png') })
  if (process.env.KEEP_SCREENS) {
    await fs.copyFile(
      path.join(root, 'video-places.png'),
      path.join(process.env.KEEP_SCREENS, 'video-places.png')
    )
  }
  await watchTo(395)
  await longVideo.locator('.playback-item-sub', { hasText: '已看完' }).waitFor()
  await close()
  await filter('圖片')
  assert.equal(await button('下一組').count(), 0)
  await page
    .locator('.mixed-media-toolbar')
    .getByRole('button', { name: '檢視選項', exact: true })
    .click()
  await page.getByRole('switch', { name: '包含子資料夾', exact: true }).check()
  await page.locator('.gallery-loading').waitFor({ state: 'detached' })
  await page.getByRole('switch', { name: '包含子資料夾', exact: true }).uncheck()
  await page
    .locator('.mixed-media-toolbar')
    .getByRole('button', { name: '檢視選項', exact: true })
    .click()
  await page.locator('.media-thumbnail').filter({ hasText: 'image-001.png' }).waitFor()
  await filter('全部')
  await page.locator('.media-subfolders button').filter({ hasText: 'Child' }).click()
  await page.locator('.media-thumbnail').filter({ hasText: 'child-only.png' }).waitFor()
  assert.equal(
    await page
      .locator('.gallery')
      .innerText()
      .then((text) => text.includes('241')),
    false
  )
  await resizeApp(app, { width: 700, height: 780 })
  await page.screenshot({ path: path.join(root, 'narrow.png') })
  const after = JSON.parse(await fs.readFile(folderFile(media), 'utf8'))
  const before = JSON.parse(recordBefore.toString())
  assert.equal(after.details.reading.page, 1)
  delete after.revision
  delete before.revision
  delete after.details.reading
  if (Object.keys(after.details).every((key) => key === 'schemaVersion')) delete after.details
  assert.deepEqual(after, before)
  assert.deepEqual(await fs.readFile(folderFile(child)), childBefore)
  for (const [file, bytes] of originals) assert.deepEqual(await fs.readFile(file), bytes)
  assert.deepEqual(errors, [])
  console.log(
    'PASS mixed browser, live CARD save, 241-image queue, music/video lifecycle, PDF/CBZ, child navigation, narrow layout and original bytes. ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error(root)
  throw error
} finally {
  await closeApp(app)
}

// R-813, R-817: a folder with many files. Coming back from its settings nothing jumps, and the ways of showing the files
// slide past each other. A library and a window of its own.
const greyPng = (width: number, height: number) => {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width + 1) * height, 120))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const many = path.join(root, 'Many')
const manyLocal = path.join(root, 'many-local')
const pictureName = (index: number) => `p-${String(index).padStart(3, '0')}.png`
await fs.mkdir(many)
const shapes = [40, 60, 90, 120].map((height) => greyPng(60, height))
for (let i = 1; i <= 800; i++) {
  await fs.writeFile(path.join(many, pictureName(i)), shapes[i % shapes.length])
}
const manyLibrary = new Library(manyLocal, undefined, false)
await manyLibrary.init()
await manyLibrary.create(many, {
  name: 'Many QA',
  scanAll: true,
  depth: { mode: 'through', level: 1 },
})
const manyRecord = await readFolder(many)
manyRecord.details = { ...(manyRecord.details ?? { schemaVersion: 1 }), kind: 'general' }
await saveFolder(many, manyRecord, manyRecord.revision)

interface Frame {
  top: number
  height: number
  hasSign: boolean
  answers: number
}

const manyErrors: string[] = []
const second = await launchApp(manyLocal, manyErrors, { width: 1500, height: 950 })
try {
  const view = second.page
  // The panel's own readings of the folder (a card asks for 60 files), which can be made slow.
  await view.evaluate(() => {
    const w = window as any
    w.__answers = 0
    w.__asked = 0
    w.__delay = 0
    const ask = w.explorer.request
    w.explorer.request = async (request: any) => {
      const isListing = request.action === 'content' && request.limit !== 60
      if (isListing) w.__asked++
      if (isListing && w.__delay) await new Promise((resolve) => setTimeout(resolve, w.__delay))
      try {
        return await ask(request)
      } finally {
        if (isListing) w.__asked--
        if (isListing) w.__answers++
      }
    }
  })
  const dock = async (name: '內容' | '設定') => {
    await view.locator('.folder-panel-dock-tabs').getByRole('tab', { name, exact: true }).click()
    if (name === '設定') await view.locator('.folder-panel-dock-settings').waitFor()
    await view.waitForFunction(() => !document.querySelector('.folder-panel [data-leaving]'))
  }
  // Where the gallery starts in the panel and how high it is, in every frame from now on.
  const record = () =>
    view.evaluate(() => {
      const w = window as any
      const frames: Frame[] = []
      w.__frames = frames
      w.__answers = 0
      const look = () => {
        if (w.__frames !== frames) return
        const body = document.querySelector('.folder-panel-body')!
        const grid = body.querySelector('[data-view="content"] .virtual-gallery:not(.gallery-copy)')
        if (grid) {
          const box = grid.getBoundingClientRect()
          frames.push({
            top: box.top - body.getBoundingClientRect().top + body.scrollTop,
            height: box.height,
            hasSign: !!document.querySelector('.gallery-loading'),
            answers: w.__answers,
          })
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
  const recorded = (): Promise<Frame[]> =>
    view.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
      const frames = (window as any).__frames
      ;(window as any).__frames = undefined
      return frames
    })
  const answered = (count: number) =>
    view.waitForFunction((wanted) => (window as any).__answers >= wanted, count)
  const neverBack = (frames: Frame[], what: string) => {
    assert.ok(frames.length > 1, what)
    for (let i = 1; i < frames.length; i++) {
      const [before, now] = [frames[i - 1], frames[i]]
      assert.ok(now.top >= before.top - 0.5, `${what}: top ${before.top} -> ${now.top}`)
      assert.ok(now.height >= before.height - 0.5, `${what}: ${before.height} -> ${now.height}`)
    }
  }
  const drawn = () =>
    view.waitForFunction(() => {
      const pictures = [
        ...document.querySelectorAll<HTMLImageElement>('.gallery-tile .thumbnail-image > img'),
      ]
      return pictures.length > 0 && pictures.every((one) => one.complete && one.naturalWidth > 0)
    })
  const scrollTo = (top: number) =>
    view.evaluate((value) => {
      document.querySelector('.folder-panel-body')!.scrollTop = value
    }, top)

  await view.getByRole('button', { name: '開啟專案 Many QA', exact: true }).first().click()
  await openPanel(view)
  await view.locator('.gallery-tile[data-index="0"]').waitFor()
  await drawn()

  // 1. Only a part of the list was read: it is there again before the disk has answered. The sign for the slow reading
  // behind it moves nothing.
  await dock('設定')
  // An answer still on its way would count as one to the reading that follows.
  await view.waitForFunction(() => (window as any).__asked === 0)
  await view.evaluate(() => void ((window as any).__delay = 700))
  await record()
  await dock('內容')
  await answered(1)
  let frames = await recorded()
  assert.equal(frames[0].answers, 0, 'the part read before is shown at once')
  assert.ok(
    frames.some((frame) => frame.hasSign),
    'a slow reading has its sign'
  )
  neverBack(frames, 'a part of the list')
  await view.evaluate(() => void ((window as any).__delay = 0))

  // 2. The whole list was read: it never gets shorter, and the pictures keep the places they had.
  await view.waitForFunction(() => {
    const body = document.querySelector('.folder-panel-body')!
    body.scrollTop = body.scrollHeight
    return !!document.querySelector('.gallery-tile[data-index="799"]')
  })
  await scrollTo(0)
  await view.locator('.gallery-tile[data-index="0"]').waitFor()
  await drawn()
  await record()
  const [shown] = await recorded()
  await dock('設定')
  await record()
  await dock('內容')
  await answered(2)
  frames = await recorded()
  neverBack(frames, 'the whole list')
  for (const frame of [frames[0], frames.at(-1)!]) {
    assert.ok(Math.abs(frame.height - shown.height) < 1, `${shown.height} -> ${frame.height}`)
    assert.ok(Math.abs(frame.top - shown.top) < 1, `${shown.top} -> ${frame.top}`)
  }

  // 3. What changed on the disk meanwhile is right once it was read again.
  await dock('設定')
  await fs.rm(path.join(many, pictureName(1)))
  await fs.writeFile(path.join(many, 'a-new.png'), shapes[0])
  await dock('內容')
  await view.waitForFunction(
    () =>
      document
        .querySelector('.gallery-tile[data-index="0"] .media-thumbnail')
        ?.getAttribute('title')
        ?.endsWith('/a-new.png') &&
      document
        .querySelector('.gallery-tile[data-index="1"] .media-thumbnail')
        ?.getAttribute('title')
        ?.endsWith('/p-002.png')
  )
  await drawn()

  // 4. The views slide the way their buttons lie; what leaves is one still copy nobody finds, and nothing else moves.
  const slide = (...views: string[]) =>
    view.evaluate(async (names) => {
      const body = document.querySelector('.folder-panel-body')!
      const copies = () => document.querySelectorAll('.gallery-copy')
      let most = 0
      for (const name of names) {
        document
          .querySelector<HTMLInputElement>(
            `[role="radiogroup"][aria-label="檔案展示方式"] [data-value="${name}"] input`
          )!
          .click()
        await new Promise((resolve) => setTimeout(resolve))
        most = Math.max(most, copies().length)
      }
      const moves = (node?: Element) =>
        (node?.getAnimations()[0]?.effect as KeyframeEffect | undefined)
          ?.getKeyframes()
          .map((frame) => String(frame.transform))
      const copy = copies()[0] as HTMLElement | undefined
      return {
        most,
        from: moves(document.querySelector('.virtual-gallery:not(.gallery-copy)')!)?.[0],
        to: moves(copy)?.at(-1),
        copied: copy?.querySelectorAll('.media-thumbnail').length ?? 0,
        findable:
          copy?.querySelectorAll('[data-media], [data-index], [id], .gallery-tile').length ?? 0,
        isInert: copy?.inert,
        isWider: body.scrollWidth > body.clientWidth,
        scrollTop: body.scrollTop,
        toolbar: document.querySelector('.mixed-media-toolbar')!.getBoundingClientRect().top,
      }
    }, views)
  const settled = async () => {
    await view.waitForFunction(() => !document.querySelector('.gallery-copy, [data-sliding]'))
  }
  const toolbar = await view
    .locator('.mixed-media-toolbar')
    .evaluate((node) => node.getBoundingClientRect().top)
  const right = await slide('tiles')
  assert.ok(right.copied > 0 && right.copied < 150)
  const still = { most: 1, findable: 0, isInert: true, isWider: false, scrollTop: 0, toolbar }
  assert.deepEqual(right, {
    ...still,
    copied: right.copied,
    from: 'translateX(100%)',
    to: 'translateX(-100%)',
  })
  await settled()
  const left = await slide('masonry')
  assert.deepEqual(left, {
    ...still,
    copied: left.copied,
    from: 'translateX(-100%)',
    to: 'translateX(100%)',
  })
  await settled()
  const quick = await slide('tiles', 'list', 'masonry', 'list')
  assert.equal(quick.most, 1, 'quick clicks: one copy at most')
  assert.equal(quick.from, 'translateX(100%)')
  await settled()
  assert.equal(await view.locator('.virtual-gallery').count(), 1)
  assert.equal(await view.locator('.virtual-gallery.image-file-list').count(), 1)
  await slide('masonry')
  await settled()

  // 5. Scrolled down, the picture looked at stays in view, there and back.
  await scrollTo(6000)
  await view.waitForFunction(() => {
    const port = document.querySelector('.folder-panel-body')!.getBoundingClientRect()
    return [...document.querySelectorAll('.gallery-tile')].some((tile) => {
      const { top } = tile.getBoundingClientRect()
      return top >= port.top && top < port.bottom
    })
  })
  await drawn()
  const topmost = await view.evaluate(() => {
    const port = document.querySelector('.folder-panel-body')!.getBoundingClientRect()
    return [...document.querySelectorAll<HTMLElement>('.gallery-tile')]
      .map((tile) => ({ media: tile.dataset.media!, top: tile.getBoundingClientRect().top }))
      .filter(({ top }) => top >= port.top && top < port.bottom)
      .sort((a, b) => a.top - b.top)[0].media
  })
  for (const name of ['list', 'tiles', 'masonry']) {
    const { scrollTop } = await slide(name)
    assert.ok(scrollTop > 300, name + ': still scrolled down')
    await settled()
    assert.ok(
      await view.evaluate((media) => {
        const port = document.querySelector('.folder-panel-body')!.getBoundingClientRect()
        const box = document
          .querySelector(`.gallery-tile[data-media="${CSS.escape(media)}"]`)
          ?.getBoundingClientRect()
        return !!box && box.bottom > port.top && box.top < port.bottom
      }, topmost),
      name + ': the picture looked at is in view'
    )
  }

  // 6. Another type of files does not slide, and with reduced motion nothing does.
  await scrollTo(0)
  await view.locator('.media-type-chips').getByRole('button', { name: /^圖片/ }).click()
  assert.equal(await view.locator('.gallery-copy').count(), 0)
  await view.locator('.gallery-tile[data-index="0"]').waitFor()
  await view.emulateMedia({ reducedMotion: 'reduce' })
  const reduced = await slide('tiles')
  assert.equal(reduced.most, 0)
  assert.equal(reduced.from, undefined)
  assert.deepEqual(manyErrors, [])
  console.log(
    'PASS many files: back from the settings without a jump, and views that slide. ' + many
  )
} catch (error) {
  await reportFailure(second.page, root)
  throw error
} finally {
  await closeApp(second.app)
}
