import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { Cell, Project } from '../src/shared/model'

import {
  closeApp,
  copiedText,
  launchApp,
  openLayoutEditor,
  resizeApp,
  zoomApp,
} from './support/app'
import { folderFile, projectFile, readFolder } from './support/files'
import { Library } from './support/library'
import { readJson } from './support/records'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'cell-editor-ui-'))
const media = path.join(root, 'Controlled')
const local = path.join(root, 'local')
await fs.mkdir(media)
await fs.writeFile(path.join(media, 'original.txt'), 'PRESERVE ORIGINAL')
const lib = new Library(local, undefined, false)
await lib.init()
await lib.create(media, {
  name: 'Cell Test',
  scanAll: true,
  depth: { mode: 'through', level: 1 },
})
const project = lib.snapshot().projects[0].project!
const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
const cells: Cell[] = [
  {
    cellId: 'rating',
    kind: 'field-number',
    attributeId: 'score',
    presentation: 'rating',
    maximum: 5,
    grid: { x: 0, y: 0, w: 12, h: 1 },
    style,
  },
  {
    cellId: 'progress',
    kind: 'field-number',
    attributeId: 'score',
    presentation: 'progress',
    maximum: 100,
    grid: { x: 0, y: 1, w: 12, h: 1 },
    style,
  },
  {
    cellId: 'status',
    kind: 'field-enum',
    attributeId: 'status',
    presentation: 'badge',
    grid: { x: 0, y: 2, w: 12, h: 1 },
    style,
  },
  {
    cellId: 'flag',
    kind: 'field-boolean',
    attributeId: 'flag',
    presentation: 'badge',
    copyValue: true,
    grid: { x: 0, y: 3, w: 12, h: 1 },
    style,
  },
  // Deliberately too narrow for its text: the editor marks it as cut off.
  {
    cellId: 'overflow',
    kind: 'static-text',
    text: 'This layout text is far too long to fit into such a narrow component on the card',
    grid: { x: 0, y: 5, w: 2, h: 1 },
    style,
  },
  {
    cellId: 'condition',
    kind: 'static-text',
    text: 'Visible for false',
    condition: { attributeId: 'flag', operator: 'equals', value: false },
    grid: { x: 0, y: 4, w: 12, h: 1 },
    style,
  },
]
await lib.saveProject({
  ...project,
  cells,
  fieldBindings: [
    { alias: 'Score', attributeId: 'score', type: 'number' },
    { alias: 'Status', attributeId: 'status', type: 'enum', options: ['Ready', 'Done'] },
    { alias: 'Flag', attributeId: 'flag', type: 'boolean' },
  ],
})
const record = await readFolder(media)
record.attributes = [
  { attributeId: 'score', key: 'Score', type: 'number', value: 0, source: 'manual' },
  { attributeId: 'flag', key: 'Flag', type: 'boolean', value: false, source: 'manual' },
  { attributeId: 'status', key: 'Status', type: 'enum', value: 'Ready', source: 'manual' },
]
await fs.writeFile(folderFile(media), JSON.stringify(record))
await lib.scan()
const originalRecord = await fs.readFile(folderFile(media))
const errors: string[] = []
const { app, page } = await launchApp(local, errors)
const button = (name: string) => page.getByRole('button', { name, exact: true })

async function verifyCanvasDrag() {
  const cell = page.locator('.editor-cell').first()
  await cell.scrollIntoViewIfNeeded()
  let offset = 0
  // The grid follows the pointer a frame or two later on a busy machine; retry a missed pick-up.
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = (await cell.boundingBox())!
    await page.mouse.move(before.x + 40, before.y + 14)
    await page.mouse.down()
    await page.mouse.move(before.x + 40, before.y + 60, { steps: 8 })
    for (let wait = 0; wait < 20; wait++) {
      offset = (await cell.boundingBox())!.y - before.y
      if (Math.abs(offset - 46) < 3) break
      await page.waitForTimeout(50)
    }
    await page.mouse.up()
    if (Math.abs(offset - 46) < 3) {
      await button('復原').click()
      return
    }
  }
  assert.ok(false, `canvas drag offset ${offset}`)
}

try {
  await resizeApp(app, { width: 1500, height: 900 })
  await button('開啟專案 Cell Test').first().click()
  const card = page.locator('.folder-card').first()
  await card.getByText('Visible for false', { exact: true }).waitFor()
  assert.equal(await card.locator('.cell-rating').textContent(), '0 / 5')
  assert.equal(await card.locator('.cell-progress').textContent(), '0 / 100')
  assert.equal(await card.locator('.mantine-Badge-root').filter({ hasText: 'Ready' }).count(), 1)
  const copy = card.getByRole('button', { name: '複製 Flag', exact: true })
  await copy.click()
  await copy.getByText('已複製', { exact: true }).waitFor()
  assert.equal(await copiedText(app), 'false')
  await openLayoutEditor(page)
  await page.locator('.editor-toolbar').waitFor()
  const palette = page.locator('.basic-palette .palette-item').first()
  // The drag picture is our own copy that keeps the item's middle under the cursor; the native one is blank.
  const dragPicture = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => {
        const transfer = new DataTransfer()
        let blank = false
        transfer.setDragImage = (target) => {
          blank = target instanceof HTMLCanvasElement && target.width === 1 && target.height === 1
        }
        const rect = element.getBoundingClientRect()
        element.dispatchEvent(
          new DragEvent('dragstart', {
            bubbles: true,
            dataTransfer: transfer,
            clientX: rect.left + 5,
            clientY: rect.top + 5,
          })
        )
        document.dispatchEvent(
          new DragEvent('dragover', { bubbles: true, clientX: 640, clientY: 480 })
        )
        const ghost = document.querySelector('.palette-drag-ghost')?.getBoundingClientRect()
        const result = {
          blank,
          dx: ghost ? ghost.left + ghost.width / 2 - 640 : NaN,
          dy: ghost ? ghost.top + ghost.height / 2 - 480 : NaN,
        }
        element.dispatchEvent(new DragEvent('dragend', { bubbles: true }))
        return { ...result, removed: !document.querySelector('.palette-drag-ghost') }
      })
  for (const selector of ['.basic-palette .palette-item', '.palette-field']) {
    const grab = await dragPicture(selector)
    assert.ok(
      grab.blank && Math.abs(grab.dx) < 1 && Math.abs(grab.dy) < 1 && grab.removed,
      selector + ' ' + JSON.stringify(grab)
    )
  }
  await page.locator('.editor-cell').last().click()
  // With nothing selected the inspector shows the whole card; a selected component gets its settings and a floating
  // copy/delete toolbar.
  await page.getByRole('toolbar', { name: '組件操作', exact: true }).waitFor()
  await page.getByRole('button', { name: '顯示時機', exact: true }).click()
  await page.getByRole('textbox', { name: '比較值', exact: true }).click()
  await page.getByRole('option', { name: '是', exact: true }).click()
  await page.locator('.cell-condition-hidden').waitFor()
  await button('復原').click()
  assert.equal(await page.locator('.cell-condition-hidden').count(), 0)
  const initial = await page.locator('.editor-cell').count()
  // Playwright's native drag sometimes never starts (about 1 in 10); retry that. A drop that the editor itself loses
  // is checked separately below, without retries.
  for (
    let attempt = 0;
    attempt < 3 && (await page.locator('.editor-cell').count()) === initial;
    attempt++
  ) {
    await palette.dragTo(page.locator('.react-grid-layout'), {
      sourcePosition: { x: 40, y: 12 },
      targetPosition: { x: 90, y: 275 },
    })
    await page.waitForTimeout(150)
  }
  assert.equal(await page.locator('.editor-cell').count(), initial + 1)
  await button('復原').click()
  // A quick throw: the drop arrives with no dragover before it, so the grid has no placeholder yet. The component must
  // still land under the pointer (it used to vanish).
  {
    const transfer = await page.evaluateHandle(() => new DataTransfer())
    const grid = (await page.locator('.react-grid-layout').boundingBox())!
    const at = { clientX: grid.x + 90, clientY: grid.y + 120, dataTransfer: transfer }
    await palette.dispatchEvent('dragstart', { dataTransfer: transfer })
    await page.locator('.react-grid-layout').dispatchEvent('dragenter', at)
    await page.locator('.react-grid-layout').dispatchEvent('drop', at)
    await palette.dispatchEvent('dragend', { dataTransfer: transfer })
    await page.locator('.editor-cell').nth(initial).waitFor({ timeout: 3000 })
    assert.equal(
      await page.locator('.editor-cell').count(),
      initial + 1,
      'a thrown component lands'
    )
    await button('復原').click()
  }
  // Dragging over the canvas and then away without dropping leaves no shadow behind, even when the grid's own
  // enter/leave count is off by one (an entered element moved mid-drag and never sent its leave).
  for (const finish of ['leave', 'dragend'] as const) {
    const transfer = await page.evaluateHandle(() => new DataTransfer())
    const gridBox = (await page.locator('.react-grid-layout').boundingBox())!
    const inside = { clientX: gridBox.x + 90, clientY: gridBox.y + 120, dataTransfer: transfer }
    await palette.dispatchEvent('dragstart', { dataTransfer: transfer })
    await page.locator('.react-grid-layout').dispatchEvent('dragenter', inside)
    await page.locator('.react-grid-layout').dispatchEvent('dragenter', inside)
    await page.locator('.react-grid-layout').dispatchEvent('dragover', inside)
    await page.locator('.react-grid-layout .dropping').waitFor({ state: 'attached', timeout: 3000 })
    await page.locator('.react-grid-layout').dispatchEvent('dragleave', inside)
    if (finish === 'leave') {
      await page
        .locator('body')
        .dispatchEvent('dragover', { clientX: 5, clientY: 5, dataTransfer: transfer })
    } else await palette.dispatchEvent('dragend', { dataTransfer: transfer })
    await page.locator('.react-grid-layout .dropping').waitFor({ state: 'detached', timeout: 3000 })
    if (finish === 'leave') await palette.dispatchEvent('dragend', { dataTransfer: transfer })
    assert.equal(
      await page.locator('.editor-cell').count(),
      initial,
      'nothing was added: ' + finish
    )
    assert.equal(await page.locator('.palette-drag-ghost').count(), 0, 'the drag picture is gone')
  }
  await verifyCanvasDrag()
  await zoomApp(app, 1.25)
  await verifyCanvasDrag()
  await zoomApp(app, 1)
  await resizeApp(app, { width: 620, height: 800 })
  await verifyCanvasDrag()
  await resizeApp(app, { width: 1500, height: 900 })
  // A component whose content is cut off is outlined; selecting it offers quick fixes. "One row taller" until the
  // wrapped text fits clears the outline by itself (the check also runs after the grid's resize animation).
  const marked = page.locator('.editor-cell.cell-overflow[data-cell-id="overflow"]')
  await marked.waitFor({ state: 'attached' })
  await page.locator('.editor-cell[data-cell-id="overflow"]').click()
  const taller = page
    .locator('.cell-overflow-fix')
    .getByRole('button', { name: '加高一格', exact: true })
  // Stop as soon as the text really fits, then the outline must go without any further click or render.
  const fits = () =>
    page
      .waitForFunction(
        () => {
          const cell = document.querySelector<HTMLElement>('.editor-cell[data-cell-id="overflow"]')!
          return cell.scrollHeight <= cell.clientHeight + 1
        },
        undefined,
        { timeout: 1000 }
      )
      .then(() => true)
      .catch(() => false)
  for (let step = 0; step < 10; step++) {
    await taller.click()
    if (await fits()) break
  }
  await marked.waitFor({ state: 'detached', timeout: 2000 })
  // Ctrl+D copies the selected component and Delete removes it (both undoable).
  {
    const count = await page.locator('.editor-cell').count()
    await page.locator('.editor-cell').first().click()
    await page.keyboard.press('Control+d')
    await page.waitForFunction(
      (n) => document.querySelectorAll('.editor-cell').length === n + 1,
      count
    )
    await page.keyboard.press('Delete')
    await page.waitForFunction((n) => document.querySelectorAll('.editor-cell').length === n, count)
    await button('復原').click()
    await button('復原').click()
  }
  await page.locator('.editor-cell').first().click()
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  // One display switch for every field kind (R-232); a number has no copy button.
  const mode = () => page.getByRole('radiogroup', { name: '顯示方式', exact: true })
  await mode().getByText('進度條', { exact: true }).click()
  await page.getByRole('textbox', { name: '滿分／總量', exact: true }).fill('10')
  assert.equal(await page.getByLabel('顯示複製按鈕', { exact: true }).count(), 0)
  // R-716: Ctrl+S saves and stays, time after time, and undo starts again from there; the button saves and leaves.
  const onDisk = async () => (await readJson(projectFile(media, project.projectId))) as Project
  const savesAndStays = async (cells: number) => {
    const before = (await onDisk()).revision
    await page.keyboard.press('Control+s')
    for (let wait = 0; (await onDisk()).revision === before; wait++) {
      assert.ok(wait < 50, 'Ctrl+S writes the layout')
      await page.waitForTimeout(100)
    }
    // The file is there before the window has its answer (R-734); with it, undo starts again.
    await page
      .waitForFunction(
        () => document.querySelector<HTMLButtonElement>('button[aria-label="復原"]')?.disabled
      )
      .catch(() => assert.fail('undo does not go back past a save'))
    await page.waitForFunction(() => !document.querySelector('.editor-page [data-loading="true"]'))
    assert.equal((await onDisk()).cells.length, cells)
    assert.equal(await page.locator('.editor-cell').count(), cells, 'the editor stays open')
  }
  const kept = await page.locator('.editor-cell').count()
  await savesAndStays(kept)
  await page.locator('.editor-cell').first().click()
  await page.keyboard.press('Control+d')
  await page.waitForFunction(
    (n) => document.querySelectorAll('.editor-cell').length === n,
    kept + 1
  )
  await savesAndStays(kept + 1)
  await page.locator('.editor-cell').last().click()
  await page.keyboard.press('Delete')
  await page.waitForFunction((n) => document.querySelectorAll('.editor-cell').length === n, kept)
  await savesAndStays(kept)
  await button('儲存').click()
  await page.locator('.editor-page').waitFor({ state: 'hidden' })
  const saved = (await readJson(projectFile(media, project.projectId))) as Project
  assert.equal(saved.cells[0].presentation, 'progress')
  assert.equal(saved.cells[0].maximum, 10)
  assert.equal(saved.cells[0].copyValue, undefined)
  await openLayoutEditor(page)
  await page.locator('.editor-cell').first().click()
  assert.equal(await mode().locator('input:checked').getAttribute('value'), 'progress')
  await page.screenshot({ path: path.join(root, 'editor.png') })
  // The corner handle is resized with the arrow keys too, and that is one step to undo.
  const wide = async () => (await page.locator('.editor-cell').first().boundingBox())!.width
  const full = await wide()
  await page.locator('.editor-cell').first().locator('.react-resizable-handle').focus()
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(
    (width) => document.querySelector('.editor-cell')!.getBoundingClientRect().width < width - 20,
    full
  )
  await button('復原').click()
  await page.waitForFunction(
    (width) => document.querySelector('.editor-cell')!.getBoundingClientRect().width > width - 2,
    full
  )
  // A selected component can be copied; the copy is a new component.
  const cellCount = await page.locator('.editor-cell').count()
  await button('複製組件').click()
  await page.waitForFunction(
    (n) => document.querySelectorAll('.editor-cell').length === n + 1,
    cellCount
  )
  // Save-then-switch preset must sync the new project revision so a subsequent save does not hit a conflict.
  await button('卡片外觀').click()
  await page.getByRole('menuitem', { name: '複製外觀', exact: true }).click()
  await page.getByRole('textbox', { name: '外觀名稱', exact: true }).fill('第二外觀')
  await button('確認').click()
  await page.locator('.editor-cell').first().click()
  await button('複製組件').click()
  await button('卡片外觀').click()
  await page.getByRole('menuitem', { name: '預設版面', exact: true }).click()
  await button('保存後切換').click()
  await page.locator('.editor-cell').first().click()
  await button('複製組件').click()
  await button('儲存').click()
  await page.locator('.editor-page').waitFor({ state: 'hidden' })
  const savedAfterSwitch = (await readJson(projectFile(media, project.projectId))) as Project
  assert.ok(savedAfterSwitch.revision > saved.revision)
  assert.deepEqual(await fs.readFile(folderFile(media)), originalRecord)
  assert.equal(await fs.readFile(path.join(media, 'original.txt'), 'utf8'), 'PRESERVE ORIGINAL')
  assert.deepEqual(errors, [])
  console.log(
    'PASS: CELL rating/progress/badge/copy false, editor save/reopen, native grab point, palette drop, canvas drag with scroll/zoom/narrow viewport; original data preserved. Artifacts: ' +
      root
  )
} catch (error) {
  await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
  console.error('Artifacts: ' + root)
  throw error
} finally {
  await closeApp(app)
}
