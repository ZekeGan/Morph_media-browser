import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  closeApp,
  launchApp,
  openPanel,
  removeTestRoot,
  reportFailure,
  resizeApp,
} from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'settings-dock-ui-'))
const media = path.join(root, 'Dock')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'Child'), { recursive: true })
await fs.writeFile(path.join(media, 'original.txt'), 'PRESERVE ORIGINAL')
const lib = new Library(local, undefined, false)
await lib.init()
await lib.create(media, {
  name: 'Dock Test',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
const errors: string[] = []
const launch = () => launchApp(local, errors)
const close = closeApp
let { app, page } = await launch()
const button = (name: string) => page.getByRole('button', { name, exact: true })
let passed = false
try {
  await button('開啟專案 Dock Test').first().click()
  await openPanel(page)
  await page.locator('.folder-panel-header').waitFor()
  // R-548: Content / Settings pill lives inside the single-row header.
  assert.equal(await page.locator('.folder-panel-header .folder-panel-dock-tabs').count(), 1)
  // Settings always dock into the right panel; there is no drawer or dock toggle.
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  await page.locator('.folder-panel-dock-settings').waitFor()
  // R-549: path is a single-line copyable button and website import starts collapsed.
  // The content slides away beside it for a moment and has a button of its own (R-789).
  const copyPath = page.locator('.folder-panel-dock-settings .path-copy-button')
  await copyPath.click()
  await copyPath.getByText('已複製', { exact: true }).waitFor()
  assert.equal(await page.locator('#folder-source-search').count(), 0)
  await page.getByRole('button', { name: '從網站匯入…', exact: true }).click()
  await page.locator('#folder-source-search').waitFor()
  assert.equal(await page.locator('.mantine-Drawer-content').count(), 0)
  assert.equal(await button('改為抽屜顯示設定').count(), 0)
  assert.equal(await page.getByRole('tab', { name: /^設定/ }).getAttribute('aria-selected'), 'true')
  await page.screenshot({ path: path.join(root, 'docked.png') })
  // Switch between content and settings.
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.locator('.folder-panel-dock-settings').waitFor({ state: 'detached' })
  await page.getByRole('tab', { name: /^設定/ }).click()
  await page.locator('.folder-panel-dock-settings').waitFor()
  // R-786, R-789: the mark and the content slide the same way; the header stays.
  const slide = (row: string, views: string, names: string[]) =>
    page.evaluate(
      async ({ row, views, names }) => {
        for (const name of names) {
          const tab = [...document.querySelectorAll<HTMLElement>(row + ' [role="tab"]')].find(
            (one) => one.textContent === name
          )!
          tab.click()
          await new Promise((resolve) => requestAnimationFrame(resolve))
        }
        const all = [...document.querySelectorAll<HTMLElement>(views + ' > .ui-slide-view')]
        const coming = all.find((view) => !view.hidden && !view.dataset.leaving)!
        const start = (node: Element) =>
          (node.getAnimations()[0]?.effect as KeyframeEffect | undefined)?.getKeyframes()[0]
            .transform
        return {
          shown: coming.dataset.view,
          from: start(coming),
          leaving: all.filter((view) => view.dataset.leaving).map((view) => view.dataset.view),
          isMarkSliding: !!start(document.querySelector(row + ' .ui-mark')!),
        }
      },
      { row, views, names }
    )
  const still = () =>
    page.waitForFunction(() => !document.querySelector('.folder-panel [data-leaving]'))
  const dock = (...names: string[]) => slide('.folder-panel-dock-tabs', '.panel-views', names)
  const inner = (...names: string[]) =>
    slide('.folder-settings .ui-tabs-list', '.folder-settings .ui-slide-views', names)
  await still()
  assert.deepEqual(await dock('內容'), {
    shown: 'content',
    from: 'translateX(-100%)',
    leaving: ['settings'],
    isMarkSliding: true,
  })
  await still()
  assert.deepEqual(await dock('設定'), {
    shown: 'settings',
    from: 'translateX(100%)',
    leaving: ['content'],
    isMarkSliding: true,
  })
  await page.locator('.folder-settings').waitFor()
  await still()
  assert.deepEqual(await inner('進階'), {
    shown: 'advanced',
    from: 'translateX(100%)',
    leaving: ['fields'],
    isMarkSliding: true,
  })
  await still()
  // Quick clicks go straight to the last one.
  let quick = await inner('圖片', '類型與版面', '資料')
  // On a busy computer the slide can be over before the next frame, when it is looked at.
  for (let again = 0; again < 4 && !quick.from; again++) {
    await still()
    quick = await inner('圖片', '類型與版面', '資料')
  }
  assert.equal(quick.shown, 'fields')
  assert.equal(quick.from, 'translateX(-100%)')
  assert.equal(quick.leaving.length, 1)
  await still()
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.deepEqual(await inner('進階'), {
    shown: 'advanced',
    from: undefined,
    leaving: [],
    isMarkSliding: false,
  })
  await inner('資料')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // Narrow windows keep the same docked panel.
  await resizeApp(app, { width: 1000, height: 800 })
  await page.locator('.folder-panel-dock-settings').waitFor()
  assert.equal(await page.locator('.mantine-Drawer-content').count(), 0)
  // R-471: there is no separate close button; the 內容 tab leaves settings.
  assert.equal(await page.getByRole('button', { name: '關閉資料夾設定' }).count(), 0)
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  await page.locator('.folder-panel-dock-settings').waitFor({ state: 'detached' })
  // An older saved preference to use a drawer is ignored after a restart.
  await close(app)
  ;({ app, page } = await launch())
  await button('開啟專案 Dock Test').first().click()
  await page.locator('.folder-panel-header').waitFor()
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  await page.locator('.folder-panel-dock-settings').waitFor()
  assert.equal(await fs.readFile(path.join(media, 'original.txt'), 'utf8'), 'PRESERVE ORIGINAL')
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS settings dock: always docked, tab switching, narrow window, close button and restart. ' +
      root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await close(app)
  if (passed) await removeTestRoot(root)
}
