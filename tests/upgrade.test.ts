import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { detectFolderKind } from '../src/shared/kind'
import { plainMessage } from '../src/shared/message'
import { type Cell, type FolderRow, type Project } from '../src/shared/model'
import { classifyError, errorMessage } from '../src/shared/notifications'
import { isNewerFormat } from '../src/shared/upgrade'

import { ensureFolder, folderFile, readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { modelProject } from './support/model-fixtures'
import { FORMAT_VERSION, readJson, readRecord, validateProject } from './support/records'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

// A folder record as version 1 wrote it (R-387): shared values, a project's private values, fields this version does
// not know, and the combined audio/video kind set by hand.
const V1_FOLDER = path.resolve('tests', 'fixtures', 'folder-v1.json')
const v1Folder = async () => JSON.parse(await fs.readFile(V1_FOLDER, 'utf8'))

async function placeV1(dir: string) {
  await fs.mkdir(path.dirname(folderFile(dir)), { recursive: true })
  await fs.copyFile(V1_FOLDER, folderFile(dir))
  return fs.readFile(folderFile(dir), 'utf8')
}

async function sandbox(t: { after: (fn: () => Promise<void>) => void }, name: string) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, `${name}-`))
  t.after(async () => {
    const target = await fs.realpath(root)
    if (!target.startsWith(base + path.sep)) throw new Error('Unsafe test cleanup')
    await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return root
}

const raw = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'))

test('an older folder record is upgraded on read and written in the new format only on save', async (t) => {
  const root = await sandbox(t, 'upgrade-folder')
  const dir = path.join(root, 'A')
  const before = await placeV1(dir)
  await fs.writeFile(path.join(dir, 'clip.mp4'), 'ORIGINAL')
  const record = await readFolder(dir)
  assert.equal(record.schemaVersion, 2)
  assert.equal(record.details?.kind, undefined)
  assert.equal(record.details?.browseAs, 'work')
  assert.equal(await fs.readFile(folderFile(dir), 'utf8'), before, 'reading never writes')
  // A save that is refused leaves the v1 file as it was, with no backup made.
  await assert.rejects(saveFolder(dir, record, record.revision + 1))
  assert.equal(await fs.readFile(folderFile(dir), 'utf8'), before)
  await assert.rejects(fs.stat(folderFile(dir) + '.bak'), { code: 'ENOENT' })
  await saveFolder(dir, record, record.revision)
  const saved = await raw(folderFile(dir))
  assert.equal(saved.schemaVersion, 2)
  assert.equal('kind' in saved.details, false)
  assert.deepEqual(saved.futureNote, { kept: true })
  assert.equal(
    await fs.readFile(folderFile(dir) + '.bak', 'utf8'),
    before,
    'the v1 file stays as the backup'
  )
  // Every reader of the v1 backup sees the current format.
  assert.equal((await readRecord(await readJson(folderFile(dir) + '.bak'))).schemaVersion, 2)
  // The v1 backup is still usable after the upgrade.
  await fs.writeFile(folderFile(dir), '{broken')
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  await lib.create(root, { name: 'P', scanAll: true, depth: { mode: 'through', level: 2 } })
  const row = lib.snapshot().rows.find((one) => one.path === dir)!
  assert.ok(row.error)
  await lib.restore(row.rowId)
  assert.equal((await readFolder(dir)).folderId, record.folderId)
  assert.equal((await readFolder(dir)).schemaVersion, 2)
  assert.equal((await readFolder(dir)).details?.kind, undefined)
  assert.equal(await fs.readFile(path.join(dir, 'clip.mp4'), 'utf8'), 'ORIGINAL')
})

test('folder records v1 -> v2: the combined audio/video kind set by hand is dropped, the rest is kept (R-387)', async () => {
  const old = await v1Folder()
  const before = structuredClone(old)
  const next = await readRecord<Record<string, any>>(old)
  const { kind: _kind, ...details } = before.details
  assert.deepEqual(next, { ...before, schemaVersion: 2, details })
  assert.deepEqual(next.futureNote, { kept: true }, 'unknown fields stay')
  assert.deepEqual(next.details.futureDetail, [1, 2, 3])
  assert.equal(next.projectOverrides['fixture-project'][0].value, 'Private title')
  assert.deepEqual(await readRecord(next), next, 'upgrading again changes nothing')
  // With the manual choice gone, what the folder holds decides.
  const row = { record: next } as unknown as FolderRow
  const sample = { images: 0, videos: 0, audio: 0, total: 0 }
  assert.equal(detectFolderKind(row, { ...sample, videos: 2, total: 2 }).kind, 'video')
  assert.equal(detectFolderKind(row, { ...sample, audio: 9, total: 9 }).kind, 'music')
  assert.equal(detectFolderKind(row, { ...sample, total: 4 }).kind, 'general')
  // Every other manual kind, and a record without details, only gets the new version number.
  for (const kind of ['game', 'book', 'general']) {
    const record = { ...before, details: { ...before.details, kind } }
    assert.deepEqual(await readRecord(record), { ...record, schemaVersion: 2 })
  }
  const { details: _details, ...bare } = before
  assert.deepEqual(await readRecord(bare), { ...bare, schemaVersion: 2 })
  // A v2 record cannot carry the old kind.
  await assert.rejects(readRecord({ ...next, details: { ...next.details, kind: 'media' } }))
})

test('a scan reads a v1 folder record in the new format without rewriting it', async (t) => {
  const root = await sandbox(t, 'upgrade-scan-v1')
  const media = path.join(root, 'media')
  const album = path.join(media, 'Album')
  await fs.mkdir(album, { recursive: true })
  for (const name of ['01.mp3', '02.mp3', 'cover.jpg']) {
    await fs.writeFile(path.join(album, name), 'x')
  }
  const before = await placeV1(album)
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  await lib.create(media, { name: 'P', scanAll: true, depth: { mode: 'through', level: 2 } })
  const row = lib.snapshot().rows.find((r) => r.path === album)!
  assert.equal(row.error, undefined)
  assert.equal(row.record?.schemaVersion, 2)
  assert.deepEqual(detectFolderKind(row, row.contents), { kind: 'music', source: 'content' })
  assert.equal(await fs.readFile(folderFile(album), 'utf8'), before)
  assert.equal(await fs.readFile(path.join(album, '01.mp3'), 'utf8'), 'x')
})

test('a folder record from a newer version is read-only: not recreated, restored over or cleaned', async (t) => {
  const root = await sandbox(t, 'upgrade-newer')
  const dir = path.join(root, 'A')
  await fs.mkdir(dir)
  const inner = path.join(dir, 'Inner')
  await ensureFolder(dir, false)
  await fs.mkdir(inner)
  await ensureFolder(inner, false)
  const record = await readFolder(dir)
  await saveFolder(dir, record, record.revision)
  const newer = JSON.stringify({ ...(await raw(folderFile(dir))), schemaVersion: 3, future: 1 })
  await fs.writeFile(folderFile(dir), newer)
  await assert.rejects(readFolder(dir), isNewerFormat)
  await assert.rejects(ensureFolder(dir, false), isNewerFormat)
  await assert.rejects(saveFolder(dir, record, record.revision + 1), isNewerFormat)
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  const state = await lib.create(root, {
    name: 'P',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })
  await assert.rejects(lib.restore(state.rows.find((one) => one.path === dir)!.rowId))
  const tree = await lib.previewFullRemoval(state.projects[0].projectId)
  assert.ok(tree.paths.length)
  assert.ok(
    !tree.paths.some((file) => file.startsWith(dir + path.sep)),
    'nothing of a newer folder or below it is offered for clean-up'
  )
  assert.ok(tree.skipped.some((line) => line.includes('含較新版本的資料')))
  assert.equal(await fs.readFile(folderFile(dir), 'utf8'), newer)
})

test('a scan shows a newer folder as needing an update and leaves it as it is', async (t) => {
  const root = await sandbox(t, 'upgrade-scan')
  const media = path.join(root, 'media')
  await fs.mkdir(path.join(media, 'A', 'Inner'), { recursive: true })
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  await lib.create(media, { name: 'P', scanAll: true, depth: { mode: 'through', level: 3 } })
  const child = path.join(media, 'A')
  const newer = JSON.stringify({ ...(await raw(folderFile(child))), schemaVersion: 7 })
  await fs.writeFile(folderFile(child), newer)
  await fs.rm(path.join(media, 'A', 'Inner', '.morph'), { recursive: true, force: true })
  await lib.scan()
  const row = lib.snapshot().rows.find((r) => r.path === child)
  assert.ok(row && isNewerFormat(row.error))
  assert.ok(lib.snapshot().problems.some((p) => p.includes('含較新版本的資料，唯讀且不深入')))
  assert.equal(await fs.readFile(folderFile(child), 'utf8'), newer)
  await assert.rejects(fs.stat(path.join(media, 'A', 'Inner', '.morph')), {
    code: 'ENOENT',
  })
})

// Their upgrade at start-up: src-tauri/core/tests/files/own_files.rs.
test('app settings of a newer version are shown and never saved over', async (t) => {
  const root = await sandbox(t, 'upgrade-workspace')
  const first = new WorkspaceStore(root)
  await first.init()
  await first.update({ action: 'createGroup', name: 'G' }, [])
  const file = path.join(root, 'workspace-ui.json')
  const newer = JSON.stringify({ ...(await raw(file)), schemaVersion: 9 })
  await fs.writeFile(file, newer)
  const blocked = new WorkspaceStore(root)
  await blocked.init()
  assert.equal(
    plainMessage((await blocked.read([])).error!),
    '這份應用程式設定來自較新版本的 M:orph（格式 v9，這個版本只認得到 v1）；請更新程式，在那之前只能查看，不會寫入或覆蓋。'
  )
  await assert.rejects(blocked.update({ action: 'createGroup', name: 'H' }, []))
  assert.equal(await fs.readFile(file, 'utf8'), newer)
})

test('newer-version errors survive the error prefix and are classified for the window', async () => {
  const refused = await validateProject({ schemaVersion: 9 }).catch((error: Error) => error)
  assert.ok(refused instanceof Error)
  const text = errorMessage(`Error: ${refused.message}`)
  assert.equal(classifyError(text), 'newer')
  assert.equal(isNewerFormat(text), true)
  assert.equal(classifyError('記錄損壞、版本不支援或不屬於本程式；原檔保留'), 'unknown')
})

test('a project record from a newer version is not replaced by its backup', async (t) => {
  const root = await sandbox(t, 'upgrade-project')
  const media = path.join(root, 'media')
  await fs.mkdir(media, { recursive: true })
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  await lib.create(media, { name: 'P', scanAll: true, depth: { mode: 'through', level: 1 } })
  const project = lib.snapshot().projects[0].project!
  await lib.saveProject({ ...project, name: 'P2' })
  const file = path.join(media, '.morph', 'projects', `${project.projectId}.json`)
  const newer = JSON.stringify({
    ...((await readJson(file)) as object),
    schemaVersion: FORMAT_VERSION.project + 1,
  })
  await fs.writeFile(file, newer)
  const again = new Library(path.join(root, 'local'), undefined, false)
  await again.init()
  const linked = again.snapshot().projects[0]
  assert.ok(isNewerFormat(linked.error))
  assert.equal(await fs.readFile(file, 'utf8'), newer)
})

// R-409: a project as version 1 wrote it: two book templates (one a folder's own), an older edited game template, an
// empty general template (it showed nothing), kind and folder card layouts, no layout rules yet.
test('projects v1 -> v2: book and content templates become panel layouts, older layout fields become rules (R-409)', async () => {
  const v1 = JSON.parse(
    await fs.readFile(path.resolve('tests/fixtures/project-v1.json'), 'utf8')
  ) as Record<string, unknown>
  const next = await readRecord<Project>(v1)
  await validateProject(next)
  assert.equal(next.schemaVersion, FORMAT_VERSION.project)
  for (const key of [
    'contentCells',
    'contentCover',
    'bookPresets',
    'bookPresetId',
    'folderBookPresets',
    'kindLayouts',
    'folderLayouts',
  ]) {
    assert.ok(!(key in next), key + ' is gone')
  }
  assert.deepEqual(
    next.panelPresets!.map((p) => [p.id, p.name, p.cells.map((c) => c.cellId)]),
    [
      ['default', '預設版面', ['book-cover', 'title']],
      ['own', 'Folder A', ['book-cover']],
      ['panel-game', '遊戲 預設', ['game-name']],
    ]
  )
  assert.deepEqual(next.layoutRules, {
    card: {
      types: { game: 'card-game', music: 'card-media', video: 'card-media' },
      folders: { 'folder-b': 'card-main' },
    },
    panel: { folders: { 'folder-a': 'own' }, types: { book: 'default', game: 'panel-game' } },
  })
  // Everything else is kept as it was, unknown fields too, and upgrading again changes nothing.
  assert.deepEqual(next.cells, v1.cells)
  assert.deepEqual(next.layoutPresets, v1.layoutPresets)
  assert.deepEqual((next as unknown as Record<string, unknown>).futureNote, { kept: true })
  assert.deepEqual(await readRecord(next), next)
})

// R-437: a project as version 2 wrote it: game covers (one with its own fit) on the card, in a card layout and, album and
// video info in a right-panel layout (one too narrow for a cover, one whose cover id is already taken), and a banner image.
test('projects v2 -> v3: game cover, album info and video info become cover images and facts (R-437)', async () => {
  const v2 = JSON.parse(
    readFileSync(path.resolve('tests/fixtures/project-v2.json'), 'utf8')
  ) as Record<string, unknown>
  // The facts components are changed again by the next step (R-469), checked below.
  const next = await readRecord<Project>(v2)
  const shape = (cells: Cell[]) =>
    cells.map((c) => [c.cellId, c.kind, c.grid.x, c.grid.w, c.imageCover, c.imageFit])
  assert.deepEqual(shape(next.cells).slice(1), [
    ['gc', 'image', 0, 12, true, 'blur'],
    ['gc2', 'image', 0, 6, true, 'cover'],
  ])
  assert.deepEqual(shape(next.layoutPresets!.find((p) => p.id === 'card-game')!.cells), [
    ['gc', 'image', 0, 6, true, 'blur'],
  ])
  const album = next.panelPresets!.find((p) => p.id === 'album')!.cells
  assert.deepEqual(shape(album.filter((c) => c.kind === 'image')), [
    ['album-info-cover-2', 'image', 0, 4, true, undefined],
    ['vi-cover', 'image', 0, 4, true, undefined],
    ['hero', 'image', 0, 12, undefined, undefined],
  ])
  // R-435's banner choice is untouched, and the rest of the project is kept as it was.
  assert.equal(album.at(-1)!.imageRole, 'hero')
  assert.deepEqual(next.panelPresets!.slice(0, -1), (v2.panelPresets as unknown[]).slice(0, -1))
  // A v1 project goes the whole way in one read.
  await validateProject(next)
  const whole = await readRecord<Project>(
    JSON.parse(readFileSync(path.resolve('tests/fixtures/project-v1.json'), 'utf8'))
  )
  assert.equal(whole.schemaVersion, FORMAT_VERSION.project)
  await validateProject(whole)
})

// R-469: a project as version 3 wrote it: album facts four rows tall, video facts one column wide and two columns wide,
// and a book card whose second id is already taken.
test('projects v3 -> v4: album facts, video facts and the book card become small components in their place (R-469)', async () => {
  const v3 = JSON.parse(
    readFileSync(path.resolve('tests/fixtures/project-v3.json'), 'utf8')
  ) as Record<string, unknown>
  const next = await readRecord<Project>(v3)
  await validateProject(next)
  assert.equal(next.schemaVersion, 4)
  const shape = (cells: Cell[]) =>
    cells.map((c) => [c.cellId, c.systemInfo ?? c.kind, c.grid.x, c.grid.y, c.grid.w, c.grid.h])
  const preset = (id: string) => next.panelPresets!.find((p) => p.id === id)!.cells
  assert.deepEqual(shape(preset('album')), [
    ['album-info-cover-2', 'image', 0, 0, 4, 4],
    ['album-info', 'albumName', 4, 0, 8, 1],
    ['album-info-albumArtist', 'albumArtist', 4, 1, 4, 1],
    ['album-info-albumYear', 'albumYear', 8, 1, 4, 1],
    ['album-info-trackCount', 'trackCount', 4, 2, 4, 2],
    ['album-info-totalLength', 'totalLength', 8, 2, 4, 2],
    ['album-info-cover', 'name', 0, 4, 12, 1],
    ['narrow', 'videoCount', 0, 5, 1, 1],
    ['narrow-video-play', 'video-play', 0, 6, 1, 1],
    ['vi-cover', 'image', 0, 7, 4, 2],
    ['vi', 'videoCount', 4, 7, 8, 1],
    ['vi-video-play', 'video-play', 4, 8, 8, 1],
    ['hero', 'image', 0, 9, 12, 3],
  ])
  assert.deepEqual(shape(preset('epub')), [
    ['bc', 'bookTitle', 0, 0, 12, 1],
    ['bc-bookAuthor-2', 'bookAuthor', 0, 1, 12, 3],
    ['bc-bookAuthor', 'name', 0, 4, 12, 1],
  ])
  // Every new component keeps the old one's style; nothing else in the project changes.
  assert.ok(
    preset('epub')
      .slice(0, 2)
      .every((c) => c.style.backgroundColor === '#202020')
  )
  const kinds = JSON.stringify(next)
  assert.equal(/album-facts|video-facts|book-card/.test(kinds), false)
  assert.deepEqual(next.cells, (v3 as unknown as Project).cells)
  assert.deepEqual(next.layoutPresets, (v3 as unknown as Project).layoutPresets)
  assert.deepEqual(await readRecord(next), next, 'upgrading again changes nothing')
})

test('projects v3 -> v4: a list that the split would take past 50 components keeps one per old one; long ids stay valid (R-469)', async () => {
  const v3 = JSON.parse(
    readFileSync(path.resolve('tests/fixtures/project-v3.json'), 'utf8')
  ) as Record<string, unknown>
  const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
  const long = 'a'.repeat(100)
  // 47 one-row fillers below an album facts box 12 wide and 3 tall: split, it would be 52 components.
  const cells = [
    { cellId: long, kind: 'album-facts', grid: { x: 0, y: 0, w: 12, h: 3 }, style },
    ...Array.from({ length: 47 }, (_, i) => ({
      cellId: 'n' + i,
      kind: 'spacer',
      grid: { x: 0, y: 3 + i, w: 12, h: 1 },
      style,
    })),
  ]
  const full = { ...v3, panelPresets: [{ id: 'full', name: 'Full', cells }] }
  const next = await readRecord<Project>(full)
  await validateProject(next)
  const list = next.panelPresets![0].cells
  assert.equal(list.length, 48)
  assert.deepEqual(
    [list[0].cellId, list[0].systemInfo, list[0].grid],
    [long, 'albumName', { x: 0, y: 0, w: 12, h: 3 }]
  )
  // Room enough: split, and the new ids are cut to fit.
  const roomy = await readRecord<Project>({
    ...v3,
    panelPresets: [{ id: 'r', name: 'R', cells: cells.slice(0, 2) }],
  })
  await validateProject(roomy)
  const split = roomy.panelPresets![0].cells
  assert.equal(split.length, 6)
  assert.ok(split.every((c) => c.cellId.length <= 100))
  assert.notEqual(split[1].style, split[2].style, 'each new component has its own style object')
})

test('a v2 project is upgraded on read and written as v3 only on save; the v2 file stays as the backup (R-437)', async (t) => {
  const root = await sandbox(t, 'upgrade-project-v2')
  const media = path.join(root, 'media')
  await fs.mkdir(media, { recursive: true })
  await fs.writeFile(path.join(media, 'clip.mp4'), 'ORIGINAL')
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  await lib.create(media, { name: 'P', scanAll: true, depth: { mode: 'through', level: 1 } })
  const created = lib.snapshot().projects[0].project!
  await lib.saveProject({ ...created, name: 'P2' })
  const file = path.join(media, '.morph', 'projects', `${created.projectId}.json`)
  const current = (await readJson(file)) as Record<string, unknown>
  const before = JSON.stringify({
    ...JSON.parse(await fs.readFile(path.resolve('tests/fixtures/project-v2.json'), 'utf8')),
    projectId: current.projectId,
    rootFolderId: current.rootFolderId,
    revision: current.revision,
  })
  await fs.writeFile(file, before)
  const again = new Library(path.join(root, 'local'), undefined, false)
  await again.init()
  const project = again.snapshot().projects[0].project!
  assert.equal(project.schemaVersion, 4)
  assert.equal(
    project.cells.some((c) => (c.kind as string) === 'game-cover'),
    false
  )
  assert.equal(await fs.readFile(file, 'utf8'), before, 'reading never writes')
  await again.saveProject({ ...project, name: 'Saved' })
  const saved = (await readJson(file)) as { schemaVersion: number; cells: { kind: string }[] }
  assert.equal(saved.schemaVersion, 4)
  assert.equal(
    saved.cells.some((c) => c.kind === 'game-cover'),
    false
  )
  assert.equal(await fs.readFile(file + '.bak', 'utf8'), before)
  assert.equal(await fs.readFile(path.join(media, 'clip.mp4'), 'utf8'), 'ORIGINAL')
})

test('an older project record is upgraded on read and written in the new format only on save (R-409)', async (t) => {
  const root = await sandbox(t, 'upgrade-project-v1')
  const media = path.join(root, 'media')
  await fs.mkdir(media, { recursive: true })
  await fs.writeFile(path.join(media, 'clip.mp4'), 'ORIGINAL')
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  await lib.create(media, { name: 'P', scanAll: true, depth: { mode: 'through', level: 1 } })
  const created = lib.snapshot().projects[0].project!
  await lib.saveProject({ ...created, name: 'P2' })
  const file = path.join(media, '.morph', 'projects', `${created.projectId}.json`)
  const fixture = JSON.parse(
    await fs.readFile(path.resolve('tests/fixtures/project-v1.json'), 'utf8')
  ) as Record<string, unknown>
  const current = (await readJson(file)) as Record<string, unknown>
  const before = JSON.stringify({
    ...fixture,
    projectId: current.projectId,
    rootFolderId: current.rootFolderId,
    revision: current.revision,
  })
  await fs.writeFile(file, before)
  const again = new Library(path.join(root, 'local'), undefined, false)
  await again.init()
  const project = again.snapshot().projects[0].project!
  assert.equal(project.schemaVersion, 4)
  assert.equal(project.panelPresets?.length, 3)
  assert.equal(await fs.readFile(file, 'utf8'), before, 'reading never writes')
  await again.saveProject({ ...project, name: 'Saved' })
  const saved = (await readJson(file)) as Record<string, unknown>
  assert.equal(saved.schemaVersion, 4)
  assert.equal('bookPresets' in saved, false)
  assert.equal(await fs.readFile(file + '.bak', 'utf8'), before, 'the v1 file stays as the backup')
  assert.equal(await fs.readFile(path.join(media, 'clip.mp4'), 'utf8'), 'ORIGINAL')
})

test('projects v1 -> v2: an edited book template from before R-362 gets the cover component; rules already set win', async () => {
  const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
  const cell = (cellId: string, grid: Cell['grid']) =>
    ({ cellId, kind: 'field-text', attributeId: 'title', grid, style }) as Cell
  const base = {
    ...modelProject(),
    schemaVersion: 1,
    panelPresets: undefined,
    contentCells: {
      book: [
        cell('a', { x: 0, y: 0, w: 3, h: 1 }),
        cell('b', { x: 3, y: 0, w: 3, h: 1 }),
        cell('c', { x: 0, y: 2, w: 12, h: 2 }),
      ],
      media: [cell('m', { x: 0, y: 0, w: 12, h: 1 })],
    },
    layoutRules: { panel: { types: { music: 'kept' } } },
    folderLayouts: { ignored: 'x' },
  }
  const next = await readRecord<Project>(base)
  const book = next.panelPresets!.find((p) => p.id === 'panel-book')!
  assert.equal(book.name, '書籍 預設')
  assert.deepEqual(
    book.cells.map((c) => [c.cellId, c.grid.x, c.grid.y, c.grid.w, c.grid.h]),
    [
      ['book-cover', 0, 0, 4, 4],
      ['a', 4, 0, 2, 1],
      ['b', 6, 0, 2, 1],
      ['c', 4, 2, 8, 2],
    ]
  )
  assert.equal(book.cells[0].imageCover, true)
  // Existing rules are kept (the older card fields were already replaced by them) and not overwritten.
  assert.deepEqual(next.layoutRules, {
    panel: { types: { music: 'kept', book: 'panel-book', video: 'panel-media' } },
  })
  assert.equal(next.panelPresets!.find((p) => p.id === 'panel-media')!.name, '音樂／影片 預設')
  // A component already named book-cover gets no cover; one outside the canvas is left to validation.
  const named = { ...cell('book-cover', { x: 0, y: 0, w: 12, h: 1 }), kind: 'name' }
  const { attributeId: _field, ...own } = named
  const kept = await readRecord<Project>({ ...base, contentCells: { book: [own] } })
  assert.deepEqual(kept.panelPresets![0].cells, [own])
  const far = cell('a', { x: 0, y: -1e308, w: 1, h: 1.7e308 })
  await assert.rejects(readRecord({ ...base, contentCells: { book: [far] } }))
  // A book rule naming a template that is gone takes the project's default again.
  const stale = await readRecord<Project>({
    ...base,
    contentCells: undefined,
    bookPresets: [{ id: 'bk', name: 'B', cells: [] }],
    bookPresetId: 'bk',
    layoutRules: { panel: { types: { book: 'gone' } } },
  })
  assert.deepEqual(stale.layoutRules, { panel: { types: { book: 'bk' } } })
  // A cover template already holding its cover (contentCover) is kept as it is.
  const covered = await readRecord<Project>({ ...base, contentCover: true })
  assert.deepEqual(
    covered.panelPresets![0].cells.map((c) => c.cellId),
    ['a', 'b', 'c']
  )
})
