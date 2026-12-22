import assert from 'node:assert/strict'
import { test } from 'node:test'

import { columnValue, fallbackColumns, sortRows } from '../src/shared/browse'
import { cellField, isFilled } from '../src/shared/cells'
import {
  addCommonFields,
  extremePreviewRow,
  rowCells,
  samplePreviewRow,
} from '../src/shared/layouts'
import { type Cell, fieldValue, type FolderRow, type Project } from '../src/shared/model'

import { fieldSource, fieldSourceGroups, rowFieldAttributes } from '../src/ui/editor/fieldSources'
import { modelProject } from './support/model-fixtures'
import { cellsWithoutField, validateProject } from './support/records'

const row = (values: Record<string, unknown>): FolderRow =>
  ({
    projectId: 'project',
    record: {
      attributes: Object.entries(values).map(([attributeId, value]) => ({ attributeId, value })),
      projectOverrides: {},
    },
  }) as unknown as FolderRow
const cell = (patch: Partial<Cell> = {}): Cell => ({
  cellId: 'c',
  kind: 'field-text',
  attributeId: 'steam',
  fallbackIds: ['dlsite', 'getchu'],
  grid: { x: 0, y: 0, w: 12, h: 1 },
  style: { textColor: '#ffffff', backgroundColor: 'transparent' },
  ...patch,
})

test('a field cell shows the first field in order that has a value', () => {
  const pick = (values: Record<string, unknown>) => cellField(cell(), row(values))
  assert.deepEqual(pick({ steam: 'S', dlsite: 'D' }), {
    attributeId: 'steam',
    value: 'S',
    index: 0,
  })
  assert.deepEqual(pick({ dlsite: 'D', getchu: 'G' }), {
    attributeId: 'dlsite',
    value: 'D',
    index: 1,
  })
  assert.equal(
    pick({ steam: '   ', getchu: 'G' }).attributeId,
    'getchu',
    'blank text counts as empty'
  )
  assert.equal(pick({ steam: '', dlsite: '' }).attributeId, 'steam', 'nothing set: the main field')
  assert.equal(pick({}).value, undefined)
  // Without fallbacks nothing changes.
  assert.equal(
    cellField(cell({ fallbackIds: undefined }), row({ dlsite: 'D' })).attributeId,
    'steam'
  )
  // Number zero and false are real values.
  assert.equal(cellField(cell(), row({ steam: 0, dlsite: 5 })).value, 0)
})

test('fallback fields are validated and follow field deletion', async () => {
  const base = modelProject()
  const project = (fallbackIds?: string[], extra: Project['fieldBindings'] = []) => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    fieldBindings: [...base.fieldBindings, ...extra],
    cells: [{ ...base.cells.find((c) => c.kind === 'field-text')!, fallbackIds }],
  })
  const other = { alias: 'OTHER', attributeId: 'other', type: 'string' }
  const count = { alias: 'COUNT', attributeId: 'count', type: 'number' }
  await assert.doesNotReject(() => validateProject(project(['other'], [other])))
  await assert.doesNotReject(() =>
    validateProject(project(['other'], [{ ...other, type: 'tags' }]))
  )
  await assert.rejects(() =>
    validateProject(project(['other'], [count, { ...other, type: 'number' }]))
  )
  await assert.rejects(() => validateProject(project(['missing'], [other])), /備用欄位/)
  await assert.rejects(
    () => validateProject(project(['title'], [other])),
    'the main field cannot repeat'
  )
  await assert.rejects(() => validateProject(project(['other', 'other'], [other])), 'no duplicates')
  await assert.rejects(() => validateProject(project([], [other])), 'an empty list is not stored')

  // Deleting a field: the cell moves to its next field instead of vanishing; fallback entries are dropped.
  const full = cell()
  assert.deepEqual((await cellsWithoutField([full], 'steam'))[0].attributeId, 'dlsite')
  assert.deepEqual((await cellsWithoutField([full], 'steam'))[0].fallbackIds, ['getchu'])
  assert.deepEqual((await cellsWithoutField([full], 'dlsite'))[0].fallbackIds, ['getchu'])
  assert.equal(
    (await cellsWithoutField([cell({ fallbackIds: ['dlsite'] })], 'dlsite'))[0].fallbackIds,
    undefined
  )
  assert.equal((await cellsWithoutField([cell({ fallbackIds: undefined })], 'steam')).length, 0)
  assert.deepEqual(await cellsWithoutField([full], 'unrelated'), [full])
})

test('text and tags share fallback displays without changing source values', async () => {
  const values = { steam: ['甲, 工作室', '乙'], dlsite: '完整文字, 不拆分' }
  const original = row(values)
  const text = cell({ fallbackIds: ['dlsite'] })
  const tags = cell({ kind: 'field-tags', attributeId: 'dlsite', fallbackIds: ['steam'] })
  assert.equal(cellField(text, original).value, '甲, 工作室, 乙')
  assert.deepEqual(cellField(tags, original).value, ['完整文字, 不拆分'])
  assert.deepEqual(fieldValue(original, 'steam'), values.steam)
  assert.equal(fieldValue(original, 'dlsite'), values.dlsite)
  assert.equal(columnValue({ cells: [text] } as Project, original, 'cell:c'), '甲, 工作室, 乙')
  assert.equal(isFilled(['', '  ']), false)
  assert.equal(cellField(text, row({ steam: ['  ', '  '] })).value, undefined)
  assert.deepEqual(cellField(tags, row({ dlsite: '  ', steam: [] })).value, [])
  assert.equal(isFilled(0), true)
  assert.equal(isFilled(false), true)
  assert.equal(cellField(text, row({ steam: ['  '], dlsite: '備用' })).attributeId, 'dlsite')
  const base = modelProject()
  const project = {
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    fieldBindings: [
      { alias: '文字', attributeId: 'dlsite', type: 'string' },
      { alias: '標籤', attributeId: 'steam', type: 'tags' },
    ],
    cells: [text],
  }
  await validateProject(project)
  await assert.rejects(
    () => validateProject({ ...project, cells: [{ ...text, attributeId: 'missing' }] }),
    /備用欄位/
  )
  await assert.rejects(
    () =>
      validateProject({
        ...project,
        fieldBindings: project.fieldBindings.map((f) =>
          f.attributeId === 'steam' ? { ...f, type: 'number' } : f
        ),
      }),
    /備用欄位/
  )
  await validateProject({ ...project, cells: [tags] })
  const promoted = await cellsWithoutField([tags], 'dlsite')
  await validateProject({ ...project, cells: promoted })
  assert.deepEqual(cellField(promoted[0], original).value, values.steam)
})

test('field website identity survives manual editing and stays separate from private scope', () => {
  const attributes = rowFieldAttributes([
    {
      projectId: 'project',
      record: {
        attributes: [
          {
            attributeId: 'dlsite-artist',
            key: 'ARTIST',
            type: 'string',
            value: '手填',
            source: 'manual',
          },
        ],
        projectOverrides: {
          project: [
            {
              attributeId: 'steam-developers',
              key: 'DEVELOPERS',
              type: 'tags',
              value: ['工作室'],
              source: 'manual',
            },
          ],
        },
      },
    },
  ])
  assert.equal(fieldSource('dlsite-artist', attributes), 'DLsite')
  assert.equal(fieldSource('steam-developers', attributes), 'Steam')
  assert.equal(fieldSourceGroups(attributes, attributes).length, 2)
  assert.equal(fieldSource('manual-id'), fieldSource('other-manual-id'))
})

test('launch cells validate their fallback actions', async () => {
  const base = modelProject()
  const launch = (patch: Partial<Cell>) => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    cells: [
      {
        ...cell({ kind: 'game-launch', attributeId: undefined, fallbackIds: undefined }),
        ...patch,
      },
    ],
  })
  await assert.doesNotReject(() => validateProject(launch({ fallbackActionIds: ['le'] })))
  await assert.doesNotReject(() =>
    validateProject(launch({ actionId: 'a', fallbackActionIds: ['le'] }))
  )
  await assert.rejects(() => validateProject(launch({ fallbackActionIds: [] })))
  await assert.rejects(() => validateProject(launch({ actionId: 'le', fallbackActionIds: ['le'] })))
  await assert.rejects(() => validateProject(launch({ fallbackActionIds: ['le', 'le'] })))
  await assert.rejects(() =>
    validateProject({ ...launch({}), cells: [cell({ fallbackActionIds: ['le'] })] })
  )
})

test('only long text and tag cells can scroll', async () => {
  const base = modelProject()
  const withCell = (c: Cell) => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    fieldBindings: [...base.fieldBindings, { alias: 'TAGS', attributeId: 'steam', type: 'tags' }],
    cells: [c],
  })
  await assert.doesNotReject(() =>
    validateProject(withCell(cell({ kind: 'field-tags', fallbackIds: undefined, scroll: true })))
  )
  await assert.rejects(() =>
    validateProject(
      withCell(
        cell({ kind: 'open-folder', attributeId: undefined, fallbackIds: undefined, scroll: true })
      )
    )
  )
  await assert.rejects(() =>
    validateProject(
      withCell({
        ...cell({ kind: 'field-tags', fallbackIds: undefined }),
        scroll: 1 as unknown as boolean,
      })
    )
  )
})

test('growMax is a bounded option for tall-content kinds and excludes scroll (R-398)', async () => {
  const base = modelProject()
  const withCell = (c: Cell) => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    cells: [c],
  })
  const text = (patch: Partial<Cell>) => cell({ fallbackIds: undefined, ...patch })
  await assert.doesNotReject(() => validateProject(withCell(text({ growMax: 3 }))))
  await assert.doesNotReject(() => validateProject(withCell(text({ growMax: 20 }))))
  for (const growMax of [0, 21, 1.5, '3']) {
    await assert.rejects(() => validateProject(withCell(text({ growMax: growMax as number }))))
  }
  await assert.rejects(() => validateProject(withCell(text({ growMax: 2, scroll: true }))))
  await assert.rejects(() =>
    validateProject(
      withCell(
        cell({ kind: 'open-folder', attributeId: undefined, fallbackIds: undefined, growMax: 2 })
      )
    )
  )
})

test('optional text, box and colour styles are validated', async () => {
  const base = modelProject()
  const withStyle = (style: Record<string, unknown>, patch: Record<string, unknown> = {}) => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    cells: [
      {
        ...base.cells.find((c) => c.kind === 'name')!,
        style: { textColor: '#ffffff', backgroundColor: 'transparent', ...style },
        ...patch,
      },
    ],
  })
  await assert.doesNotReject(() =>
    validateProject(
      withStyle({
        fontSize: 'xlarge',
        weight: 'bold',
        italic: true,
        underline: true,
        strike: false,
        valign: 'bottom',
        lineHeight: 'loose',
        letterSpacing: 'wide',
        padding: 'roomy',
        radius: 'large',
        borderColor: '#3fb68b',
        borderWidth: 'thick',
        opacity: 'faint',
      })
    )
  )
  await assert.doesNotReject(() => validateProject(withStyle({ padding: 'none' })))
  for (const bad of [
    { fontSize: 'huge' },
    { weight: 'heavy' },
    { italic: 'yes' },
    { valign: 'middle' },
    { padding: 'huge' },
    { radius: 'round' },
    { borderColor: 'green' },
    { borderWidth: 'wide' },
    { opacity: 0.5 },
  ]) {
    await assert.rejects(() => validateProject(withStyle(bad)), JSON.stringify(bad))
  }
  // Tag styles only belong to tag cells.
  await assert.rejects(() => validateProject(withStyle({}, { tagColors: 'namespace' })))
  await assert.rejects(() => validateProject(withStyle({}, { tagPrefix: false })))
  // Choice colours: only enum fields, only listed options, only hex colours.
  const choice = (optionColors: unknown, type = 'enum') => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    fieldBindings: [
      ...base.fieldBindings,
      { alias: 'S', attributeId: 's', type, options: ['A', 'B'], optionColors },
    ],
  })
  await assert.doesNotReject(() => validateProject(choice({ A: '#2f9e44' })))
  await assert.rejects(() => validateProject(choice({ C: '#2f9e44' })), 'unknown option')
  await assert.rejects(() => validateProject(choice({ A: 'green' })), 'not hex')
  await assert.rejects(() => validateProject(choice({ A: '#2f9e44' }, 'string')), 'not an enum')
})

test('a folder takes the layout set for its kind unless it picks its own', () => {
  const project = {
    ...modelProject(),
    layoutPresets: [
      { id: 'a', name: 'A', cells: [] },
      { id: 'b', name: 'B', cells: [cell({ cellId: 'only-b' })] },
    ],
    activeLayoutId: 'a',
    cells: [],
    layoutRules: { card: { types: { book: 'b' } } },
  } as Project
  const folder = (kind?: string, folderId = 'f1') =>
    ({
      projectId: 'project',
      record: { folderId, attributes: [], projectOverrides: {}, details: kind ? { kind } : {} },
    }) as unknown as FolderRow
  assert.deepEqual(
    rowCells(project, folder('book')).map((c) => c.cellId),
    ['only-b']
  )
  assert.deepEqual(rowCells(project, folder('media')), [])
  assert.deepEqual(
    rowCells(
      { ...project, layoutRules: { card: { types: { book: 'b' }, folders: { f1: 'a' } } } },
      folder('book')
    ),
    []
  )
})

test('common fields are added with matching cells, skipping names already in use', async () => {
  const names = { rating: '評分', tags: '標籤', status: '狀態', statuses: ['a', 'b'], note: '備註' }
  const base = { ...modelProject(), fieldBindings: [], cells: [] } as unknown as Project
  const next = addCommonFields(base, names)
  assert.deepEqual(
    next.fieldBindings.map((f) => f.alias),
    ['評分', '標籤', '狀態', '備註']
  )
  assert.deepEqual(
    next.cells.map((c) => c.kind),
    ['field-number', 'field-tags', 'field-enum', 'field-text']
  )
  assert.deepEqual(
    next.cells.map((c) => c.grid.y),
    [0, 1, 2, 3]
  )
  assert.ok(next.cells.every((c, i) => c.attributeId === next.fieldBindings[i].attributeId))
  assert.deepEqual(next.fieldBindings[2].options, ['a', 'b'])
  await validateProject(next)
  const again = addCommonFields({ ...next, cells: [] } as Project, names)
  assert.equal(again.fieldBindings.length, 4, 'existing names are not duplicated')
  assert.equal(again.cells.length, 0)
})

test('a component with fallback fields gets a table column that shows and sorts by its first filled field', () => {
  const project: Project = {
    ...modelProject(),
    cells: [cell(), cell({ cellId: 'plain', fallbackIds: undefined })],
  }
  assert.deepEqual(fallbackColumns(project), [{ id: 'cell:c', attributeId: 'steam' }])
  const rows = [
    { ...row({ dlsite: 'B title' }), rowId: 'b', name: 'b' },
    { ...row({ steam: 'A title' }), rowId: 'a', name: 'a' },
    { ...row({}), rowId: 'z', name: 'z' },
  ] as FolderRow[]
  assert.equal(columnValue(project, rows[0], 'cell:c'), 'B title', 'falls back to DLsite')
  assert.equal(
    columnValue(project, rows[1], 'steam'),
    'A title',
    'plain field columns are unchanged'
  )
  const sorted = sortRows(rows, { field: 'cell:c', asc: true }, 'en', (r, id) =>
    columnValue(project, r, id)
  )
  assert.deepEqual(
    sorted.map((r) => r.rowId),
    ['a', 'b', 'z'],
    'an empty chain goes last'
  )
})

test("the editor preview can use each field's longest or shortest value across folders", () => {
  const fields = [
    { attributeId: 'title', alias: 'Title', type: 'string' },
    { attributeId: 'tags', alias: 'Tags', type: 'tags' },
  ] as Project['fieldBindings']
  const make = (name: string, values: Record<string, unknown>) =>
    ({ ...row(values), rowId: name, name, path: 'C:/lib/' + name }) as FolderRow
  const rows = [
    make('a', { title: 'Short', tags: ['x', 'y', 'z'] }),
    make('a much longer folder', { title: 'A very long title indeed', tags: ['x'] }),
    make('c', { title: '' }),
  ]
  const longest = extremePreviewRow(rows, fields, 'longest')!
  assert.equal(fieldValue(longest, 'title'), 'A very long title indeed')
  assert.deepEqual(fieldValue(longest, 'tags'), ['x', 'y', 'z'])
  assert.equal(longest.name, 'a much longer folder')
  const shortest = extremePreviewRow(rows, fields, 'shortest')!
  assert.equal(fieldValue(shortest, 'title'), 'Short', 'an empty value is never the shortest')
  assert.deepEqual(fieldValue(shortest, 'tags'), ['x'])
  assert.equal(shortest.name, 'a')
})

test('the sample preview keeps real values and fills fields without data by type (R-230)', () => {
  const fields = [
    { attributeId: 'title', alias: 'Title', type: 'string' },
    { attributeId: 'tags', alias: 'Tags', type: 'tags' },
    { attributeId: 'state', alias: 'State', type: 'enum', options: ['Done', 'Todo'] },
    { attributeId: 'score', alias: 'Score', type: 'number' },
  ] as Project['fieldBindings']
  const make = (name: string, values: Record<string, unknown>) =>
    ({ ...row(values), rowId: name, name, path: 'C:/lib/' + name }) as FolderRow
  const rows = [make('a', { title: '' }), make('b', { title: 'Real' })]
  const sample = samplePreviewRow(rows, fields, { string: 'Sample', tags: ['t'], number: 4 })!
  assert.equal(fieldValue(sample, 'title'), 'Real', 'a real value from any folder wins')
  assert.deepEqual(fieldValue(sample, 'tags'), ['t'])
  assert.equal(fieldValue(sample, 'state'), 'Done', 'a choice shows its first option')
  assert.equal(fieldValue(sample, 'score'), 4)
  assert.equal(sample.name, 'a')
  // In a group, a sample never hides a member's real value, and only the first member gets one.
  const grouped = samplePreviewRow(
    rows,
    [...fields, { attributeId: 'other', alias: 'Other', type: 'string' }],
    { string: 'Sample' },
    [
      { groupId: 'g', name: 'G', memberIds: ['other', 'title'] },
      { groupId: 'h', name: 'H', memberIds: ['tags', 'score'] },
    ]
  )!
  assert.equal(fieldValue(grouped, 'other'), undefined)
  assert.equal(fieldValue(grouped, 'title'), 'Real')
  assert.equal(fieldValue(grouped, 'score'), undefined)
})
