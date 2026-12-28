import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { Project } from '../src/shared/model'

import {
  closeApp,
  launchApp,
  openLayoutEditor,
  removeTestRoot,
  reportFailure,
  resizeApp,
} from './support/app'
import { folderFile, projectFile, readFolder } from './support/files'
import { Library } from './support/library'
import { readJson } from './support/records'
import { testBase } from './support/test-base'

// The editor's "Your fields" section (source groups, not-yet-added rows, search, create from search, value filter,
// reference only), a field group shown by a text component (made from the row menu, a tags member converted, order
// changed in the opened group, saved) and the folder settings keeping 0 / false and a field being cleared visible.
// Folder records are never rewritten by the editor.
const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'editor-fields-ui-'))
const media = path.join(root, 'Library')
const child = path.join(media, 'B')
const local = path.join(root, 'local')
await fs.mkdir(child, { recursive: true })
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, { name: 'Fields', scanAll: true, depth: { mode: 'through', level: 1 } })
const project = library.snapshot().projects[0].project!
await library.saveProject({
  ...project,
  fieldBindings: [
    { alias: 'Note', attributeId: 'note', type: 'string' },
    { alias: 'Score', attributeId: 'score', type: 'number' },
    { alias: 'Flag', attributeId: 'flag', type: 'boolean' },
  ],
})
const rootRecord = await readFolder(media)
rootRecord.attributes = [
  { attributeId: 'note', key: 'Note', type: 'string', value: 'hello', source: 'manual' },
  { attributeId: 'score', key: 'Score', type: 'number', value: 0, source: 'manual' },
  { attributeId: 'flag', key: 'Flag', type: 'boolean', value: false, source: 'manual' },
  { attributeId: 'genre', key: 'Genre', type: 'tags', value: ['Action, RPG'], source: 'manual' },
  { attributeId: 'dlsite-title', key: 'TITLE', type: 'string', value: 'DL Root', source: 'manual' },
]
await fs.writeFile(folderFile(media), JSON.stringify(rootRecord))
await library.scan()
const childRecord = await readFolder(child)
childRecord.attributes = [
  { attributeId: 'steam-name', key: 'NAME', type: 'string', value: 'Steam B', source: 'manual' },
  { attributeId: 'genre', key: 'Genre', type: 'tags', value: ['Puzzle'], source: 'manual' },
]
await fs.writeFile(folderFile(child), JSON.stringify(childRecord))
await library.scan()
const records = async () =>
  Promise.all([fs.readFile(folderFile(media)), fs.readFile(folderFile(child))])
const originalRecords = await records()

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1500, height: 950 })
let passed = false
try {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.getByRole('button', { name: '開啟專案 Fields', exact: true }).first().click()
  await openLayoutEditor(page)
  await page.locator('.editor-page').waitFor()
  const fields = page.locator('.project-field-palette')
  const row = (name: string) =>
    fields.locator('.palette-field').filter({ has: page.getByText(name, { exact: true }) })
  const cells = () => page.locator('.editor-cell').count()

  // Fields are grouped by source in a fixed order: own fields first, then websites by name. A source with nothing
  // added starts folded, and fields not added yet fold into one line.
  const groups = await fields.locator('.field-source-group > summary').allInnerTexts()
  assert.deepEqual(
    groups.map((text) => text.split(/\s/)[0]),
    ['自建', 'DLsite', 'Steam']
  )
  const source = (name: string) =>
    fields
      .locator('.field-source-group')
      .filter({ has: page.locator('summary', { hasText: name }) })
  const unfold = async (name: string) => {
    await source(name).locator('summary').click()
    await source(name)
      .getByRole('button', { name: /個尚未加入$/ })
      .click()
  }
  assert.equal(await row('TITLE').count(), 0, 'folded until asked')
  await unfold('DLsite')
  // R-790: the arrow of an open source is turned down.
  await source('DLsite').locator('summary .ui-fold-arrow[data-open]').waitFor()
  await row('TITLE').getByText('尚未加入', { exact: true }).waitFor()
  assert.match((await row('Note').getAttribute('class'))!, /palette-field(?! is-unbound)/)

  // One search box matches field names and source names.
  const search = page.getByRole('textbox', { name: '搜尋組件與欄位', exact: true })
  await search.fill('Steam')
  assert.deepEqual(
    await fields.locator('.palette-field .palette-field-name').allInnerTexts(),
    ['NAME'],
    'searching a source name keeps only its fields'
  )
  // A search that finds no field offers to create it with that name.
  await search.fill('Zzz')
  await button('＋ 建立欄位「Zzz」').click()
  const form = page.getByRole('form', { name: '新增欄位' })
  assert.equal(await form.getByLabel('欄位名稱').inputValue(), 'Zzz')
  await form.getByRole('button', { name: '新增欄位', exact: true }).click()
  await form.waitFor({ state: 'hidden' })
  assert.equal(await search.inputValue(), '', 'the search is cleared after creating')
  await row('Zzz').waitFor()
  // An added field has no state mark in the left list; use counts are in Manage fields (R-229).
  assert.equal(await row('Zzz').locator('.palette-row-state').count(), 0)

  // R-550: the eye toggle turns into a bright "有值 ×" pill, replacing the separate hidden-count bar.
  await page.getByRole('textbox', { name: '使用真實資料預覽', exact: true }).click()
  await page.getByRole('option', { name: /^Library · / }).click()
  await button('只看有值').click()
  assert.equal(await button('只看有值').getAttribute('aria-pressed'), 'true')
  assert.equal(await row('NAME').count(), 0)
  assert.equal(await row('TITLE').count(), 1)
  await button('只看有值').click()
  assert.equal(await button('只看有值').getAttribute('aria-pressed'), 'false')

  // "Reference only" adds the field to the project without putting it on the card.
  const before = await cells()
  await button('欄位操作 TITLE').click()
  await page.getByRole('menuitem', { name: '只用到欄位', exact: true }).click()
  // A website field is added under its plain name and site (R-236).
  await row('名稱（DLsite）').waitFor()
  assert.equal(await row('名稱（DLsite）').getByText('尚未加入', { exact: true }).count(), 0)
  assert.equal(await cells(), before)

  // A double click on a not-yet-added field adds it and puts it on the card, selected.
  await unfold('Steam')
  await row('NAME').locator('.palette-row-main').dblclick()
  await page.waitForFunction(
    (n) => document.querySelectorAll('.editor-cell').length === n + 1,
    before
  )
  await row('NAME').getByText('尚未加入', { exact: true }).waitFor({ state: 'detached' })

  // Field group (R-226): NAME starts a group from its row menu, Genre (tags) joins it, and the selected component
  // shows the group. The preview shows the tags as text, from the first member with a value.
  const menuPath = async (row: string, ...items: string[]) => {
    await button('欄位操作 ' + row).click()
    for (const item of items.slice(0, -1)) {
      await page.getByRole('menuitem', { name: item, exact: true }).hover()
    }
    await page.getByRole('menuitem', { name: items.at(-1)!, exact: true }).click()
  }
  const groupName = 'NAME 群組'
  await menuPath('NAME', '加入群組', '新群組')
  await fields.getByRole('region', { name: '群組 ' + groupName, exact: true }).waitFor()
  await button('返回欄位清單').click()
  await source('自建')
    .getByRole('button', { name: /個尚未加入$/ })
    .click()
  await menuPath('Genre', '加入群組', groupName)
  assert.equal(await row('NAME').count(), 0, 'a grouped field moves into its group')
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await button('更換').click()
  await page.getByRole('option', { name: groupName, exact: true }).click()
  // One short line says what shows now and where it is in the order; "Edit group" opens the group on the left.
  await page.getByRole('status').filter({ hasText: '目前：Genre（第 2 個）' }).waitFor()
  await button('編輯群組').click()
  await fields.getByRole('region', { name: '群組 ' + groupName, exact: true }).waitFor()
  await button('返回欄位清單').click()
  const added = page.locator('.editor-cell.selected')
  await added.getByText('Action, RPG').waitFor()
  const cellId = await added.getAttribute('data-cell-id')
  // The opened group changes the order.
  await button('打開群組 ' + groupName).click()
  await button('成員操作 Genre').click()
  await page.getByRole('menuitem', { name: '上移', exact: true }).click()
  await fields
    .locator('.palette-member .palette-field-name')
    .first()
    .filter({ hasText: 'Genre' })
    .waitFor()
  // R-716: Ctrl+S while a name is being typed saves that name too, and the box keeps the focus.
  const nameBox = page.getByRole('textbox', { name: '群組名稱', exact: true })
  const savedNames = async () =>
    ((await readJson(projectFile(media, project.projectId))) as Project).fieldGroups?.map(
      (g) => g.name
    )
  for (const name of ['TYPED 群組', groupName]) {
    await nameBox.fill(name)
    await page.keyboard.press('Control+s')
    for (let wait = 0; !(await savedNames())?.includes(name); wait++) {
      assert.ok(wait < 50, 'the typed name is saved: ' + name)
      await page.waitForTimeout(100)
    }
    await page.waitForFunction(() => !document.querySelector('.editor-page [data-loading="true"]'))
    assert.ok(await nameBox.evaluate((box) => box === document.activeElement))
  }
  await button('返回欄位清單').click()

  await button('保存').click()
  await page.locator('.editor-page').waitFor({ state: 'hidden' })
  const saved = (await readJson(projectFile(media, project.projectId))) as Project
  const cell = saved.cells.find((c) => c.cellId === cellId)!
  const group = saved.fieldGroups!.find((g) => g.name === groupName)!
  assert.deepEqual(group.memberIds, ['genre', 'steam-name'])
  assert.equal(cell.groupId, group.groupId)
  assert.equal(cell.fallbackIds, undefined)
  assert.ok(saved.fieldBindings.some((f) => f.attributeId === 'genre'))
  assert.equal(
    saved.fieldBindings.find((f) => f.attributeId === 'dlsite-title')?.alias,
    '名稱（DLsite）'
  )
  assert.ok(saved.fieldBindings.some((f) => f.alias === 'Zzz'))
  assert.deepEqual(await records(), originalRecords, 'the editor never rewrites folder records')

  // Reopened, the component still shows the group.
  await openLayoutEditor(page)
  await page.locator(`.editor-cell[data-cell-id="${cellId}"]`).click()
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.getByText(`群組「${groupName}」`, { exact: true }).waitFor()

  // Field management window (R-225 / R-550): opened from the "⋯" menu on "你的欄位".
  await button('更多欄位操作').click()
  await page.getByRole('menuitem', { name: '管理全部欄位', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '管理欄位', exact: true })
  const managed = (name: string) =>
    manager
      .locator('.field-manager-list .field-manager-row')
      .filter({ has: page.getByText(name, { exact: true }) })
  // R-771: the group's members in its details look like the list's rows.
  const members = manager.locator('.field-group-members li')
  const member = (name: string) => members.filter({ has: page.getByText(name, { exact: true }) })
  const memberNames = () => members.locator('.field-manager-name').allInnerTexts()
  const nameEditor = (label: string) => manager.getByRole('textbox', { name: label, exact: true })
  const heading = (name: string) => manager.getByRole('heading', { name, exact: true })
  const search2 = manager.getByRole('textbox', { name: '搜尋欄位', exact: true })
  await search2.fill('DLsite')
  assert.equal(await manager.locator('.field-manager-row').count(), 1, 'search matches the source')
  await search2.fill('')
  await managed('Note').click()
  await heading('Note').waitFor()
  await manager.getByText('1 個資料夾有值，例如：hello').waitFor()
  await managed('Note').getByText('文字 · 使用 0 次', { exact: true }).waitFor()
  // Changing the purpose says what will happen first, and only happens after confirming (R-223).
  const changeTo = async (purpose: string) => {
    await manager.getByRole('button', { name: '改成…', exact: true }).click()
    await page.getByRole('menuitem', { name: purpose, exact: true }).click()
  }
  const confirm = manager.getByRole('button', { name: '確認改用途', exact: true })
  await changeTo('單選')
  await manager.getByText('選項：hello', { exact: true }).waitFor()
  await managed('Note').getByText('文字 · 使用 0 次', { exact: true }).waitFor()
  await confirm.click()
  await managed('Note').getByText('單選 · 使用 0 次', { exact: true }).waitFor()
  await manager.locator('.mantine-Pill-label').filter({ hasText: 'hello' }).waitFor()
  await managed('Zzz').click()
  await changeTo('多個值')
  await manager.getByText('卡片上的組件保留原本的呈現', { exact: true }).waitFor()
  await confirm.click()
  await managed('Zzz').getByText('多個值 · 使用 0 次', { exact: true }).waitFor()
  // A field sharing a group cannot become a choice from a list; the reason is shown. Grouped fields are listed in
  // their group, whose details open a member's own details.
  // R-770: the selected group lists its members below it; a member's details lead back to the group.
  const marked = manager.locator('.field-manager-row[aria-current="true"] .field-manager-name')
  const toGroup = manager.getByRole('button', { name: '返回群組「NAME 群組」', exact: true })
  assert.equal(await managed('Genre').count(), 0)
  await managed('NAME 群組').click()
  assert.deepEqual(await marked.allInnerTexts(), ['NAME 群組'])
  await managed('Genre').click()
  await heading('Genre').waitFor()
  assert.deepEqual(await marked.allInnerTexts(), ['Genre'])
  await toGroup.click()
  await heading('NAME 群組').waitFor()
  assert.deepEqual(await marked.allInnerTexts(), ['NAME 群組'])
  // R-771: the layouts are named in the details, members show their source, and no "0 folders have no value".
  const places = manager.locator('.field-detail-facts')
  await places.getByText('目前版面 1', { exact: true }).waitFor()
  await member('Genre').getByText('自建 · 2 個資料夾顯示這個', { exact: true }).waitFor()
  assert.equal(await manager.getByText(/個資料夾都沒有值/).count(), 0)
  // Members are reordered by dragging, or from their menu, which keeps the focus on the moved member.
  assert.deepEqual(await memberNames(), ['Genre', 'NAME'])
  // R-788: while dragging only a line says where the row will land; the rows move after the drop.
  await member('NAME').hover()
  await page.mouse.down()
  const target = (await member('Genre').boundingBox())!
  await page.mouse.move(target.x + 40, target.y + 4, { steps: 5 })
  await manager.locator('.field-group-members li.drop-before').waitFor({ timeout: 5000 })
  assert.deepEqual(await memberNames(), ['Genre', 'NAME'])
  await page.mouse.up()
  await members.first().getByText('NAME', { exact: true }).waitFor()
  assert.deepEqual(await memberNames(), ['NAME', 'Genre'])
  const more = member('NAME').getByRole('button', { name: '成員操作 NAME', exact: true })
  await more.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitem', { name: '下移', exact: true }).click()
  await members.last().getByText('NAME', { exact: true }).waitFor()
  assert.deepEqual(await memberNames(), ['Genre', 'NAME'])
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === '成員操作 NAME',
    undefined,
    { timeout: 5000 }
  )
  // A name is renamed where it is: a used name is refused with why, Escape keeps the old one without closing the
  // window, and leaving the box saves.
  const groupTitle = (name: string) =>
    manager.getByRole('button', { name: '重新命名群組 ' + name, exact: true })
  await groupTitle('NAME 群組').click()
  await nameEditor('群組名稱').fill('Zzz')
  await manager.getByText('群組名稱需為 1～100 字，且不可與欄位或其他群組重複').waitFor()
  await nameEditor('群組名稱').press('Enter')
  assert.equal(await nameEditor('群組名稱').count(), 1, 'a refused name stays in the box')
  await nameEditor('群組名稱').press('Escape')
  await heading('NAME 群組').waitFor()
  assert.ok(await groupTitle('NAME 群組').evaluate((e) => e === document.activeElement))
  await groupTitle('NAME 群組').click()
  await nameEditor('群組名稱').fill('Titles')
  await manager.getByText('成員與顯示來源', { exact: true }).click()
  await heading('Titles').waitFor()
  await managed('Titles').waitFor()
  await groupTitle('Titles').click()
  await nameEditor('群組名稱').fill('NAME 群組')
  await nameEditor('群組名稱').press('Enter')
  await heading('NAME 群組').waitFor()
  await member('NAME').locator('.field-manager-row').click()
  await heading('NAME').waitFor()
  assert.deepEqual(await marked.allInnerTexts(), ['NAME'])
  assert.equal(await managed('NAME').getAttribute('draggable'), 'false')
  await changeTo('單選')
  await manager.getByRole('alert').filter({ hasText: '群組' }).waitFor()
  assert.equal(await confirm.isDisabled(), true)
  await manager.getByRole('button', { name: '取消', exact: true }).click()
  // A new field is chosen by purpose and shown right away.
  await manager.getByRole('button', { name: '新增欄位', exact: true }).click()
  await form.getByLabel('欄位名稱').fill('Cast')
  await form.getByRole('radio', { name: /^多個值/ }).check()
  const optionInput = form.getByRole('textbox', { name: '選項', exact: true })
  assert.equal(await optionInput.count(), 0)
  await form.getByRole('radio', { name: /^單選/ }).check()
  // Options are tags: a comma (also full-width) or Enter makes one (R-229).
  await optionInput.pressSequentially('A,B，')
  await optionInput.fill('C')
  await optionInput.press('Enter')
  assert.deepEqual(await form.locator('.mantine-Pill-label').allInnerTexts(), ['A', 'B', 'C'])
  assert.equal(
    await form.getByRole('button', { name: '新增欄位', exact: true }).isDisabled(),
    false
  )
  await form.getByRole('radio', { name: /^多個值/ }).check()
  await form.getByRole('button', { name: '新增欄位', exact: true }).click()
  await heading('Cast').waitFor()
  await managed('Cast').getByText('多個值 · 使用 0 次', { exact: true }).waitFor()
  // With no values to take options from, they are typed in first.
  await changeTo('單選')
  assert.equal(await confirm.isDisabled(), true)
  const typedOption = manager.getByRole('textbox', { name: '還沒有可用的值，請先輸入選項' })
  await typedOption.fill('A')
  await typedOption.press('Enter')
  await manager.getByText('選項：A', { exact: true }).waitFor()
  await manager.getByRole('button', { name: '取消', exact: true }).click()
  // A click on the name renames the field there (R-771).
  const castTitle = manager.getByRole('button', { name: '重新命名欄位 Cast', exact: true })
  await castTitle.click()
  await nameEditor('欄位名稱').fill('Nope')
  await nameEditor('欄位名稱').press('Escape')
  await heading('Cast').waitFor()
  await castTitle.click()
  await nameEditor('欄位名稱').fill('Cast list')
  await nameEditor('欄位名稱').press('Enter')
  await heading('Cast list').waitFor()
  // A narrow window shows the list or the details, with a way back.
  await resizeApp(app, { width: 900, height: 950 })
  const list = manager.locator('.field-manager-list')
  await list.waitFor({ state: 'hidden' })
  await manager.getByRole('button', { name: '返回欄位清單', exact: true }).click()
  await list.waitFor()
  assert.equal(await manager.locator('.field-manager-detail').isVisible(), false)
  // A grouped field has only the way to its group; the group's details lead to the list.
  const toList = manager.getByRole('button', { name: '返回欄位清單', exact: true })
  await managed('NAME 群組').click()
  await member('NAME').locator('.field-manager-row').click()
  await heading('NAME').waitFor()
  assert.equal(await toList.count(), 0)
  await toGroup.click()
  await toList.click()
  await list.waitFor()
  // Members fold away with no selection (R-790).
  await managed('NAME').waitFor({ state: 'detached' })
  // A search lists the members it matches under their group.
  await search2.fill('Genre')
  await managed('Genre').waitFor()
  assert.equal(await managed('NAME').count(), 0)
  await search2.fill('')
  await resizeApp(app, { width: 1500, height: 950 })
  // "Used N times" counts every layout and lists them on hover (R-228); the details name them too (R-771).
  await managed('NAME 群組').getByText('使用 1 次', { exact: true }).hover()
  await page.getByRole('tooltip').filter({ hasText: '目前版面 1' }).waitFor()
  await managed('Zzz').click()
  await manager.locator('.field-detail-facts').getByText('使用 0 次', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await manager.waitFor({ state: 'hidden' })
  // The row's menu opens the same details directly.
  await button('欄位操作 Note').click()
  await page.getByRole('menuitem', { name: '欄位設定…', exact: true }).click()
  await heading('Note').waitFor()
  await page.keyboard.press('Escape')
  await manager.waitFor({ state: 'hidden' })
  await button('保存').click()
  await page.locator('.editor-page').waitFor({ state: 'hidden' })
  const typed = (await readJson(projectFile(media, project.projectId))) as Project
  const binding = (id: string) => typed.fieldBindings.find((f) => f.attributeId === id)!
  assert.equal(binding('note').type, 'enum')
  assert.deepEqual(binding('note').options, ['hello'])
  assert.equal(typed.fieldBindings.find((f) => f.alias === 'Zzz')!.type, 'tags')
  assert.equal(typed.fieldBindings.find((f) => f.alias === 'Cast list')!.type, 'tags')
  assert.equal(binding('steam-name').type, 'string')
  assert.deepEqual(
    await records(),
    originalRecords,
    'switching types does not rewrite folder records'
  )

  // Folder settings: 0 and false are values (shown without "show empty fields"); a field being cleared stays.
  await button('目前資料夾設定').click()
  const drawer = page.getByRole('region', { name: '資料夾設定 · Library', exact: true })
  await drawer.waitFor()
  const value = (name: string) =>
    drawer.getByRole('button', { name: '編輯 ' + name, exact: true }).locator('.field-row-value')
  // R-339: your own fields are always shown, above the websites' data.
  await drawer.getByRole('region', { name: '你的欄位', exact: true }).waitFor()
  assert.equal(await value('Score').innerText(), '0')
  assert.equal(await value('Flag').innerText(), '否')
  // A group lists its members together; this folder can choose the member it shows (saved in the project), and a
  // member without a value cannot be chosen.
  const groupBlock = drawer.getByRole('group', { name: groupName, exact: true })
  await groupBlock.getByText('顯示「Genre」').waitFor()
  // The group is one row until it is opened (R-726).
  assert.equal(await groupBlock.getByRole('textbox').count(), 0)
  await groupBlock.getByRole('button', { expanded: false }).click()
  await groupBlock.getByRole('textbox', { name: '這個資料夾顯示', exact: true }).click()
  assert.equal(
    await page
      .getByRole('option', { name: 'NAME', exact: true })
      .getAttribute('data-combobox-disabled'),
    'true'
  )
  await page.getByRole('option', { name: 'Genre', exact: true }).click()
  const chosenSource = async () =>
    ((await readJson(projectFile(media, project.projectId))) as Project).groupSources?.[
      rootRecord.folderId
    ]?.[group.groupId]
  for (let i = 0; i < 50 && (await chosenSource()) !== 'genre'; i++) await page.waitForTimeout(100)
  assert.equal(await chosenSource(), 'genre')
  // Note is now a choice field but this folder saved it as text: it is edited as text, with a note why.
  await drawer.getByRole('button', { name: '編輯 Note', exact: true }).click()
  await drawer.getByText('這個值是舊格式，保存時照舊格式存').waitFor()
  const note = drawer.getByRole('textbox', { name: 'Note', exact: true })
  await note.fill('')
  await page.waitForTimeout(200)
  assert.equal(await note.isVisible(), true, 'a field being cleared does not disappear')
  await note.press('Enter')
  assert.equal(await value('Note').innerText(), '未填')

  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS editor fields: source groups, not-added rows, search, create from search, value filter, reference only, field group (row menu, tags member, shown by a component, order, saved), folder chooses a group member, field manager (list and details, group members and the way back, search, purpose change with impact, refused change, new field by purpose, rename in place, member order by drag and menu, narrow view, layouts in the details, row menu); folder settings keep 0/false, a cleared field and the old-type note. ' +
      root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
