import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Locator } from 'playwright-core'

import { addPreset, presetDraft, syncPresetDraft } from '../src/shared/layouts'

import { closeApp, launchApp, openLayoutEditor, resizeApp } from './support/app'
import { folderFile, readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'pending-ui-'))
const media = path.join(root, 'Album')
const local = path.join(root, 'local')
await fs.mkdir(media)
for (const name of ['a', 'A', '2', '10']) {
  await fs.mkdir(path.join(media, name, 'child'), { recursive: true })
}
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB5kAAAAASUVORK5CYII=',
  'base64'
)
await fs.writeFile(path.join(media, 'cover.png'), pixel)
await fs.writeFile(path.join(media, 'a', 'page.png'), pixel)
const lib = new Library(local, undefined, false)
await lib.init()
await lib.create(media, {
  name: 'Pending Album',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
let project = presetDraft(lib.snapshot().projects[0].project!)
project = addPreset(project, 'Alternative', 'alternative', true)
project.fieldBindings = [{ attributeId: 'flag', alias: 'Flag', type: 'boolean' }]
await lib.saveProject(syncPresetDraft(project))
await lib.create(media, {
  name: 'Pending Manga',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
// Folder types are detected from the files; these fixtures are comics, so say so.
for (const dir of [path.join(media, 'a')]) {
  const record = await readFolder(dir)
  record.details = { ...(record.details ?? { schemaVersion: 1 }), kind: 'book' }
  await saveFolder(dir, record, record.revision)
}
const workspace = new WorkspaceStore(local, ['zh-TW'])
await workspace.init()
await workspace.update(
  { action: 'createGroup', name: 'One' },
  lib.snapshot().projects.map((p) => p.projectId)
)
await workspace.update(
  { action: 'createGroup', name: 'Two' },
  lib.snapshot().projects.map((p) => p.projectId)
)
const original = await fs.readFile(folderFile(media), 'utf8')
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1280, height: 850 })
page.setDefaultTimeout(15000)
const button = (name: string) => page.getByRole('button', { name, exact: true })
try {
  await resizeApp(app, { width: 1500, height: 900 })
  await page.locator('.section-toggle').filter({ hasText: 'Two' }).waitFor()
  const groups = (await workspace.read(lib.snapshot().projects.map((p) => p.projectId))).prefs
    .groups
  const one = page.locator(`[data-group-id="${groups[0].id}"] .section-toggle`)
  const two = page.locator(`[data-group-id="${groups[1].id}"] .section-toggle`)
  await page.evaluate(() => {
    const original = Element.prototype.animate
    ;(window as unknown as { groupMoves: number }).groupMoves = 0
    Element.prototype.animate = function (...args) {
      if (this.matches('[data-move^="section:"]')) {
        ;(window as unknown as { groupMoves: number }).groupMoves++
      }
      return original.apply(this, args)
    }
  })
  await two.dragTo(one, { targetPosition: { x: 20, y: 2 } })
  await page.waitForFunction(
    (first) =>
      [...document.querySelectorAll('[data-group-id]')][1]?.getAttribute('data-group-id') === first,
    groups[1].id
  )
  assert.ok(
    (await page.evaluate(() => (window as unknown as { groupMoves: number }).groupMoves)) > 0
  )
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => ((window as unknown as { groupMoves: number }).groupMoves = 0))
  await one.dragTo(two, { targetPosition: { x: 20, y: 2 } })
  await page.waitForFunction(
    (first) =>
      [...document.querySelectorAll('[data-group-id]')][1]?.getAttribute('data-group-id') === first,
    groups[0].id
  )
  assert.equal(
    await page.evaluate(() => (window as unknown as { groupMoves: number }).groupMoves),
    0
  )
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  // R-810: a dropped row is at the pointer in the first frame painted after the drop, never at its old place, however
  // long saving the order takes. Every save waits here until it is let go or made to fail.
  await page.evaluate(() => {
    const w = window as any
    const save = window.desktop.updateWorkspace
    w.__save = save
    w.__saves = []
    window.desktop.updateWorkspace = (command) =>
      new Promise((resolve, reject) => {
        w.__saves.push({
          go: () => save(command).then(resolve, reject),
          fail: () => reject(new Error('the disk is full')),
        })
      })
  })
  const oneId = groups[0].id
  const intoOne = page.locator(`[data-group-id="${oneId}"]`)
  const projectRow = (name: string) => page.locator('.sidebar-project').filter({ hasText: name })
  const inOne = () => intoOne.locator('.sidebar-project .project-name').allInnerTexts()
  const waitForSaves = (count: number) =>
    page.waitForFunction((count) => (window as any).__saves.length === count, count)
  const dropRow = async (name: string, target: Locator) => {
    await page.waitForFunction(() => !document.querySelector('.sidebar-groups[data-moving]'))
    const from = (await projectRow(name).boundingBox())!
    const to = (await target.boundingBox())!
    const pointer = { x: to.x + 70, y: to.y + to.height / 2 }
    await page.evaluate((name) => {
      const w = window as any
      w.__frames = []
      w.__framesDone = false
      const note = () => {
        const row = [...document.querySelectorAll('.sidebar-project')].find((node) =>
          node.textContent!.includes(name)
        )!
        const { left, top } = row.getBoundingClientRect()
        w.__frames.push({ left, top, opacity: Number(getComputedStyle(row).opacity) })
        // Until it has arrived: a few frames at least, so one in which nothing moves yet does not end it.
        if (w.__frames.length > 5 && !document.querySelector('.sidebar-groups[data-moving]')) {
          w.__framesDone = true
        } else requestAnimationFrame(note)
      }
      document.addEventListener('drop', () => requestAnimationFrame(note), {
        once: true,
        capture: true,
      })
    }, name)
    // Playwright's native drag sometimes never starts (about 1 in 10); then nothing is marked, and it is tried again.
    for (let attempt = 1; ; attempt++) {
      await page.mouse.move(from.x + 40, from.y + 12)
      await page.mouse.down()
      await page.mouse.move(from.x + 46, from.y + 14, { steps: 4 })
      await page.mouse.move(pointer.x, pointer.y, { steps: 10 })
      // The last move is only told with the next one; a hand never holds the mouse quite still either.
      let isMarked = false
      for (let nudge = 1; nudge <= 40 && !isMarked; nudge++) {
        await page.waitForTimeout(50)
        await page.mouse.move(pointer.x + (nudge % 2), pointer.y)
        isMarked = await intoOne.and(page.locator('.insert-end, :has(.insert-before)')).isVisible()
      }
      await page.mouse.up()
      if (isMarked) break
      assert.ok(attempt < 4, 'no line shows where the row will land')
    }
    await page.waitForFunction(() => (window as any).__framesDone)
    const frames: { left: number; top: number; opacity: number }[] = await page.evaluate(
      () => (window as any).__frames
    )
    const seen = JSON.stringify({ from, pointer, frames })
    assert.ok(Math.abs(frames[0].left - (pointer.x - 40)) < 8, 'starts below the pointer: ' + seen)
    assert.ok(Math.abs(frames[0].top - (pointer.y - 12)) < 8, 'starts at the pointer: ' + seen)
    assert.ok(frames[0].opacity > 0.6, 'is not faint as while dragging: ' + seen)
    assert.ok(
      frames.every((frame) => Math.abs(frame.top - from.y) > 8),
      'is never back at its old place: ' + seen
    )
    assert.equal(frames.at(-1)!.opacity, 1)
  }
  await dropRow('Pending Manga', intoOne.locator('.section-empty'))
  assert.deepEqual(await inOne(), ['Pending Manga'])
  // A second drop before the first is saved; the answer to the first does not undo it.
  await dropRow('Pending Album', projectRow('Pending Manga'))
  assert.deepEqual(await inOne(), ['Pending Album', 'Pending Manga'])
  await waitForSaves(1)
  await page.evaluate(() => (window as any).__saves[0].go())
  await waitForSaves(2)
  assert.deepEqual(await inOne(), ['Pending Album', 'Pending Manga'])
  await page.evaluate(() => (window as any).__saves[1].go())
  await page.waitForFunction(
    async (id) => (await window.desktop.workspace()).prefs.projectOrder?.[id]?.length === 2,
    oneId
  )
  assert.deepEqual(await inOne(), ['Pending Album', 'Pending Manga'])
  // When saving fails the old order comes back, with the reason.
  const problem = page.getByRole('alert').filter({ hasText: '側欄／視窗設定' })
  await dropRow('Pending Manga', projectRow('Pending Album'))
  assert.deepEqual(await inOne(), ['Pending Manga', 'Pending Album'])
  await waitForSaves(3)
  assert.equal(await problem.count(), 0)
  await page.evaluate(() => (window as any).__saves[2].fail())
  await problem.waitFor()
  assert.deepEqual(await inOne(), ['Pending Album', 'Pending Manga'])
  await page.evaluate(() => {
    window.desktop.updateWorkspace = (window as any).__save
  })
  await dropRow('Pending Manga', projectRow('Pending Album'))
  await problem.waitFor({ state: 'detached' })
  assert.deepEqual(await inOne(), ['Pending Manga', 'Pending Album'])
  await button('開啟專案 Pending Album').first().click()
  await button('目前資料夾設定').click()
  const drawer = page.locator('.folder-panel-dock-settings')
  const layouts = drawer.getByRole('group', { name: '此資料夾的版面', exact: true })
  // Pending Manga shows the same folder, so the shared / this-project switch is offered here.
  await drawer.locator('label').filter({ hasText: '僅此專案' }).waitFor()
  // The layouts are shown in the Appearance tab (R-235) and set in the layout window, which opens at this folder
  // (R-409); cancelling it writes nothing.
  await drawer.getByRole('tab', { name: '類型與版面', exact: true }).click()
  await layouts.getByText('內建詳情', { exact: true }).waitFor()
  await layouts.getByRole('button', { name: '卡片版面配置…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '版面配置' })
  await dialog.locator('.layout-config-item.picked').waitFor()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  assert.equal(await fs.readFile(folderFile(media), 'utf8'), original)
  const body = page.locator('.folder-panel-body')
  // The content tab draws once the settings close; scroll only after it has.
  await body.getByText('cover.png', { exact: true }).first().waitFor()
  await body.evaluate((element) => {
    const spacer = document.createElement('div')
    spacer.id = 'controlled-scroll-content'
    spacer.style.height = '3000px'
    element.append(spacer)
  })
  // Content that arrives late may put the panel back at its top, so it is scrolled until the button shows.
  await page.waitForFunction(() => {
    const element = document.querySelector('.folder-panel-body')!
    if (!element.scrollTop) element.scrollTop = 200
    return !!document.querySelector('.manga-top')
  })
  await button('返回頂部').waitFor()
  await button('返回頂部').click()
  await page.waitForFunction(() => document.querySelector('.folder-panel-body')?.scrollTop === 0)
  await button('返回頂部').waitFor({ state: 'detached' })
  await body.evaluate((element) => element.querySelector('#controlled-scroll-content')?.remove())
  const toolbar = page.locator('.workspace-toolbar')
  const mode = toolbar.locator('.center-mode')
  // R-603: the toolbar has a single Layout button opening the layout popover.
  const preset = toolbar.locator('.layout-config-button')
  const modeBox = (await mode.boundingBox())!
  const presetBox = (await preset.boundingBox())!
  assert.ok(Math.abs(modeBox.y - presetBox.y) < 12)
  const toggle = toolbar.locator('[aria-label="展示內容"]')
  const before = await toggle.boundingBox()
  await toolbar.getByText('檔案總覽', { exact: true }).click()
  assert.equal(await button('卡片顯示設定').count(), 0)
  // R-812: it keeps its place there, unseen.
  assert.equal(await preset.isVisible(), false)
  if (before) {
    assert.equal(Math.round((await toggle.boundingBox())!.width), Math.round(before.width))
  }
  await page.locator('.file-overview-item').first().waitFor()
  await page.locator('.file-overview-item').filter({ hasText: 'cover.png' }).click()
  const preview = page.locator('.file-page')
  await preview.getByRole('button', { name: '檢視圖片 · cover.png', exact: true }).click()
  await page.getByRole('dialog', { name: '圖片檢視', exact: true }).waitFor()
  // R-406: image mode has no page-turn transition or reading-direction control.
  assert.equal(await button('翻頁過渡').count(), 0)
  assert.equal(await button('由右至左').count(), 0)
  // Zoom acts on the page on screen; pressed before the picture has loaded (a busy computer), it does nothing.
  await page.locator('.reader-frame-layer.is-active').waitFor()
  await button('放大').click()
  await page.waitForFunction(
    () => document.querySelector('.reader-zoom-value')?.textContent === '125%'
  )
  await page.keyboard.press('r')
  await page.waitForFunction(
    () => document.querySelector('.reader-zoom-value')?.textContent === '100%'
  )
  await button('退出閱讀器').click()
  await toolbar.getByText('逐層瀏覽', { exact: true }).click()
  await openLayoutEditor(page)
  await page.locator('.editor-toolbar').waitFor()
  const saveBox = (await button('保存').boundingBox())!
  const undoBox = (await button('復原').boundingBox())!
  assert.ok(Math.abs(saveBox.y - undoBox.y) < 12)
  await page.screenshot({ path: path.join(root, 'editor.png') })
  await page.getByRole('button', { name: /^(放棄變更|關閉)$/ }).click()
  await openLayoutEditor(page)
  const deleteField = async () => {
    await button('欄位操作 Flag').click()
    await page.getByRole('menuitem', { name: '刪除欄位及資料', exact: true }).click()
  }
  await deleteField()
  const deletion = page.getByRole('dialog', { name: '刪除自訂欄位', exact: true })
  await deletion.waitFor()
  assert.ok((await deletion.textContent())!.includes('會刪掉 1 個欄位'))
  await deletion.getByRole('button', { name: '取消', exact: true }).click()
  await deleteField()
  await button('確認刪除欄位及資料').click()
  await deletion.waitFor({ state: 'hidden' })
  assert.equal(await button('欄位操作 Flag').count(), 0)
  await page.getByRole('button', { name: /^(放棄變更|關閉)$/ }).click()
  await button('開啟專案 Pending Manga').first().click()
  await button('切換詳情內容').click()
  await page.locator('.media-subfolders').getByRole('button', { name: 'a', exact: true }).click()
  await page.locator('.media-thumbnail').filter({ hasText: 'page.png' }).click()
  await page.getByRole('dialog', { name: '漫畫閱讀器', exact: true }).waitFor()
  assert.equal(await page.locator('.reader-page-total').textContent(), '/ 1')
  await button('退出閱讀器').click()
  await button('開啟專案 Pending Manga').first().hover()
  await button('專案選單 Pending Manga').click()
  await page.getByRole('menuitem', { name: '專案設定', exact: true }).click()
  // Unsaved project settings show the same fixed save bar as folder settings; discard restores them.
  const nameInput = page.getByRole('textbox', { name: '專案名稱', exact: true })
  const savebar = page.getByRole('region', { name: '未保存的變更', exact: true })
  assert.equal(await savebar.count(), 0)
  await nameInput.fill('Renamed Manga')
  await savebar.waitFor()
  await savebar.getByRole('button', { name: '放棄', exact: true }).click()
  await savebar.waitFor({ state: 'hidden' })
  assert.equal(await nameInput.inputValue(), 'Pending Manga')
  // Saving clears the bar, and a second save right after works (the draft follows the saved revision).
  for (const name of ['Renamed Manga', 'Pending Manga']) {
    await nameInput.fill(name)
    await savebar.getByRole('button', { name: '保存', exact: true }).click()
    await savebar.waitFor({ state: 'hidden' })
  }
  assert.equal(await page.locator('.app-toasts [data-level="error"]').count(), 0)
  const beforeRemoval = await fs.readFile(folderFile(media), 'utf8')
  const settings = page.getByRole('dialog', { name: '專案設定 · Pending Manga', exact: true })
  // Removing from the list keeps everything; deleting info removes only this project's own info unless
  // the wider option is ticked; Pending Album uses the same folders, so it is listed.
  await settings.getByRole('button', { name: '從清單移除', exact: true }).waitFor()
  await settings.getByRole('button', { name: '刪除這個專案的資訊…', exact: true }).click()
  const onlyOwn = settings.getByRole('radio', { name: /只刪這個專案的設定/ })
  const allInfo = settings.getByRole('radio', { name: /清除這裡所有 M:orph 建立的資訊/ })
  await onlyOwn.waitFor()
  assert.equal(await onlyOwn.getAttribute('aria-checked'), 'true')
  assert.equal(await allInfo.getAttribute('aria-checked'), 'false')
  await allInfo.click()
  assert.equal(await allInfo.getAttribute('aria-checked'), 'true')
  assert.ok((await settings.textContent())!.includes('Pending Album'))
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await allInfo.waitFor({ state: 'hidden' })
  assert.equal(await fs.readFile(folderFile(media), 'utf8'), beforeRemoval)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  assert.deepEqual(await fs.readFile(path.join(media, 'cover.png')), pixel)
  console.log(
    'PASS: folder inheritance and data preservation; toolbar mode sizing/visibility; image click reader and reset; compact editor. Artifacts: ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error('Artifacts: ' + root)
  throw error
} finally {
  await closeApp(app)
}
