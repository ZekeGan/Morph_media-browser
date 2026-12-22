import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Project } from '../src/shared/model'
import { isNewerFormat } from '../src/shared/upgrade'

import { modelDetails, modelFolder, modelProject } from './support/model-fixtures'
import { readRecord, rule, validateDetails, validateProject } from './support/records'

const reject = (check: (value: unknown) => Promise<unknown>, value: unknown, message: string) =>
  assert.rejects(check(value), { message })

test('portable validation accepts representative records without changing values or schema', async () => {
  for (const [check, value] of [
    [validateProject, modelProject()],
    [validateDetails, modelDetails()],
  ] as const) {
    const before = structuredClone(value)
    await check(value)
    assert.deepEqual(value, before)
    assert.equal(value.schemaVersion, check === validateDetails ? 1 : 4)
    // Data a newer version wrote is reported as such, never as damaged.
    await assert.rejects(check({ ...value, schemaVersion: value.schemaVersion + 1 }), isNewerFormat)
    await reject(
      check,
      { ...value, schemaVersion: 0 },
      check === validateProject ? '專案設定不合法或版本不支援' : '內容設定不合法'
    )
  }
})

test('folder identity, duplicate attributes and portable asset paths reject invalid input', async () => {
  const message = '記錄損壞、版本不支援或不屬於本程式；原檔保留'
  const refused = (value: unknown) => assert.rejects(readRecord(value), { message })
  assert.deepEqual(await readRecord(modelFolder()), modelFolder())
  await refused({ ...modelFolder(), schemaVersion: 0 })
  await assert.rejects(readRecord({ ...modelFolder(), schemaVersion: 3 }), isNewerFormat)
  for (const folderId of ['', '__proto__', 'constructor', 'prototype', 'a'.repeat(101)]) {
    await refused({ ...modelFolder(), folderId })
  }
  const folder = modelFolder()
  await refused({ ...folder, attributes: [folder.attributes[0], folder.attributes[0]] })
  for (const relativePath of [
    '../cover.png',
    '/assets/cover.png',
    'C:/cover.png',
    'assets\\cover.png',
    'assets/cover.exe',
  ]) {
    await refused({ ...folder, assets: [{ ...folder.assets[0], relativePath }] })
  }
  await readRecord({ ...folder, projectOverrides: { another: folder.attributes } })
  await refused({ ...folder, projectOverrides: JSON.parse('{"__proto__":[]}') })
})

test('CELL bounds, required field bindings, aliases and overlap keep distinct failures', async () => {
  const project = {
    ...modelProject(),
    layoutPresets: undefined,
    activeLayoutId: undefined,
  }
  const cell = project.cells[0]
  for (const grid of [
    { x: -1, y: 0, w: 1, h: 1 },
    { x: 0, y: 0.5, w: 1, h: 1 },
    { x: 11, y: 0, w: 2, h: 1 },
    { x: 0, y: 99, w: 1, h: 2 },
  ]) {
    await reject(
      validateProject,
      { ...project, cells: [{ ...cell, grid }] },
      '專案設定不合法或版本不支援'
    )
  }
  await assert.doesNotReject(() =>
    validateProject({ ...project, cells: [{ ...cell, grid: { x: 11, y: 99, w: 1, h: 1 } }] })
  )
  await reject(
    validateProject,
    { ...project, cells: [{ ...cell, kind: 'field-text', attributeId: undefined }] },
    '專案設定不合法或版本不支援'
  )
  await assert.doesNotReject(() =>
    validateProject({ ...project, cells: [{ ...cell, kind: 'image', attributeId: undefined }] })
  )
  await reject(
    validateProject,
    {
      ...project,
      fieldBindings: [
        project.fieldBindings[0],
        { alias: 'title', attributeId: 'another', type: 'string' },
      ],
    },
    '組件 ID 或欄位別名重複'
  )
  await reject(
    validateProject,
    { ...project, cells: [cell, { ...cell, cellId: 'another' }] },
    '組件不能重疊'
  )
  await reject(validateProject, { ...project, cells: [cell, cell] }, '組件 ID 或欄位別名重複')
})

test('optional project rules preserve CARD limits, presets and first error ordering', async () => {
  const project = modelProject()
  await assert.doesNotReject(() =>
    validateProject({ ...project, cardView: { mode: 'single', level: 51 } })
  )
  await reject(
    validateProject,
    { ...project, cardView: { mode: 'single', level: 'all' } },
    'CARD 顯示範圍不合法'
  )
  await reject(validateProject, { ...project, activeLayoutId: 'missing' }, '使用中的外觀不存在')
  await reject(validateProject, { ...project, layoutPresets: undefined }, '外觀清單不存在')
  await reject(validateProject, { ...project, panelPresetId: 'missing' }, '詳情預設版面不存在')
  await reject(
    validateProject,
    { ...project, savedSearches: Array.from({ length: 101 }, () => project.savedSearches![0]) },
    '常用搜尋不合法'
  )
})

test('subtitle, playback and launch validation retain numeric and path boundaries', async () => {
  const details = modelDetails()
  const playback = details.playback!.video
  for (const time of [NaN, Infinity, -1, 1e9]) {
    await reject(
      validateDetails,
      { ...details, playback: { video: { ...playback, time } } },
      '播放設定不合法'
    )
  }
  const settings = playback.settings!.sub
  for (const patch of [
    { offset: Infinity },
    { offset: 86400.1 },
    { size: 9 },
    { size: 80.1 },
    { bottom: 81 },
    { encoding: 'unknown' },
    { color: 'red' },
  ]) {
    await reject(
      validateDetails,
      {
        ...details,
        playback: { video: { ...playback, settings: { sub: { ...settings, ...patch } } } },
      },
      '播放設定不合法'
    )
  }
  await assert.doesNotReject(() =>
    validateDetails({
      ...details,
      playback: {
        video: {
          time: 1e9 - 1,
          settings: { sub: { ...settings, offset: -86400, size: 80, bottom: 80 } },
        },
      },
    })
  )
  for (const bad of [
    { time: Number.NaN, settings: { sub: settings } },
    { time: 0, settings: { sub: { ...settings, offset: Number.NaN } } },
    { time: 0, settings: { sub: { ...settings, bottom: Number.NaN } } },
    { time: 0, settings: { sub: { ...settings, bottom: Number.POSITIVE_INFINITY } } },
  ]) {
    await reject(validateDetails, { ...details, playback: { v1: bad } }, '播放設定不合法')
  }
  await reject(
    validateDetails,
    { ...details, targets: { play: { ...details.targets!.play, path: '../outside.exe' } } },
    '任務設定不合法'
  )
  await reject(
    validateDetails,
    { ...details, targets: { play: { ...details.targets!.play, args: ['bad\0argument'] } } },
    '任務設定不合法'
  )
  await reject(
    validateDetails,
    {
      ...details,
      subtitles: [{ id: 'sub', name: 'sub', relativePath: 'subtitles/../outside.srt' }],
    },
    '字幕記錄不合法'
  )
  await reject(validateDetails, { ...details, reading: { page: -1 } }, '閱讀設定不合法')
  // R-414: a webtoon column may be as narrow as 10%.
  await assert.doesNotReject(() => validateDetails({ ...details, reading: { webtoonWidth: 10 } }))
  await reject(validateDetails, { ...details, reading: { webtoonWidth: 9 } }, '閱讀設定不合法')
})

test('validation preserves existing optional null compatibility and rejected input values', async () => {
  const legacy = {
    schemaVersion: 1,
    boundary: null,
    reading: null,
    targets: null,
    subtitles: null,
    playback: null,
  }
  const before = structuredClone(legacy)
  await validateDetails(legacy)
  assert.deepEqual(legacy, before)
})

test('image fit is limited to image cells and valid values', async () => {
  const project = modelProject()
  const cell = {
    cellId: 'fit-cell',
    kind: 'image' as const,
    imageFit: 'cover' as const,
    grid: { x: 0, y: 9, w: 12, h: 3 },
    style: { textColor: '#e4e6e8', backgroundColor: 'transparent' },
  }
  project.cells.push(cell)
  await assert.doesNotReject(() => validateProject(project))
  for (const imageFit of ['contain', 'cover', 'blur'] as const) {
    await assert.doesNotReject(() =>
      validateProject({ ...project, cells: [...project.cells.slice(0, -1), { ...cell, imageFit }] })
    )
  }
  await reject(
    validateProject,
    { ...project, cells: [...project.cells.slice(0, -1), { ...cell, imageFit: 'stretch' }] },
    '專案設定不合法或版本不支援'
  )
  await reject(
    validateProject,
    {
      ...project,
      cells: [...project.cells.slice(0, -1), { ...cell, kind: 'name', imageFit: 'cover' }],
    },
    '專案設定不合法或版本不支援'
  )
})

test('group cells were removed: they are invalid, and older saved projects load without them', async () => {
  const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
  const old = modelProject()
  old.cells.push({
    cellId: 'group-1',
    kind: 'group',
    grid: { x: 0, y: 8, w: 12, h: 3 },
    style,
    cells: [
      { cellId: 'a', kind: 'static-text', text: 'a', grid: { x: 0, y: 0, w: 12, h: 1 }, style },
    ],
  } as never)
  await reject(validateProject, old, '專案設定不合法或版本不支援')
  const loaded = await rule<Project>('withoutGroupCells', old)
  await assert.doesNotReject(() => validateProject(loaded))
  assert.equal(
    loaded.cells.some((c) => c.cellId === 'group-1' || c.cellId === 'a'),
    false
  )
  assert.equal(
    old.cells.some((c) => c.cellId === 'group-1'),
    true
  )
})

test('cell presentation extras are limited to the kinds that use them', async () => {
  const withCell = (extra: Record<string, unknown>, kind = 'field-number') => {
    const project = modelProject()
    project.fieldBindings.push({ alias: 'N', attributeId: 'n-field', type: 'number' })
    project.cells.push({
      cellId: 'extra',
      kind,
      attributeId: kind.startsWith('field-') ? 'n-field' : undefined,
      grid: { x: 0, y: 9, w: 12, h: 1 },
      style: { textColor: '#e4e6e8', backgroundColor: 'transparent' },
      ...extra,
    } as never)
    return project
  }
  const bad = '專案設定不合法或版本不支援'
  await assert.doesNotReject(() =>
    validateProject(withCell({ unit: '分', unitPosition: 'prefix', decimals: 2 }))
  )
  await reject(validateProject, withCell({ decimals: 7 }), bad)
  await reject(validateProject, withCell({ unit: 'x'.repeat(21) }), bad)
  await reject(validateProject, withCell({ unitPosition: 'left' }), bad)
  await reject(validateProject, withCell({ unit: '分' }, 'static-text'), bad)
  await assert.doesNotReject(() => validateProject(withCell({ wrap: true }, 'name')))
  await reject(validateProject, withCell({ wrap: true }), bad)
  const styled = (style: Record<string, unknown>) =>
    withCell({ style: { textColor: '#e4e6e8', backgroundColor: 'transparent', ...style } })
  await assert.doesNotReject(() => validateProject(styled({ fontSize: 'large', align: 'center' })))
  await reject(validateProject, styled({ fontSize: 'huge' }), bad)
  await reject(validateProject, styled({ align: 'justify' }), bad)
})

test('greater/less display conditions need a number or date field and a value of that type', async () => {
  const build = (type: string, value: unknown, operator = 'gt') => {
    const project = modelProject()
    project.fieldBindings.push({ alias: 'M', attributeId: 'metric', type } as never)
    project.cells.push({
      cellId: 'cond',
      kind: 'static-text',
      text: 'x',
      grid: { x: 0, y: 9, w: 12, h: 1 },
      style: { textColor: '#e4e6e8', backgroundColor: 'transparent' },
      condition: { attributeId: 'metric', operator, value },
    } as never)
    return project
  }
  await assert.doesNotReject(() => validateProject(build('number', 3)))
  await assert.doesNotReject(() => validateProject(build('date', '2026-01-31', 'lt')))
  await reject(validateProject, build('string', 'a'), '組件顯示條件不合法')
  await reject(validateProject, build('boolean', true), '組件顯示條件不合法')
  await reject(validateProject, build('date', 'not a date'), '組件顯示條件不合法')
  await reject(validateProject, build('number', 'three'), '組件顯示條件不合法')
})

test('shortcut targets stay inside the game folder, take no arguments, and launch cells name a valid action', async () => {
  const details = modelDetails()
  const shortcut = (extra: Record<string, unknown>) => ({
    ...details,
    targets: {
      le: { kind: 'shortcut', path: 'Game - LE.lnk', relative: true, args: [], ...extra },
    },
  })
  await assert.doesNotReject(() => validateDetails(shortcut({}) as never))
  await assert.doesNotReject(() => validateDetails(shortcut({ path: 'Store.url' }) as never))
  for (const bad of [
    { path: 'Game.exe' },
    { path: 'sub/Game.lnk' },
    { path: '..\\Game.lnk' },
    { relative: false, path: 'D:\\Game.lnk' },
    { args: ['--x'] },
  ]) {
    await assert.rejects(() => validateDetails(shortcut(bad) as never), Error, JSON.stringify(bad))
  }

  const project = modelProject()
  const launch = {
    cellId: 'launch',
    kind: 'game-launch' as const,
    grid: { x: 0, y: 9, w: 6, h: 1 },
    style: { textColor: '#e4e6e8', backgroundColor: 'transparent' },
  }
  project.cells.push({ ...launch, actionId: 'le' })
  await assert.doesNotReject(() => validateProject(project))
  await reject(
    validateProject,
    { ...project, cells: [...project.cells.slice(0, -1), { ...launch, actionId: 'bad id!' }] },
    '專案設定不合法或版本不支援'
  )
  await reject(
    validateProject,
    {
      ...project,
      cells: [...project.cells.slice(0, -1), { ...launch, kind: 'name', actionId: 'le' }],
    },
    '專案設定不合法或版本不支援'
  )
  await assert.doesNotReject(() =>
    validateProject({
      ...project,
      actionTemplates: [{ id: 'le', label: 'LE', kind: 'shortcut', color: '#123456' }],
    })
  )
})

test('a project keeps named styles; bad, duplicate or too many styles are rejected', async () => {
  const style = { textColor: '#ffffff', backgroundColor: 'transparent', weight: 'bold' as const }
  const project = (stylePresets: unknown) => ({ ...modelProject(), stylePresets })
  await validateProject(project([{ id: 'a', name: 'Title', style }]))
  await validateProject(project(undefined))
  for (const bad of [
    [
      { id: 'a', name: 'Title', style },
      { id: 'b', name: ' title ', style },
    ],
    [{ id: 'a', name: 'Title', style: { ...style, textColor: 'red' } }],
    [{ id: 'a', name: '   ', style }],
    Array.from({ length: 21 }, (_, i) => ({ id: 'p' + i, name: 'S' + i, style })),
  ]) {
    await assert.rejects(() => validateProject(project(bad)), /自訂樣式不合法或名稱重複/)
  }
})
