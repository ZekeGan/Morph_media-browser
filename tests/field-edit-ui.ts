import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Locator } from 'playwright-core'

import { closeApp, launchApp, openLayoutEditor, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// Field rename, enum condition dropdown and the tabbed inspector (content / style / condition) in the CELL editor.
const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'field-edit-ui-'))
const media = path.join(root, 'Library')
const local = path.join(root, 'local')
await fs.mkdir(path.join(media, 'Work'), { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
const created = await library.create(media, {
  name: 'Fields',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
const project = created.projects[0].project!
const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
const status = crypto.randomUUID()
const note = crypto.randomUUID()
const score = crypto.randomUUID()
// R-816: three groups with a field each, and one more field to put into a group.
const grouped = ['甲標題', '乙來源', '丙標題'].map((name) => ({
  groupId: crypto.randomUUID(),
  name,
  fieldId: crypto.randomUUID(),
}))
const subtitle = crypto.randomUUID()
await library.saveProject({
  ...project,
  fieldBindings: [
    { alias: '狀態', attributeId: status, type: 'enum', options: ['進行中', '已完成'] },
    { alias: '備註', attributeId: note, type: 'string' },
    { alias: '分數', attributeId: score, type: 'number' },
    { alias: '副標', attributeId: subtitle, type: 'string' },
    ...grouped.map(({ name, fieldId }) => ({
      alias: name[0] + '欄',
      attributeId: fieldId,
      type: 'string' as const,
    })),
  ],
  fieldGroups: grouped.map(({ groupId, name, fieldId }) => ({
    groupId,
    name,
    memberIds: [fieldId],
  })),
  cells: [
    ...project.cells,
    {
      cellId: crypto.randomUUID(),
      kind: 'field-enum',
      attributeId: status,
      grid: { x: 0, y: 6, w: 12, h: 1 },
      style,
    },
    {
      cellId: crypto.randomUUID(),
      kind: 'field-text',
      attributeId: note,
      grid: { x: 0, y: 7, w: 12, h: 1 },
      style,
      condition: { attributeId: status, operator: 'equals', value: '進行中' },
    },
    {
      cellId: crypto.randomUUID(),
      kind: 'field-number',
      attributeId: score,
      grid: { x: 0, y: 8, w: 12, h: 1 },
      style,
    },
  ],
})

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1500, height: 950 })
let passed = false
try {
  // R-575: visibility conditions live under "顯示時機".
  const openMore = async () => {
    const more = page.getByRole('button', { name: '顯示時機', exact: true })
    if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click()
  }

  await page.getByRole('button', { name: '開啟專案 Fields', exact: true }).first().click()
  await openLayoutEditor(page)
  await page.locator('.editor-page').waitFor()

  // R-772: a picture component without a picture has nothing that could be cut off.
  const emptyPicture = page.locator('.editor-cell:has(.cell-image-placeholder)')
  await emptyPicture.first().waitFor()
  await page.waitForTimeout(300) // the check runs in the next frames
  assert.equal(await page.locator('.cell-overflow:has(.cell-image-placeholder)').count(), 0)

  // R-816: the groups change places by dragging, with Alt and an arrow, and from their menu.
  const groupNames = () =>
    page.locator('.palette-groups .palette-group .palette-field-name').allInnerTexts()
  const groupRow = (name: string) =>
    page
      .locator('.palette-groups .palette-group')
      .filter({ has: page.getByText(name, { exact: true }) })
  const isOrder = (first: string) =>
    page.waitForFunction(
      (first) =>
        [...document.querySelectorAll('.palette-groups .palette-group .palette-field-name')]
          .map((node) => node.textContent![0])
          .join('') === first,
      first
    )
  // Dragged with the mouse to `y` of the target's height; `mark` is what the target shows before the drop.
  const dragOnto = async (source: Locator, target: Locator, y: number, mark: string) => {
    await page.waitForFunction(() => !document.querySelector('.editor-palette [data-moving]'))
    await source.scrollIntoViewIfNeeded()
    await target.scrollIntoViewIfNeeded()
    const from = (await source.boundingBox())!
    const to = (await target.boundingBox())!
    // Playwright's native drag sometimes never starts (about 1 in 10); then nothing is marked, and it is tried again.
    for (let attempt = 1; ; attempt++) {
      await page.mouse.move(from.x + 60, from.y + from.height / 2)
      await page.mouse.down()
      await page.mouse.move(from.x + 66, from.y + from.height / 2 + 2, { steps: 4 })
      await page.mouse.move(to.x + 60, to.y + to.height * y, { steps: 10 })
      // The last move is only told with the next one; a hand never holds the mouse quite still either.
      let isMarked = false
      for (let nudge = 1; nudge <= 40 && !isMarked; nudge++) {
        await page.waitForTimeout(50)
        await page.mouse.move(to.x + 60 + (nudge % 2), to.y + to.height * y)
        isMarked = await target.and(page.locator(mark)).isVisible()
      }
      await page.mouse.up()
      if (isMarked) return
      assert.ok(attempt < 4, 'nothing shows ' + mark)
    }
  }
  assert.deepEqual(await groupNames(), ['甲標題', '乙來源', '丙標題'])
  await dragOnto(groupRow('丙標題'), groupRow('甲標題'), 0.2, '.drop-before')
  await isOrder('丙甲乙')
  assert.equal(await page.locator('.palette-group:is(.dragging, .drop-before)').count(), 0)
  // One step to undo.
  await page.getByRole('button', { name: '復原', exact: true }).click()
  await isOrder('甲乙丙')
  await dragOnto(groupRow('甲標題'), groupRow('乙來源'), 0.8, '.drop-after')
  await isOrder('乙甲丙')
  const openGroup = page.getByRole('button', { name: '打開群組 丙標題', exact: true })
  await openGroup.focus()
  await page.keyboard.press('Alt+ArrowUp')
  await isOrder('乙丙甲')
  assert.ok(await openGroup.evaluate((node) => node === document.activeElement))
  await page.getByRole('button', { name: '群組操作 丙標題', exact: true }).click()
  await page.getByRole('menuitem', { name: '下移', exact: true }).click()
  await isOrder('乙甲丙')
  // With a search on, the group dropped on decides the place among all of them.
  const search = page.getByRole('textbox', { name: '搜尋組件與欄位', exact: true })
  await search.fill('標題')
  await isOrder('甲丙')
  await dragOnto(groupRow('丙標題'), groupRow('甲標題'), 0.2, '.drop-before')
  await isOrder('丙甲')
  await search.fill('')
  await isOrder('乙丙甲')
  // A field dropped on a group still joins it, whichever half it is dropped on.
  const freeField = page.locator(`.palette-field[data-attribute-id="${subtitle}"]`)
  await dragOnto(freeField, groupRow('甲標題'), 0.2, '.is-drop-ok:not(.drop-before)')
  await freeField.waitFor({ state: 'detached' })
  await groupRow('甲標題').getByTitle('甲標題 · 群組，2 個欄位', { exact: true }).waitFor()
  await isOrder('乙丙甲')
  // A group dropped on the card is still added to it.
  const cells = page.locator('.editor-cell')
  const cellCount = await cells.count()
  for (let attempt = 0; attempt < 4 && (await cells.count()) === cellCount; attempt++) {
    await groupRow('甲標題').dragTo(page.locator('.react-grid-layout'), {
      targetPosition: { x: 90, y: 10 },
    })
    await cells
      .nth(cellCount)
      .waitFor({ timeout: 2000 })
      .catch(() => {})
  }
  assert.equal(await cells.count(), cellCount + 1)
  await isOrder('乙丙甲')
  await page.getByRole('button', { name: '復原', exact: true }).click()
  await page.waitForFunction(
    (count) => document.querySelectorAll('.editor-cell').length === count,
    cellCount
  )
  // The field window shows the same order and changes it the same way.
  await page.getByRole('button', { name: '更多欄位操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '管理全部欄位', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '管理欄位', exact: true })
  const managed = (name: string) =>
    manager
      .locator('.field-manager-group-block')
      .filter({ has: page.locator('.field-manager-group').getByText(name, { exact: true }) })
  await managed('乙來源').waitFor()
  await dragOnto(managed('乙來源'), managed('丙標題'), 0.8, '.drop-after')
  await isOrder('丙乙甲')
  assert.deepEqual(
    await manager.locator('.field-manager-group .field-manager-name').allInnerTexts(),
    ['丙標題', '乙來源', '甲標題']
  )
  await page.keyboard.press('Escape')
  await manager.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.editor-page').waitFor({ state: 'detached' })
  assert.deepEqual(
    await page.evaluate(async () =>
      (
        await window.media.request({ action: 'snapshot' })
      ).snapshot.projects[0].project!.fieldGroups!.map((group) => [
        group.name,
        group.memberIds.length,
      ])
    ),
    [
      ['丙標題', 1],
      ['乙來源', 1],
      ['甲標題', 2],
    ]
  )
  await openLayoutEditor(page)
  await page.locator('.editor-page').waitFor()
  await isOrder('丙乙甲')

  // A component with a display condition opens "顯示時機" by itself; it offers the enum's options.
  await page.locator('.editor-cell').nth(-2).click()
  assert.equal(
    await page.getByRole('button', { name: '顯示時機', exact: true }).getAttribute('aria-expanded'),
    'true'
  )
  const compare = page.getByRole('textbox', { name: '比較值', exact: true })
  await compare.waitFor()
  await compare.click()
  const options = await page.getByRole('option').allInnerTexts()
  assert.deepEqual(options, ['進行中', '已完成'], 'enum comparison offers the field options')
  await page.getByRole('option', { name: '已完成', exact: true }).click()

  // Rename from the palette row's "⋯" menu: duplicates are refused inline, a free name is applied.
  await page.getByRole('button', { name: '欄位操作 備註', exact: true }).click()
  await page.getByRole('menuitem', { name: '重新命名欄位', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '重新命名欄位', exact: true })
  await dialog.getByLabel('欄位名稱').fill('狀態')
  await dialog.getByText('已有同名欄位').waitFor()
  assert.equal(await dialog.getByRole('button', { name: '確認', exact: true }).isDisabled(), true)
  await dialog.getByLabel('欄位名稱').fill('作者')
  await dialog.getByRole('button', { name: '確認', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.palette-field').filter({ hasText: '作者' }).waitFor()
  assert.equal(await page.locator('.palette-field').filter({ hasText: '備註' }).count(), 0)

  // Rename also works from the inspector next to the bound field.
  await page.locator('.editor-cell').last().click()
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.getByRole('button', { name: '重新命名此欄位', exact: true }).click()
  await dialog.getByLabel('欄位名稱').fill('創作者')
  await dialog.getByRole('button', { name: '確認', exact: true }).click()
  await page.locator('.palette-field').filter({ hasText: '創作者' }).waitFor()

  // Text style, wrapping and number settings.
  await page.locator('.editor-cell').nth(-2).click()
  await page.getByRole('tab', { name: '樣式', exact: true }).click()
  const textCell = page.locator('.editor-cell').nth(-2)
  const size = () =>
    textCell
      .locator('span')
      .first()
      .evaluate((node) => parseFloat(getComputedStyle(node).fontSize))
  const before = await size()
  await page.getByRole('radiogroup', { name: '字級' }).getByText('大', { exact: true }).click()
  assert.ok((await size()) > before * 1.2, 'large text is bigger')
  // R-774: alignment is drawn; the names stay for the tooltip and a screen reader.
  const align = page.getByRole('radiogroup', { name: '對齊', exact: true })
  for (const name of ['左', '中', '右']) {
    assert.equal(await align.getByRole('radio', { name, exact: true }).count(), 1, name)
  }
  await align.locator('[data-value="center"]').click()
  assert.equal(await textCell.evaluate((node) => getComputedStyle(node).justifyContent), 'center')
  // R-774: short options stand beside their title; the five sizes go below it.
  const isBeside = (name: string) =>
    page
      .locator('.setting-row')
      .filter({ has: page.getByRole('radiogroup', { name, exact: true }) })
      .evaluate((row) => {
        const [title, control] = [...row.children].map((node) => node.getBoundingClientRect())
        return control.left >= title.right
      })
  assert.equal(await isBeside('行距'), true)
  assert.equal(await isBeside('字級'), false)
  // Wrapping applies to name, path and text cells; the folder name cell renders without data.
  await page
    .locator('.editor-cell')
    .filter({ has: page.locator('.cell-name') })
    .first()
    .click()
  await page
    .getByRole('radiogroup', { name: '內容溢出', exact: true })
    .getByText('換行', { exact: true })
    .click()
  assert.equal(
    await page
      .locator('.editor-cell .cell-name')
      .first()
      .evaluate((node) => getComputedStyle(node).whiteSpace),
    'pre-wrap'
  )
  // R-773: that setting belongs to the Text group: folded with it, named there when changed, and reset with it.
  const fitting = page.getByRole('radiogroup', { name: '內容溢出', exact: true })
  const textHead = page.locator('.editor-inspector').getByRole('button', { name: /^文字/ })
  await textHead.click()
  await fitting.waitFor({ state: 'hidden' })
  await page.locator('.style-section-summary', { hasText: '內容溢出' }).waitFor()
  await textHead.click()
  await fitting.waitFor()
  // R-774: three groups, and only the text is open at first.
  assert.deepEqual(
    await page
      .locator('.editor-inspector .style-section-toggle')
      .evaluateAll((nodes) =>
        nodes.slice(0, 3).map((node) => [node.textContent, node.getAttribute('aria-expanded')])
      ),
    [
      ['文字', 'true'],
      ['外框', 'false'],
      ['位置與大小', 'false'],
    ]
  )
  await page.getByRole('button', { name: '位置與大小', exact: true }).click()
  await page.getByLabel('寬度', { exact: true }).fill('6')
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLElement>('.editor-cell:has(.cell-name)')!.getBoundingClientRect()
        .width <
      document.querySelector<HTMLElement>('.react-grid-layout')!.getBoundingClientRect().width * 0.6
  )

  await page.locator('.editor-cell').last().click()
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.getByLabel('小數位數').fill('2')
  await page.getByLabel('單位文字').fill('分')
  await page.getByRole('radiogroup', { name: '單位位置' }).waitFor()

  // Greater/less conditions are offered for number fields only.
  await openMore()
  await page
    .getByRole('radiogroup', { name: '顯示時機', exact: true })
    .getByText('自訂條件', { exact: true })
    .click()
  await page.getByRole('textbox', { name: '顯示條件欄位' }).click()
  await page.getByRole('option', { name: '創作者', exact: true }).click()
  await page.getByRole('textbox', { name: '顯示條件', exact: true }).click()
  const operators = await page.getByRole('option').allInnerTexts()
  assert.ok(operators.includes('大於') && operators.includes('小於'))
  await page.keyboard.press('Escape')

  // Tabs switch between the groups of settings.
  await page.getByRole('tab', { name: '樣式', exact: true }).click()
  await page.getByLabel('文字顏色').waitFor()
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.getByLabel('文字顏色').waitFor({ state: 'hidden' })
  // R-789: the content comes from the side of its tab, quick clicks end on the last one chosen, and with less motion
  // it is simply there.
  const tabs = page.locator('.editor-inspector .inspector-tabs')
  const cameFrom = (value: string) =>
    tabs.evaluate(async (root, value) => {
      root.querySelector<HTMLElement>(`[role="tab"][data-value="${value}"]`)!.click()
      await new Promise(requestAnimationFrame)
      const view = root.querySelector(`.ui-slide-view[data-view="${value}"]`)!
      const effect = view.getAnimations()[0]?.effect as KeyframeEffect | undefined
      return effect?.getKeyframes()[0].transform
    }, value)
  const leftBehind = (value: string) => tabs.locator(`.ui-slide-view[data-view="${value}"]`)
  assert.equal(await cameFrom('style'), 'translateX(100%)')
  await leftBehind('content').waitFor({ state: 'detached' })
  assert.equal(await cameFrom('content'), 'translateX(-100%)')
  for (const name of ['樣式', '內容', '樣式', '內容']) {
    await tabs.getByRole('tab', { name, exact: true }).click()
  }
  await leftBehind('style').waitFor({ state: 'detached' })
  assert.equal(await tabs.locator('.ui-slide-view').count(), 1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await cameFrom('style'), undefined)
  assert.equal(await leftBehind('content').count(), 0)
  await tabs.getByRole('tab', { name: '內容', exact: true }).click()
  await page.emulateMedia({ reducedMotion: null })
  // R-774: no setting of the content tab has a frame of its own.
  await page.getByRole('radiogroup', { name: '顯示方式', exact: true }).waitFor()
  assert.equal(await page.locator('.editor-inspector .ui-card').count(), 0)

  // Clicking the empty canvas (or pressing Escape) deselects: the inspector shows the whole card.
  const area = (await page.locator('.canvas-wrap').boundingBox())!
  await page.mouse.click(area.x + area.width / 2, area.y + area.height - 10)
  await page.getByRole('heading', { name: '整張卡片', exact: true }).waitFor()
  await page.locator('.editor-cell').first().click()
  await page.getByRole('heading', { name: '整張卡片', exact: true }).waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await page.getByRole('heading', { name: '整張卡片', exact: true }).waitFor()

  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS field rename, enum condition options, inspector tabs. ' + root)
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
