import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { chooseNext, closeApp, failChoice, launchApp } from './support/app'
import { folderFile } from './support/files'
import { createTestLibrary, makeTestRoot } from './support/fixtures'

const { root, local, media } = await makeTestRoot('notifications')
const out = path.join(root, 'out')
const screens = path.join(root, 'screens')
await fs.mkdir(screens)
await fs.mkdir(path.join(media, 'A'), { recursive: true })
await fs.mkdir(out)
await createTestLibrary(local, media, { name: 'QA-失敗只是名稱', level: 2, scanAll: false })
const originals = new Map<string, Buffer>()
for (const file of [folderFile(media), folderFile(path.join(media, 'A'))]) {
  originals.set(file, await fs.readFile(file))
}

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
const toast = page.locator('.app-toasts [data-level]')
// A real success notice: creating a backup from the application settings.
const createBackup = async () => {
  await chooseNext(app, out)
  await page.getByRole('button', { name: '應用程式設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.getByRole('tab', { name: '備份與還原', exact: true }).click()
  await settings.getByRole('button', { name: '建立備份', exact: true }).click()
  await toast.waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
}
try {
  await page.bringToFront()
  await page.clock.install()

  await createBackup()
  assert.equal(await toast.getAttribute('data-level'), 'success')
  assert.equal(await toast.getAttribute('role'), 'status')
  await page.screenshot({ path: path.join(screens, 'success.png'), animations: 'disabled' })
  // Keep one real-time expiry check. Errors use the controlled clock below.
  await toast.waitFor({ state: 'hidden', timeout: 8000 })

  await chooseNext(app, undefined)
  await page
    .locator('.project-sidebar')
    .getByRole('button', { name: '新增專案', exact: true })
    .click()
  const create = page.getByRole('dialog', { name: '新增專案', exact: true })
  await create.getByLabel('專案名稱', { exact: true }).fill('Keep draft')
  await create.getByRole('button', { name: '選擇資料夾', exact: true }).click()
  assert.equal(await toast.count(), 0)
  assert.equal(await create.getByLabel('已選資料夾', { exact: true }).innerText(), '尚未選擇資料夾')

  await failChoice(app, 'Forced failure without Chinese keywords')
  await create.getByRole('button', { name: '選擇資料夾', exact: true }).click()
  await toast.waitFor()
  assert.equal(await toast.getAttribute('data-level'), 'error')
  assert.ok((await toast.innerText()).includes('Forced failure without Chinese keywords'))
  assert.equal(await create.getByLabel('專案名稱', { exact: true }).inputValue(), 'Keep draft')
  await page.screenshot({ path: path.join(screens, 'error.png'), animations: 'disabled' })

  // R-791: a closed notice slides out before it goes.
  await toast.evaluate((node) => {
    new MutationObserver(() => {
      if ((node as HTMLElement).dataset.leaving) document.body.dataset.noticeLeft = 'true'
    }).observe(node, { attributes: true })
  })
  await toast.locator('button').click()
  await toast.waitFor({ state: 'detached', timeout: 8000 })
  assert.equal(await page.locator('body').getAttribute('data-notice-left'), 'true')
  for (const [file, bytes] of originals) assert.deepEqual(await fs.readFile(file), bytes)
  assert.deepEqual(errors, [])
  console.log(
    'PASS real success response, expiry, cancellation, IPC exceptions and retained drafts; originals preserved. Artifacts: ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(screens, 'failure.png') }).catch(() => {})
  console.error('Artifacts: ' + root)
  throw error
} finally {
  await closeApp(app)
}
