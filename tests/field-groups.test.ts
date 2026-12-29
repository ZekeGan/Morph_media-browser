import assert from 'node:assert/strict'
import { test } from 'node:test'

import { cellField, groupValue } from '../src/shared/cells'
import {
  addToGroup,
  bindCellToGroup,
  createGroup,
  dissolveGroup,
  freeGroupName,
  groupFromFallbacks,
  joinRefusal,
  moveGroup,
  removeFromGroup,
  renameGroup,
  reorderGroup,
  setGroupSource,
} from '../src/shared/fieldGroups'
import { type Cell, type FolderRow, type Project } from '../src/shared/model'

import { modelProject } from './support/model-fixtures'
import { readRecord, validateProject, withoutField } from './support/records'

const style = { textColor: '#ffffff', backgroundColor: 'transparent' }
const cell = (patch: Partial<Cell>): Cell => ({
  cellId: crypto.randomUUID(),
  kind: 'field-text',
  attributeId: 'steam',
  grid: { x: 0, y: 0, w: 12, h: 1 },
  style,
  ...patch,
})
const base = (cells: Cell[] = []): Project => ({
  ...modelProject(),
  fieldBindings: [
    { alias: 'Steam title', attributeId: 'steam', type: 'string' },
    { alias: 'DLsite title', attributeId: 'dlsite', type: 'string' },
    { alias: 'VNDB tags', attributeId: 'vndb', type: 'tags' },
    { alias: 'Rating', attributeId: 'rating', type: 'number' },
    { alias: 'Status', attributeId: 'status', type: 'enum', options: ['a'] },
  ],
  cells,
  layoutPresets: [{ id: 'preset', name: 'Default', cells: structuredClone(cells) }],
  activeLayoutId: 'preset',
})
const row = (values: Record<string, unknown>, folderId = 'folder-1'): FolderRow => ({
  rowId: folderId,
  path: 'C:/x',
  name: 'x',
  depth: 1,
  projectId: modelProject().projectId,
  stopped: false,
  duplicate: false,
  record: {
    kind: 'media-viewer.folder',
    schemaVersion: 2,
    folderId,
    revision: 1,
    attributes: Object.entries(values).map(([attributeId, value]) => ({
      attributeId,
      key: attributeId,
      type: typeof value === 'string' ? 'string' : 'tags',
      value,
      source: 'manual',
    })),
    projectOverrides: {},
    assets: [],
  },
})
const valid = async (p: Project) => {
  await validateProject(p)
  return p
}

test('a group shows its first member with a value, in order', async () => {
  const p = await valid(createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1'))
  const group = p.fieldGroups![0]
  assert.equal(groupValue(p, group, row({ dlsite: 'B' })).value, 'B')
  assert.equal(groupValue(p, group, row({ steam: 'A', dlsite: 'B' })).value, 'A')
  assert.equal(groupValue(p, group, row({ steam: '  ' })).attributeId, undefined)
  const shown = bindCellToGroup(cell({}), group)
  assert.equal(cellField(shown, row({ dlsite: 'B' }), p).value, 'B')
  assert.equal(cellField(shown, row({ dlsite: 'B' }), p).index, 1)
})

test('R-816: a group moves beside another one; its members and the cells stay', async () => {
  let p = base([cell({})])
  p = createGroup(p, ['status'], 'C', 'c')
  p = createGroup(p, ['rating'], 'B', 'b')
  p = await valid(createGroup(p, ['steam', 'dlsite'], 'A', 'a'))
  const order = (project: Project) => project.fieldGroups!.map((group) => group.groupId).join('')
  assert.equal(order(p), 'abc')
  assert.equal(order(moveGroup(p, 'a', 'c', true)), 'bca')
  assert.equal(order(moveGroup(p, 'a', 'c', false)), 'bac')
  assert.equal(order(moveGroup(p, 'c', 'a', false)), 'cab')
  assert.equal(order(moveGroup(p, 'c', 'a', true)), 'acb')
  assert.equal(moveGroup(p, 'a', 'missing', true), p)
  assert.equal(moveGroup(p, 'missing', 'a', true), p)
  assert.equal(moveGroup(p, 'a', 'a', true), p)
  const moved = await valid(moveGroup(p, 'a', 'c', true))
  assert.deepEqual(moved.fieldGroups![2], p.fieldGroups![0])
  assert.deepEqual(moved.cells, p.cells)
})

test('a folder can choose its member; an empty choice falls back to the order and says so', async () => {
  let p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  p = await valid(setGroupSource(p, 'folder-1', 'g1', 'dlsite'))
  const group = p.fieldGroups![0]
  assert.equal(groupValue(p, group, row({ steam: 'A', dlsite: 'B' })).value, 'B')
  const empty = groupValue(p, group, row({ steam: 'A' }))
  assert.equal(empty.value, 'A')
  assert.equal(empty.chosenEmpty, true)
  // Other folders keep the order.
  assert.equal(groupValue(p, group, row({ steam: 'A', dlsite: 'B' }, 'folder-2')).value, 'A')
  // Removing the chosen member clears the choice.
  p = await valid(removeFromGroup(p, 'dlsite'))
  assert.equal(p.groupSources, undefined)
  // Going back to the order removes the entry.
  p = setGroupSource(createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1'), 'f', 'g1', 'dlsite')
  assert.equal(setGroupSource(p, 'f', 'g1', undefined).groupSources, undefined)
})

test('joining checks type, size and membership; text and tags may share a group', async () => {
  const p = createGroup(base(), ['steam'], 'Title', 'g1')
  assert.equal(joinRefusal(p, { groupId: 'g1' }, 'rating'), 'type')
  assert.equal(joinRefusal(p, { groupId: 'g1' }, 'steam'), 'same')
  assert.equal(joinRefusal(p, { groupId: 'g1' }, 'vndb'), undefined)
  assert.equal(joinRefusal(p, { attributeId: 'status' }, 'steam'), 'type')
  assert.throws(() => addToGroup(p, 'g1', 'rating'), /type/)
  assert.throws(() => createGroup(p, ['rating', 'steam'], 'X', 'g2'), /type/)
  await valid(addToGroup(p, 'g1', 'vndb'))
})

test('a field belongs to one group: joining another moves it, and an emptied group is dissolved', async () => {
  let p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  p = createGroup(p, ['vndb'], 'Other', 'g2')
  p = await valid(addToGroup(p, 'g2', 'dlsite', 0))
  assert.deepEqual(p.fieldGroups!.find((g) => g.groupId === 'g2')!.memberIds, ['dlsite', 'vndb'])
  assert.deepEqual(p.fieldGroups!.find((g) => g.groupId === 'g1')!.memberIds, ['steam'])
  p = await valid(removeFromGroup(p, 'steam'))
  assert.equal(
    p.fieldGroups!.some((g) => g.groupId === 'g1'),
    false
  )
})

test('cells follow the group: removed member, last member and dissolving rebind to the first member', async () => {
  let p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  const group = p.fieldGroups![0]
  p = { ...p, cells: [bindCellToGroup(cell({}), group)] }
  p = { ...p, layoutPresets: [{ id: 'preset', name: 'Default', cells: structuredClone(p.cells) }] }
  await valid(p)
  // Removing the member the cell names moves it to the next one and keeps the group.
  let next = await valid(removeFromGroup(p, 'steam'))
  assert.equal(next.cells[0].groupId, 'g1')
  assert.equal(next.cells[0].attributeId, 'dlsite')
  // Removing the last member leaves the cell on that field.
  next = await valid(removeFromGroup(next, 'dlsite'))
  assert.equal(next.cells[0].groupId, undefined)
  assert.equal(next.cells[0].attributeId, 'dlsite')
  // Reordering then dissolving binds to the new first member, in every layout.
  next = await valid(dissolveGroup(reorderGroup(p, 'g1', ['dlsite', 'steam']), 'g1'))
  assert.equal(next.fieldGroups, undefined)
  assert.equal(next.cells[0].attributeId, 'dlsite')
  assert.equal(next.layoutPresets![0].cells[0].attributeId, 'dlsite')
})

test('group names are unique and differ from field names', () => {
  const p = createGroup(base(), ['steam'], 'Title', 'g1')
  assert.throws(() => createGroup(p, ['dlsite'], 'title', 'g2'), /name/)
  assert.throws(() => createGroup(p, ['dlsite'], 'Steam title', 'g2'), /name/)
  assert.throws(() => renameGroup(p, 'g1', ' '), /name/)
  assert.equal(renameGroup(p, 'g1', 'Game title').fieldGroups![0].name, 'Game title')
  assert.equal(freeGroupName(p, 'Title'), 'Title 2')
  assert.equal(freeGroupName(p, 'Steam title'), 'Steam title 2')
})

test('validation refuses broken groups', async () => {
  const p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  const bad = (patch: Partial<Project>) => assert.rejects(() => validateProject({ ...p, ...patch }))
  await bad({ fieldGroups: [{ groupId: 'g1', name: 'Title', memberIds: ['missing'] }] })
  await bad({ fieldGroups: [{ groupId: 'g1', name: 'Title', memberIds: ['steam', 'rating'] }] })
  await bad({
    fieldGroups: [
      { groupId: 'g1', name: 'Title', memberIds: ['steam'] },
      { groupId: 'g2', name: 'Other', memberIds: ['steam'] },
    ],
  })
  await bad({ fieldGroups: [{ groupId: 'g1', name: 'Rating', memberIds: ['steam'] }] })
  await bad({ groupSources: { f: { g1: 'rating' } } })
  await bad({ cells: [cell({ groupId: 'missing' })] })
  await bad({ cells: [cell({ groupId: 'g1', attributeId: 'rating', kind: 'field-number' })] })
  await bad({ cells: [cell({ groupId: 'g1', fallbackIds: ['dlsite'] })] })
  await bad({ fieldGroups: undefined, groupSources: { f: { g1: 'steam' } } })
})

test('an older component with fallbacks becomes a group in the same order', async () => {
  const old = cell({ attributeId: 'steam', fallbackIds: ['dlsite'] })
  const p = await valid(groupFromFallbacks(base([old]), old.cellId, 'Title', 'g1'))
  assert.deepEqual(p.fieldGroups![0].memberIds, ['steam', 'dlsite'])
  assert.equal(p.cells[0].groupId, 'g1')
  assert.equal(p.cells[0].fallbackIds, undefined)
  assert.equal(p.layoutPresets![0].cells[0].groupId, 'g1')
})

test('deleting a field takes it out of its group; cells keep showing the group', async () => {
  let p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  p = {
    ...p,
    cells: [bindCellToGroup(cell({}), p.fieldGroups![0])],
    layoutPresets: undefined,
    activeLayoutId: undefined,
  }
  p = setGroupSource(p, 'f', 'g1', 'steam')
  const next = await valid(await withoutField(p, 'steam'))
  assert.deepEqual(next.fieldGroups![0].memberIds, ['dlsite'])
  assert.equal(next.cells[0].attributeId, 'dlsite')
  assert.equal(next.groupSources, undefined)
  // Deleting the only member dissolves the group and the cell showing it goes too.
  const gone = await valid(await withoutField(next, 'dlsite'))
  assert.equal(gone.fieldGroups, undefined)
  assert.equal(gone.cells.length, 0)
})

test('a saved search on a dissolved group searches its first member', async () => {
  let p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  p = {
    ...p,
    savedSearches: [
      {
        id: 's',
        name: 'S',
        query: 'Title:x',
        queryAst: {
          version: 1,
          groups: [[{ field: 'g1', type: 'string', value: 'x', exclude: false }]],
        },
      },
    ],
  }
  const next = await valid(dissolveGroup(p, 'g1'))
  assert.equal(next.savedSearches![0].queryAst!.groups[0][0].field, 'steam')
})

test('a field sharing a group cannot become a choice field', async () => {
  const { switchTextType } = await import('../src/ui/editor/fieldTypes')
  const p = createGroup(base(), ['steam', 'dlsite'], 'Title', 'g1')
  assert.deepEqual(switchTextType(p, 'steam', 'enum', []), { error: 'group' })
  // Alone in its group it may.
  const alone = createGroup(base(), ['steam'], 'Title', 'g1')
  assert.ok('project' in switchTextType(alone, 'steam', 'enum', ['a']))
})

test('a project an older version changed is settled on reading instead of refused', async () => {
  const p = createGroup(base(), ['steam', 'dlsite', 'vndb'], 'Title', 'g1')
  const group = p.fieldGroups![0]
  // An older version deleted "steam", renamed a field to the group's name and kept a choice for the deleted member.
  const old: Project = {
    ...p,
    fieldBindings: p.fieldBindings
      .filter((f) => f.attributeId !== 'steam')
      .map((f) => (f.attributeId === 'rating' ? { ...f, alias: 'Title' } : f)),
    cells: [bindCellToGroup(cell({}), group)],
    layoutPresets: undefined,
    activeLayoutId: undefined,
    groupSources: { f: { g1: 'steam' }, h: { g1: 'vndb' } },
  }
  await assert.rejects(() => validateProject(old))
  const read = await valid(await readRecord<Project>(old))
  assert.deepEqual(read.fieldGroups![0].memberIds, ['dlsite', 'vndb'])
  assert.equal(read.fieldGroups![0].name, 'Title 2')
  assert.equal(read.cells[0].attributeId, 'dlsite')
  assert.deepEqual(read.groupSources, { h: { g1: 'vndb' } })
  // With every member gone, the group and its cells' group binding go.
  const empty = await readRecord<Project>({
    ...old,
    fieldBindings: old.fieldBindings.filter((f) => !['dlsite', 'vndb'].includes(f.attributeId)),
    groupSources: undefined,
  })
  assert.equal(empty.fieldGroups, undefined)
  assert.equal(empty.cells[0].groupId, undefined)
})

test('a component must be able to show its group type', async () => {
  const p = createGroup(base(), ['steam'], 'Title', 'g1')
  await assert.rejects(() =>
    validateProject({ ...p, cells: [cell({ kind: 'field-number', groupId: 'g1' })] })
  )
  await valid({ ...p, cells: [cell({ kind: 'field-tags', groupId: 'g1' })] })
})
