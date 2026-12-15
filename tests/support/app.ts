import fs from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'

import { closeTauri, launchTauri, layoutTauri, type TauriApp, tauriHost } from './tauri'

// Shared UI test harness: environment, launch with a fixed window size, and a close that
// bypasses unload prompts. New UI tests should use these instead of copying the boilerplate.
export const testEnv = (local: string) => {
  const env = Object.fromEntries(
    Object.entries({ ...process.env, MEDIA_VIEWER_TEST_DATA: local }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

// R-629: the same tests run the Electron version, or with MORPH_UI_HOST=tauri the Tauri one. A test that goes through
// the functions below works with both; `app.evaluate` (Electron's own main process) only with Electron.
export const onTauri = process.env.MORPH_UI_HOST === 'tauri'
const tauriApps = new WeakMap<object, TauriApp>()

export interface WindowSize {
  width: number
  height: number
}

export async function launchApp(
  local: string,
  errors: string[],
  size: WindowSize = { width: 1500, height: 900 },
  host: 'electron' | 'tauri' = onTauri ? 'tauri' : 'electron'
): Promise<{ app: ElectronApplication; page: Page }> {
  let app: ElectronApplication
  let page: Page
  if (host === 'tauri') {
    const tauri = await launchTauri(testEnv(local))
    app = {
      evaluate: () => Promise.reject(new Error('This test step needs Electron (app.evaluate)')),
    } as unknown as ElectronApplication
    tauriApps.set(app, tauri)
    page = tauri.page
  } else {
    app = await electron.launch({ args: ['.'], env: testEnv(local), timeout: 30000 })
    page = await app.firstWindow()
  }
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.evaluate('window.__name=(target)=>target')
  if (host === 'electron') {
    await app.evaluate(({ BrowserWindow, dialog }) => {
      // A native message box cannot be answered by the tests and would stall them until someone clicks it.
      // Answer "discard" at once; tests that check a prompt replace this stub themselves.
      dialog.showMessageBoxSync = (() => 1) as typeof dialog.showMessageBoxSync
      dialog.showMessageBox = (async () => ({
        response: 1,
        checkboxChecked: false,
      })) as typeof dialog.showMessageBox
      dialog.showErrorBox = () => {}
      BrowserWindow.getAllWindows()[0].setMinimumSize(0, 0)
    })
  }
  await resizeApp(app, size)
  return { app, page }
}

export const processId = (app: ElectronApplication) =>
  tauriApps.get(app)?.child.pid ?? app.process().pid!

// A Tauri window that DevTools is attached to never sleeps (R-633). After this only closeApp still works.
export async function detachApp(app: ElectronApplication) {
  await tauriApps.get(app)?.browser.close()
}

export async function resizeApp(app: ElectronApplication, size: WindowSize) {
  const tauri = tauriApps.get(app)
  if (tauri) return layoutTauri(tauri, { size })
  await app.evaluate(
    ({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds),
    size
  )
}

export async function zoomApp(app: ElectronApplication, zoom: number) {
  const tauri = tauriApps.get(app)
  if (tauri) return layoutTauri(tauri, { zoom })
  await app.evaluate(
    ({ BrowserWindow }, factor) =>
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),
    zoom
  )
}

// What the app last copied.
export async function copiedText(app: ElectronApplication): Promise<string | undefined> {
  const tauri = tauriApps.get(app)
  if (!tauri) return app.evaluate(({ clipboard }) => clipboard.readText())
  const asked = await tauriHost(tauri)
  return asked.filter(({ op }) => op === 'clipboard').at(-1)?.args.text as string | undefined
}

export async function closeApp(app: ElectronApplication) {
  const tauri = tauriApps.get(app)
  if (tauri) return closeTauri(tauri)
  await app
    .evaluate(({ BrowserWindow, dialog }) => {
      // The app's own unsaved-changes handler shows a native message box on unload; in a test nobody answers it and
      // the main process would wait forever. Answer every box at once and let the window go (tests that never went
      // through launchApp have no stub of their own).
      dialog.showMessageBoxSync = (() => 1) as typeof dialog.showMessageBoxSync
      dialog.showMessageBox = (async () => ({
        response: 1,
        checkboxChecked: false,
      })) as typeof dialog.showMessageBox
      for (const win of BrowserWindow.getAllWindows()) {
        win.removeAllListeners('close')
        win.webContents.removeAllListeners('will-prevent-unload')
        win.webContents.on('will-prevent-unload', (event) => event.preventDefault())
      }
    })
    .catch(() => {})
  await app.close().catch(() => {})
}

// On failure: a screenshot plus what the page was saying (alerts, toasts, dialogs), so one run explains the failure.
export async function reportFailure(page: Page, dir: string) {
  await page.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {})
  const said = await page
    .evaluate(() =>
      [...document.querySelectorAll('[role=alert],[role=dialog],.app-toasts')]
        .map((node) => node.textContent?.trim().slice(0, 300))
        .filter(Boolean)
    )
    .catch(() => [])
  console.error('Artifacts: ' + dir + (said.length ? '\nPage said: ' + said.join(' | ') : ''))
}

// Deletes a test's own folder; refuses anything outside .test-output.
export async function removeTestRoot(root: string) {
  const base = path.resolve('.test-output')
  const target = path.resolve(root)
  if (!target.startsWith(base + path.sep)) throw new Error('Unsafe cleanup: ' + target)
  await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

// R-507: test setup that writes many records in this process (library.create of hundreds of folders) skips flushing
// each file to disk, which took most of those tests' time. Only `fn` runs this way; the app under test is a separate
// process and still writes the normal way.
export async function withoutFlush<T>(fn: () => Promise<T>): Promise<T> {
  const handle = await fs.open(process.execPath, 'r')
  const fileHandle = Object.getPrototypeOf(handle) as { sync: () => Promise<void> }
  const sync = fileHandle.sync
  await handle.close()
  fileHandle.sync = async () => {}
  try {
    return await fn()
  } finally {
    fileHandle.sync = sync
  }
}

// R-603: opens the card layout editor from the single Layout popover's default edit pencil.
export async function openLayoutEditor(page: Page) {
  await page
    .getByRole('button', { name: '版面', exact: true })
    .filter({ visible: true })
    .first()
    .click()
  await page.getByRole('button', { name: '編輯預設版面', exact: true }).click()
}

// R-603: opens the LayoutConfig dialog from the single Layout popover's footer button.
export async function openLayoutConfig(page: Page) {
  await page
    .getByRole('button', { name: '版面', exact: true })
    .filter({ visible: true })
    .first()
    .click()
  await page.getByRole('button', { name: '版面配置…', exact: true }).click()
}

// R-533: a fresh project starts with the detail panel closed; tests that inspect it open it explicitly.
export async function openPanel(page: Page) {
  const toggle = page.getByRole('button', { name: '切換詳情內容', exact: true })
  await toggle.waitFor()
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
}
