// R-700: what a change of one folder leaves is what a scan would find, and coming back to the window scans only when
// something changed on the disk.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { type FolderRow, type Snapshot } from '../src/shared/model'

import { folderFile, readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { testFolder } from './support/workspace'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

async function collection(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await testFolder(t, 'rescan')
  const media = path.join(root, 'Media')
  // A project inside another one: the same folders belong to both.
  const inner = path.join(media, 'Inner')
  for (const name of ['A', 'B/C', 'Inner/D/E', 'Inner/F']) {
    await fs.mkdir(path.join(media, name), { recursive: true })
  }
  const events: { active: boolean }[] = []
  const lib = new Library(path.join(root, 'local'), (progress) => events.push(progress), false)
  await lib.init()
  await lib.create(media, { name: 'Outer', depth: { mode: 'through', level: 4 } })
  await lib.create(inner, { name: 'Inner', depth: { mode: 'through', level: 3 } })
  // Making the records changed the folders; after this one nothing is new.
  await lib.scan()
  const scanned = async (work: () => Promise<unknown>) => {
    events.length = 0
    await work()
    return events.length > 0
  }
  const comeBack = () => scanned(() => lib.rescan())
  const row = (name: string): FolderRow => lib.snapshot().rows.find((row) => row.name === name)!
  return { root, media, inner, lib, scanned, comeBack, row }
}

const plain = ({ generation: _, ...snapshot }: Snapshot) => snapshot

test('R-700: a change of one folder needs no scan and leaves what a scan finds', async (t) => {
  const { root, lib, scanned, comeBack, row } = await collection(t)
  const picture = path.join(root, 'picture.png')
  await fs.writeFile(picture, png)
  const project = lib.snapshot().projects[0].project!
  const attributeId = 'note'
  const next = {
    ...project,
    fieldBindings: [
      ...project.fieldBindings,
      { ...project.fieldBindings[0], attributeId, alias: 'note', type: 'string' as const },
    ],
  }
  await lib.saveProject(next)
  await lib.rescan()
  const revision = (name: string) => row(name).record!.revision
  const steps: [string, () => Promise<unknown>][] = [
    ['values', () => lib.saveValues(row('E').rowId, revision('E'), { [attributeId]: 'text' })],
    ['picture', () => lib.addImage(row('E').rowId, revision('E'), picture)],
    [
      'picture removed',
      () => lib.deleteImage(row('E').rowId, revision('E'), row('E').record!.assets.at(-1)!.assetId),
    ],
    ['kind', () => lib.edit(row('A').rowId, revision('A'), { action: 'folderKind', kind: 'book' })],
  ]
  for (const [name, step] of steps) {
    assert.equal(await scanned(step), false, `${name}: no scan`)
    const after = plain(lib.snapshot())
    assert.equal(await comeBack(), false, `${name}: the own change is no news when coming back`)
    assert.deepEqual(plain(await lib.scan()), after, `${name}: as a scan finds it`)
  }
  // Both projects have the folder, and both show the change.
  const both = lib.snapshot().rows.filter((row) => row.name === 'E')
  assert.equal(both.length, 2)
  for (const row of both) assert.equal(row.record!.attributes[0].value, 'text')
})

test('R-700: coming back scans after a change on the disk and only then', async (t) => {
  const { media, inner, lib, comeBack, row } = await collection(t)
  assert.equal(await comeBack(), false, 'nothing changed')
  const names = () =>
    lib
      .snapshot()
      .rows.map((row) => row.name)
      .sort()

  await fs.mkdir(path.join(inner, 'New'))
  assert.equal(await comeBack(), true, 'a new folder')
  assert.equal(names().filter((name) => name === 'New').length, 2)
  // The record made for it changed the folder once more.
  await comeBack()
  assert.equal(await comeBack(), false)

  await fs.rename(path.join(media, 'A'), path.join(media, 'Renamed'))
  assert.equal(await comeBack(), true, 'a renamed folder')
  assert.ok(names().includes('Renamed') && !names().includes('A'))

  await fs.rm(path.join(media, 'B', 'C'), { recursive: true })
  assert.equal(await comeBack(), true, 'a removed folder')
  assert.ok(!names().includes('C'))

  await fs.writeFile(path.join(inner, 'F', 'page.png'), png)
  assert.equal(await comeBack(), true, 'a new file')

  const record = await readFolder(path.join(inner, 'F'))
  record.attributes = [
    { attributeId: 'x', key: 'x', type: 'string', value: 'from elsewhere', source: 'manual' },
  ]
  await saveFolder(path.join(inner, 'F'), record, record.revision)
  assert.equal(await comeBack(), true, 'a record written by another program')
  assert.equal(row('F').record!.attributes[0].value, 'from elsewhere')
  assert.equal(await comeBack(), false)

  // Protection changed by another program: opening the folder and changing it do not hide that from the next return.
  const elsewhere = await readFolder(path.join(inner, 'F'))
  elsewhere.details = {
    ...(elsewhere.details ?? { schemaVersion: 1 }),
    boundary: { state: 'root', engines: [], evidence: [] },
  }
  await saveFolder(path.join(inner, 'F'), elsewhere, elsewhere.revision)
  await lib.visit(row('F').rowId)
  await lib.editNow(row('F').rowId, { action: 'folderKinds', kind: 'game' })
  assert.equal(await comeBack(), true, 'another protection')
  for (const each of lib.snapshot().rows.filter((row) => row.name === 'F')) {
    assert.equal(each.boundary?.state, 'root')
  }
  await comeBack()
  assert.equal(await comeBack(), false)

  // A folder below the scanned depth is known once it was opened.
  const deep = path.join(inner, 'D', 'E', 'Deep')
  await fs.mkdir(deep)
  await comeBack()
  await lib.visit(row('E').rowId)
  assert.ok(lib.snapshot().structure!.some((row) => row.name === 'Deep'))
  assert.equal(await comeBack(), false)
  await fs.rm(deep, { recursive: true })
  assert.equal(await comeBack(), true, 'a folder removed below an opened one')

  // While something cannot be read, every return scans.
  const file = folderFile(path.join(media, 'Renamed'))
  const text = await fs.readFile(file)
  await fs.writeFile(file, '{')
  await fs.writeFile(`${file}.bak`, '{')
  assert.equal(await comeBack(), true)
  assert.equal(await comeBack(), true, 'a damaged record')
  await fs.writeFile(file, text)
  assert.equal(await comeBack(), true)
  assert.equal(await comeBack(), false, 'all is well again')
})
