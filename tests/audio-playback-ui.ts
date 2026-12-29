import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import type { MediaKey } from '../src/shared/workspace'

import { closeApp, launchApp, minimizeApp, resizeApp, restoreApp, windowBox } from './support/app'
import { projectFile } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'
import { videoFixture } from './support/video-fixture'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'audio-playback-'))
const local = path.join(root, 'local')
const media = path.join(root, 'Media')
const music = path.join(root, 'Music')
await fs.mkdir(media)
await fs.mkdir(music)
// A plain 64x64 colour picture: the 1x1 grey one from the archive fixtures cannot be decoded for a thumbnail.
await promisify(execFile)(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=64x64',
    '-frames:v',
    '1',
    path.join(root, 'cover.png'),
  ],
  { windowsHide: true }
)
await fs.copyFile(await videoFixture(), path.join(media, 'fixture.mp4'))
await promisify(execFile)(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100',
    '-t',
    '12',
    '-c:a',
    'libmp3lame',
    path.join(root, 'tone.mp3'),
  ],
  { windowsHide: true }
)
await promisify(execFile)(
  'ffmpeg',
  [
    '-v',
    'error',
    '-i',
    path.join(root, 'tone.mp3'),
    '-i',
    path.join(root, 'cover.png'),
    '-map',
    '0:a',
    '-map',
    '1',
    '-c',
    'copy',
    '-id3v2_version',
    '3',
    '-metadata:s:v',
    'title=Album cover',
    '-metadata:s:v',
    'comment=Cover (front)',
    path.join(media, 'embedded.mp3'),
  ],
  { windowsHide: true }
)
await fs.copyFile(path.join(root, 'tone.mp3'), path.join(media, 'plain.mp3'))
await promisify(execFile)(
  'ffmpeg',
  [
    '-v',
    'error',
    '-i',
    path.join(root, 'tone.mp3'),
    '-c',
    'copy',
    '-metadata',
    'title=Blue Song',
    '-metadata',
    'artist=The Testers',
    '-metadata',
    'album=First LP',
    path.join(media, 'tagged.mp3'),
  ],
  { windowsHide: true }
)
const sample = process.env.AUDIO_SAMPLE
const originalSample = sample ? await fs.readFile(sample) : undefined
if (originalSample) await fs.writeFile(path.join(media, 'embedded.mp3'), originalSample)
await fs.copyFile(path.join(media, 'embedded.mp3'), path.join(music, 'embedded.mp3'))
// A video keeps this a mixed folder (only tracks would make it a music album, R-387/R-390), so the file list and
// the big player tested here stay in use.
await fs.copyFile(await videoFixture(), path.join(music, 'clip.mp4'))
await fs.writeFile(path.join(media, 'blocked.ini'), 'ORIGINAL CONFIG')
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Audio media',
  scanAll: true,
  depth: { mode: 'through', level: 1 },
})
await library.create(music, {
  name: 'Audio legacy',
  scanAll: true,
  depth: { mode: 'through', level: 1 },
})
const legacy = library
  .snapshot()
  .projects.find((link) => link.project?.name === 'Audio legacy')!.project!
await fs.writeFile(
  projectFile(music, legacy.projectId),
  JSON.stringify({
    ...legacy,
    cells: legacy.cells.map((cell) => ({
      ...cell,
      style: { ...cell.style, textColor: '#123456' },
    })),
  })
)
const originals = new Map<string, Buffer>()
for (const dir of [media, music]) {
  for (const name of ['embedded.mp3', '.morph/folder.json']) {
    originals.set(path.join(dir, name), await fs.readFile(path.join(dir, name)))
  }
}
originals.set(
  projectFile(music, legacy.projectId),
  await fs.readFile(projectFile(music, legacy.projectId))
)
const projects = library.snapshot().projects.map((link) => link.projectId)
const store = new WorkspaceStore(local, ['zh-TW'])
await store.init()
await store.update({ action: 'appearance', theme: 'glass', locale: 'zh-TW' }, projects)
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1280, height: 850 })
page.setDefaultTimeout(15000)
// R-707: a test window stays out of Windows' media panel, so what the app tells the host about it is kept here. The
// host still checks each one: a refused one is kept as refused.
await page.evaluate(() => {
  const desktop = window.desktop!
  const tell = desktop.nowPlaying!
  const panel = { track: undefined as any, state: undefined as any, refused: 0 }
  ;(window as any).mediaPanel = panel
  desktop.nowPlaying = async (playing) => {
    panel.state = playing
    panel.track = playing ? (playing.track ?? panel.track) : undefined
    await tell(playing).catch((error) => {
      panel.refused++
      throw error
    })
  }
})
// R-706: a page cannot press a media key itself; this is what the host sends when one is pressed.
const mediaKey = (key: MediaKey) =>
  page.evaluate((key) => (window as any).__TAURI__.event.emit('media:key', key), key)
const panelShows = (title: string, kind: string, paused: boolean) =>
  page.waitForFunction(
    ([title, kind, paused]) => {
      const { track, state } = (window as any).mediaPanel
      return track?.title === title && track.kind === kind && state.paused === paused
    },
    [title, kind, paused] as const
  )
const sounding = (kind: 'audio' | 'video', playing: boolean) =>
  page.waitForFunction(
    ([kind, playing]) => {
      const node = document.querySelector<HTMLMediaElement>('.global-playback ' + kind)
      return !!node && node.paused !== playing && (!playing || node.currentTime > 0.1)
    },
    [kind, playing] as const
  )
// R-763: the large window comes back with its queue closed.
const backToQueue = async () => {
  await page.getByRole('button', { name: '回到大視窗', exact: true }).click()
  await page.locator('.playback-full').waitFor()
  await page.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
  await page.locator('.playback-queue-open').waitFor()
}
// R-789: the list of the other tab is gone once it has slid out.
const showTab = async (name: string | RegExp) => {
  await page.getByRole('tab', { name, exact: true }).click()
  await page.locator('.ui-slide-view[data-leaving]').waitFor({ state: 'detached' })
}
// Without the rows that are still fading out (R-788).
const rows = page.locator('.playback-items:visible>div:not([inert])')
const hasRows = (count: number) =>
  page.waitForFunction(
    (count) =>
      [...document.querySelectorAll<HTMLElement>('.playback-items>div:not([inert])')].filter(
        (row) => row.offsetParent
      ).length === count,
    count
  )
const queueView = (name: string) =>
  page.getByRole('radiogroup', { name: '影片佇列展示', exact: true }).getByText(name).click()
const consoleErrors: string[] = []
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text())
})
try {
  for (const name of ['Audio media', 'Audio legacy']) {
    if (name === 'Audio legacy') {
      await page.getByRole('button', { name: '開啟專案 Audio media', exact: true }).first().click()
      await page.locator('.mixed-media-browser').waitFor()
    }
    await page
      .getByRole('button', { name: '開啟專案 ' + name, exact: true })
      .first()
      .click()
    const toggle = page.getByRole('button', { name: '切換詳情內容', exact: true })
    await toggle.waitFor()
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
    await page.locator('.mixed-media-browser').waitFor()
    // R-294: a music folder's page shows the album cover (here the first track's embedded one).
    await page.waitForFunction(() => {
      const image = document.querySelector<HTMLImageElement>('.media-info-template img.cell-image')
      return !!image && image.complete && image.naturalWidth > 0
    })
    // R-499: the right panel shows the embedded cover as it is (the track holds a PNG); R-455: cards get it as a
    // small JPEG (the same cover without ?full=1).
    assert.deepEqual(
      await page.evaluate(async () => {
        const image = document.querySelector<HTMLImageElement>(
          '.media-info-template img.cell-image'
        )!
        if (!image.src.includes('/cover/')) return ['image/png', 'image/jpeg']
        const type = async (url: string) => (await fetch(url)).headers.get('content-type')
        return [await type(image.src), await type(image.src.replace('?full=1', ''))]
      }),
      ['image/png', 'image/jpeg']
    )
    if (name === 'Audio media') {
      await page.screenshot({ path: path.join(base, 'shot', 'r294-album-cover.png') })
      // R-390, R-469: with a video among its files this is a video folder; its panel counts the videos and offers to
      // play.
      await page.locator('.media-info-template').filter({ hasText: '1 部影片' }).waitFor()
      const playVideoBtn = page.getByRole('button', { name: '播放影片', exact: true })
      await playVideoBtn.waitFor()
      // R-612: video play button keeps natural button width instead of stretching across the panel.
      const btnWidths = await playVideoBtn.evaluate((el) => ({
        button: el.getBoundingClientRect().width,
        container: el.parentElement?.getBoundingClientRect().width ?? 0,
      }))
      assert.ok(
        btnWidths.button > 0 && btnWidths.button < btnWidths.container - 40,
        `video play button should not stretch to container width: ${JSON.stringify(btnWidths)}`
      )
    }
    if (name === 'Audio legacy') {
      assert.equal(
        await page.locator('.folder-details').evaluate((node) => (node as HTMLDetailsElement).open),
        false
      )
      await page.locator('.folder-details summary').click()
      await page
        .locator('.folder-details')
        .getByRole('button', { name: '複製完整路徑', exact: true })
        .waitFor()
      await page
        .locator('.folder-details')
        .getByRole('button', { name: '在檔案總管開啟', exact: true })
        .waitFor()
      // The details show the last two folders of the path; the full path is the hover title.
      assert.equal(
        path.normalize((await page.locator('.folder-details-path').getAttribute('title')) ?? ''),
        path.normalize(music)
      )
      assert.match(await page.locator('.folder-details-path').innerText(), /Music$/)
      await page.locator('.folder-details summary').click()
    }
    await page.locator('.media-thumbnail').filter({ hasText: 'embedded.mp3' }).click()
    await page.locator('audio').waitFor({ state: 'attached' })
    await page
      .waitForFunction(() => {
        const audio = document.querySelector('audio')
        return (
          !!audio && !audio.paused && audio.currentTime > 0.2 && !audio.muted && audio.volume > 0
        )
      })
      .catch(async (error) => {
        console.error(
          await page.locator('audio').evaluate((node) => {
            const a = node as HTMLAudioElement
            return {
              src: a.currentSrc,
              paused: a.paused,
              time: a.currentTime,
              ready: a.readyState,
              error: a.error?.message,
              volume: a.volume,
              muted: a.muted,
            }
          })
        )
        throw error
      })
    const decoded = await page.locator('audio').evaluate(async (node) => {
      const audio = node as HTMLAudioElement
      const response = await fetch(audio.currentSrc, { headers: { Range: 'bytes=0-' } })
      const bytes = await response.arrayBuffer()
      const context = new AudioContext()
      try {
        const pcm = await context.decodeAudioData(bytes)
        const channel = pcm.getChannelData(0)
        let peak = 0
        for (let i = 0; i < Math.min(channel.length, 44100); i++) {
          peak = Math.max(peak, Math.abs(channel[i]))
        }
        return { status: response.status, peak, duration: pcm.duration }
      } finally {
        await context.close()
      }
    })
    assert.equal(decoded.status, 206)
    assert.ok(decoded.peak > 0.01)
    assert.ok(decoded.duration > 10)
    const duration = await page
      .locator('audio')
      .evaluate((node) => (node as HTMLAudioElement).duration)
    assert.ok(Number.isFinite(duration) && duration > 10)
    if (sample) assert.ok(Math.abs(duration - decoded.duration) < 2)
    await page.getByRole('button', { name: '暫停', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('audio')?.paused === true)
    const before = await page
      .locator('audio')
      .evaluate((node) => (node as HTMLAudioElement).currentTime)
    await page.getByRole('button', { name: '播放', exact: true }).click()
    await page.waitForFunction((before) => {
      const audio = document.querySelector('audio')
      return !!audio && !audio.paused && audio.currentTime > before + 0.1
    }, before)
    await page.waitForFunction(() => {
      const image = document.querySelector('.album-cover img') as HTMLImageElement
      return !!image && image.src.startsWith('blob:') && image.complete && image.naturalWidth > 0
    })
    const volume = page.getByRole('slider', { name: '音量', exact: true })
    await volume.focus()
    await volume.press('End')
    assert.equal(await volume.getAttribute('aria-valuemax'), '100')
    assert.equal(await volume.getAttribute('aria-valuenow'), '100')
    assert.equal(
      await page.locator('audio').evaluate((node) => (node as HTMLAudioElement).volume),
      1
    )
    await volume.press('Home')
    assert.equal(await volume.getAttribute('aria-valuenow'), '0')
    await page.waitForFunction(() => document.querySelector('audio')?.muted === true)
    await volume.press('End')
    await page.waitForFunction(() => document.querySelector('audio')?.muted === false)
    for (const theme of ['dark', 'glass', 'paper']) {
      const colors = await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme
        const track = document.querySelector('.audio-viewer .mantine-Slider-track')!
        const progress = document.querySelector('.audio-viewer .playback-progress-track')!
        const root = document.querySelector('.global-playback')!
        return {
          track: getComputedStyle(track, '::before').backgroundColor,
          progress: getComputedStyle(progress).backgroundColor,
          background: getComputedStyle(root).backgroundColor,
        }
      }, theme)
      assert.notEqual(colors.track, 'rgba(0, 0, 0, 0)')
      assert.notEqual(colors.track, colors.background)
      assert.notEqual(colors.progress, 'rgba(0, 0, 0, 0)')
      assert.notEqual(colors.progress, colors.background)
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = 'glass'))
    await page.screenshot({ path: path.join(root, name + '.png') })
    if (name === 'Audio media') {
      await page.getByRole('button', { name: '切換媒體佇列', exact: true }).click()
      await showTab(/目前資料夾/)
      // R-674 Order A: a track without an embedded cover falls back to the album's shared folder cover.
      await page
        .locator('.playback-items:visible')
        .getByRole('button', { name: 'plain.mp3', exact: true })
        .click()
      await page.waitForFunction(() => {
        const image = document.querySelector('.album-cover img') as HTMLImageElement | null
        return !!image && image.src.includes('/cover/') && image.complete && image.naturalWidth > 0
      })
      // R-755: a song is named by its tags, under the cover only; without tags by its file name without the extension.
      const songName = page.locator('.audio-viewer .audio-names h2')
      await songName.getByText('plain', { exact: true }).waitFor()
      assert.equal(await page.locator('.audio-viewer .audio-names p').count(), 0)
      await page
        .locator('.playback-items:visible')
        .getByRole('button', { name: 'Blue Song', exact: true }) // ui-names: ignore (from the tags)
        .click()
      await songName.getByText('Blue Song', { exact: true }).waitFor()
      assert.equal(
        await page.locator('.audio-viewer .audio-names p').textContent(),
        'The Testers · First LP'
      )
      assert.equal(await page.locator('.playback-full>header strong').count(), 0)
      await panelShows('Blue Song', 'audio', false)
      await page
        .locator('.playback-items:visible')
        .getByRole('button', { name: 'embedded.mp3', exact: true })
        .click()
      await page.waitForFunction(() => {
        const image = document.querySelector('.album-cover img') as HTMLImageElement | null
        return !!image && image.src.startsWith('blob:') && image.complete && image.naturalWidth > 0
      })
      const queueFile = async (file: string) => {
        await page
          .locator('.playback-items:visible')
          .getByRole('button', { name: file, exact: true })
          .click({ button: 'right' })
        await page.getByRole('menuitem', { name: '加入播放佇列', exact: true }).click()
      }
      await queueFile('embedded.mp3')
      await queueFile('Blue Song')
      await showTab('播放佇列')
      // The 12 s clip repeats during these steps: on a busy computer it would end first, and the next song would take the
      // place of the audio element compared below.
      await page.evaluate(() => {
        const audio = document.querySelector('audio')!
        audio.loop = true
        ;(window as any).backgroundAudio = audio
      })
      await page.getByRole('button', { name: '縮小播放', exact: true }).click()
      // R-675: drop into 44px background dock bar without remounting <audio>, then return to mini player.
      await page.getByRole('button', { name: '背景播放', exact: true }).click()
      await page.locator('.playback-bg-bar').waitFor({ state: 'visible' })
      assert.equal(
        await page.evaluate(
          () =>
            document.documentElement.classList.contains('has-bg-playback') &&
            document.querySelector('audio') === (window as any).backgroundAudio
        ),
        true,
        'background mode shrinks shell by 44px and keeps the same audio element playing'
      )
      // R-748: the play button is in the middle of the window, and the progress line ends above the buttons.
      const barLine = page.locator('.playback-bg-bar .playback-progress-line')
      const barActive = page.locator('.playback-bg-bar .playback-progress[data-active]')
      const barPlay = page.locator('.playback-bg-bar .playback-play')
      const barShape = await page.evaluate(() => {
        const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
        const play = box('.playback-bg-bar .playback-play')
        const buttons = [...document.querySelectorAll('.playback-bg-bar button')]
        return {
          offCentre: Math.abs((play.left + play.right) / 2 - window.innerWidth / 2),
          height: box('.playback-background').height,
          lineEnds: box('.playback-bg-bar .playback-progress-line').bottom,
          buttonsStart: Math.min(...buttons.map((node) => node.getBoundingClientRect().top)),
        }
      })
      assert.ok(barShape.offCentre <= 1, 'controls off the middle: ' + barShape.offCentre)
      assert.equal(barShape.height, 44)
      assert.ok(barShape.lineEnds <= barShape.buttonsStart, 'the line covers the buttons')
      const audioTime = () =>
        page.locator('audio').evaluate((node: HTMLAudioElement) => node.currentTime)
      const lineBox = (await barLine.boundingBox())!
      const lineAt = (part: number) => lineBox.x + lineBox.width * part
      const lineY = lineBox.y + lineBox.height / 2
      await barPlay.click()
      await sounding('audio', false)
      // A pointer that only passes over the line changes nothing; one that rests shows the time.
      await page.mouse.move(lineAt(0.3), lineY + 25)
      await page.mouse.move(lineAt(0.3), lineY)
      await page.mouse.move(lineAt(0.3), lineY - 60)
      await page.waitForTimeout(450)
      assert.equal(await barActive.count(), 0, 'passing over the line shows nothing')
      await page.mouse.move(lineAt(0.3), lineY)
      await barActive.waitFor()
      assert.match(
        (await page.locator('.playback-bg-bar .playback-progress-time').textContent()) ?? '',
        /^\d+:\d{2}$/
      )
      await page.mouse.down()
      await page.mouse.move(lineAt(0.5), lineY - 30, { steps: 4 })
      await barActive.waitFor()
      await page.mouse.up()
      assert.ok(Math.abs((await audioTime()) - 6) < 0.5, 'dragged to the middle of 12 seconds')
      await barActive.waitFor({ state: 'detached' })
      // The arrow keys on the line, which show the time at once.
      await barLine.focus()
      await page.keyboard.press('ArrowLeft')
      await barActive.waitFor()
      assert.ok(Math.abs((await audioTime()) - 1) < 0.5, 'one step back is five seconds')
      await page.screenshot({ path: path.join(testBase, 'shot', 'r748-bar.png') })
      await barPlay.click()
      await sounding('audio', true)
      await page.getByRole('button', { name: '小視窗', exact: true }).click()
      await page.locator('.playback-mini').waitFor({ state: 'visible' })
      assert.equal(
        await page.evaluate(
          () =>
            !document.documentElement.classList.contains('has-bg-playback') &&
            document.querySelector('audio') === (window as any).backgroundAudio
        ),
        true,
        'returning from background bar to mini keeps the same audio element'
      )
      await page.getByRole('button', { name: '開啟專案 Audio legacy', exact: true }).first().click()
      const legacyToggle = page.getByRole('button', { name: '切換詳情內容', exact: true })
      await legacyToggle.waitFor()
      if ((await legacyToggle.getAttribute('aria-pressed')) !== 'true') await legacyToggle.click()
      await page.locator('.mixed-media-browser').waitFor()
      assert.equal(
        await page.evaluate(
          () => document.querySelector('audio') === (window as any).backgroundAudio
        ),
        true
      )
      // Rewind the 12s fixture clip before minimizing so extra UI steps never let it end naturally mid-assertion.
      await page.locator('audio').evaluate((node: HTMLAudioElement) => {
        node.loop = false
        node.currentTime = 0
        if (node.paused) void node.play()
      })
      await minimizeApp(app)
      await page.waitForTimeout(300)
      assert.equal(
        await page.locator('audio').evaluate((node) => (node as HTMLAudioElement).paused),
        false
      )
      await restoreApp(app)
      await backToQueue()
      await showTab(/目前資料夾/)
      // R-780: the music player lists the songs of the folder, not its video.
      await hasRows(1)
      await queueFile('embedded.mp3')
      await queueFile('embedded.mp3')
      await showTab('播放佇列')
      await hasRows(4)
      await showTab(/目前資料夾/)
      await page
        .locator('.playback-items:visible')
        .getByRole('button', { name: 'embedded.mp3', exact: true })
        .click()
      await showTab('播放佇列')
      // A single click plays without changing the queue.
      await hasRows(4)
      // R-257/R-258: list rows carry a preview (the embedded cover) beside the name.
      const queueRows = page.locator('.playback-items:visible .playback-item')
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll('.playback-items .playback-item')].filter(
            (row) => (row.querySelector('.media-thumb img') as HTMLImageElement | null)?.complete
          ).length >= 2
      )
      assert.equal(
        await queueRows
          .filter({ has: page.getByRole('button', { name: 'embedded.mp3', exact: true }) })
          .first()
          .locator('.media-thumb img')
          .evaluate(
            (image: HTMLImageElement) => image.src.startsWith('blob:') && image.naturalWidth > 0
          ),
        true,
        'a music row shows its embedded cover'
      )
      assert.equal(await queueRows.first().locator('.playback-item-text').isVisible(), true)
      await page.screenshot({ path: path.join(root, 'queue-list.png') })
      await queueView('圖片模式')
      assert.equal(
        await queueRows.first().locator('.playback-item-text').isVisible(),
        true,
        'R-674: image grid view keeps truncated track titles visible'
      )
      const gridBox = await queueRows.first().evaluate((card) => {
        const c = card.getBoundingClientRect()
        const p = card.querySelector('.playback-item-preview')!.getBoundingClientRect()
        const t = card.querySelector('.playback-item-text')!.getBoundingClientRect()
        return {
          cardH: c.height,
          previewH: p.height,
          textH: t.height,
          textInside: t.top >= p.bottom - 1 && t.bottom <= c.bottom + 1,
        }
      })
      assert.ok(gridBox.previewH >= 90, 'grid preview keeps full height: ' + gridBox.previewH)
      assert.ok(gridBox.textH >= 24, 'grid title row keeps full height: ' + gridBox.textH)
      assert.ok(gridBox.cardH >= 120, 'grid card is not compressed: ' + gridBox.cardH)
      assert.equal(gridBox.textInside, true, 'grid title is not clipped outside card')
      await page.screenshot({ path: path.join(root, 'queue-images.png') })
      await queueView('清單模式')
      await rows.getByRole('button', { name: 'Blue Song', exact: true }).click() // ui-names: ignore (from the tags)
      await panelShows('Blue Song', 'audio', false)
      await page.getByRole('button', { name: '縮小播放', exact: true }).click()
      await page
        .locator('.playback-mini footer')
        .getByRole('button', { name: '下一首', exact: true })
        .click()
      await page.waitForFunction(() => {
        const audio = document.querySelector('audio')
        return !!audio && !audio.paused && audio.currentTime > 0.1
      })
      await page.waitForFunction(
        () => document.querySelector('audio') !== (window as any).backgroundAudio
      )
      // R-706, R-707: the media keys work the queue, and the media panel is told what plays, with a small cover.
      await panelShows('embedded', 'audio', false)
      // The cover comes a moment after the title. Asked again only while the answer is no promise.
      await page.waitForFunction(() => !!(window as any).mediaPanel.track?.cover)
      const coverSize = await page.evaluate(async () => {
        const image = new Image()
        image.src = 'data:image/jpeg;base64,' + (window as any).mediaPanel.track.cover
        await image.decode()
        return [image.naturalWidth, image.naturalHeight]
      })
      if (!sample) assert.deepEqual(coverSize, [64, 64])
      await mediaKey('pause')
      await sounding('audio', false)
      await panelShows('embedded', 'audio', true)
      // Pausing and playing do not send the cover again.
      assert.equal(await page.evaluate(() => (window as any).mediaPanel.state.track), undefined)
      await mediaKey('play')
      await sounding('audio', true)
      // Paused with the button in the player: the key must be able to start it again.
      await page.locator('.playback-mini footer').getByRole('button', { name: '暫停' }).click()
      await sounding('audio', false)
      await mediaKey('play')
      await sounding('audio', true)
      // R-708: more than three seconds into a song, "previous" goes back to its start; the next press leaves it. Paused,
      // so that the time stands still between the presses.
      const songAt = (seconds: number) =>
        page.locator('audio').evaluate((node: HTMLAudioElement, seconds) => {
          ;(window as any).song = node
          node.currentTime = seconds
        }, seconds)
      const backAtStart = () =>
        page.waitForFunction(() => {
          const song = (window as any).song as HTMLAudioElement
          return document.querySelector('audio') === song && song.paused && song.currentTime === 0
        })
      await mediaKey('pause')
      await sounding('audio', false)
      await songAt(5)
      await mediaKey('previous')
      await backAtStart()
      await mediaKey('previous')
      await panelShows('Blue Song', 'audio', false)
      // The first song has none before it, and still goes back to its start.
      await songAt(0)
      await mediaKey('previous')
      await panelShows('embedded', 'audio', false)
      await mediaKey('pause')
      await sounding('audio', false)
      await songAt(5)
      const back = page.locator('.playback-mini footer').getByRole('button', { name: '上一首' })
      await back.click()
      await backAtStart()
      await songAt(2)
      await back.click()
      await backAtStart()
      await mediaKey('next')
      await panelShows('Blue Song', 'audio', false)
      await mediaKey('next')
      await panelShows('embedded', 'audio', false)
      await page.waitForFunction(() => {
        const a = document.querySelector('audio')
        return !!a && !a.paused && a.currentTime > 0.1
      })
      await backToQueue()
      // On the upper half of a row: before it.
      await rows.nth(3).dragTo(rows.nth(1), { targetPosition: { x: 80, y: 8 } })
      await hasRows(4)
      assert.equal(
        await rows.nth(1).getByRole('button', { name: 'embedded.mp3', exact: true }).count(),
        1
      )
      await rows.nth(0).getByRole('button', { name: '移除 embedded.mp3', exact: true }).click()
      await hasRows(3)
      // R-268: one play-order button cycles stop → next → loop all → loop one.
      // R-755: only one of them is on screen, among the controls of music and in the queue for a video.
      const auto = page.locator('.play-order:visible')
      const playOrder = async (label: string) => {
        for (let i = 0; i < 4 && (await auto.getAttribute('aria-label')) !== label; i++) {
          await auto.click()
        }
        assert.equal(await auto.getAttribute('aria-label'), label)
      }
      // R-390: with nothing chosen yet, the next track follows.
      assert.equal(await auto.getAttribute('aria-label'), '播放順序：接續下一首')
      assert.equal(await auto.getAttribute('aria-pressed'), 'false')
      // Paused, so that the short song does not end during the next steps.
      await page.getByRole('button', { name: '暫停', exact: true }).click()
      await sounding('audio', false)
      // R-748: lit only while something repeats.
      await playOrder('播放順序：全部循環')
      assert.equal(await auto.getAttribute('aria-pressed'), 'true')
      // The shuffle switch keeps the playing song where it is; switched off, the order is what it was.
      const shuffleSwitch = page.getByRole('button', { name: '隨機順序', exact: true })
      const queueNow = () =>
        rows.evaluateAll((nodes) =>
          nodes.map((node) => ({
            name: node.querySelector('button')!.getAttribute('aria-label'),
            isPlaying: node.classList.contains('playing'),
          }))
        )
      const queueBefore = await queueNow()
      await shuffleSwitch.click()
      assert.equal(await shuffleSwitch.getAttribute('aria-pressed'), 'true')
      const queueMixed = await queueNow()
      assert.equal(queueMixed.length, queueBefore.length)
      assert.equal(
        queueMixed.findIndex((row) => row.isPlaying),
        queueBefore.findIndex((row) => row.isPlaying)
      )
      await shuffleSwitch.click()
      assert.equal(await shuffleSwitch.getAttribute('aria-pressed'), 'false')
      assert.deepEqual(await queueNow(), queueBefore)
      // R-755: in a narrow window the queue leaves the controls, the progress and the volume free.
      await resizeApp(app, { width: 900, height: 700 })
      await page.waitForTimeout(400)
      const overlap = await page.evaluate(() => {
        const panel = document.querySelector('.playback-queue-open')!.getBoundingClientRect()
        return ['.playback-controls', '.playback-progress', '.audio-volume'].filter(
          (part) =>
            document.querySelector('.audio-viewer ' + part)!.getBoundingClientRect().right >
            panel.left
        )
      })
      assert.deepEqual(overlap, [], 'parts of the player under the queue')
      await page.screenshot({ path: path.join(testBase, 'shot', 'r755-narrow.png') })
      await resizeApp(app, { width: 1280, height: 850 })
      await playOrder('播放順序：播完停止')
      await page.evaluate(() => {
        ;(window as any).beforeAutoAudio = document.querySelector('audio')
      })
      await rows.first().getByRole('button', { name: 'embedded.mp3', exact: true }).click()
      await page.waitForFunction(
        () => document.querySelector('audio') !== (window as any).beforeAutoAudio
      )
      await page.waitForFunction(() => {
        const a = document.querySelector('audio')
        return !!a && !a.paused && Number.isFinite(a.duration) && a.duration > 0
      })
      await playOrder('播放順序：接續下一首')
      await page.locator('audio').evaluate((node) => {
        const a = node as HTMLAudioElement
        a.currentTime = a.duration - 0.15
      })
      await panelShows('Blue Song', 'audio', false)
      await playOrder('播放順序：播完停止')
      await rows.last().getByRole('button', { name: 'embedded.mp3', exact: true }).click()
      await panelShows('embedded', 'audio', false)
      await page.waitForFunction(() => {
        const a = document.querySelector('audio')
        return !!a && !a.paused && a.currentTime > 0.1
      })
      await playOrder('播放順序：單曲循環')
      assert.equal(
        await page.locator('audio').evaluate((node: HTMLAudioElement) => node.loop),
        true
      )
      await playOrder('播放順序：播完停止')
      assert.equal(
        await page.locator('audio').evaluate((node: HTMLAudioElement) => node.loop),
        false
      )
      await page.getByRole('button', { name: '縮小播放', exact: true }).click()
      const header = page.locator('.playback-mini>header')
      const bounds = await header.boundingBox()
      assert.ok(bounds)
      await page.mouse.move(bounds.x + 25, bounds.y + 20)
      await page.mouse.down()
      await page.mouse.move(30, 100, { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(220)
      let rect = await page.locator('.playback-mini').boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.y >= 0)
      const windowBounds = (await windowBox(app)).bounds
      const top = await header.boundingBox()
      assert.ok(top)
      await page.mouse.move(top.x + 25, top.y + 20)
      await page.mouse.down()
      await page.mouse.move(top.x + 60, 2, { steps: 6 })
      await page.mouse.up()
      await page.waitForTimeout(220)
      rect = await page.locator('.playback-mini').boundingBox()
      assert.ok(rect && rect.y <= 10, 'mini player can sit against the top edge')
      assert.equal(
        await page
          .locator('.playback-mini')
          .evaluate((node) => getComputedStyle(node).getPropertyValue('--drags-window')),
        '',
        'mini player is no part of the title bar'
      )
      assert.deepEqual(
        (await windowBox(app)).bounds,
        windowBounds,
        'dragging the mini player must not move the native window'
      )
      await resizeApp(app, { width: 800, height: 600 })
      await page.waitForTimeout(220)
      rect = await page.locator('.playback-mini').boundingBox()
      assert.ok(rect && rect.x + rect.width <= 800 && rect.y + rect.height <= 600)
      await page.screenshot({ path: path.join(root, 'mini.png') })
      await page.locator('.playback-mini footer .playback-progress-line').hover()
      await page
        .locator('.playback-mini footer .playback-progress-time')
        .waitFor({ timeout: 3_000 })
      assert.match(
        (await page.locator('.playback-mini footer .playback-progress-time').textContent()) ?? '',
        /^\d+:\d{2}$/,
        'mini player progress label shows a clock, not raw seconds'
      )
      await backToQueue()
      await resizeApp(app, { width: 1280, height: 850 })
      // R-674: two-step clear queue and one-click adopt on trial banner.
      await page.getByRole('button', { name: '清空佇列', exact: true }).click()
      const clearBar = page.locator('.playback-clear-confirm')
      await clearBar.waitFor({ state: 'visible' })
      await clearBar.getByRole('button', { name: '清空', exact: true }).click()
      await hasRows(0)
      const trialBanner = page.locator('.playback-trial')
      await trialBanner.waitFor({ state: 'visible' })
      await trialBanner.getByRole('button', { name: '加入', exact: true }).click()
      await hasRows(1)
    }
    await page.evaluate(() => {
      ;(window as any).releasedAudio = document.querySelector('audio')
    })
    await page.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()
    await page.locator('.media-viewer-shell').waitFor({ state: 'detached' })
    assert.equal(
      await page.evaluate(() => {
        const audio = (window as any).releasedAudio as HTMLAudioElement
        return audio.paused && !audio.getAttribute('src')
      }),
      true
    )
    await page.waitForFunction(() => (window as any).mediaPanel.state === null)
    assert.equal(await page.evaluate(() => (window as any).mediaPanel.refused), 0)
    if (name === 'Audio media') {
      const statuses = await page.evaluate(async () => {
        const snapshot = await window.media.request({ action: 'snapshot' })
        const row = snapshot.snapshot.structure!.find((row) => row.name === 'Media')!
        const content = await window.explorer.request({ action: 'content', rowId: row.rowId })
        const results: number[] = []
        for (const name of ['plain.mp3', 'blocked.ini']) {
          const entry = content.content!.entries.find((entry) => entry.name === name)!
          results.push((await fetch(entry.url.replace('/file/', '/audio-cover/'))).status)
        }
        results.push(
          (await fetch(window.__MORPH_MEDIA_BASE__ + 'audio-cover/unknown/unknown')).status
        )
        return results
      })
      assert.deepEqual(statuses, [204, 415, 422])
    }
  }
  for (const [file, bytes] of originals) assert.deepEqual(await fs.readFile(file), bytes)
  if (sample && originalSample) assert.deepEqual(await fs.readFile(sample), originalSample)
  assert.deepEqual(errors, [])
  console.log(
    'PASS old/new music entry, audible MP3 PCM/Range/playback, ID3 cover and release; original files and records unchanged. ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error(root)
  // A crash behind the error screen otherwise only shows up as a click timeout.
  const crash = await page
    .locator('.error-boundary code')
    .textContent({ timeout: 1000 })
    .catch(() => null)
  if (crash || errors.length) {
    throw new Error(
      'Renderer crashed: ' +
        [crash, ...errors].join(' | ').replace(/\s*\n\s*/g, ' ← ') +
        ' (while: ' +
        String((error as Error).message).split('\n')[0] +
        ') console: ' +
        consoleErrors
          .join(' | ')
          .replace(/\s*\n\s*/g, ' ← ')
          .slice(0, 4000)
    )
  }
  throw error
} finally {
  await closeApp(app)
}
