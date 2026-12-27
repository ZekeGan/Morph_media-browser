import fs from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright-core'

import { launchTauri, layoutTauri, showTauri, type TauriApp, tauriHost } from './tauri'

export {
  closeTauri as closeApp,
  closeTauriWindow as closeWindow,
  tauriWindow as windowBox,
} from './tauri'

import { testBase } from './test-base'

// Shared UI test harness: environment, launch with a fixed window size, and a close that
// bypasses unload prompts. New UI tests should use these instead of copying the boilerplate.
export const testEnv = (local: string) =>
  Object.fromEntries(
    Object.entries({ ...process.env, MEDIA_VIEWER_TEST_DATA: local }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )

export interface WindowSize {
  width: number
  height: number
}

export async function launchApp(
  local: string,
  errors: string[],
  size: WindowSize = { width: 1500, height: 900 }
): Promise<{ app: TauriApp; page: Page }> {
  const app = await launchTauri(testEnv(local))
  const { page } = app
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.evaluate('window.__name=(target)=>target')
  await resizeApp(app, size)
  return { app, page }
}

// Every later choice of a folder or a file is this one; undefined: the person cancels.
export async function chooseNext(app: TauriApp, file: string | undefined) {
  await tauriHost(app, { chooseFolder: file ?? null, chooseFile: file ?? null })
}

export async function failChoice(app: TauriApp, message: string) {
  const failure = { testError: message }
  await tauriHost(app, { chooseFolder: failure, chooseFile: failure })
}

// What the app asked of Windows so far: chooseFolder, chooseFile ({ defaultPath }) and openPath ({ path }).
export const hostCalls = (app: TauriApp) => tauriHost(app)

// The backend's requests to websites get the JSON of the first address they start with, anything else 404.
export async function stubFetch(app: TauriApp, pages: [start: string, body: unknown][]) {
  await tauriHost(app, { fetch: pages })
}

export const minimizeApp = async (app: TauriApp) => showTauri(app.child.pid!, 'minimize')

export const restoreApp = async (app: TauriApp) => showTauri(app.child.pid!, 'restore')

export async function maximizeApp(app: TauriApp) {
  await layoutTauri(app, { size: { width: 1920, height: 1040 } })
  showTauri(app.child.pid!, 'maximize')
}

// The question asked when the window is closed with unsaved changes; it is answered with "keep editing".
export async function unsavedPrompt(app: TauriApp): Promise<string> {
  await tauriHost(app, { confirm: false })
  const before = (await tauriHost(app)).length
  await app.page.evaluate(() => {
    window.addEventListener('beforeunload', (event) => event.preventDefault(), { once: true })
    void window.desktop.windowAction('close')
  })
  for (let i = 0; i < 100; i++) {
    const asked = (await tauriHost(app)).slice(before).find(({ op }) => op === 'confirm')
    if (asked) {
      await tauriHost(app, { confirm: true })
      return String(asked.args.message)
    }
    await app.page.waitForTimeout(50)
  }
  throw new Error('The window did not ask about unsaved changes')
}

export const processId = (app: TauriApp) => app.child.pid!

// A window that DevTools is attached to never sleeps (R-633). After this only closeApp still works.
export const detachApp = (app: TauriApp) => app.browser.close()

export const resizeApp = (app: TauriApp, size: WindowSize) => layoutTauri(app, { size })

export const zoomApp = (app: TauriApp, zoom: number) => layoutTauri(app, { zoom })

// What the app last copied.
export async function copiedText(app: TauriApp): Promise<string | undefined> {
  const asked = await tauriHost(app)
  return asked.filter(({ op }) => op === 'clipboard').at(-1)?.args.text as string | undefined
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
  const base = testBase
  const target = path.resolve(root)
  if (!target.startsWith(base + path.sep)) throw new Error('Unsafe cleanup: ' + target)
  await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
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

// One finger on a touch screen: the page gets real touch events, so what only a finger does can be checked.
export async function finger(page: Page) {
  const session = await page.context().newCDPSession(page)
  let at = { x: 0, y: 0 }
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd') =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [at] })
  return {
    down: (x: number, y: number) => {
      at = { x, y }
      return send('touchStart')
    },
    move: async (x: number, y: number, steps = 6) => {
      const from = at
      for (let i = 1; i <= steps; i++) {
        at = { x: from.x + ((x - from.x) * i) / steps, y: from.y + ((y - from.y) * i) / steps }
        await send('touchMove')
      }
    },
    up: () => send('touchEnd'),
  }
}
