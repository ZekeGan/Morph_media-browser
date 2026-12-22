import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Cell } from '../src/shared/model'

import { modelProject } from './support/model-fixtures'
import { validateProject } from './support/records'

// R-511: the banner, logo and icon choices are gone, but a project saved with one still opens (shown as the cover).
test('an older image component set to an imported banner, logo or icon still validates', async () => {
  const base = modelProject()
  const image = (patch: Partial<Cell>): Cell => ({
    cellId: 'picture',
    kind: 'image',
    grid: { x: 0, y: 0, w: 4, h: 4 },
    style: { textColor: '#ffffff', backgroundColor: 'transparent' },
    ...patch,
  })
  const project = (cell: Cell) => ({
    ...base,
    layoutPresets: undefined,
    activeLayoutId: undefined,
    cells: [cell],
  })
  for (const imageRole of ['hero', 'logo', 'icon'] as const) {
    await assert.doesNotReject(() => validateProject(project(image({ imageRole }))))
  }
  await assert.rejects(() =>
    validateProject(project(image({ imageRole: 'screenshot' as Cell['imageRole'] })))
  )
  await assert.rejects(
    () => validateProject(project(image({ imageRole: 'hero', imageCover: true }))),
    'one fallback at a time'
  )
  await assert.rejects(() => validateProject(project(image({ imageRole: 'logo', imageIndex: 2 }))))
  await assert.rejects(() =>
    validateProject(project({ ...image({ imageRole: 'icon' }), kind: 'name' }))
  )
})
