import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { chooseNext, closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { folderFile } from './support/files'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// Backup and restore from the application settings, on a controlled folder.
const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'backup-ui-'))
const media = path.join(root, 'Library')
const out = path.join(root, 'out')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'Work'), { recursive: true })
await fs.writeFile(path.join(media, 'Work', 'page.txt'), 'ORIGINAL')
await fs.mkdir(out)
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Portable',
  depth: { mode: 'through', level: 2 },
})
const record = await fs.readFile(folderFile(path.join(media, 'Work')))

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1500, height: 950 })
let passed = false
// The native folder dialog cannot be driven, so it answers with the given folder.
const answer = (folder: string) => chooseNext(app, folder)
try {
  await page.getByRole('button', { name: '應用程式設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.getByRole('tab', { name: '備份與還原', exact: true }).click()
  await settings.getByRole('button', { name: '建立備份', exact: true }).click()
  const row = settings.getByRole('listitem').filter({ hasText: '手動備份' })
  await row.waitFor()
  const kept = path.join(local, 'backups')
  const made = (await fs.readdir(kept)).filter((name) => name.startsWith('M-orph-backup-'))
  assert.equal(made.length, 1, 'one backup folder was created')
  const backup = path.join(kept, made[0])
  const manifest = JSON.parse(await fs.readFile(path.join(backup, 'backup.json'), 'utf8'))
  assert.deepEqual(
    manifest.projects.map((p: { name: string }) => p.name),
    ['Portable']
  )
  // Export copies the backup elsewhere (another disk).
  await answer(out)
  await row.getByRole('button', { name: /^匯出 / }).click()
  await page.waitForFunction(() => document.body.innerText.includes('已匯出備份'))
  assert.ok((await fs.readdir(out)).includes(made[0]))

  // Restoring the project in place from the list: the folder is found and existing info stays as it is.
  await row.getByRole('button', { name: /^還原 / }).click()
  const restore = settings.locator('.restore-preview')
  await restore.waitFor()
  await restore.getByText('找到資料夾').waitFor()
  await restore.getByRole('checkbox', { name: /^設定/ }).uncheck()
  await restore.getByRole('button', { name: '還原勾選的項目', exact: true }).click()
  await page.waitForFunction(() => document.body.innerText.includes('已還原：Portable'))
  await restore.waitFor({ state: 'hidden' })
  // Restoring projects only fills in, so it adds no backup and offers no settings undo.
  assert.equal(await settings.getByRole('listitem').count(), 1)
  assert.equal(await settings.getByRole('button', { name: '回到還原之前' }).count(), 0)
  await row.getByRole('button', { name: /^刪除 / }).click()
  await row.locator('.ui-confirm-bar').getByRole('button', { name: '刪除', exact: true }).click()
  await row.waitFor({ state: 'detached' })
  assert.ok(!(await fs.readdir(kept)).includes(made[0]))
  assert.deepEqual(await fs.readFile(folderFile(path.join(media, 'Work'))), record)
  assert.equal(await fs.readFile(path.join(media, 'Work', 'page.txt'), 'utf8'), 'ORIGINAL')
  // R-690: the error log is one line per failure, and says so when there is none.
  const log = path.join(local, 'errors.log')
  const showLog = settings.getByRole('button', { name: '開啟紀錄位置', exact: true })
  await fs.rm(log, { force: true })
  await showLog.click()
  await settings.getByText('目前沒有錯誤紀錄。').waitFor()
  await page.evaluate(() => window.desktop!.noteError!('broken\nhttps://x.test/?key=SECRET'))
  await showLog.click()
  await settings.getByText('目前沒有錯誤紀錄。').waitFor({ state: 'hidden' })
  assert.match(await fs.readFile(log, 'utf8'), /Z page: broken https:\/\/x\.test\/\?…\r\n$/)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })

  // A project removed from the list comes back through "New project": the folder still holds it.
  await page.locator('.sidebar-project').filter({ hasText: 'Portable' }).hover()
  await page.getByRole('button', { name: '專案選單 Portable', exact: true }).click({ force: true })
  await page.getByRole('menuitem', { name: '專案設定', exact: true }).click()
  const projectSettings = page.getByRole('dialog', { name: '專案設定 · Portable', exact: true })
  await projectSettings.getByRole('button', { name: '從清單移除', exact: true }).click()
  await projectSettings.waitFor({ state: 'hidden' })
  await page
    .locator('.sidebar-project')
    .filter({ hasText: 'Portable' })
    .waitFor({ state: 'detached' })
  await answer(media)
  await page.getByRole('button', { name: '新增專案', exact: true }).first().click()
  const create = page.getByRole('dialog', { name: '新增專案', exact: true })
  await create.getByRole('button', { name: '選擇資料夾', exact: true }).click()
  await create.getByText('這個資料夾裡有之前的專案').waitFor()
  await create.getByRole('button', { name: '接回原本的專案', exact: true }).click()
  await create.waitFor({ state: 'hidden' })
  await page.locator('.sidebar-project').filter({ hasText: 'Portable' }).first().waitFor()
  assert.deepEqual(await fs.readFile(folderFile(path.join(media, 'Work'))), record)
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS backup, restore preview/apply, and bringing a removed project back from New project. ' +
      root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
