// R-631: start time and memory of the app with a sample library, and of an empty WebView2 window. Every window stays
// invisible (as in UI tests) and the data is thrown away.
//   pnpm measure [--runs 3] [--only app|blank]
// Needs `pnpm tauri:build` and
// `cargo build --release --features tauri/custom-protocol --example blank --manifest-path rust/Cargo.toml`.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright-core'
import sharp from 'sharp'

import { Library } from '../../src/backend/library'
import { closeApp, detachApp, launchApp, processId, removeTestRoot } from './app'
import { type Memory, memory } from './memory'
import type { TauriApp } from './tauri'
import { testBase } from './test-base'

const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf('--' + name)
  return at >= 0 ? args[at + 1] : undefined
}
const runs = Number(option('runs') ?? 3)
const only = option('only')
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'measure-'))

// 300 folders with a cover, one album of 150 large photos and one folder with three videos.
async function sampleLibrary() {
  const media = path.join(root, 'Library')
  const photo = (index: number, width: number, height: number) =>
    sharp({
      create: {
        width: 300,
        height: 200,
        channels: 3,
        background: '#456',
        noise: { type: 'gaussian', mean: 60 + (index % 120), sigma: 40 },
      },
    })
      .resize(width, height)
      .jpeg({ quality: 85 })
      .toBuffer()
  const cover = await photo(1, 600, 800)
  for (let i = 0; i < 300; i++) {
    const dir = path.join(media, 'Work ' + String(i).padStart(3, '0'))
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'picture.jpg'), cover)
  }
  const album = path.join(media, 'A Album')
  await fs.mkdir(album)
  for (let i = 0; i < 150; i++) {
    await fs.writeFile(
      path.join(album, `photo-${'abcdefghij'[i % 10]}${i}.jpg`),
      await photo(i, 4000, 3000)
    )
  }
  const videos = path.join(media, 'A Videos')
  await fs.mkdir(videos)
  for (const name of ['one', 'two', 'three']) {
    execFileSync('ffmpeg', [
      ...['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=20'],
      ...['-pix_fmt', 'yuv420p', path.join(videos, name + '.mp4')],
    ])
  }
  return media
}

async function firstScreen(page: Page) {
  await page.getByRole('button', { name: '開啟專案 Measure', exact: true }).first().waitFor()
}

async function enter(page: Page, name: string) {
  const card = page.locator('.folder-card').filter({ has: page.getByText(name, { exact: true }) })
  await card.first().dblclick()
  // A folder without subfolders opens as a page over the cards.
  await page.locator('.media-thumbnail').first().waitFor()
}

async function scenarios(page: Page, app: TauriApp, note: (name: string, value: Memory) => void) {
  const pid = processId(app)
  await sleep(10_000)
  note('home, 10 s after start', memory(pid))
  await page.getByRole('button', { name: '開啟專案 Measure', exact: true }).first().click()
  await page.locator('.folder-card').first().waitFor()
  await sleep(10_000)
  note('folder cards open', memory(pid))
  await enter(page, 'A Album')
  await page.locator('.media-thumbnail').first().click()
  await page.locator('.media-viewer-shell, .reader').first().waitFor()
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('ArrowRight')
    await sleep(250)
  }
  note('after 40 photos, still in the viewer', memory(pid))
  await page.keyboard.press('Escape')
  await page.locator('.media-viewer-shell, .reader').first().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '返回', exact: true }).first().click()
  await enter(page, 'A Videos')
  await page.locator('.media-thumbnail').first().click()
  await page.waitForFunction(() => {
    const video = document.querySelector('video')
    if (video) video.muted = true
    if (video?.paused) void video.play().catch(() => {})
    return !!video && video.currentTime > 6
  })
  note('playing a 1080p video', memory(pid))
  await page.keyboard.press('Escape')
  await page.locator('.media-viewer-shell').first().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '返回', exact: true }).first().click()
  await page.locator('.folder-card').first().waitFor()
  await sleep(5000)
  note('back at the cards, 5 s', memory(pid))
  await sleep(55_000)
  note('back at the cards, 60 s', memory(pid))
  await page.evaluate(() => void window.desktop.windowAction('minimize'))
  await detachApp(app)
  await sleep(60_000)
  note('minimized, 60 s', memory(pid))
}

// How long the packed Node backend alone takes until it listens; the window waits for that.
function backendStart(data: string) {
  const started = Date.now()
  const release = path.resolve('rust/target/release')
  const child = spawn(
    path.join(release, 'node.exe'),
    ['--no-warnings', path.join(release, 'sidecar/sidecar.mjs')],
    {
      env: {
        ...process.env,
        MORPH_TOKEN: 'a'.repeat(32),
        MORPH_MEDIA_TOKEN: 'b'.repeat(32),
        MEDIA_VIEWER_TEST_DATA: data,
      },
    }
  )
  return new Promise<number>((resolve) => {
    child.stdout.on('data', (chunk) => {
      for (const line of String(chunk).split('\n')) {
        if (line.startsWith('MORPH_HOST ')) {
          const { id } = JSON.parse(line.slice(11))
          child.stdin.write(JSON.stringify({ id, ok: false, error: 'measuring' }) + '\n')
        }
        if (line.startsWith('MORPH_SIDECAR_PORTS ')) {
          const ready = Date.now() - started
          child.once('exit', () => resolve(ready))
          child.stdin.end()
        }
      }
    })
  })
}

const media = only === 'blank' ? '' : await sampleLibrary()
const report: Record<string, unknown> = {}

if (!only || only === 'app') {
  const local = path.join(root, 'app')
  const library = new Library(local, undefined, false)
  await library.init()
  await library.create(media, {
    name: 'Measure',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })
  const starts: { pageAt: number; readyAt: number }[] = []
  const measured: Record<string, Memory> = {}
  let app: TauriApp | undefined
  for (let run = 0; run < runs; run++) {
    const errors: string[] = []
    const started = Date.now()
    const opened = await launchApp(local, errors, { width: 1500, height: 900 })
    app = opened.app
    const { page } = opened
    await firstScreen(page)
    const readyAt = Date.now() - started
    // When the window began to load the page, from the page's own clock.
    const origin = await page.evaluate(() => performance.timeOrigin)
    starts.push({ pageAt: Math.round(origin - started), readyAt })
    if (run === runs - 1) {
      await scenarios(page, app, (name, value) => {
        measured[name] = value
        console.log(name, '|', JSON.stringify(value))
      }).catch(async (error) => {
        await page.screenshot({ path: path.join(base, 'measure-failure.png') })
        await closeApp(app!)
        throw error
      })
    }
    await closeApp(app)
    await sleep(1500)
  }
  const alone = []
  for (let run = 0; run < runs; run++) alone.push(await backendStart(local))
  console.log('backend alone (ms): ready', JSON.stringify(alone))
  console.log('start (ms): page begins to load, home screen usable', JSON.stringify(starts))
  report.app = { starts, measured }
}

if (!only || only === 'blank') {
  const child = spawn(path.resolve('rust/target/release/examples/blank.exe'), [], {
    stdio: 'ignore',
    env: { ...process.env, MEDIA_VIEWER_TEST_DATA: path.join(root, 'blank') },
  })
  await sleep(10_000)
  report.blank = memory(child.pid!)
  console.log('blank WebView2 |', JSON.stringify(report.blank))
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
}

const file = path.join(base, 'measure.json')
await fs.writeFile(file, JSON.stringify(report, null, 2))
console.log('Written to', file)
await sleep(1000)
await removeTestRoot(root).catch(() => {})
process.exit(0)
