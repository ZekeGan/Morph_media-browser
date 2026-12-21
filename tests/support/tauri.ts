// R-629: drives the app in UI tests, over WebView2's DevTools protocol. Tests use it through tests/support/app.ts.
import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'

// Also in scripts/run-ui-tests.mjs.
const WEBVIEW_PROFILES = 'morph-test-webview'

function newestTauriExe(): string {
  const targetDir = path.resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target')
  const candidates = [
    path.join(targetDir, 'release-fast', 'morph.exe'),
    path.join(targetDir, 'release', 'morph.exe'),
  ]
  let best = candidates[0]
  let bestMtime = 0
  for (const file of candidates) {
    try {
      const mtime = fs.statSync(file).mtimeMs
      if (mtime > bestMtime) {
        bestMtime = mtime
        best = file
      }
    } catch {
      // ignore missing profile
    }
  }
  return best
}

export const TAURI_EXE = newestTauriExe()

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })

export interface TauriApp {
  child: ChildProcess
  browser: Browser
  page: Page
  size: { width: number; height: number }
  zoom: number
}

type TestHost = (
  answers?: Record<string, unknown>
) => Promise<{ op: string; args: Record<string, unknown> }[]>

// Gives the host's answers beforehand (chooseFolder, chooseFile, confirm, openPath…) and returns what it was asked.
export function tauriHost(app: TauriApp, answers?: Record<string, unknown>) {
  return app.page.evaluate(
    (given) => (window as unknown as { __MORPH_TEST_HOST__: TestHost }).__MORPH_TEST_HOST__(given),
    answers
  )
}

// WebView2 writes hundreds of small files into each new profile. On a hard disk, where the project may be, tests that
// follow each other fill its queue until a window needs half a minute to open; the temporary folder is on the system
// disk. The same test data keeps the same profile. scripts/run-ui-tests.mjs deletes the folder.
const profileOf = (data: string) =>
  path.join(
    os.tmpdir(),
    WEBVIEW_PROFILES,
    createHash('sha1').update(data).digest('hex').slice(0, 16)
  )

const OPENS_WITHIN = 20_000

// Opening the window is tried again, not the whole test.
export async function launchTauri(
  env: Record<string, string>,
  program = TAURI_EXE
): Promise<TauriApp> {
  for (let attempt = 1; ; attempt++) {
    const app = await openTauri(env, program)
    if (typeof app !== 'string') return app
    // The runner does not repeat a test that says this.
    if (attempt === 3) throw new Error('M:orph did not open its window: ' + app)
    console.error(`Opening the window again (${app})`)
  }
}

// What the program started, for the report of a window that did not open.
function startedBy(pid: number) {
  const script = `$all = Get-CimInstance Win32_Process
    $first = $all | Where-Object { $_.ParentProcessId -eq ${pid} }
    $first | ForEach-Object { $id = $_.ProcessId; $_.CommandLine + ' [+' + @($all | Where-Object { $_.ParentProcessId -eq $id }).Count + ']' }`
  return spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).stdout
}

async function openTauri(env: Record<string, string>, program: string): Promise<TauriApp | string> {
  const port = await freePort()
  const child = spawn(program, [], {
    env: {
      ...env,
      MEDIA_VIEWER_TEST_WEBVIEW: profileOf(env.MEDIA_VIEWER_TEST_DATA),
      MEDIA_VIEWER_TEST_DEBUG_PORT: String(port),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let errors = ''
  child.stderr.on('data', (part) => (errors = (errors + part).slice(-2000)))
  const address = `http://127.0.0.1:${port}`
  const deadline = Date.now() + OPENS_WITHIN
  const fail = (why: string) => {
    stop(child)
    return why
  }
  // Connecting before the page is there, again and again, crashes WebView2: ask its list of pages until it is.
  let seen = ''
  for (;;) {
    const pages = await fetch(address + '/json', { signal: AbortSignal.timeout(2000) })
      .then((reply) => reply.json() as Promise<{ url: string }[]>)
      .catch(() => undefined)
    seen = pages ? 'pages ' + JSON.stringify(pages.map((page) => page.url)) : 'port closed'
    if (pages?.some((page) => page.url.startsWith('http://tauri.localhost'))) break
    if (child.exitCode !== null) return fail(`it ended with ${child.exitCode}: ${errors}`)
    if (Date.now() > deadline) {
      return fail(`no page in time; ${seen}; started: ${startedBy(child.pid!)}`)
    }
    await sleep(200)
  }
  const browser = await chromium.connectOverCDP(address)
  for (;;) {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith('http://tauri.localhost'))
    if (page) {
      await page.waitForLoadState('load')
      // With the emulated page size a wheel turn arrives multiplied by the screen's scale.
      const scale = await page.evaluate(() => devicePixelRatio)
      const wheel = page.mouse.wheel.bind(page.mouse)
      page.mouse.wheel = (x, y) => wheel(x / scale, y / scale)
      return { child, browser, page, size: { width: 1280, height: 850 }, zoom: 1 }
    }
    if (Date.now() > deadline) {
      await browser.close().catch(() => {})
      return fail('the page could not be reached')
    }
    await sleep(50)
  }
}

// The page's size and zoom are emulated; the transparent window itself stays as it is.
export async function layoutTauri(
  app: TauriApp,
  change: { size?: { width: number; height: number }; zoom?: number }
) {
  app.size = change.size ?? app.size
  app.zoom = change.zoom ?? app.zoom
  await app.page.setViewportSize({
    width: Math.round(app.size.width / app.zoom),
    height: Math.round(app.size.height / app.zoom),
  })
}

const showScript = `Add-Type @'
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
[MorphWindow]::Show([uint32]$env:WINDOW_PID, [int]$env:WINDOW_SHOW)`

// From outside, as the taskbar does. A page that DevTools is attached to stays awake while minimized (R-633).
export function showTauri(pid: number, how: 'minimize' | 'restore' | 'maximize') {
  execFileSync('powershell', ['-NoProfile', '-Command', showScript], {
    env: {
      ...process.env,
      WINDOW_PID: String(pid),
      WINDOW_SHOW: { minimize: '6', restore: '9', maximize: '3' }[how],
    },
  })
}

interface NativeWindow {
  outerPosition(): Promise<{ x: number; y: number }>
  outerSize(): Promise<{ width: number; height: number }>
  isFullscreen(): Promise<boolean>
  isMaximized(): Promise<boolean>
}

export function tauriWindow(app: TauriApp) {
  return app.page.evaluate(async () => {
    const tauri = (
      window as unknown as {
        __TAURI__: { window: { getCurrentWindow(): NativeWindow } }
      }
    ).__TAURI__
    const win = tauri.window.getCurrentWindow()
    const { x, y } = await win.outerPosition()
    const { width, height } = await win.outerSize()
    return {
      bounds: { x, y, width, height },
      fullscreen: await win.isFullscreen(),
      maximized: await win.isMaximized(),
    }
  })
}

export async function closeTauriWindow(app: TauriApp) {
  const ended = new Promise<void>((done) => app.child.once('exit', () => done()))
  await app.page.evaluate(() => void window.desktop.windowAction('close')).catch(() => {})
  const late = sleep(20_000).then(() => Promise.reject(new Error('The window did not close')))
  await Promise.race([ended, late])
  await app.browser.close().catch(() => {})
}

function stop(child: ChildProcess) {
  if (child.exitCode === null) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  }
}

export async function closeTauri(app: TauriApp) {
  const ended = new Promise<void>((done) => {
    if (app.child.exitCode !== null) done()
    else app.child.once('exit', () => done())
  })
  await app.page.evaluate(() => void window.desktop.windowAction('close')).catch(() => {})
  await Promise.race([ended, sleep(10_000)])
  stop(app.child)
  await app.browser.close().catch(() => {})
}
