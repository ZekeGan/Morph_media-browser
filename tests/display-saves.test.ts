import assert from 'node:assert/strict'
import test from 'node:test'

import type { Project, Request, Response, Snapshot } from '../src/shared/model'

import { markTransform } from '../src/ui/common/slidingMark'
import { DisplaySaves } from '../src/ui/displaySaves'

const works = { mode: 'multi', level: 'all', works: true } as const
const steps = { mode: 'single', level: 1, works: false } as const
const list = { itemsPerRow: 3, pageSize: 20 }
const firstProject = {
  projectId: 'p',
  revision: 5,
  name: 'First',
  cardView: steps,
  list,
} as unknown as Project

// Like the backend: refuses a project whose number is not the stored one.
function backend(stored: Project) {
  let generation = 0
  const log: string[] = []
  const snapshot = () =>
    ({
      projects: [{ projectId: 'p', root: '', project: structuredClone(stored) }],
      generation: ++generation,
    }) as unknown as Snapshot
  const request = async (asked: Request): Promise<Response> => {
    log.push(asked.action)
    await new Promise((done) => setTimeout(done, 5))
    if (asked.action === 'saveProject') {
      if (asked.project.revision !== stored.revision) throw new Error('版本衝突')
      stored = { ...structuredClone(asked.project), revision: stored.revision + 1 }
    }
    return { snapshot: snapshot() } as Response
  }
  return {
    log,
    request,
    snapshot,
    stored: () => stored,
    // Another window or program.
    changeOutside: (change: Partial<Project>) => {
      stored = { ...stored, ...change, revision: stored.revision + 1 }
    },
  }
}

function open() {
  const host = backend(structuredClone(firstProject))
  const saves = new DisplaySaves()
  saves.noteSnapshot(host.snapshot())
  const saveWhole = (project: Project) =>
    saves.runInTurn(async () => {
      const { snapshot } = await host.request({
        action: 'saveProject',
        project: saves.rebase(project),
      })
      saves.noteSnapshot(snapshot)
    })
  return { host, saves, saveWhole }
}

test('R-811: an edit made while the display is saved is neither refused nor lost', async () => {
  const { host, saves, saveWhole } = open()
  await Promise.all([
    saves.save('p', { cardView: works, list }, host.request),
    saveWhole({ ...firstProject, name: 'Renamed' }),
  ])
  assert.equal(host.stored().name, 'Renamed')
  assert.deepEqual(host.stored().cardView, works)
  assert.equal(host.stored().revision, 7)
})

test('R-811: a display save after another edit starts from the project that edit left', async () => {
  const { host, saves, saveWhole } = open()
  await Promise.all([
    saveWhole({ ...firstProject, name: 'Renamed' }),
    saves.save('p', { cardView: works, list }, host.request),
  ])
  assert.equal(host.stored().name, 'Renamed')
  assert.deepEqual(host.stored().cardView, works)
})

test('R-811: of quick display changes the last one stays, and an unchanged one writes nothing', async () => {
  const { host, saves } = open()
  await Promise.all([
    saves.save('p', { cardView: works, list }, host.request),
    saves.save('p', { cardView: steps, list }, host.request),
    saves.save('p', { cardView: works, list }, host.request),
    saves.save('p', { cardView: { ...works }, list: { ...list } }, host.request),
  ])
  assert.deepEqual(host.stored().cardView, works)
  assert.equal(host.log.length, 3)
})

test('R-811: a copy kept over several display saves is taken along, one from before another edit is not', async () => {
  const { host, saves, saveWhole } = open()
  await saves.save('p', { cardView: works, list }, host.request)
  await saves.save('p', { cardView: works, list: { ...list, itemsPerRow: 5 } }, host.request)
  const draft = saves.rebase(firstProject)
  assert.equal(draft.revision, 7)
  assert.equal(draft.list.itemsPerRow, 5)
  assert.equal(saves.rebase(draft), draft, 'nothing to do: the same object')
  await saveWhole({ ...draft, name: 'Renamed' })
  assert.equal(saves.rebase(draft), draft)
  await assert.rejects(saveWhole({ ...draft, name: 'Older' }), /衝突/)
  assert.equal(host.stored().name, 'Renamed')
})

test('R-811: a choice still waiting to be saved is known until it is saved', async () => {
  const { host, saves } = open()
  const first = saves.save('p', { cardView: works, list }, host.request)
  assert.deepEqual(saves.waitingFor('p')?.cardView, works)
  // The project was left and opened again: its next choice starts from the waiting one.
  const more = { ...saves.waitingFor('p')!, list: { ...list, itemsPerRow: 5 } }
  const second = saves.save('p', more, host.request)
  await first
  assert.equal(saves.waitingFor('p'), more, 'the newer one is still waiting')
  await second
  assert.equal(saves.waitingFor('p'), undefined)
  assert.deepEqual(host.stored().cardView, works)
  assert.equal(host.stored().list.itemsPerRow, 5)
  const failing = () => Promise.reject(new Error('disk'))
  await assert.rejects(saves.save('p', { cardView: steps, list }, failing), /disk/)
  assert.equal(saves.waitingFor('p'), undefined)
})

test('R-811: a project linked again from an older copy is not taken along by its former saves', async () => {
  const { host, saves } = open()
  await saves.save('p', { cardView: works, list }, host.request)
  saves.noteSnapshot({ projects: [] } as unknown as Snapshot)
  const searched = { ...firstProject, revision: 6, name: 'Searched' }
  const linked = { projects: [{ projectId: 'p', root: '', project: searched }] }
  saves.noteSnapshot(linked as unknown as Snapshot)
  assert.equal(saves.rebase(firstProject), firstProject)
})

test('R-811: a project changed outside the window keeps that change', async () => {
  const { host, saves } = open()
  host.changeOutside({ name: 'Outside' })
  await saves.save('p', { cardView: works, list }, host.request)
  assert.equal(host.stored().name, 'Outside')
  assert.deepEqual(host.stored().cardView, works)
})

test('R-811: a failed display save is reported and does not stop the next request', async () => {
  const { host, saves, saveWhole } = open()
  const failing = async (asked: Request) => {
    if (asked.action === 'saveProject') throw new Error('disk')
    return host.request(asked)
  }
  await assert.rejects(saves.save('p', { cardView: works, list }, failing), /disk/)
  await saveWhole({ ...firstProject, name: 'Renamed' })
  assert.equal(host.stored().name, 'Renamed')
})

test('R-811: the mark starts where it was drawn, across and down', () => {
  const place = { left: 40, middle: 15, width: 60, height: 24 }
  assert.equal(
    markTransform(place, { ...place, left: 100, width: 30 }),
    'translateX(-60px) translateY(0px) scaleX(2) scaleY(1)'
  )
  assert.equal(
    markTransform({ ...place, middle: 95, height: 48 }, place),
    'translateX(0px) translateY(80px) scaleX(1) scaleY(2)'
  )
})
