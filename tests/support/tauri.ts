// R-629: drives the Tauri version in UI tests, over WebView2's DevTools protocol. Tests do not use this directly:
// tests/support/app.ts picks it when MORPH_UI_HOST=tauri (`node scripts/run-ui-tests.mjs --tauri …`).
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'

export const TAURI_EXE = path.resolve('rust/target/release/morph.exe')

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

export async function launchTauri(env: Record<string, string>): Promise<TauriApp> {
  const port = await freePort()
  const child = spawn(TAURI_EXE, [], {
    env: { ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
    stdio: 'ignore',
  })
  const address = `http://127.0.0.1:${port}`
  // Connecting before the page is there, again and again, crashes WebView2: ask its list of pages until it is. The
  // first start after a build can take over 15 seconds (security software reads the new program).
  const deadline = Date.now() + 60_000
  for (;;) {
    const pages = await fetch(address + '/json')
      .then((reply) => reply.json() as Promise<{ url: string }[]>)
      .catch(() => [])
    if (pages.some((page) => page.url.startsWith('http://tauri.localhost'))) break
    if (child.exitCode !== null || Date.now() > deadline) {
      stop(child)
      throw new Error('The Tauri version did not open its window (exit ' + child.exitCode + ')')
    }
    await sleep(200)
  }
  const browser = await chromium.connectOverCDP(address)
  let page: Page | undefined
  while (!page) {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith('http://tauri.localhost'))
    if (!page && Date.now() > deadline) {
      stop(child)
      throw new Error('The Tauri window has no page')
    }
    if (!page) await sleep(50)
  }
  await page.waitForLoadState('load')
  return { child, browser, page, size: { width: 1280, height: 850 }, zoom: 1 }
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
