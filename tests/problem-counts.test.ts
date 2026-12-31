// R-832: the problems dialog lists a folder once, however many projects hold it.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { FolderRow, LinkedProject } from '../src/shared/model'

import { pendingCount, problemCount, problemItems } from '../src/ui/storage/problemCounts'

const NEWER = '資料來自較新版本的 M:orph'
const row = (projectId: string, path: string, more: Partial<FolderRow>) =>
  ({ rowId: projectId + path, projectId, path, name: path, ...more }) as FolderRow
const project = (projectId: string, root: string, error?: string) =>
  ({ projectId, root, error }) as LinkedProject
const shown = (items: { row: FolderRow; projectIds: string[] }[]) =>
  items.map((item) => [item.row.path, item.projectIds])

test('R-832: one entry for each folder, with every project that holds it, and counted once', () => {
  const candidate = {
    record: {} as FolderRow['record'],
    boundary: { state: 'candidate', engines: [], evidence: [] } as unknown as FolderRow['boundary'],
  }
  const each = (path: string, more: Partial<FolderRow>) =>
    ['a', 'b', 'c'].map((id) => row(id, path, more))
  const snapshot = {
    projects: [project('a', 'D:\\M'), project('b', 'D:\\M'), project('c', 'D:\\M\\in')],
    problems: [],
    rows: [
      ...each('D:\\M\\one', { duplicate: true, error: 'x' }),
      row('a', 'D:\\M\\two', { duplicate: true, error: 'x' }),
      ...each('D:\\M\\bad', { error: 'x' }),
      ...each('D:\\M\\off', { stopped: true }),
      ...each('D:\\M\\game', candidate),
      ...each('D:\\M\\fine', {}),
    ],
  }
  const items = problemItems(snapshot)
  const all = ['a', 'b', 'c']
  assert.deepEqual(shown(items.duplicates), [
    ['D:\\M\\one', all],
    ['D:\\M\\two', ['a']],
  ])
  assert.deepEqual(shown(items.broken), [['D:\\M\\bad', all]])
  assert.deepEqual(shown(items.stopped), [['D:\\M\\off', all]])
  assert.deepEqual(shown(items.candidates), [['D:\\M\\game', all]])
  assert.equal(problemCount(snapshot), 4)
  assert.equal(pendingCount(snapshot), 1)
})

test('R-832: a root folder of a newer version is listed once, also when an outer project holds it', () => {
  const items = problemItems({
    projects: [
      project('outer', 'D:\\M'),
      project('in', 'D:\\M\\in', NEWER),
      project('x', 'D:\\X', NEWER),
      project('y', 'D:\\X', NEWER),
    ],
    problems: [],
    rows: [row('outer', 'D:\\M\\in', { error: NEWER })],
  })
  assert.deepEqual(shown(items.newer), [['D:\\M\\in', ['outer', 'in']]])
  assert.deepEqual(
    items.newerProjects.map((projects) => projects.map((p) => p.projectId)),
    [['x', 'y']]
  )
})
