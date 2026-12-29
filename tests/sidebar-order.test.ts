import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { applyOrder, type OrderCommand } from '../src/shared/sidebar-order'
import {
  projectStep,
  sectionIds,
  sectionProjects,
  type WorkspacePrefs,
} from '../src/shared/workspace'

import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

const ids = ['p1', 'p2', 'p3', 'p4']
const shown = (prefs: WorkspacePrefs) =>
  sectionIds(prefs).map((section) => [section, ...sectionProjects(ids, prefs, section)])

test('R-810: the order shown before it is saved is the one the backend answers with', async (t) => {
  await fs.mkdir(testBase, { recursive: true })
  const root = await fs.mkdtemp(path.join(testBase, 'sidebar-order-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const store = new WorkspaceStore(root)
  await store.init()
  await store.update({ action: 'createGroup', name: 'One' }, ids)
  let { prefs } = await store.update({ action: 'createGroup', name: 'Two' }, ids)
  const [one, two] = prefs.groups.map((group) => group.id)
  const commands: OrderCommand[] = [
    { action: 'moveProject', projectId: 'p3', groupId: null, beforeId: 'p1' },
    { action: 'moveProject', projectId: 'p1', groupId: one },
    { action: 'moveProject', projectId: 'p2', groupId: one, beforeId: 'p1' },
    { action: 'moveProject', projectId: 'p1', groupId: one, beforeId: 'p2' },
    { action: 'favorite', projectId: 'p4', value: true },
    { action: 'favorite', projectId: 'p2', value: true },
    { action: 'reorderProject', projectId: 'p2', sectionId: 'favorites', beforeId: 'p4' },
    { action: 'reorderSections', ids: [two, 'unclassified', one, 'favorites'] },
    { action: 'moveProject', projectId: 'p2', groupId: two },
    { action: 'moveProject', projectId: 'p2', groupId: null, beforeId: 'p4' },
  ]
  for (const command of commands) {
    const expected = applyOrder(prefs, ids, command)
    assert.notEqual(expected, prefs, JSON.stringify(command))
    // Applied once more on top of the answer, as while a later drop is still being saved, it changes nothing.
    prefs = (await store.update(command, ids)).prefs
    assert.deepEqual(shown(expected), shown(prefs), JSON.stringify(command))
    assert.deepEqual(shown(applyOrder(prefs, ids, command)), shown(prefs), JSON.stringify(command))
  }
  const refused: OrderCommand[] = [
    { action: 'moveProject', projectId: 'p1', groupId: 'missing' },
    { action: 'moveProject', projectId: 'p1', groupId: two, beforeId: 'p4' },
    { action: 'moveProject', projectId: 'unknown', groupId: null },
    { action: 'reorderProject', projectId: 'p1', sectionId: 'favorites' },
    { action: 'reorderSections', ids: [one, two] },
    { action: 'reorderSections', ids: [one, one, two, 'favorites'] },
  ]
  for (const command of refused) {
    assert.equal(applyOrder(prefs, ids, command), prefs, JSON.stringify(command))
    await assert.rejects(store.update(command, ids), JSON.stringify(command))
  }
})

test('R-822: which of two projects lies above the other in the sidebar', async (t) => {
  await fs.mkdir(testBase, { recursive: true })
  const root = await fs.mkdtemp(path.join(testBase, 'sidebar-step-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const store = new WorkspaceStore(root)
  await store.init()
  await store.update({ action: 'favorite', projectId: 'p4', value: true }, ids)
  const { prefs } = await store.update({ action: 'favorite', projectId: 'p2', value: true }, ids)
  const step = (from: string, to: string) => projectStep(ids, prefs, from, to)
  assert.equal(step('p1', 'p3'), 1)
  assert.equal(step('p3', 'p1'), -1)
  // Both are favorites as well; there they stand in the same order.
  assert.equal(step('p2', 'p4'), 1)
  // Only p4 is a favorite, but the section that holds both decides, not its place at the top.
  assert.equal(step('p3', 'p4'), 1)
  assert.equal(step('p1', 'p1'), 0)
  assert.equal(step('p1', 'gone'), 0)
})
