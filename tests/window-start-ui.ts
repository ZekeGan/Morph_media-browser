import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright-core'

import { Library } from '../src/backend/library'
import { onTauri, removeTestRoot, reportFailure } from './support/app'
import { closeTauri, launchTauri } from './support/tauri'

// R-632, R-633, the Tauri version only: the window opens while the backend still starts, in the last theme's colours;
// nothing starts PowerShell; a minimized window sleeps, except while something plays, and goes on when it is back.
if (!onTauri) {
  console.log('PASS skipped: only the Tauri version opens its window before the backend. ')
  process.exit(0)
}

const base = path.resolve('.test-output')
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'window-start-ui-'))
const media = path.join(root, 'Library')
const local = path.join(root, 'local')
const hold = path.join(local, 'hold-start')
await fs.mkdir(path.join(media, 'Work'), { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Start',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const env = { ...process.env, MEDIA_VIEWER_TEST_DATA: local } as Record<string, string>

const powershell = (script: string, root: number) =>
  execFileSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, ROOT_PID: String(root) },
  }).trim()

// Each program the app started, with its arguments.
const started = (pid: number) =>
  powershell(
    `$all = Get-CimInstance Win32_Process
$ids = New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add([int]$env:ROOT_PID)
do { $more = $false; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $more = $true } } } while ($more)
$all | Where-Object { $ids.Contains([int]$_.ProcessId) } | ForEach-Object { $_.Name + ' ' + $_.CommandLine }`,
    pid
  )

// 6 minimizes the window, 9 restores it. Not through the page, as a page with DevTools attached never sleeps.
const show = (pid: number, command: 6 | 9) =>
  powershell(
    `Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class MorphWindow {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
  public static void Show(uint id, int command) {
    EnumWindows((window, data) => {
      uint process; GetWindowThreadProcessId(window, out process);
      var text = new StringBuilder(64); GetWindowText(window, text, 64);
      if (process == id && text.ToString() == "M:orph") ShowWindowAsync(window, command);
      return true;
    }, IntPtr.Zero);
  }
}
'@
[MorphWindow]::Show([uint32]$env:ROOT_PID, ${command})`,
    pid
  )

type Counting = Window & { ticks: number }

let app = await launchTauri(env)
let { page } = app
let passed = false
try {
  // The theme chosen in one run colours the next one's start screen.
  await page.getByRole('button', { name: '開啟專案 Start', exact: true }).first().waitFor()
  await page.evaluate(() =>
    window.desktop.updateWorkspace({ action: 'appearance', theme: 'paper', locale: 'zh-TW' })
  )
  await page.reload()
  await page.waitForFunction(() => localStorage.getItem('morph.theme') === 'paper')
  await closeTauri(app)

  await fs.writeFile(hold, '')
  app = await launchTauri(env)
  page = app.page
  const start = page.locator('.start-screen')
  await start.waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'paper')
  assert.equal(await start.locator('.window-controls button').count(), 3)
  await sleep(800)
  await page.screenshot({ path: path.join(base, 'shot', 'r633-start-screen.png') })
  await fs.rm(hold)
  await page.getByRole('button', { name: '開啟專案 Start', exact: true }).first().waitFor()
  assert.equal(await start.count(), 0)

  const pid = app.child.pid!
  const programs = started(pid)
  assert.match(programs, /node\.exe/)
  assert.doesNotMatch(programs, /^powershell/im)

  // Closing the window before the backend is ready works, too (below); first the sleep.
  const port = /remote-debugging-port=(\d+)/.exec(programs)![1]
  const attach = async () => {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    return { browser, page: browser.contexts()[0].pages()[0] }
  }
  // How many of the page's tenths of a second passed while the window was minimized for 50 seconds.
  const awayFor = async () => {
    await page.evaluate(() => void ((window as unknown as Counting).ticks = 0))
    await app.browser.close()
    show(pid, 6)
    await sleep(50_000)
    show(pid, 9)
    const again = await attach()
    app.browser = again.browser
    page = app.page = again.page
    return page.evaluate(() => (window as unknown as Counting).ticks)
  }
  await page.evaluate(() => {
    setInterval(() => (window as unknown as Counting).ticks++, 100)
  })
  const asleep = await awayFor()
  assert.ok(asleep < 420, `the page kept running while minimized (${asleep})`)
  await page.waitForFunction((before) => (window as unknown as Counting).ticks > before + 5, asleep)
  // It still talks to the backend, and knows that it is visible again.
  assert.equal(await page.evaluate(() => document.visibilityState), 'visible')
  await page.evaluate(() => window.media.request({ action: 'snapshot' }))

  await page.evaluate(async () => {
    const context = new AudioContext()
    const sound = context.createMediaStreamDestination()
    const tone = context.createOscillator()
    tone.connect(sound)
    tone.start()
    const audio = document.createElement('audio')
    audio.srcObject = sound.stream
    document.body.append(audio)
    await audio.play()
  })
  const playing = await awayFor()
  assert.ok(playing > 460, `the page slept while something played (${playing})`)
  await closeTauri(app)

  // Closed before the backend is ready: the window goes at once, and the backend gives up its start.
  await fs.writeFile(hold, '')
  app = await launchTauri(env)
  page = app.page
  await page.locator('.start-screen').waitFor()
  const closing = Date.now()
  await page.locator('.start-screen .window-close').click()
  while (app.child.exitCode === null && Date.now() - closing < 10_000) await sleep(50)
  assert.equal(app.child.exitCode, 0)
  passed = true
  console.log('PASS start screen, no PowerShell, sleep while minimized, close during the start. ')
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeTauri(app)
  if (passed) await removeTestRoot(root)
}
