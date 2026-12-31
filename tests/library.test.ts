import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { plainMessage } from '../src/shared/message'
import { DATA_DIR, type Project } from '../src/shared/model'

import { coreOperation } from './support/core'
import {
  ensureFolder,
  exists,
  folderFile,
  projectFile,
  readFolder,
  safePath,
  saveFolder,
} from './support/files'
import { holdFile, holdFolder } from './support/hold'
import { Library } from './support/library'
import { fingerprint, readJson } from './support/records'
import { testBase } from './support/test-base'

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'library-'))
  t.after(async () => {
    if (!root.startsWith(base + path.sep)) throw new Error('Unsafe fixture')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const p1 = path.join(root, 'P1')
  const p2 = path.join(root, 'P2')
  await fs.mkdir(path.join(p1, 'A'), { recursive: true })
  await fs.mkdir(path.join(p1, 'B', 'C'), { recursive: true })
  await fs.mkdir(p2)
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  return { root, p1, p2, lib }
}

const input = {
  name: '漫畫',
  depth: { mode: 'through' as const, level: 2 },
}
test('project removal previews are read-only; stale plans fail before writes; shared data and archived backups survive', async (t) => {
  const { p1, p2, lib } = await fixture(t)
  let state = await lib.create(p1, input)
  let first = state.projects[0].project!
  state = await lib.create(p1, { ...input, name: 'Other' })
  const other = state.projects[1].project!
  await lib.create(p2, input)
  const dir = path.join(p1, 'A')
  const record = await readFolder(dir)
  record.attributes = [
    { attributeId: 'common', key: 'shared', type: 'string', value: 'COMMON', source: 'manual' },
  ]
  record.projectOverrides = {
    [first.projectId]: [
      { attributeId: 'mine', key: 'private', type: 'string', value: 'PRIVATE', source: 'manual' },
    ],
    [other.projectId]: [
      { attributeId: 'other', key: 'private', type: 'string', value: 'OTHER', source: 'manual' },
    ],
  }
  await saveFolder(dir, record, record.revision)
  await fs.writeFile(path.join(dir, 'original.txt'), 'MEDIA')
  await fs.writeFile(path.join(dir, DATA_DIR, 'unknown.bin'), 'UNKNOWN')
  const before = await fs.readFile(folderFile(dir))
  const definition = await fs.readFile(projectFile(p1, first.projectId))
  const cancelled = await lib.previewRemoveProject(first.projectId)
  assert.equal(cancelled.privateCount, 1)
  assert.deepEqual(await fs.readFile(folderFile(dir)), before)
  await lib.saveProject({ ...first, name: 'Changed' })
  await assert.rejects(lib.removeProject(cancelled.token), /預覽後資料已變更/)
  assert.deepEqual(await fs.readFile(folderFile(dir)), before)
  const preview = await lib.previewRemoveProject(first.projectId)
  const currentDefinition = await fs.readFile(projectFile(p1, first.projectId))
  const result = await lib.removeProject(preview.token)
  assert.deepEqual(result.failed, [])
  assert.equal(lib.snapshot().projects.length, 2)
  assert.ok(lib.snapshot().projects.some((p) => p.projectId === other.projectId))
  const after = await readFolder(dir)
  assert.equal(after.projectOverrides[first.projectId], undefined)
  assert.equal(after.projectOverrides[other.projectId][0].value, 'OTHER')
  assert.equal(after.attributes[0].value, 'COMMON')
  assert.deepEqual(await fs.readFile(folderFile(dir) + '.bak'), before)
  assert.deepEqual(
    await fs.readFile(projectFile(p1, first.projectId) + '.removed-' + preview.token),
    currentDefinition
  )
  assert.ok(
    (await fs.readdir(path.dirname(projectFile(p1, first.projectId)))).some((name) =>
      name.includes('.bak.removed-')
    )
  )
  assert.equal(await exists(projectFile(p1, first.projectId)), false)
  assert.equal(await fs.readFile(path.join(dir, 'original.txt'), 'utf8'), 'MEDIA')
  assert.equal(await fs.readFile(path.join(dir, DATA_DIR, 'unknown.bin'), 'utf8'), 'UNKNOWN')
  state = await lib.link(p1)
  assert.equal(
    state.projects.some((p) => p.projectId === first.projectId),
    false
  )
  assert.ok(definition.length)
})
test('project removal stops on private-write failure, keeps active settings and can retry with backups', async (t) => {
  const { p1, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const project = state.projects[0].project!
  const dir = path.join(p1, 'A')
  const record = await readFolder(dir)
  record.projectOverrides[project.projectId] = [
    { attributeId: 'mine', key: 'private', type: 'string', value: 'PRIVATE', source: 'manual' },
  ]
  await saveFolder(dir, record, record.revision)
  const before = await fs.readFile(folderFile(dir))
  const preview = await lib.previewRemoveProject(project.projectId)
  const release = await holdFile(folderFile(dir))
  const result = await lib.removeProject(preview.token)
  await release()
  assert.equal(result.failed.length, 1)
  assert.equal(await exists(projectFile(p1, project.projectId)), true)
  assert.equal(lib.snapshot().projects.length, 1)
  assert.deepEqual(await fs.readFile(folderFile(dir)), before)
  const retry = await lib.previewRemoveProject(project.projectId)
  assert.deepEqual((await lib.removeProject(retry.token)).failed, [])
  assert.deepEqual(await fs.readFile(folderFile(dir) + '.bak'), before)
})

async function createTextProject(lib: Library, root: string, options = input) {
  const state = await lib.create(root, options)
  const project = state.projects.find((p) => p.root === root)!.project!
  const attributeId = randomUUID()
  return lib.saveProject({
    ...project,
    fieldBindings: [{ alias: 'title', attributeId, type: 'string' }],
    cells: [
      {
        cellId: randomUUID(),
        kind: 'field-text',
        attributeId,
        grid: { x: 0, y: 0, w: 12, h: 1 },
        style: { textColor: '#e4e6e8', backgroundColor: 'transparent' },
      },
    ],
  })
}

test('creating again after cleanup tolerates preserved project archives without reviving an old root identity', async (t) => {
  const { p1, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const old = state.projects[0].project!
  const childBytes = await fs.readFile(folderFile(path.join(p1, 'A')))
  const common = await readFolder(p1)
  common.attributes = [
    { attributeId: 'common', key: 'shared', type: 'string', value: 'KEEP', source: 'manual' },
  ]
  await saveFolder(p1, common, common.revision)
  const preview = await lib.previewRemoveProject(old.projectId)
  assert.deepEqual((await lib.removeProject(preview.token)).failed, [])
  const dir = path.join(p1, DATA_DIR, 'projects')
  const archives = new Map(
    await Promise.all(
      (await fs.readdir(dir)).map(
        async (name) => [name, await fs.readFile(path.join(dir, name))] as const
      )
    )
  )
  await fs.unlink(folderFile(p1))
  await fs.unlink(folderFile(p1) + '.bak')
  await assert.rejects(lib.link(p1), /請重新新增專案/)
  assert.equal(await exists(folderFile(p1)), false)
  const next = await lib.create(p1, { ...input, name: 'New' })
  const project = next.projects[0].project!
  assert.notEqual(project.rootFolderId, old.rootFolderId)
  assert.notEqual(project.projectId, old.projectId)
  assert.equal(next.projects.length, 1)
  for (const [name, bytes] of archives) {
    assert.deepEqual(await fs.readFile(path.join(dir, name)), bytes)
  }
  assert.deepEqual(await fs.readFile(folderFile(path.join(p1, 'A'))), childBytes)
  assert.equal((await lib.link(p1)).projects.length, 1)
})
test('only empty metadata or verified removed-project archives allow missing-record initialization', async (t) => {
  const { root, p1, p2, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const project = state.projects[0].project!
  await fs.mkdir(path.join(p2, DATA_DIR, 'projects'), { recursive: true })
  const fresh = await ensureFolder(p2, false)
  assert.ok(fresh.created)
  assert.equal((await ensureFolder(p2, false)).record.folderId, fresh.record.folderId)
  const cases = [
    { name: 'unknown', file: 'unknown.txt', bytes: 'KEEP' },
    {
      name: 'active',
      file: 'projects/' + project.projectId + '.json',
      bytes: JSON.stringify(project),
    },
    {
      name: 'corrupt',
      file: 'projects/' + project.projectId + '.json.removed-token',
      bytes: '{broken',
    },
    { name: 'mismatch', file: 'projects/other.json.removed-token', bytes: JSON.stringify(project) },
    { name: 'assets', file: 'assets/picture.png', bytes: 'IMAGE' },
  ]
  for (const sample of cases) {
    const dir = path.join(root, 'unsafe-' + sample.name)
    const file = path.join(dir, DATA_DIR, sample.file)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, sample.bytes)
    await assert.rejects(ensureFolder(dir, false), /原檔保留/)
    assert.equal(await exists(folderFile(dir)), false)
    assert.equal(await fs.readFile(file, 'utf8'), sample.bytes)
  }
  const linked = path.join(root, 'linked')
  const outside = path.join(root, 'outside-archives')
  await fs.mkdir(path.join(linked, DATA_DIR), { recursive: true })
  await fs.mkdir(outside)
  await fs.symlink(
    outside,
    path.join(linked, DATA_DIR, 'projects'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  await assert.rejects(ensureFolder(linked, false), /原檔保留/)
  assert.deepEqual(await fs.readdir(outside), [])
})
test('a missing root with a valid backup requires explicit recovery and preserves identity', async (t) => {
  const { root, p1, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const project = state.projects[0].project!
  const backup = await fs.readFile(folderFile(p1) + '.bak')
  const registry = await fs.readFile(path.join(lib.userData, 'poc-projects.json'))
  await fs.unlink(folderFile(p1))
  await assert.rejects(lib.create(p1, input), /備份.*復原/)
  assert.equal(await exists(folderFile(p1)), false)
  assert.deepEqual(await fs.readFile(folderFile(p1) + '.bak'), backup)
  assert.deepEqual(await fs.readFile(path.join(lib.userData, 'poc-projects.json')), registry)
  const fresh = new Library(path.join(root, 'fresh-recovery'), undefined, false)
  await fresh.init()
  assert.ok((await fresh.link(p1)).projects[0].error)
  const restored = await fresh.restoreProject(project.projectId)
  assert.equal(restored.projects[0].error, undefined)
  assert.equal((await readFolder(p1)).folderId, project.rootFolderId)
  assert.deepEqual(await fs.readFile(folderFile(p1) + '.bak'), backup)
})
test('a record whose writing stopped beside archives is not made anew but put back from its backup', async (t) => {
  const { p1, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const project = state.projects[0].project!
  const common = await readFolder(p1)
  common.attributes = [
    { attributeId: 'common', key: 'shared', type: 'string', value: 'KEEP', source: 'manual' },
  ]
  await saveFolder(p1, common, common.revision)
  const retained = await lib.previewRemoveProject(project.projectId)
  await lib.removeProject(retained.token)
  await fs.unlink(folderFile(p1))
  await fs.unlink(folderFile(p1) + '.bak')
  const archive = projectFile(p1, project.projectId) + '.removed-' + retained.token
  const bytes = await fs.readFile(archive)
  // The backup is written first: this is what a full disk or a power cut leaves of a new record.
  const { record } = await ensureFolder(p1, false)
  await fs.unlink(folderFile(p1))
  await assert.rejects(ensureFolder(p1, false), /復原備份仍存在/)
  assert.equal(await exists(folderFile(p1)), false)
  assert.deepEqual(await fs.readFile(archive), bytes)
  const other = new Library(path.join(p1, '..', 'other-local'), undefined, false)
  await other.init()
  const above = (await other.create(path.dirname(p1), input)).rows.find((row) => row.path === p1)!
  assert.ok(above.error)
  await other.restore(above.rowId)
  assert.equal((await readFolder(p1)).folderId, record.folderId)
  assert.deepEqual(await fs.readFile(archive), bytes)
})

test('root and project corruption can reconnect and recover without replacing good backups', async (t) => {
  const { root, p1, lib } = await fixture(t)
  const s = await lib.create(p1, input)
  const project = s.projects[0].project!
  const file = path.join(p1, DATA_DIR, 'projects', `${project.projectId}.json`)
  const backup = await fs.readFile(`${file}.bak`)
  await fs.writeFile(file, 'broken project')
  await fs.writeFile(folderFile(p1), 'broken root')
  const fresh = new Library(path.join(root, 'fresh'), undefined, false)
  await fresh.init()
  assert.ok((await fresh.link(p1)).projects[0].error)
  const recovered = await fresh.restoreProject(project.projectId)
  assert.equal(recovered.projects[0].error, undefined)
  assert.equal(recovered.rows.length, 3)
  assert.deepEqual(await fs.readFile(`${file}.bak`), backup)
  assert.ok((await fs.readdir(path.dirname(file))).some((n) => n.endsWith('.damaged')))
  await fs.writeFile(file, 'broken again')
  await fs.writeFile(`${file}.bak`, JSON.stringify({ ...project, rootFolderId: 'wrong-id' }))
  await assert.rejects(fresh.restoreProject(project.projectId), /身分不符/)
  assert.equal(await fs.readFile(file, 'utf8'), 'broken again')
})

test('failed atomic replacement leaves original readable and retry succeeds', async (t) => {
  const { p1, lib } = await fixture(t)
  const s = await createTextProject(lib, p1)
  const row = s.rows.find((r) => r.name === 'A')!
  const original = await fs.readFile(folderFile(row.path))
  const release = await holdFile(folderFile(row.path))
  await assert.rejects(
    lib.saveValues(row.rowId, row.record!.revision, {
      [s.projects[0].project!.fieldBindings[0].attributeId]: 'new value',
    }),
    /os error/
  )
  assert.deepEqual(await fs.readFile(folderFile(row.path)), original)
  assert.deepEqual(await fs.readFile(`${folderFile(row.path)}.bak`), original)
  await release()
  await lib.saveValues(row.rowId, row.record!.revision, {
    [s.projects[0].project!.fieldBindings[0].attributeId]: 'retry',
  })
  assert.equal((await readFolder(row.path)).attributes[0].value, 'retry')
})

test('cancelled scanning preserves completed records and can resume', async (t) => {
  const { root, p1 } = await fixture(t)
  // More than the scan looks at in two goes (TOGETHER in scan.rs), so there is something left to stop.
  for (let i = 0; i < 90; i++) await fs.mkdir(path.join(p1, `more-${i}`))
  let cancel = true
  const lib = new Library(
    path.join(root, 'cancel'),
    (progress) => {
      if (cancel && progress.visited >= 20) lib.cancelScan()
    },
    false
  )
  await lib.init()
  const partial = await lib.create(p1, input)
  assert.equal(partial.progress.cancelled, true)
  assert.ok(partial.rows.length >= 20 && partial.rows.length < 93, `${partial.rows.length}`)
  const identities = new Map(partial.rows.map((row) => [row.path, row.record!.folderId]))
  cancel = false
  const complete = await lib.scan()
  assert.equal(complete.rows.length, 93)
  for (const row of complete.rows) {
    if (identities.has(row.path)) assert.equal(row.record!.folderId, identities.get(row.path))
  }
})

test(
  'Windows hidden batching treats special characters as data and refuses junctions',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { root, p1, lib } = await fixture(t)
    const special = path.join(p1, "中文 [test] & ' $name")
    await fs.mkdir(special)
    await lib.create(p1, input)
    const outside = path.join(root, 'outside')
    await fs.mkdir(outside)
    const trap = path.join(root, 'trap')
    await fs.mkdir(trap)
    await fs.symlink(outside, path.join(trap, DATA_DIR), 'junction')
    const hiddenLibrary = new Library(path.join(root, 'hidden-local'))
    await hiddenLibrary.init()
    const linked = await hiddenLibrary.link(p1)
    await assert.rejects(ensureFolder(trap))
    assert.deepEqual(await fs.readdir(outside), [])
    const { stdout } = await promisify(execFile)('attrib.exe', [path.join(special, DATA_DIR)])
    assert.match(stdout.slice(0, stdout.indexOf(path.parse(special).root)), /H/)
    const row = linked.rows.find((r) => r.name === 'A')!
    const preview = await hiddenLibrary.previewCleanup(row.rowId)
    await hiddenLibrary.cleanup(preview.token, false)
    await hiddenLibrary.resume(row.rowId)
    const resumed = await promisify(execFile)('attrib.exe', [path.join(row.path, DATA_DIR)])
    assert.match(resumed.stdout.slice(0, resumed.stdout.indexOf(path.parse(row.path).root)), /H/)
  }
)

test(
  'Windows denied-write ACL reports the row and scan continues',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const { p1, lib } = await fixture(t)
    const target = path.join(p1, 'A')
    const exec = promisify(execFile)
    // Absolute paths: a Unix-style whoami earlier in PATH (Git for Windows) does not understand these options.
    const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
    const icacls = path.join(system32, 'icacls.exe')
    const { stdout } = await exec(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'])
    const sid = stdout.match(/S-1-[\d-]+/)?.[0]
    assert.ok(sid)
    await exec(icacls, [target, '/deny', `*${sid}:(W)`])
    try {
      const s = await lib.create(p1, input)
      assert.ok(s.rows.find((r) => r.name === 'A')!.error)
      assert.ok(s.rows.find((r) => r.name === 'B')!.record)
      assert.equal(await exists(folderFile(target)), false)
    } finally {
      await exec(icacls, [target, '/remove:d', `*${sid}`])
    }
    assert.ok((await lib.scan()).rows.find((r) => r.name === 'A')!.record)
  }
)

test('depth modes, portable values, templates, fresh-device reconnect and images', async (t) => {
  const { root, p1, p2, lib } = await fixture(t)
  let s = await createTextProject(lib, p1)
  let p = s.projects[0].project!
  assert.deepEqual(s.rows.map((r) => r.name).sort(), ['A', 'B', 'P1'])
  s = await lib.saveProject({ ...p, depth: { mode: 'exact', level: 3 } })
  assert.deepEqual(
    s.rows.map((r) => r.name),
    ['C']
  )
  assert.ok(await readFolder(path.join(p1, 'B')))
  p = s.projects[0].project!
  s = await lib.saveProject({ ...p, depth: input.depth })
  p = s.projects[0].project!
  let a = s.rows.find((r) => r.name === 'A')!
  let field = p.fieldBindings[0].attributeId
  s = await lib.saveValues(a.rowId, a.record!.revision, { [field]: '可攜作品 A' })
  a = s.rows.find((r) => r.name === 'A')!
  const image = path.join(root, 'cover.png')
  const bytes = Buffer.from('89504e470d0a1a0a00000000', 'hex')
  await fs.writeFile(image, bytes)
  s = await lib.addImage(a.rowId, a.record!.revision, image)
  a = s.rows.find((r) => r.name === 'A')!
  const originalId = a.record!.folderId
  await lib.create(p2, { ...input, name: '目的專案' })
  await fs.rename(path.join(p1, 'A'), path.join(p2, 'A'))
  s = await lib.scan()
  a = s.rows.find((r) => r.name === 'A')!
  assert.equal(a.record!.folderId, originalId)
  assert.equal(a.record!.attributes[0].value, '可攜作品 A')
  assert.equal(s.projects[1].project!.fieldBindings.length, 0)
  const asset = await lib.asset(a.rowId, a.record!.assets[0].assetId)
  assert.deepEqual(await fs.readFile(asset.file), bytes)
  const newDevice = new Library(path.join(root, 'fresh-device'), undefined, false)
  await newDevice.init()
  s = await newDevice.link(p2)
  assert.equal(s.rows.find((r) => r.name === 'A')!.record!.folderId, originalId)
  assert.equal(s.projects[0].project!.cells.length, 2)
})

test('revision conflicts and interrupted writes preserve saved record; backup restores corrupt data', async (t) => {
  const { p1, lib } = await fixture(t)
  let s = await createTextProject(lib, p1)
  let a = s.rows.find((r) => r.name === 'A')!
  let field = s.projects[0].project!.fieldBindings[0].attributeId
  const revision = a.record!.revision
  s = await lib.saveValues(a.rowId, revision, { [field]: '已保存' })
  a = s.rows.find((r) => r.name === 'A')!
  await assert.rejects(lib.saveValues(a.rowId, revision, { [field]: '舊草稿' }), /版本/)
  assert.equal((await readFolder(a.path)).attributes[0].value, '已保存')
  await fs.writeFile(`${folderFile(a.path)}.unfinished.tmp`, '{ partial')
  s = await lib.scan()
  assert.equal(s.rows.find((r) => r.name === 'A')!.record!.attributes[0].value, '已保存')
  await lib.saveValues(a.rowId, a.record!.revision, { [field]: '下一版' })
  await fs.writeFile(folderFile(a.path), '{broken')
  s = await lib.scan()
  a = s.rows.find((r) => r.name === 'A')!
  assert.ok(a.error)
  await assert.rejects(lib.saveValues(a.rowId, 3, { [field]: '不要覆寫' }))
  s = await lib.restore(a.rowId)
  assert.equal(s.rows.find((r) => r.name === 'A')!.record!.attributes[0].value, '已保存')
  assert.ok((await fs.readdir(path.join(a.path, DATA_DIR))).some((n) => n.endsWith('.damaged')))
})

test('O80 cleanup excludes overlapping projects, portable exclusions and moved fresh identity', async (t) => {
  const { root, p1, p2, lib } = await fixture(t)
  await fs.writeFile(path.join(p1, 'A', 'original.txt'), 'original media')
  await lib.create(p1, input)
  await lib.create(p1, { ...input, name: '同根第二專案' })
  let s = await lib.create(p2, input)
  const a = s.rows.find((r) => r.name === 'A')!
  const oldId = a.record!.folderId
  const preview = await lib.previewCleanup(a.rowId)
  assert.equal(preview.count, 1)
  await lib.cleanup(preview.token, false)
  s = lib.snapshot()
  assert.equal(s.rows.filter((r) => r.name === 'A' && r.stopped).length, 2)
  assert.equal(await exists(folderFile(a.path)), false)
  assert.equal(await fs.readFile(path.join(a.path, 'original.txt'), 'utf8'), 'original media')
  const fresh = new Library(path.join(root, 'fresh'), undefined, false)
  await fresh.init()
  s = await fresh.link(p1)
  assert.ok(s.rows.filter((r) => r.name === 'A').every((r) => r.stopped))
  await fs.rename(path.join(p1, 'A'), path.join(p2, 'A'))
  s = await lib.scan()
  const moved = s.rows.find((r) => r.name === 'A')!
  assert.notEqual(moved.record!.folderId, oldId)
  assert.equal(moved.record!.attributes.length, 0)
  assert.ok(
    s.projects.filter((p) => p.root === p1).every((p) => !p.project!.excludedRelativePaths.length)
  )
})

test('cleanup preview refuses changed data and never deletes unknown files or originals', async (t) => {
  const { p1, lib } = await fixture(t)
  let s = await createTextProject(lib, p1)
  let a = s.rows.find((r) => r.name === 'A')!
  const preview = await lib.previewCleanup(a.rowId)
  await lib.saveValues(a.rowId, a.record!.revision, {
    [s.projects[0].project!.fieldBindings[0].attributeId]: 'changed',
  })
  await assert.rejects(lib.cleanup(preview.token, false), /預覽後資料已變更/)
  await fs.writeFile(path.join(a.path, DATA_DIR, 'unrelated.txt'), 'keep me')
  await fs.writeFile(path.join(a.path, 'game.dat'), 'original')
  const all = await lib.previewCleanup(undefined, 'all')
  assert.ok(all.skipped.some((s) => s.includes('unrelated.txt')))
  const result = await lib.cleanup(all.token, false)
  assert.equal(result.failed.length, 0)
  assert.equal(lib.snapshot().projects.length, 0)
  assert.equal(await fs.readFile(path.join(a.path, DATA_DIR, 'unrelated.txt'), 'utf8'), 'keep me')
  assert.equal(await fs.readFile(path.join(a.path, 'game.dat'), 'utf8'), 'original')
  assert.equal(await exists(folderFile(a.path)), false)
})

test('duplicate IDs block writes until explicit copy resolution', async (t) => {
  const { p1, lib } = await fixture(t)
  await lib.create(p1, input)
  await fs.cp(path.join(p1, 'A'), path.join(p1, 'copy'), { recursive: true })
  let s = await lib.scan()
  let copies = s.rows.filter((r) => r.duplicate)
  assert.equal(copies.length, 2)
  await assert.rejects(lib.saveValues(copies[0].rowId, copies[0].record!.revision, {}))
  s = await lib.copyIdentity(copies.find((r) => r.name === 'copy')!.rowId)
  assert.equal(s.rows.filter((r) => r.duplicate).length, 0)
})

test('a copy given its own ID does not block full removal or field removal (R-655)', async (t) => {
  const { p1, lib } = await fixture(t)
  let s = await createTextProject(lib, p1)
  const projectId = s.projects[0].project!.projectId
  const attributeId = s.projects[0].project!.fieldBindings[0].attributeId
  const a = s.rows.find((r) => r.name === 'A')!
  await lib.saveValues(a.rowId, a.record!.revision, { [attributeId]: 'title' })
  const copy = path.join(p1, 'copy')
  await fs.cp(path.join(p1, 'A'), copy, { recursive: true })
  s = await lib.scan()
  s = await lib.copyIdentity(s.rows.find((r) => r.name === 'copy')!.rowId)
  const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'))
  const main = await read(folderFile(copy))
  assert.equal((await read(`${folderFile(copy)}.bak`)).folderId, main.folderId)
  await lib.previewFullRemoval(projectId)
  await lib.previewDeleteField(projectId, attributeId)

  // Copies given an ID before R-655 kept the old one in the backup.
  const old = (await read(folderFile(path.join(p1, 'A')))).folderId
  await fs.writeFile(
    `${folderFile(copy)}.bak`,
    JSON.stringify({ ...main, folderId: old, revision: main.revision - 1 })
  )
  await lib.scan()
  await lib.previewFullRemoval(projectId)
  await lib.previewDeleteField(projectId, attributeId)

  // A backup that is more than that is still another folder's.
  await fs.writeFile(
    `${folderFile(copy)}.bak`,
    JSON.stringify({ ...main, folderId: old, revision: main.revision - 2 })
  )
  await lib.scan()
  await assert.rejects(lib.previewFullRemoval(projectId), /身分不符/)
  await assert.rejects(lib.previewDeleteField(projectId, attributeId), /身分不符/)

  // Removing a field puts the new id in such a backup, so the folder does not get stuck again.
  await fs.writeFile(
    `${folderFile(copy)}.bak`,
    JSON.stringify({ ...main, folderId: old, revision: main.revision - 1 })
  )
  await lib.scan()
  await lib.deleteField((await lib.previewDeleteField(projectId, attributeId)).token)
  assert.equal((await read(`${folderFile(copy)}.bak`)).folderId, main.folderId)
  await lib.previewFullRemoval(projectId)
})

// P1\A with a project of its own, and P1\copy, copied from it, with another; both have settings for their root folder.
async function copiedRoot(t: Parameters<typeof fixture>[0]) {
  const { root, p1, lib } = await fixture(t)
  const [original, copy] = [path.join(p1, 'A'), path.join(p1, 'copy')]
  const own = async (dir: string, name: string) => {
    await lib.create(dir, { ...input, name })
    const project = lib.snapshot().projects.find((p) => p.project?.name === name)!.project!
    const folders = { [project.rootFolderId]: 'wide', another: 'wide' }
    await lib.saveProject({
      ...project,
      layoutPresets: [{ id: 'wide', name: 'Wide', cells: project.cells }],
      activeLayoutId: 'wide',
      panelPresets: [{ id: 'wide', name: 'Wide', cells: project.cells }],
      layoutRules: { card: { folders }, panel: { folders } },
      fieldBindings: [{ alias: 'Title', attributeId: 'title', type: 'string' }],
      fieldGroups: [{ groupId: 'names', name: 'Names', memberIds: ['title'] }],
      groupSources: { [project.rootFolderId]: { names: 'title' } },
    })
    return project.projectId
  }
  await lib.create(p1, { ...input, name: 'Parent' })
  const first = await own(original, 'First')
  await fs.cp(original, copy, { recursive: true })
  // Making a project in the copy scans, so both are known as copies from here on.
  const second = await own(copy, 'Second')
  const old = (await readFolder(original)).folderId
  const rowOf = (dir: string) => lib.snapshot().rows.find((row) => row.path === dir)!
  assert.ok(rowOf(copy).duplicate && rowOf(original).duplicate)
  // Every file of the records below a folder, with what is in it.
  const filesOf = async (dir: string) => {
    const names = await fs.readdir(path.join(dir, DATA_DIR), { recursive: true })
    const files = names.filter((name) => /\.(json|bak)$/.test(name)).sort()
    return Promise.all(
      files.map(async (name) => [name, await fs.readFile(path.join(dir, DATA_DIR, name), 'utf8')])
    )
  }
  return { root, p1, lib, original, copy, first, second, old, rowOf, filesOf }
}

test('R-833: a copied folder that is a project root gets an ID of its own, and its project keeps its settings', async (t) => {
  const { p1, lib, original, copy, first, second, old, rowOf, filesOf } = await copiedRoot(t)
  const before = await filesOf(original)
  const parent = await fs.readFile(projectFile(p1, lib.snapshot().projects[0].projectId), 'utf8')
  const alongFile = projectFile(copy, first)
  const along = await fs.readFile(alongFile, 'utf8')
  const was = (await readJson(projectFile(copy, second))) as Project
  const s = await lib.copyIdentity(rowOf(copy).rowId)
  assert.equal(s.rows.filter((row) => row.duplicate).length, 0)
  assert.deepEqual(
    s.projects.map((p) => p.error),
    [undefined, undefined, undefined]
  )
  const id = (await readFolder(copy)).folderId
  assert.notEqual(id, old)
  assert.equal(((await readJson(folderFile(copy) + '.bak')) as { folderId: string }).folderId, id)
  const folders = { another: 'wide', [id]: 'wide' }
  const wanted = {
    ...was,
    rootFolderId: id,
    layoutRules: { card: { folders }, panel: { folders } },
    groupSources: { [id]: { names: 'title' } },
  }
  const file = projectFile(copy, second)
  assert.deepEqual(await readJson(file), { ...wanted, revision: was.revision + 1 })
  assert.deepEqual(await readJson(file + '.bak'), wanted)
  // Neither the folder it was copied from nor any other project changed, nor the definition that came along.
  assert.deepEqual(await filesOf(original), before)
  assert.equal(await fs.readFile(projectFile(p1, s.projects[0].projectId), 'utf8'), parent)
  assert.equal(await fs.readFile(alongFile, 'utf8'), along)
  // It can be saved, put back from its backup, and linked again.
  const now = lib.snapshot().projects.find((p) => p.projectId === second)!.project!
  await lib.saveProject({ ...now, name: 'Renamed' })
  await fs.writeFile(file, '{ broken')
  await lib.scan()
  await lib.restoreProject(second)
  await lib.unlink(second)
  await lib.link(copy)
  assert.equal(lib.snapshot().projects.find((p) => p.projectId === second)!.error, undefined)
})

test('R-833: a project that was unlinked from the copy before can still be linked afterwards', async (t) => {
  const { lib, copy, second, rowOf } = await copiedRoot(t)
  await lib.unlink(second)
  await lib.copyIdentity(rowOf(copy).rowId)
  await lib.link(copy)
  const linked = lib.snapshot().projects.find((p) => p.projectId === second)!
  assert.equal(linked.error, undefined)
  assert.equal(linked.project!.groupSources![linked.project!.rootFolderId].names, 'title')
})

test('R-833: an unlinked project of which only the backup is good gets the new ID in it', async (t) => {
  const { lib, copy, second, rowOf } = await copiedRoot(t)
  await lib.unlink(second)
  const file = projectFile(copy, second)
  await fs.writeFile(file, '{ broken')
  await lib.copyIdentity(rowOf(copy).rowId)
  assert.equal(await fs.readFile(file, 'utf8'), '{ broken')
  await lib.link(copy)
  await lib.restoreProject(second)
  const linked = lib.snapshot().projects.find((p) => p.projectId === second)!
  assert.equal(linked.error, undefined)
  assert.equal(linked.project!.rootFolderId, (await readFolder(copy)).folderId)
})

test('R-833: a copied root changes whole or not at all', async (t) => {
  const { root, lib, copy, second, rowOf, filesOf } = await copiedRoot(t)
  const local = path.join(root, 'local')
  const before = await filesOf(copy)
  const file = projectFile(copy, second)
  const release = await holdFile(file)
  await assert.rejects(lib.copyIdentity(rowOf(copy).rowId), (error: Error) =>
    plainMessage(error.message).includes('已復原本次寫入')
  )
  await release()
  assert.deepEqual(await filesOf(copy), before)

  // A definition that cannot be read would be left behind with the old ID.
  const definition = await fs.readFile(file, 'utf8')
  await fs.writeFile(file, '{ broken')
  await assert.rejects(lib.copyIdentity(rowOf(copy).rowId), (error: Error) =>
    plainMessage(error.message).includes('專案設定目前讀不出來')
  )
  await fs.writeFile(file, definition)
  assert.deepEqual(await filesOf(copy), before)

  // Cut off: the list is there as while the change is made, and the last file was not written yet.
  await lib.copyIdentity(rowOf(copy).rowId)
  const backups = path.join(local, 'maintenance-backups')
  const manifests = await Promise.all(
    (await fs.readdir(backups)).map(async (name) => {
      const list = path.join(backups, name, 'manifest.json')
      return { name, time: (await fs.stat(list)).mtimeMs, files: (await readJson(list)) as any }
    })
  )
  const { name, files } = manifests.sort((a, b) => b.time - a.time)[0]
  const steps = await Promise.all(
    files.files.map(async (step: { path: string; hash: string; backup: string }) => ({
      root: copy,
      path: step.path,
      backup: step.backup,
      before: step.hash,
      after: await fingerprint(step.path),
      stopScan: false,
    }))
  )
  await fs.copyFile(path.join(backups, name, steps.at(-1).backup), steps.at(-1).path)
  const list = path.join(backups, name, 'unfinished.json')
  await fs.writeFile(list, JSON.stringify({ version: 1, files: steps }))
  const next = new Library(local, undefined, false)
  await next.init()
  assert.match(plainMessage(next.recovered.join()), /已把 3 個檔案復原/)
  assert.deepEqual(await filesOf(copy), before)
  assert.equal(await exists(list), false)
})

test('foreign metadata and junctions are not followed or overwritten', async (t) => {
  const { root, p1, lib } = await fixture(t)
  const foreign = path.join(p1, 'A', DATA_DIR)
  await fs.mkdir(foreign)
  await fs.writeFile(path.join(foreign, 'mine.txt'), 'foreign')
  const outside = path.join(root, 'outside')
  await fs.mkdir(outside)
  await fs.symlink(
    outside,
    path.join(p1, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const s = await lib.create(p1, input)
  assert.ok(s.rows.find((r) => r.name === 'A')!.error)
  assert.equal(await exists(path.join(outside, DATA_DIR)), false)
  await assert.rejects(safePath(p1, path.join(p1, 'linked', 'payload')))
  const preview = await lib.previewCleanup(undefined, 'all')
  assert.ok(preview.skipped.some((s) => s.includes('A')))
  await lib.cleanup(preview.token, false)
  assert.equal(await fs.readFile(path.join(foreign, 'mine.txt'), 'utf8'), 'foreign')
})

test('project writes reject overlapping cells and preserve external revision changes', async (t) => {
  const { p1, lib } = await fixture(t)
  const s = await lib.create(p1, input)
  const p = s.projects[0].project!
  const bad = structuredClone(p)
  bad.cells[1].grid = { ...bad.cells[0].grid }
  await assert.rejects(lib.saveProject(bad), /重疊/)
  const file = path.join(p1, DATA_DIR, 'projects', `${p.projectId}.json`)
  await fs.writeFile(file, JSON.stringify({ ...p, revision: 2, name: '外部修改' }))
  await assert.rejects(lib.saveProject({ ...p, name: '舊草稿' }), /版本/)
  assert.equal(((await readJson(file)) as Project).name, '外部修改')
})

test('removing an unused empty root retires all root metadata to verified local recovery and recreates cleanly', async (t) => {
  const { p1, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const project = state.projects[0].project!
  const child = await fs.readFile(folderFile(path.join(p1, 'A')))
  await fs.writeFile(path.join(p1, 'original.txt'), 'MEDIA')
  const primary = await fs.readFile(folderFile(p1))
  const backup = await fs.readFile(folderFile(p1) + '.bak')
  const definition = await fs.readFile(projectFile(p1, project.projectId))
  const preview = await lib.previewRemoveProject(project.projectId)
  assert.equal(preview.rootCleanup, true)
  assert.equal(await exists(folderFile(p1)), true)
  assert.deepEqual((await lib.removeProject(preview.token)).failed, [])
  assert.equal(await exists(path.join(p1, DATA_DIR)), false)
  const recovery = preview.recoveryPath!
  assert.deepEqual(await fs.readFile(path.join(recovery, DATA_DIR, 'folder.json')), primary)
  assert.deepEqual(await fs.readFile(path.join(recovery, DATA_DIR, 'folder.json.bak')), backup)
  assert.deepEqual(
    await fs.readFile(
      path.join(
        recovery,
        DATA_DIR,
        'projects',
        project.projectId + '.json.removed-' + preview.token
      )
    ),
    definition
  )
  assert.equal(((await readJson(path.join(recovery, 'manifest.json'))) as any).root, p1)
  assert.equal(await fs.readFile(path.join(p1, 'original.txt'), 'utf8'), 'MEDIA')
  assert.deepEqual(await fs.readFile(folderFile(path.join(p1, 'A'))), child)
  const next = await lib.create(p1, { ...input, name: 'Recreated' })
  const created = next.projects[0].project!
  assert.notEqual(created.projectId, project.projectId)
  assert.notEqual(created.rootFolderId, project.rootFolderId)
  assert.equal(next.problems.length, 0)
  assert.equal((await lib.link(p1)).projects.length, 1)
})
test('root retirement keeps unknown/shared/overlapping data and rejects additions after preview', async (t) => {
  const { p1, lib } = await fixture(t)
  const state = await lib.create(p1, input)
  const project = state.projects[0].project!
  const preview = await lib.previewRemoveProject(project.projectId)
  const unknown = path.join(p1, DATA_DIR, 'unknown.txt')
  await fs.writeFile(unknown, 'UNKNOWN')
  await assert.rejects(lib.removeProject(preview.token), /根資料夾內容或歸屬已變更/)
  assert.equal(lib.snapshot().projects.length, 1)
  const retained = await lib.previewRemoveProject(project.projectId)
  assert.equal(retained.rootCleanup, false)
  await lib.removeProject(retained.token)
  assert.equal(await fs.readFile(unknown, 'utf8'), 'UNKNOWN')
  assert.ok(await readFolder(p1))
  const next = await lib.create(p1, input)
  assert.equal(next.problems.length, 0)
  const childState = await lib.create(path.join(p1, 'A'), input)
  const parent = childState.projects.find((p) => p.root === p1)!.project!
  await fs.unlink(unknown)
  assert.equal((await lib.previewRemoveProject(parent.projectId)).rootCleanup, false)
})
test('recovery copy or root cleanup failure keeps readable primary identity and recoverable media', async (t) => {
  for (const failure of ['copy', 'unlink', 'rmdir']) {
    const { p1, lib } = await fixture(t)
    const state = await lib.create(p1, input)
    const project = state.projects[0].project!
    const primary = await fs.readFile(folderFile(p1))
    const preview = await lib.previewRemoveProject(project.projectId)
    await fs.writeFile(path.join(p1, 'media.bin'), 'ORIGINAL')
    let release = async () => {}
    if (failure === 'copy') {
      await fs.mkdir(path.dirname(preview.recoveryPath!), { recursive: true })
      await fs.writeFile(preview.recoveryPath!, 'in the way')
    } else if (failure === 'unlink') release = await holdFile(folderFile(p1) + '.bak')
    else release = await holdFolder(path.join(p1, DATA_DIR))
    const result = await lib.removeProject(preview.token)
    await release()
    assert.equal(result.failed.length, 1)
    assert.deepEqual(await fs.readFile(folderFile(p1)), primary)
    assert.equal(await fs.readFile(path.join(p1, 'media.bin'), 'utf8'), 'ORIGINAL')
    if (failure === 'unlink') {
      assert.deepEqual(
        await fs.readFile(path.join(preview.recoveryPath!, DATA_DIR, 'folder.json')),
        primary
      )
    }
    assert.equal((await lib.create(p1, input)).projects[0].error, undefined)
  }
})

test('R-464: a folder and every folder below it are cleared together; another project inside is left alone', async (t) => {
  const { p1, lib } = await fixture(t)
  await fs.writeFile(path.join(p1, 'B', 'C', 'original.txt'), 'original media')
  await fs.mkdir(path.join(p1, 'B', 'D', 'E'), { recursive: true })
  await fs.mkdir(path.join(p1, 'B', 'Inner', 'F'), { recursive: true })
  let s = await lib.create(p1, { ...input, depth: { mode: 'through' as const, level: 4 } })
  // A second project rooted inside the tree that is cleared.
  s = await lib.create(path.join(p1, 'B', 'Inner'), input)
  // A project removed from the list earlier keeps its definition in its root folder; it is not cleared either.
  await fs.mkdir(path.join(p1, 'B', 'Gone'), { recursive: true })
  s = await lib.create(path.join(p1, 'B', 'Gone'), { ...input, name: 'Gone' })
  s = await lib.unlink(s.projects.find((p) => p.project?.name === 'Gone')!.projectId)
  // A folder with a saved tool decision keeps its record, so its protection stays.
  const d = await readFolder(path.join(p1, 'B', 'D'))
  d.details = {
    ...(d.details ?? { schemaVersion: 1 }),
    boundary: { state: 'root', engines: [], evidence: ['使用者指定'], role: 'tool' },
  }
  await saveFolder(path.join(p1, 'B', 'D'), d, d.revision)
  s = await lib.scan()
  const b = s.rows.find((r) => r.path === path.join(p1, 'B'))!
  for (const dir of ['B', 'B/C', 'B/D', 'B/D/E']) {
    assert.equal(await exists(folderFile(path.join(p1, dir))), true, dir)
  }
  // The project's own root is refused: that is the project's "remove completely".
  const top = s.rows.find((r) => r.path === p1)!
  await assert.rejects(lib.previewCleanup(top.rowId, 'tree'), /完全移除/)
  const preview = await lib.previewCleanup(b.rowId, 'tree')
  assert.equal(preview.scope, 'tree')
  assert.equal(preview.count, 3, 'B, C and E (D keeps its tool decision)')
  // Skip lines are messages carrying the folder as a JSON value.
  for (const kept of ['Inner', 'Gone', path.join('B', 'D')]) {
    assert.ok(
      preview.skipped.some((line) =>
        line.includes(
          JSON.stringify(path.join(p1, kept.includes(path.sep) ? kept : path.join('B', kept)))
        )
      ),
      kept + ' is listed as kept'
    )
  }
  assert.ok(!preview.paths.some((p) => p.includes(path.join('B', 'Inner'))))
  await lib.cleanup(preview.token, false)
  for (const dir of ['B', 'B/C', 'B/D/E']) {
    assert.equal(await exists(path.join(p1, dir, DATA_DIR)), false, dir + ' is cleared')
  }
  assert.equal((await readFolder(path.join(p1, 'B', 'D'))).details?.boundary?.role, 'tool')
  assert.equal(await exists(path.join(p1, 'B', 'Gone', DATA_DIR, 'projects')), true)
  assert.equal(
    await exists(folderFile(path.join(p1, 'B', 'Inner'))),
    true,
    'the other project keeps its root'
  )
  assert.equal(await exists(folderFile(path.join(p1, 'B', 'Inner', 'F'))), true)
  assert.equal(await fs.readFile(path.join(p1, 'B', 'C', 'original.txt'), 'utf8'), 'original media')
  // They stay cleared: the cleared folders stop recording, so a rescan does not make them again.
  await lib.scan()
  assert.equal(await exists(folderFile(path.join(p1, 'B', 'D', 'E'))), false)
})

test('R-569: link ignores leftover mismatched project files/backups when a valid project exists, and still rejects when none match', async (t) => {
  const { root, p1, lib } = await fixture(t)
  const created = await lib.create(p1, input)
  const project = created.projects[0].project!
  const projectsDir = path.join(p1, DATA_DIR, 'projects')
  // Leftover stale project json and orphaned .bak from an earlier identity sit beside the valid project.
  await fs.writeFile(
    path.join(projectsDir, 'stale-old-project.json'),
    JSON.stringify({ ...project, projectId: 'stale-old-project', rootFolderId: 'other-root-id' })
  )
  await fs.writeFile(
    path.join(projectsDir, 'orphan-backup.json.bak'),
    JSON.stringify({ ...project, projectId: 'orphan-backup', rootFolderId: 'other-root-id' })
  )
  await fs.writeFile(path.join(projectsDir, 'corrupt-leftover.json'), '{not json')
  // Move/rename the folder and relink it.
  const moved = path.join(root, 'moved', 'renamed-p1')
  await fs.mkdir(path.dirname(moved), { recursive: true })
  await fs.rename(p1, moved)

  const offered = await lib.projectsAt(moved)
  assert.deepEqual(
    offered.map((item) => item.projectId),
    [project.projectId]
  )
  const linked = await lib.link(moved)
  assert.equal(linked.projects.length, 1)
  assert.equal(linked.projects[0].projectId, project.projectId)
  assert.equal(linked.projects[0].error, undefined)

  // If ONLY mismatched project files remain, link must still refuse with identity mismatch.
  await fs.unlink(path.join(moved, DATA_DIR, 'projects', `${project.projectId}.json`))
  await fs.rm(path.join(moved, DATA_DIR, 'projects', `${project.projectId}.json.bak`), {
    force: true,
  })
  const fresh = new Library(path.join(root, 'fresh-only-stale'), undefined, false)
  await fresh.init()
  await assert.rejects(fresh.link(moved), /專案與根資料夾身分不符/)

  // A newer-version project file must never be silently skipped even when other files exist.
  await fs.writeFile(
    path.join(moved, DATA_DIR, 'projects', 'future.json.bak'),
    JSON.stringify({ ...project, projectId: 'future', schemaVersion: 99 })
  )
  await assert.rejects(fresh.link(moved), /較新版本/)
})

test('R-666: prepare loads linked projects without scanning subfolders and scan emits final progress after state update', async (t) => {
  const { root, p1, lib } = await fixture(t)
  const created = await lib.create(p1, { ...input, name: 'AsyncStart' })
  const project = created.projects[0].project!
  const newChild = path.join(p1, 'UnscannedYet')
  await fs.mkdir(newChild, { recursive: true })

  // Open a fresh store pointing at the same userData and run Phase 1 ("prepare") only.
  const store = await coreOperation<string>('libraryOpen', {
    path: path.join(root, 'local'),
    hide: false,
  })
  const prep = await coreOperation<{
    value?: { recovered: string[]; needsScan: boolean }
    state: {
      projects: { project: { projectId: string; project?: Project } }[]
      structure: unknown[]
      progress: { active: boolean }
    }
  }>('library', { store, do: 'prepare', turn: 1 })
  assert.equal(prep.value?.needsScan, true)
  assert.equal(prep.state.projects.length, 1)
  assert.equal(prep.state.projects[0].project.projectId, project.projectId)
  assert.equal(prep.state.projects[0].project.project?.name, 'AsyncStart')
  assert.equal(prep.state.structure.length, 0, 'prepare does not scan subfolders yet')
  assert.equal(
    prep.state.progress.active,
    true,
    'progress starts active until background scan finishes'
  )
  assert.equal(
    await exists(folderFile(newChild)),
    false,
    'prepare must not write folder records during Phase 1'
  )

  // Phase 2 ("scan") emits active=false only AFTER state.structure is populated.
  const events: { active: boolean; visited: number }[] = []
  const scanned = await coreOperation<{
    state: { structure: { path: string }[]; progress: { active: boolean } }
  }>('library', { store, do: 'scan', turn: 2 }, (ev: { active: boolean; visited: number }) => {
    events.push(ev)
  })
  assert.ok(events.length >= 2)
  assert.equal(events.at(-1)?.active, false)
  assert.ok(scanned.state.structure.length >= 4, `expected scanned rows`)
  assert.equal(await exists(folderFile(newChild)), true, 'scan creates the missing folder record')
  assert.equal(scanned.state.progress.active, false)

  // Empty userData needs no background scan.
  const emptyDir = path.join(root, 'empty-local')
  const emptyStore = await coreOperation<string>('libraryOpen', { path: emptyDir, hide: false })
  const emptyPrep = await coreOperation<{
    value?: { recovered: string[]; needsScan: boolean }
    state: { projects: unknown[]; progress: { active: boolean } }
  }>('library', { store: emptyStore, do: 'prepare', turn: 1 })
  assert.equal(emptyPrep.value?.needsScan, false)
  assert.equal(emptyPrep.state.projects.length, 0)
  assert.equal(emptyPrep.state.progress.active, false)
})
