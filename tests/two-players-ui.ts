import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, openPanel, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'
import { videoFixture } from './support/video-fixture'

// R-780: music and video each have a player, and only one of them sounds. R-781: each opens in its last size.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'two-players-ui-'))
const place = path.join(root, 'Players')
const local = path.join(root, 'local')
// A silent WAV (8 kHz, 8-bit mono) of two minutes.
const samples = 8000 * 120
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
await fs.mkdir(path.join(place, 'Songs'), { recursive: true })
await fs.mkdir(path.join(place, 'Clips'))
for (const name of ['s1.wav', 's2.wav']) await fs.writeFile(path.join(place, 'Songs', name), wav)
await fs.copyFile(await videoFixture(), path.join(place, 'Clips', 'clip.mp4'))
const library = new Library(local, undefined, false)
await library.init()
await library.create(place, {
  name: 'Players',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})

type Kind = 'audio' | 'video'

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 900 })
page.setDefaultTimeout(8000)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const folder = (name: string) => page.locator('[data-row-id]').filter({ hasText: name }).first()
const player = (kind: Kind) => page.locator(`.global-playback[data-player="${kind}"]`)
const inSize = (kind: Kind, size: 'full' | 'mini' | 'background') =>
  page.locator(`.playback-${size}[data-player="${kind}"]`).waitFor({ state: 'attached' })
// Its own controls, not those of the viewer inside it.
const press = (kind: Kind, name: string | RegExp) =>
  player(kind)
    .locator(':scope>header,:scope>footer,:scope>.playback-bg-bar')
    .getByRole('button', { name, exact: true })
    .click()
const sounds = (kind: Kind, isPlaying = true) =>
  page.waitForFunction(
    ([kind, isPlaying]) => {
      const node = document.querySelector<HTMLMediaElement>('.global-playback ' + kind)
      return !!node && node.paused !== isPlaying
    },
    [kind, isPlaying] as const
  )
const playVideo = async () => {
  await button('播放影片').first().click()
  await sounds('video')
  await page.evaluate(() => {
    document.querySelector('video')!.loop = true
  })
}
const boxOf = async (kind: Kind) => (await player(kind).boundingBox())!
let passed = false
try {
  await button('開啟專案 Players').first().click()
  await folder('Songs').click()
  await openPanel(page)
  await button('全部播放').first().click()
  await sounds('audio')
  await inSize('audio', 'mini')
  const volume = await page.evaluate(() => {
    const audio = document.querySelector('audio')!
    const watch = { both: 0, faded: 0, volume: audio.volume, audio }
    ;(window as any).watch = watch
    setInterval(() => {
      const nodes = [
        ...document.querySelectorAll<HTMLMediaElement>('.global-playback :is(audio,video)'),
      ]
      if (nodes.filter((node) => !node.paused).length > 1) watch.both++
      if (!audio.paused && audio.volume < watch.volume) watch.faded++
    }, 5)
    audio.currentTime = 30
    return audio.volume
  })
  assert.ok(volume > 0)

  // R-802: the time goes on without drawing the queue again. React keeps what it last drew a button with on the button;
  // when that changes, as for the tags that are still being read, the second of music is counted anew.
  await press('audio', '切換媒體佇列')
  await player('audio').locator('.playback-tray .playback-item').first().waitFor()
  await page.waitForFunction(() => {
    const row = document.querySelector('.playback-tray .playback-item button') as any
    const key = row && Object.keys(row).find((name) => name.startsWith('__reactProps$'))
    const audio = document.querySelector('audio')
    const shown = document.querySelector(
      '.playback-mini footer .playback-progress small'
    )?.textContent
    if (!key || !audio || !shown) return false
    const state = window as any
    const props = row[key]
    if (state.drawn?.props !== props) state.drawn = { props, time: audio.currentTime, shown }
    return audio.currentTime >= state.drawn.time + 1 && shown !== state.drawn.shown
  })
  await press('audio', '切換媒體佇列')
  await player('audio').locator('.playback-tray').waitFor({ state: 'detached' })

  // A video takes the sound: the music pauses in the bar and keeps its place.
  await folder('Clips').click()
  await playVideo()
  await inSize('video', 'full')
  await inSize('audio', 'background')
  await sounds('audio', false)

  // Closed, the music goes on where it was, in its window, and ends at exactly the volume it had.
  await press('video', '關閉媒體檢視器')
  await player('video').waitFor({ state: 'detached' })
  await sounds('audio')
  await inSize('audio', 'mini')
  await page.waitForFunction((volume) => {
    const { audio, faded } = (window as any).watch
    return audio.isConnected && faded > 0 && audio.volume === volume && audio.currentTime >= 30
  }, volume)

  // Paused by the user it stays paused, also after the video.
  await press('audio', '暫停')
  await sounds('audio', false)
  await page.evaluate(() => {
    const { watch } = window as any
    watch.starts = 0
    watch.audio.addEventListener('play', () => watch.starts++)
  })
  await playVideo()
  await inSize('audio', 'background')

  // Two small windows: side by side, the one touched last in front.
  await press('video', '縮小播放')
  await inSize('video', 'mini')
  await press('audio', '小視窗')
  await inSize('audio', 'mini')
  await page.waitForFunction(() =>
    document.getAnimations().every(({ effect, playState }) => {
      const { target } = effect as KeyframeEffect
      return playState !== 'running' || !target?.matches('.global-playback')
    })
  )
  const [music, film] = [await boxOf('audio'), await boxOf('video')]
  assert.ok(music.x + music.width <= film.x, 'the second is left of the first')
  assert.equal(await player('audio').getAttribute('data-front'), 'true')
  await page.mouse.click(film.x + 40, film.y + 24)
  await inSize('video', 'full')
  await press('video', '縮小播放')
  await inSize('video', 'mini')
  assert.equal(await player('video').getAttribute('data-front'), 'true')
  await page.screenshot({ path: path.join(testBase, 'shot', 'r780-two-windows.png') })

  // One bar for both: the one that sounds stays in it, and the switch plays the other.
  await press('video', '只聽聲音')
  await press('audio', '背景播放')
  await page.locator('[data-player="audio"][data-behind]').waitFor({ state: 'attached' })
  assert.equal(await page.evaluate(() => (window as any).watch.starts), 0)
  await press('video', /^切換到音樂：/)
  await sounds('audio')
  await sounds('video', false)
  await page.locator('[data-player="video"][data-behind]').waitFor({ state: 'attached' })
  await page.screenshot({ path: path.join(testBase, 'shot', 'r780-bar.png') })

  // Space is for the one that sounded last; both paused, the switch starts nothing.
  await page.keyboard.press('Space')
  await sounds('audio', false)
  await press('audio', /^切換到影片：/)
  await page.locator('[data-player="audio"][data-behind]').waitFor({ state: 'attached' })
  await press('video', /^切換到音樂：/)
  await page.locator('[data-player="video"][data-behind]').waitFor({ state: 'attached' })

  // The × closes only the one that is shown; the other takes its place and stays paused.
  await press('audio', '關閉媒體檢視器')
  await player('audio').waitFor({ state: 'detached' })
  await player('video').locator('.playback-bg-bar').waitFor()
  await sounds('video', false)
  await press('video', '關閉媒體檢視器')
  await player('video').waitFor({ state: 'detached' })

  // R-781: the music opens in the bar again, the video in its small window: it never remembers the bar.
  await page.waitForFunction(async () => {
    const sizes = (await window.desktop!.workspace()).prefs.playerSizes
    return sizes?.audio === 'bar' && sizes.video === 'mini'
  })
  await playVideo()
  await inSize('video', 'mini')
  await folder('Songs').click()
  await button('全部播放').first().click()
  await sounds('audio')
  await inSize('audio', 'background')
  await sounds('video', false)

  // R-793: the old name and cover leave while the new ones come in, and nothing of them stays behind.
  await page.evaluate(() => {
    const { watch } = window as any
    watch.left = 0
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const node of addedNodes) {
          if (node instanceof HTMLElement && node.dataset.songLeaving) watch.left++
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  await press('audio', '下一首')
  await player('audio')
    .locator('.playback-bg-meta strong')
    .getByText('s2', { exact: true })
    .waitFor()
  await page.waitForFunction(
    () =>
      (window as any).watch.left > 0 &&
      !document.querySelector('.global-playback [data-song-leaving]')
  )
  await sounds('audio')

  assert.equal(await page.evaluate(() => (window as any).watch.both), 0, 'both sounded at once')
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS music and video take turns ' + root)
} finally {
  if (!passed) await reportFailure(page, root)
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
