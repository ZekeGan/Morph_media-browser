import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Cell } from '../src/shared/model'
import { FORMAT_VERSION } from '../src/shared/upgrade'

import { bleedStyle, cellColors } from '../src/ui/cells/cellStyle'
import { buildStarterCells, duplicateCell, removeCell } from '../src/ui/editor/editorOps'
import { validateProject } from './support/modelValidation'

const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
const mk = (
  id: string,
  kind: Cell['kind'],
  grid: Cell['grid'],
  more: Partial<Cell> = {}
): Cell => ({
  cellId: id,
  kind,
  grid,
  style,
  ...more,
})

test('R-576: duplicateCell places copy below last row and enforces limits; removeCell filters by id', () => {
  const cells = [
    mk('a', 'name', { x: 0, y: 0, w: 12, h: 2 }),
    mk('b', 'path', { x: 0, y: 2, w: 12, h: 1 }),
  ]
  const dup = duplicateCell(cells, 'a', () => 'c')
  assert.ok(!('error' in dup))
  assert.equal(dup.cells.length, 3)
  assert.equal(dup.added.cellId, 'c')
  assert.deepEqual(dup.added.grid, { x: 0, y: 3, w: 12, h: 2 })
  assert.deepEqual(
    removeCell(dup.cells, 'b').map((c) => c.cellId),
    ['a', 'c']
  )

  const fifty = Array.from({ length: 50 }, (_, i) =>
    mk('c' + i, 'name', { x: 0, y: i, w: 12, h: 1 })
  )
  assert.deepEqual(duplicateCell(fifty, 'c0'), { error: 'limit' })
  const tall = [mk('t', 'image', { x: 0, y: 98, w: 12, h: 2 })]
  assert.deepEqual(duplicateCell(tall, 't'), { error: 'overflow' })
  assert.equal(buildStarterCells('game', () => 'id').length, 3)
  assert.equal(buildStarterCells('simple', () => 'id').length, 3)
})

test('R-574: bleedStyle applies negative card margins on touched edges and padding none produces 0px', () => {
  const topBanner = mk('img', 'image', { x: 0, y: 0, w: 12, h: 4 }, { imageBleed: true })
  assert.deepEqual(bleedStyle(topBanner, 0, 4, 6), {
    padding: '0px',
    marginTop: '-14px',
    marginLeft: '-14px',
    marginRight: '-14px',
  })
  assert.deepEqual(bleedStyle(topBanner, 0, 4, 4), {
    padding: '0px',
    marginTop: '-14px',
    marginLeft: '-14px',
    marginRight: '-14px',
    marginBottom: '-14px',
  })
  const plain = mk(
    't',
    'name',
    { x: 0, y: 4, w: 12, h: 1 },
    { style: { ...style, padding: 'none' } }
  )
  assert.equal(cellColors(plain).padding, '0px')
  assert.equal(bleedStyle(plain, 0, 1, 1), undefined)

  validateProject({
    kind: 'media-viewer.project',
    schemaVersion: FORMAT_VERSION.project,
    projectId: 'p1',
    rootFolderId: 'r1',
    revision: 1,
    name: 'Test',
    depth: { mode: 'through', level: 1 },
    fieldBindings: [],
    cells: [topBanner, plain],
    list: { itemsPerRow: 3, pageSize: 20 },
    excludedRelativePaths: [],
  })
})
