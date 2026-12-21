import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { chooseNext, closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-680: work on the whole library shows the top bar and its button does not spin; anything smaller spins only the
// button that was pressed; a short wait shows neither.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'loading-feedback-ui-'))
const media = path.join(root, 'Library')
const other = path.join(root, 'Other')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'Work'), { recursive: true })
await fs.mkdir(other)
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, { name: 'Feedback', depth: { mode: 'through', level: 2 } })

const errors: string[] = []
const { app, page } = await launchApp(local, errors)
let passed = false
try {
  await page.locator('.sidebar-project').filter({ hasText: 'Feedback' }).waitFor()
  // Each request can be made to last longer; every sign of waiting that appears is written down.
  await page.evaluate(() => {
    const w = window as any
    const request = w.media.request
    w.__slow = {}
    w.__seen = []
    w.media.request = async (message: { action: string }) => {
      const extra = w.__slow[message.action]
      if (extra) await new Promise((resolve) => setTimeout(resolve, extra))
      return request(message)
    }
    const note = () => {
      const signs = [...document.querySelectorAll('button[data-loading]')].map((node) =>
        node.textContent!.trim()
      )
      if (document.querySelector('.app-busy-bar')) signs.push('BAR')
      for (const sign of signs) if (!w.__seen.includes(sign)) w.__seen.push(sign)
    }
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-loading'],
    })
  })
  // The startup scan's own bar ends before anything is measured.
  await page.waitForFunction(
    () =>
      !document.querySelector('.app-busy-bar') &&
      document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
  const during = async (slow: Record<string, number>, act: () => Promise<void>) => {
    await page.evaluate((value) => {
      const w = window as any
      w.__slow = value
      w.__seen = []
    }, slow)
    await act()
    await page.waitForFunction(
      () =>
        !document.querySelector('.app-busy-bar, button[data-loading]') &&
        !document.querySelector('.statusbar')?.textContent?.includes('處理中')
    )
    return page.evaluate(() => (window as any).__seen as string[])
  }

  // A project name saved: the button alone, and nothing at all when it is quick.
  await page.locator('.sidebar-project').filter({ hasText: 'Feedback' }).hover()
  await page.getByRole('button', { name: '專案選單 Feedback', exact: true }).click({ force: true })
  await page.getByRole('menuitem', { name: '專案設定', exact: true }).click()
  const name = page.getByRole('textbox', { name: '專案名稱', exact: true })
  const savebar = page.getByRole('region', { name: '未保存的變更', exact: true })
  const rename = async (value: string) => {
    await name.fill(value)
    // The second press lands before the spinner shows and must not send another save.
    await savebar.getByRole('button', { name: '保存', exact: true }).dblclick()
    await savebar.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(await during({ saveProject: 800 }, () => rename('Slow')), ['保存'])
  assert.deepEqual(await during({}, () => rename('Feedback')), [])
  await page.keyboard.press('Escape')

  // Choosing a folder does not spin the button that would create the project.
  await page.getByRole('button', { name: '新增專案', exact: true }).first().click()
  const create = page.getByRole('dialog', { name: '新增專案', exact: true })
  await chooseNext(app, other)
  const chosen = await during({ chooseRoot: 800 }, async () => {
    await create.getByRole('button', { name: '選擇資料夾', exact: true }).click()
    await create.getByLabel('已選資料夾').getByText(other).waitFor()
  })
  assert.deepEqual(chosen, [])
  // Creating scans, so the bar shows it.
  const created = await during({ create: 800 }, async () => {
    await create.getByRole('button', { name: '完成建立', exact: true }).click()
    await create.waitFor({ state: 'hidden' })
  })
  assert.deepEqual(created, ['BAR'])

  // A backup of everything: the bar, and a disabled button that does not spin.
  await page.getByRole('button', { name: '應用程式設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.getByRole('tab', { name: '備份與還原', exact: true }).click()
  const backup = settings.getByRole('button', { name: '建立備份', exact: true })
  const backedUp = await during({ createBackup: 1200 }, async () => {
    await backup.click()
    await page.getByRole('progressbar', { name: '正在建立備份…', exact: true }).waitFor()
    assert.equal(await backup.isDisabled(), true)
    await page.screenshot({ path: path.join(testBase, 'shot', 'r680-backup.png') })
    await settings.getByRole('listitem').filter({ hasText: '手動備份' }).waitFor()
  })
  assert.deepEqual(backedUp, ['BAR'])

  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS: top bar only for library-wide work, one spinning button otherwise, no flashes')
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
