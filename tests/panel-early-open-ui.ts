import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-697: a project opened while the startup scan still runs has no folders yet. Once they arrive the detail panel
// shows the project's folder when it was asked for meanwhile, or was open the last time; a closed one stays closed.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'panel-early-open-ui-'))
const media = path.join(root, 'Shelf')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'Work'), { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, { name: 'Early', scanAll: true, depth: { mode: 'through', level: 1 } })

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
const toggle = page.getByRole('button', { name: '切換詳情內容', exact: true })
const cards = page.locator('.folder-card')
const pressed = () => toggle.getAttribute('aria-pressed')
const openProject = () =>
  page.getByRole('button', { name: '開啟專案 Early', exact: true }).first().click()
// Until `release`, every answer about the library has its projects but no folders, as while the startup scan runs.
const reloadWithoutFolders = async () => {
  await page.reload()
  await openProject()
  await toggle.waitFor()
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[aria-label="切換詳情內容"]')?.disabled
  )
  assert.equal(await cards.count(), 0, 'the project is open before its folders are known')
}
// Coming back to the window reads the library again.
const release = async () => {
  await page.evaluate(() => {
    ;(window as any).__hold = false
    window.dispatchEvent(new Event('focus'))
  })
  await cards.first().waitFor()
}
let passed = false
try {
  await page.addInitScript(() => {
    const w = window as any
    w.__hold = true
    const slowed = (api: any) => {
      const request = api.request
      api.request = async (message: unknown) => {
        const answer = await request(message)
        if (!w.__hold || !answer?.snapshot) return answer
        const { generation: _, ...snapshot } = answer.snapshot
        return { ...answer, snapshot: { ...snapshot, rows: [], structure: [] } }
      }
      return api
    }
    // The program sets window.media before or after this runs.
    let media = w.media && slowed(w.media)
    Object.defineProperty(window, 'media', {
      configurable: true,
      get: () => media,
      set: (value) => {
        media = slowed(value)
      },
    })
  })

  // Closed the last time and not asked for: the list keeps the full width.
  await reloadWithoutFolders()
  await release()
  await page.waitForTimeout(500)
  assert.equal(await pressed(), 'false', 'a closed panel stays closed')

  // Asked for before the folders are there.
  await reloadWithoutFolders()
  await toggle.click()
  await release()
  await page
    .waitForFunction(
      () =>
        document.querySelector('[aria-label="切換詳情內容"]')?.getAttribute('aria-pressed') ===
        'true',
      undefined,
      { timeout: 5000 }
    )
    .catch(() => assert.fail('the panel asked for during the scan never opened'))
  await page.locator('.folder-page, .mixed-media-browser').first().waitFor()

  // Open the last time: nothing has to be pressed.
  await reloadWithoutFolders()
  await release()
  await page
    .waitForFunction(
      () =>
        document.querySelector('[aria-label="切換詳情內容"]')?.getAttribute('aria-pressed') ===
        'true',
      undefined,
      { timeout: 5000 }
    )
    .catch(() => assert.fail('the panel left open the last time did not come back'))
  await toggle.click()
  await page.waitForTimeout(300)
  assert.equal(await pressed(), 'false', 'it can be closed again')

  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS the detail panel opens for a project opened during the startup scan. ' + root)
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
