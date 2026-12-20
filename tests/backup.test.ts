import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { plainMessage } from '../src/shared/message'

import {
  applyBackup,
  createBackup,
  createKeptBackup,
  deleteBackup,
  exportBackup,
  listBackups,
  locateBackupProject,
  previewBackup,
} from './support/backup'
import { coreOperation, coreWithoutWindow, setCoreOperation } from './support/core'
import { damage, randomOf } from './support/damage'
import { folderFile, readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

// Backup and restore on controlled folders only: create, restore in place, a moved root, a tampered list.
async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'backup-'))
  t.after(async () => {
    const target = await fs.realpath(root)
    if (!target.startsWith(base + path.sep)) throw new Error('Unsafe cleanup')
    await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const media = path.join(root, 'Library')
  const local = path.join(root, 'local')
  const out = path.join(root, 'backups')
  await fs.mkdir(path.join(media, 'A'), { recursive: true })
  await fs.writeFile(path.join(media, 'A', 'page.txt'), 'ORIGINAL')
  await fs.mkdir(out)
  const library = new Library(local, undefined, false)
  await library.init()
  await library.create(media, { name: 'Shelf', depth: { mode: 'through', level: 2 } })
  const a = library.snapshot().rows.find((r) => r.name === 'A')!
  const record = await readFolder(a.path)
  record.attributes = [
    { attributeId: 'note', key: 'Note', type: 'text', value: 'kept', source: 'manual' },
  ]
  await saveFolder(a.path, record, record.revision)
  await library.scan()
  const workspace = new WorkspaceStore(local, ['zh-TW'])
  await workspace.init()
  const ids = () => library.snapshot().projects.map((p) => p.projectId)
  return { root, media, local, out, library, workspace, ids }
}

test('a backup holds settings and every project; restoring in place keeps existing records', async (t) => {
  const { media, out, library, workspace, ids } = await setup(t)
  const created = await createBackup(library, workspace, ids(), out, '0.0.0-test')
  assert.equal(created.projects, 1)
  assert.deepEqual(created.skipped, [])
  const manifest = JSON.parse(await fs.readFile(path.join(created.dir, 'backup.json'), 'utf8'))
  assert.equal(manifest.kind, 'morph.backup')
  assert.equal(manifest.projects[0].name, 'Shelf')
  const settings = JSON.parse(await fs.readFile(path.join(created.dir, 'settings.json'), 'utf8'))
  assert.equal(settings.kind, 'media-viewer.settings')

  const before = await fs.readFile(folderFile(path.join(media, 'A')))
  const preview = await previewBackup(library, workspace, ids(), created.dir)
  assert.equal(preview.projects[0].state, 'ready')
  assert.ok(preview.settings)
  const result = await applyBackup(library, workspace, ids, preview.token, true, [
    preview.projects[0].projectId,
  ])
  assert.deepEqual(result.failed, [])
  assert.deepEqual(result.projects, ['Shelf'])
  assert.equal(result.settings, true)
  // Restoring makes no backup of its own; the settings it replaced can be put back by their id.
  assert.ok(result.settingsUndo)
  assert.deepEqual(await listBackups(library), [])
  assert.deepEqual(await fs.readFile(folderFile(path.join(media, 'A'))), before)
  assert.equal(await fs.readFile(path.join(media, 'A', 'page.txt'), 'utf8'), 'ORIGINAL')
  // A used preview cannot be applied twice.
  await assert.rejects(
    applyBackup(library, workspace, ids, preview.token, false, []),
    /已過期|找不到/
  )
})

test('a moved root is reported missing and can be pointed at its new place', async (t) => {
  const { root, media, out, library, workspace, ids } = await setup(t)
  const created = await createBackup(library, workspace, ids(), out, '0.0.0-test')
  const projectId = ids()[0]
  await library.unlink(projectId)
  const moved = path.join(root, 'Moved')
  await fs.rename(media, moved)
  // Folder info travels with the folders, so the moved root can be restored and linked again.
  const preview = await previewBackup(library, workspace, ids(), created.dir)
  assert.equal(preview.projects[0].state, 'missing')
  const skipped = await applyBackup(library, workspace, ids, preview.token, false, [projectId])
  assert.match(skipped.failed.join(), /找不到/)
  const again = await previewBackup(library, workspace, ids(), created.dir)
  const located = await locateBackupProject(library, again.token, projectId, moved)
  assert.equal(located.projects[0].state, 'ready')
  const restored = await applyBackup(library, workspace, ids, again.token, false, [projectId])
  assert.deepEqual(restored.failed, [])
  assert.equal(
    await fs.realpath(library.snapshot().projects.find((p) => p.projectId === projectId)!.root),
    await fs.realpath(moved)
  )
  assert.equal(await fs.readFile(path.join(moved, 'A', 'page.txt'), 'utf8'), 'ORIGINAL')
})

test('a backup list pointing outside its folder is refused', async (t) => {
  const { out, library, workspace, ids } = await setup(t)
  const created = await createBackup(library, workspace, ids(), out, '0.0.0-test')
  const file = path.join(created.dir, 'backup.json')
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'))
  manifest.projects[0].dir = '../../local'
  await fs.writeFile(file, JSON.stringify(manifest))
  await assert.rejects(
    previewBackup(library, workspace, ids(), created.dir),
    /不是有效的 M:orph 備份/
  )
  await fs.writeFile(path.join(out, 'not-a-backup.txt'), 'x')
  await assert.rejects(previewBackup(library, workspace, ids(), out), /backup\.json/)
})

test('roots written in the backup are only trusted when the project already lives there', async (t) => {
  const { root, media, out, library, workspace, ids } = await setup(t)
  await assert.rejects(
    createBackup(library, workspace, ids(), media, '0.0.0-test'),
    /不能放在專案資料夾裡/
  )
  const created = await createBackup(library, workspace, ids(), out, '0.0.0-test')
  const file = path.join(created.dir, 'backup.json')
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'))
  const stranger = path.join(root, 'Stranger')
  await fs.mkdir(stranger)
  // A network path in the file is never probed (no connection to the host is made).
  for (const target of [stranger, String.raw`\\example.invalid\share`]) {
    manifest.projects[0].root = target
    await fs.writeFile(file, JSON.stringify(manifest))
    const preview = await previewBackup(library, workspace, ids(), created.dir)
    assert.equal(preview.projects[0].state, 'missing', target)
  }
  assert.deepEqual(await fs.readdir(stranger), [])
})

test('a folder offers its earlier project back, also after the folder moved', async (t) => {
  const { root, media, library } = await setup(t)
  const projectId = library.snapshot().projects[0].projectId
  assert.deepEqual(
    (await library.projectsAt(media)).map((p) => [p.projectId, p.linked]),
    [[projectId, true]]
  )
  // The old link stays in the list after a move; the moved folder must still be offered.
  const moved = path.join(root, 'Moved')
  await fs.rename(media, moved)
  assert.deepEqual(
    (await library.projectsAt(moved)).map((p) => [p.projectId, p.linked]),
    [[projectId, false]]
  )
  await library.link(moved)
  assert.equal((await library.projectsAt(moved))[0].linked, true)
  assert.deepEqual(await library.projectsAt(path.join(root, 'nowhere')), [])
})

test('kept backups form one list of what the user made, and ids cannot leave the folder', async (t) => {
  const { media, out, library, workspace, ids } = await setup(t)
  const manual = await createKeptBackup(library, workspace, ids(), '0.0.0-test')
  await createKeptBackup(library, workspace, ids(), '0.0.0-test')
  const list = await listBackups(library)
  assert.equal(list.length, 2)
  assert.ok(list.some((entry) => entry.id === manual.id && entry.label === 'manual'))
  assert.ok(list.every((entry) => entry.size > 0 && entry.projects === 1))
  for (const bad of ['..', '../local', 'M-orph-backup-x', path.join('..', manual.id)]) {
    await assert.rejects(deleteBackup(library, bad), /備份不存在/)
  }
  await assert.rejects(exportBackup(library, manual.id, media), /不能放在專案資料夾裡/)
  const exported = await exportBackup(library, manual.id, out)
  assert.ok(
    JSON.parse(await fs.readFile(path.join(exported, 'backup.json'), 'utf8')).projects.length
  )
  await assert.rejects(exportBackup(library, manual.id, out), /同名的備份/)
  await deleteBackup(library, manual.id)
  assert.ok(!(await listBackups(library)).some((entry) => entry.id === manual.id))
})

test('R-644: a damaged list or a link is refused, and only whole backups are listed', async (t) => {
  const { root, local, out, library, workspace, ids } = await setup(t)
  const kept = await createKeptBackup(library, workspace, ids(), '0.0.0-test')
  const file = path.join(kept.dir, 'backup.json')
  const good = await fs.readFile(file)
  const manifest = JSON.parse(good.toString())
  const project = manifest.projects[0]
  for (const change of [
    { settings: '../../site-keys.json' },
    { settings: 'C:\\Windows\\win.ini' },
    { settings: null },
    { label: 'other' },
    { schemaVersion: 2 },
    { projects: [project, project] },
    { projects: [{ ...project, dir: 'projects/../../x' }] },
    { projects: [{ ...project, projectId: '../x' }] },
    { projects: {} },
  ]) {
    await fs.writeFile(file, JSON.stringify({ ...manifest, ...change }))
    await assert.rejects(previewBackup(library, workspace, ids(), kept.dir), /不是有效的/)
    assert.deepEqual(await listBackups(library), [])
  }
  const random = randomOf(1)
  for (let n = 0; n < 100; n++) {
    await fs.writeFile(file, damage(good, random))
    await listBackups(library)
    await previewBackup(library, workspace, ids(), kept.dir).catch(() => {})
  }
  // Damaged settings leave the projects.
  await fs.writeFile(file, good)
  await fs.writeFile(path.join(kept.dir, 'settings.json'), '{broken')
  const preview = await previewBackup(library, workspace, ids(), kept.dir)
  assert.equal(preview.settings, undefined)
  assert.equal(preview.projects[0].state, 'ready')

  // A link in the place of a backup: neither read, copied nor emptied.
  const outside = path.join(root, 'outside')
  await fs.cp(kept.dir, outside, { recursive: true })
  const link = path.join(local, 'backups', 'M-orph-backup-20200101T000000')
  await fs.symlink(outside, link, 'junction')
  assert.deepEqual(
    (await listBackups(library)).map((entry) => entry.id),
    [kept.id]
  )
  await assert.rejects(deleteBackup(library, path.basename(link)), /junction/)
  await assert.rejects(exportBackup(library, path.basename(link), out), /junction/)
  // A copy that fails half-way leaves nothing behind.
  await fs.symlink(outside, path.join(kept.dir, 'projects', 'link'), 'junction')
  await assert.rejects(exportBackup(library, kept.id, out), /junction/)
  assert.deepEqual(await fs.readdir(out), [])
  await deleteBackup(library, kept.id)
  assert.ok((await fs.readdir(outside)).includes('backup.json'), 'a link is removed, not followed')
})

test('R-644: settings that cannot be saved do not stop a backup of the projects', async (t) => {
  const { local, out, library, ids } = await setup(t)
  await fs.writeFile(path.join(local, 'workspace-ui.json'), '{broken')
  const damaged = new WorkspaceStore(local)
  await damaged.init()
  const created = await createBackup(library, damaged, ids(), out, '0.0.0-test')
  assert.equal(created.projects, 1)
  assert.match(plainMessage(created.skipped.join()), /^設定：側欄設定無法讀取/)
  assert.deepEqual((await fs.readdir(created.dir)).sort(), ['backup.json', 'projects'])
  const preview = await previewBackup(library, damaged, ids(), created.dir)
  assert.equal(preview.settings, undefined)
})

test('R-644: a backup that cannot finish leaves no folder behind and is ignored', async (t) => {
  const { out, library, workspace, ids } = await setup(t)
  // An interrupted backup without backup.json is neither listed nor accepted for restore.
  const started = await workspace.use<{ dir: string; projects: string; settings: boolean }>(
    ids(),
    'backupStart',
    { path: path.resolve(out), roots: library.snapshot().projects.map((p) => p.root) }
  )
  await assert.rejects(previewBackup(library, workspace, ids(), started.dir), /找不到 backup\.json/)
  // If backup.json already cannot be written (e.g. a broken directory in its place), finish fails.
  await fs.mkdir(path.join(started.dir, 'backup.json'))
  await assert.rejects(
    coreOperation('backupFinish', {
      path: started.dir,
      appVersion: '0.0.0-test',
      settings: started.settings,
      projects: [],
    })
  )
  await fs.rm(started.dir, { recursive: true, force: true })
  // And when the host is already closed, createBackup fails cleanly and leaves no folder behind.
  const answering = coreWithoutWindow()
  t.after(async () => setCoreOperation(answering))
  setCoreOperation(async () => {
    throw new Error('視窗已關閉')
  })
  await assert.rejects(createBackup(library, workspace, ids(), out, '0.0.0-test'), /已關閉/)
  assert.deepEqual(await fs.readdir(out), [])
})

test('projects whose names give the same folder name are all in the backup', async (t) => {
  const { root, out, library, workspace, ids } = await setup(t)
  for (const name of ['同人誌', '電影', '桌布']) {
    await fs.mkdir(path.join(root, name))
    await library.create(path.join(root, name), { name, depth: { mode: 'through', level: 1 } })
  }
  const created = await createBackup(library, workspace, ids(), out, '0.0.0-test')
  assert.deepEqual(created.skipped, [])
  assert.equal(created.projects, 4)
  const preview = await previewBackup(library, workspace, ids(), created.dir)
  assert.deepEqual(
    preview.projects.map((project) => [project.name, project.state]),
    ['Shelf', '同人誌', '電影', '桌布'].map((name) => [name, 'ready'])
  )
})
