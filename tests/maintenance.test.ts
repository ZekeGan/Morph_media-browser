import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { promisify } from 'node:util'

import { plainMessage } from '../src/shared/message'

import { coreBinary, HostLine } from './support/core'
import { exists, folderFile, projectFile, readFolder } from './support/files'
import { holdFile } from './support/hold'
import { Library } from './support/library'
import { fingerprint, readJson } from './support/records'
import { testBase } from './support/test-base'

async function fixture(t: { after: (callback: () => Promise<void>) => void }) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'maintenance-'))
  const media = path.join(root, 'media')
  const local = path.join(root, 'local')
  await fs.mkdir(path.join(media, 'A'), { recursive: true })
  await fs.writeFile(path.join(media, 'original.bin'), 'ORIGINAL')
  const lib = new Library(local, undefined, false)
  await lib.init()
  await lib.create(media, {
    name: 'Primary',
    scanAll: true,
    depth: { mode: 'through', level: 3 },
  })
  t.after(async () => {
    assert.ok((await fs.realpath(root)).startsWith(base + path.sep))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return { root, media, local, lib }
}

test('field deletion previews identities, zero/false values, references and shared projects; stale and cancelled previews do not write', async (t) => {
  const { lib, media } = await fixture(t)
  let project = lib.snapshot().projects[0].project!
  project = {
    ...project,
    fieldBindings: [
      { alias: 'Same', attributeId: 'target', type: 'number' },
      { alias: 'Other', attributeId: 'keep', type: 'number' },
    ],
    cells: [{ ...project.cells[1], kind: 'field-number', attributeId: 'target' }],
    savedSearches: [
      {
        id: 'query',
        name: 'Saved',
        query: 'Same:0',
        queryAst: {
          version: 1,
          groups: [[{ field: 'target', type: 'number', value: '0', exclude: false }]],
        },
      },
    ],
  }
  await lib.saveProject(project)
  const record = await readFolder(media)
  record.attributes = [
    { attributeId: 'target', key: 'Same', type: 'number', value: 0, source: 'manual' },
    { attributeId: 'keep', key: 'Same', type: 'number', value: 1, source: 'manual' },
  ]
  await fs.writeFile(folderFile(media), JSON.stringify(record))
  await lib.scan()
  const before = await fs.readFile(folderFile(media), 'utf8')
  const preview = await lib.previewDeleteField(project.projectId, 'target')
  assert.equal(preview.fields, 1)
  assert.equal(preview.values, 1)
  assert.equal(preview.folders, 1)
  assert.ok(preview.references >= 2)
  assert.equal(await fs.readFile(folderFile(media), 'utf8'), before)
  record.attributes[0].value = 2
  await fs.writeFile(folderFile(media), JSON.stringify(record))
  await assert.rejects(lib.deleteField(preview.token), /變更|失效/)
  const current = await lib.previewDeleteField(project.projectId, 'target')
  await lib.deleteField(current.token)
  assert.deepEqual(
    (await readFolder(media)).attributes.map((field) => field.attributeId),
    ['keep']
  )
  assert.equal(lib.snapshot().projects[0].project!.fieldBindings.length, 1)
  assert.equal(lib.snapshot().projects[0].project!.cells.length, 0)
  assert.equal(lib.snapshot().projects[0].project!.savedSearches!.length, 0)
  assert.equal(await fs.readFile(path.join(media, 'original.bin'), 'utf8'), 'ORIGINAL')
})
test('full removal includes historical protected descendants and archives, reports overlaps and preserves original/unknown files', async (t) => {
  const { lib, media, local } = await fixture(t)
  const id = lib.snapshot().projects[0].projectId
  await lib.create(path.join(media, 'A'), {
    name: 'Nested',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })
  const nestedId = lib.snapshot().projects[1].projectId
  await lib.create(media, {
    name: 'Same root',
    depth: { mode: 'through', level: 1 },
  })
  await fs.writeFile(path.join(media, '.morph', 'unknown.txt'), 'KEEP')
  const preview = await lib.previewFullRemoval(id)
  assert.equal(preview.affectedProjects[0].name, 'Nested')
  assert.ok(preview.paths.some((file) => file === folderFile(path.join(media, 'A'))))
  assert.equal(preview.affectedProjects.length, 2)
  assert.ok(preview.skipped.some((text) => text.includes('unknown.txt')))
  const result = await lib.fullRemoveProject(preview.token)
  assert.deepEqual(result.failed, [])
  assert.equal(await exists(folderFile(media)), false)
  assert.equal(await exists(folderFile(path.join(media, 'A'))), false)
  assert.equal(await exists(projectFile(path.join(media, 'A'), nestedId)), false)
  assert.equal(lib.snapshot().projects.length, 0)
  assert.equal(await fs.readFile(path.join(media, '.morph', 'unknown.txt'), 'utf8'), 'KEEP')
  assert.equal(await fs.readFile(path.join(media, 'original.bin'), 'utf8'), 'ORIGINAL')
  assert.ok((await fs.readdir(local)).some((name) => name === 'maintenance-backups'))
  await lib.create(path.join(media, 'A'), {
    name: 'New',
    depth: { mode: 'through', level: 1 },
  })
  assert.equal(lib.snapshot().projects.length, 1)
})
test('full removal restores a pristine metadata tree and a recreated project gets a new folder identity', async (t) => {
  const { lib, media } = await fixture(t)
  const old = (await readFolder(media)).folderId
  const preview = await lib.previewFullRemoval(lib.snapshot().projects[0].projectId)
  await lib.fullRemoveProject(preview.token)
  assert.equal(await exists(path.join(media, '.morph')), false)
  await lib.create(media, {
    name: 'New',
    scanAll: true,
    depth: { mode: 'through', level: 3 },
  })
  assert.notEqual((await readFolder(media)).folderId, old)
  assert.equal(await fs.readFile(path.join(media, 'original.bin'), 'utf8'), 'ORIGINAL')
})
test('backup failure prevents full removal and leaves definitions, links, and original bytes intact', async (t) => {
  const { lib, media, local } = await fixture(t)
  // The state itself (a snapshot also carries a generation number that grows with every snapshot, R-448).
  const before = structuredClone(lib.state)
  const bytes = await fs.readFile(folderFile(media))
  const preview = await lib.previewFullRemoval(before.projects[0].projectId)
  await fs.writeFile(path.join(local, 'maintenance-backups'), 'in the way')
  await assert.rejects(lib.fullRemoveProject(preview.token), /os error/)
  assert.deepEqual(await fs.readFile(folderFile(media)), bytes)
  assert.deepEqual(lib.state, before)
  assert.ok(await exists(projectFile(media, before.projects[0].projectId)))
})

// Two folders with a value of the field `target`; what their files are, and a preview of removing it.
async function withField(lib: Library, media: string, more: string[] = []) {
  const project = lib.snapshot().projects[0].project!
  await lib.saveProject({
    ...project,
    fieldBindings: [{ alias: 'Target', attributeId: 'target', type: 'number' }],
  })
  const files = [media, path.join(media, 'A'), ...more].map(folderFile)
  for (const file of files) {
    const record = (await readJson(file)) as { attributes: unknown[] }
    record.attributes = [
      { attributeId: 'target', key: 'Target', type: 'number', value: 1, source: 'manual' },
    ]
    await fs.writeFile(file, JSON.stringify(record))
  }
  await lib.scan()
  const all = [...files, ...files.map((file) => file + '.bak')]
  all.push(projectFile(media, project.projectId))
  const before = new Map(
    await Promise.all(all.map(async (file) => [file, await fingerprint(file)] as const))
  )
  return { files, before, preview: await lib.previewDeleteField(project.projectId, 'target') }
}

const same = async (before: Map<string, string>) => {
  for (const [file, hash] of before) assert.equal(await fingerprint(file), hash, file)
}

test('a change of many records restores the exact bytes when one cannot be written, and needs a place outside for the copies', async (t) => {
  const { lib, media } = await fixture(t)
  const { files, before, preview } = await withField(lib, media)
  const release = await holdFile(files[1])
  await assert.rejects(lib.deleteField(preview.token), (error: Error) =>
    plainMessage(error.message).includes('已復原本次寫入')
  )
  await release()
  await same(before)
  assert.ok(await exists(path.join(preview.recoveryPath, 'manifest.json')))
  assert.equal(await exists(path.join(preview.recoveryPath, 'unfinished.json')), false)

  const inside = new Library(path.join(media, 'local'), undefined, false)
  await inside.init()
  await inside.link(media)
  const id = lib.snapshot().projects[0].projectId
  const again = await inside.previewDeleteField(id, 'target')
  await assert.rejects(inside.deleteField(again.token), /位於修改範圍內/)
  await same(before)
})

test('when the records cannot all be put back, the project stays out of the list so that nothing is made anew', async (t) => {
  const { lib, media, local } = await fixture(t)
  // The copy beside a record is deleted before any record is.
  const child = folderFile(path.join(media, 'A')) + '.bak'
  const preview = await lib.previewFullRemoval(lib.snapshot().projects[0].projectId)
  const exec = promisify(execFile)
  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  const { stdout } = await exec(path.join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'])
  const sid = '*' + stdout.match(/S-1-[\d-]+/)![0]
  // Files can be deleted from the child's folder, but none can be made there.
  const icacls = path.join(system32, 'icacls.exe')
  await exec(icacls, [path.dirname(child), '/deny', `${sid}:(WD)`])
  const release = await holdFile(folderFile(media))
  try {
    await assert.rejects(lib.fullRemoveProject(preview.token), (error: Error) =>
      plainMessage(error.message).includes('部分復原未完成')
    )
  } finally {
    await release()
    await exec(icacls, [path.dirname(child), '/remove:d', sid])
  }
  assert.equal(await exists(child), false)
  assert.equal(lib.snapshot().projects.length, 0)
  assert.deepEqual(await readJson(path.join(local, 'poc-projects.json')), [])
  assert.ok(await exists(path.join(preview.recoveryPath, 'manifest.json')))
  // The user was told; the next start changes nothing more.
  const next = new Library(local, undefined, false)
  await next.init()
  assert.deepEqual(next.recovered, [])
  assert.equal(await exists(child), false)
})

// A program of its own that begins to remove the field `target`, so that it can be ended meanwhile.
async function removeInOwnProgram(lib: Library, local: string) {
  const child = spawn(coreBinary(), { windowsHide: true })
  const line = new HostLine((text) => child.stdin.write(text))
  line.listen(child.stdout)
  child.on('exit', () => line.close())
  const store = await line.ask<string>('libraryOpen', { path: local, hide: false })
  const ask = async (what: string, args: object = {}) =>
    (await line.ask<{ value: any }>('library', { store, do: what, ...args })).value
  await ask('start')
  const { projectId } = lib.snapshot().projects[0]
  const wanted = { projectId, attributeId: 'target' }
  const { token, recoveryPath } = await ask('fieldRemovalPreview', wanted)
  const change = ask('fieldRemoval', { token }).catch((error: Error) => error)
  return { child, change, recoveryPath: recoveryPath as string }
}

// Ends the program as soon as it has written three records; undefined when the change was over before that.
async function cutOffRemoval(lib: Library, media: string, local: string, more: string[]) {
  const { files, before } = await withField(lib, media, more)
  // Asked without waiting for other work: every moment here lets the change go on.
  const written = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs
  const times = files.map(written)
  const { child, change, recoveryPath } = await removeInOwnProgram(lib, local)
  const begun = () =>
    files.filter((file, at) => ![undefined, times[at]].includes(written(file))).length
  const until = performance.now() + 60000
  while (begun() < 3) {
    assert.ok(performance.now() < until, 'the change never began')
    await setImmediate()
  }
  child.kill()
  const end = await change
  const unfinished = path.join(recoveryPath, 'unfinished.json')
  if (!(await exists(unfinished))) return undefined
  assert.match(String(end), /視窗已關閉/)
  return { files, before, unfinished }
}

test('R-645: a change that was cut off is undone at the next start; what was changed since is left and named', async (t) => {
  const { lib, media, local } = await fixture(t)
  const more = Array.from({ length: 120 }, (_, n) => path.join(media, 'More ' + n))
  for (const dir of more) await fs.mkdir(dir)
  await lib.scan()
  // Nothing can hold a change in the middle, so a fast computer may finish it first; then it is begun anew.
  let cut = await cutOffRemoval(lib, media, local, more)
  for (let again = 0; !cut && again < 4; again++) {
    await lib.scan()
    cut = await cutOffRemoval(lib, media, local, more)
  }
  assert.ok(cut, 'the change was over before the program was ended, five times')
  const { files, before, unfinished } = cut
  const changed = async () => {
    const hashes = await Promise.all(files.map((file) => fingerprint(file).catch(() => '')))
    return files.filter((_, at) => hashes[at] && hashes[at] !== before.get(files[at]))
  }
  const [other] = await changed()
  await fs.writeFile(other, 'CHANGED SINCE')

  const next = new Library(local, undefined, false)
  await next.init()
  assert.equal(next.recovered.length, 1)
  const told = plainMessage(next.recovered[0])
  assert.match(told, /上次的批次修改中途停止/)
  assert.ok(told.includes(other), told)
  assert.equal(await fs.readFile(other, 'utf8'), 'CHANGED SINCE')
  before.delete(other)
  await same(before)
  assert.equal(await exists(unfinished), false)
  // Told once, and nothing left to do.
  const again = new Library(local, undefined, false)
  await again.init()
  assert.deepEqual(again.recovered, [])
})

test('R-645: closing the window lets a change that has begun finish', async (t) => {
  const { lib, media, local } = await fixture(t)
  const more = Array.from({ length: 20 }, (_, n) => path.join(media, 'More ' + n))
  for (const dir of more) await fs.mkdir(dir)
  await lib.scan()
  const { files, before } = await withField(lib, media, more)
  const { child, recoveryPath } = await removeInOwnProgram(lib, local)
  const until = performance.now() + 60000
  while (!(await exists(path.join(recoveryPath, 'unfinished.json')))) {
    assert.ok(performance.now() < until, 'the change never began')
  }
  const gone = once(child, 'exit')
  child.stdin.end()
  await gone
  assert.equal(await exists(path.join(recoveryPath, 'unfinished.json')), false)
  for (const file of files) assert.notEqual(await fingerprint(file), before.get(file), file)
  const next = new Library(local, undefined, false)
  await next.init()
  assert.deepEqual(next.recovered, [])
})

test('R-645: a folder whose first record was never finished gets one', async (t) => {
  const { lib, media } = await fixture(t)
  const dir = path.join(media, 'New')
  const data = path.dirname(folderFile(dir))
  await fs.mkdir(data, { recursive: true })
  const left = `folder.json.${randomUUID()}.tmp`
  await fs.writeFile(path.join(data, left), '{"kind"')
  await fs.writeFile(path.join(data, left + '.bak'), '')
  await lib.scan()
  assert.equal(lib.snapshot().rows.find((row) => row.path === dir)!.error, undefined)
  assert.ok((await readFolder(dir)).folderId)
})

test('R-645: records that cannot be reached at the next start are put back at a later one', async (t) => {
  const { lib, media, local, root } = await fixture(t)
  const { before, preview } = await withField(lib, media)
  await lib.deleteField(preview.token)
  // The list as it is while the change is made, of the records that it had changed.
  const { files } = (await readJson(path.join(preview.recoveryPath, 'manifest.json'))) as {
    files: { path: string; hash: string; backup: string }[]
  }
  const steps = await Promise.all(
    files.map(async ({ path: file, hash, backup }) => ({
      root: media,
      path: file,
      backup,
      before: hash,
      after: await fingerprint(file),
      stopScan: false,
    }))
  )
  const unfinished = path.join(preview.recoveryPath, 'unfinished.json')
  await fs.writeFile(unfinished, JSON.stringify({ version: 1, files: steps }))
  const start = async () => {
    const next = new Library(local, undefined, false)
    await next.init()
    return next.recovered.map(plainMessage).join()
  }
  const release = await holdFile(files[0].path)
  assert.match(await start(), /下次啟動會再試/)
  await release()
  assert.equal(((await readJson(unfinished)) as { files: unknown[] }).files.length, 1)
  assert.match(await start(), /已把 1 個檔案復原/)
  assert.equal(await exists(unfinished), false)
  await same(before)

  // Done again before they could be put back: the older list does not undo it.
  await fs.writeFile(unfinished, JSON.stringify({ version: 1, files: steps }))
  await lib.scan()
  const { projectId } = lib.snapshot().projects[0]
  await lib.deleteField((await lib.previewDeleteField(projectId, 'target')).token)
  assert.equal(await exists(unfinished), false)
  assert.equal(await start(), '')
  for (const step of steps) assert.equal(await fingerprint(step.path), step.after, step.path)

  // A project that was moved or deleted is told of once: its drive is there.
  await fs.writeFile(unfinished, JSON.stringify({ version: 1, files: steps }))
  const away = path.join(root, 'away')
  await fs.rename(media, away)
  assert.match(await start(), /沒有復原/)
  assert.equal(await start(), '')
  await fs.rename(away, media)
  for (const step of steps) assert.equal(await fingerprint(step.path), step.after, step.path)

  // A list that cannot be read changes nothing.
  await fs.writeFile(unfinished, '{"version":1,"files":[{"root":"C:\\\\","path":"D:\\\\x"}]}')
  assert.match(await start(), /復原清單讀不出來/)
  for (const step of steps) assert.equal(await fingerprint(step.path), step.after, step.path)
})

test('full removal invalidates changed bindings and added metadata, excludes ancestors and never recreates removed records', async (t) => {
  const { lib, media } = await fixture(t)
  const ancestor = lib.snapshot().projects[0].projectId
  await lib.create(path.join(media, 'A'), {
    name: 'Nested',
    scanAll: true,
    depth: { mode: 'through', level: 1 },
  })
  const nested = lib.snapshot().projects[1].projectId
  const preview = await lib.previewFullRemoval(nested)
  assert.ok(preview.affectedProjects.some((p) => p.projectId === ancestor))
  await fs.writeFile(path.join(media, 'A', '.morph', 'unknown-after-preview'), 'KEEP')
  await assert.rejects(lib.fullRemoveProject(preview.token), /變更/)
  assert.ok(await exists(folderFile(path.join(media, 'A'))))
  const current = await lib.previewFullRemoval(nested)
  await lib.fullRemoveProject(current.token)
  await lib.scan()
  assert.equal(await exists(folderFile(path.join(media, 'A'))), false)
  assert.ok(lib.snapshot().projects[0].project!.excludedRelativePaths.includes('A'))
  const stale = await lib.previewFullRemoval(ancestor)
  await lib.create(media, {
    name: 'Other',
    depth: { mode: 'through', level: 1 },
  })
  await assert.rejects(lib.fullRemoveProject(stale.token), /已過期|找不到/)
})
test('field deletion counts false and zero across shared/private values and projects, without deleting equal names with different identities', async (t) => {
  const { lib, media } = await fixture(t)
  const first = lib.snapshot().projects[0].projectId
  await lib.create(media, {
    name: 'Shared',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })
  for (const ref of lib.snapshot().projects) {
    await lib.saveProject({
      ...ref.project!,
      fieldBindings: [
        { alias: 'Flag', attributeId: 'flag', type: 'boolean' },
        { alias: 'Score', attributeId: 'score', type: 'number' },
      ],
      cells: [{ ...ref.project!.cells[1], kind: 'field-boolean', attributeId: 'flag' }],
    })
  }
  const record = await readFolder(media)
  record.attributes = [
    { attributeId: 'flag', key: 'Flag', type: 'boolean', value: false, source: 'manual' },
    { attributeId: 'other-flag', key: 'Flag', type: 'boolean', value: true, source: 'manual' },
  ]
  record.projectOverrides[first] = [
    { attributeId: 'flag', key: 'Flag', type: 'boolean', value: false, source: 'manual' },
  ]
  record.projectOverrides['unlinked-owner'] = [
    { attributeId: 'flag', key: 'Flag', type: 'boolean', value: true, source: 'manual' },
  ]
  await fs.writeFile(folderFile(media), JSON.stringify(record))
  await lib.scan()
  const preview = await lib.previewDeleteField(first, 'flag')
  assert.equal(preview.fields, 2)
  assert.equal(preview.values, 2)
  assert.equal(preview.projects.length, 2)
  assert.ok(preview.skipped.some((text) => text.includes('unlinked-owner')))
  await lib.deleteField(preview.token)
  assert.deepEqual(
    (await readFolder(media)).attributes.map((a) => a.attributeId),
    ['other-flag']
  )
  assert.deepEqual((await readFolder(media)).projectOverrides[first], [])
  assert.equal((await readFolder(media)).projectOverrides['unlinked-owner'][0].value, true)
  for (const ref of lib.snapshot().projects) {
    assert.equal(
      ref.project!.fieldBindings.some((field) => field.attributeId === 'flag'),
      false
    )
  }
})
test('field preview expires when another indexed folder enters the affected scope', async (t) => {
  const { lib, media } = await fixture(t)
  const project = lib.snapshot().projects[0].project!
  await lib.saveProject({
    ...project,
    fieldBindings: [{ attributeId: 'flag', alias: 'Flag', type: 'boolean' }],
  })
  const preview = await lib.previewDeleteField(project.projectId, 'flag')
  const before = await fs.readFile(projectFile(media, project.projectId))
  await fs.mkdir(path.join(media, 'Added'))
  await lib.scan()
  const record = await readFolder(path.join(media, 'Added'))
  record.attributes = [
    { attributeId: 'flag', key: 'Flag', type: 'boolean', value: false, source: 'manual' },
  ]
  await fs.writeFile(folderFile(path.join(media, 'Added')), JSON.stringify(record))
  await lib.scan()
  await assert.rejects(lib.deleteField(preview.token), /已過期|找不到/)
  assert.deepEqual(await fs.readFile(projectFile(media, project.projectId)), before)
})
test('field deletion also scrubs backup-only references and preserves unrelated legacy searches on imported fields', async (t) => {
  const { lib, media } = await fixture(t)
  const first = lib.snapshot().projects[0].project!
  await lib.saveProject({
    ...first,
    fieldBindings: [{ attributeId: 'target', alias: 'Target', type: 'number' }],
  })
  await lib.create(path.join(media, 'A'), {
    name: 'Backup only',
    depth: { mode: 'through', level: 1 },
  })
  const other = lib.snapshot().projects[1].project!
  const projectBackup = projectFile(path.join(media, 'A'), other.projectId) + '.bak'
  await fs.writeFile(
    projectBackup,
    JSON.stringify({
      ...other,
      fieldBindings: [{ attributeId: 'target', alias: 'Target', type: 'number' }],
    })
  )
  const record = await readFolder(path.join(media, 'A'))
  await fs.writeFile(
    folderFile(path.join(media, 'A')) + '.bak',
    JSON.stringify({
      ...record,
      attributes: [
        { attributeId: 'target', key: 'Target', type: 'number', value: 0, source: 'manual' },
      ],
    })
  )
  const rootRecord = await readFolder(media)
  rootRecord.attributes = [
    {
      attributeId: 'imported',
      key: 'Imported',
      type: 'string',
      value: 'example',
      source: 'manual',
    },
  ]
  await fs.writeFile(folderFile(media), JSON.stringify(rootRecord))
  const current = (await readJson(projectFile(media, first.projectId))) as typeof first
  current.savedSearches = [
    { id: 'legacy', name: 'Imported search', query: 'Imported:example' },
    { id: 'unknown', name: 'Unknown', query: 'Unavailable:value' },
  ]
  await fs.writeFile(projectFile(media, first.projectId), JSON.stringify(current))
  await lib.scan()
  const preview = await lib.previewDeleteField(first.projectId, 'target')
  assert.ok(preview.projects.some((p) => p.projectId === other.projectId))
  await lib.deleteField(preview.token)
  assert.equal(((await readJson(projectBackup)) as typeof first).fieldBindings.length, 0)
  assert.equal(
    ((await readJson(folderFile(path.join(media, 'A')) + '.bak')) as typeof rootRecord).attributes
      .length,
    0
  )
  assert.equal(lib.snapshot().projects[0].project!.savedSearches!.length, 2)
})
test('full metadata inventory handles historical game records and archived definitions; rejects junctions and preserves unknown/corrupt files', async (t) => {
  const { lib, media, root } = await fixture(t)
  const project = lib.snapshot().projects[0]
  const historical = path.join(media, 'A', 'resources', 'app', 'data')
  await fs.mkdir(historical, { recursive: true })
  await fs.cp(path.join(media, 'A', '.morph'), path.join(historical, '.morph'), {
    recursive: true,
  })
  await fs.copyFile(
    projectFile(media, project.projectId),
    projectFile(media, project.projectId) + '.removed-history'
  )
  await fs.writeFile(path.join(media, 'A', 'UnityPlayer.dll'), 'CONTROLLED')
  await fs.mkdir(path.join(media, 'A', 'A_Data'))
  const outside = path.join(root, 'outside')
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'original'), 'OUTSIDE')
  await fs.symlink(outside, path.join(media, 'linked'), 'junction')
  const preview = await lib.previewFullRemoval(project.projectId)
  assert.ok(preview.paths.includes(folderFile(historical)))
  assert.ok(preview.paths.some((file) => file.endsWith('.removed-history')))
  assert.ok(preview.skipped.some((file) => file.includes('linked')))
  await lib.fullRemoveProject(preview.token)
  assert.equal(await exists(folderFile(historical)), false)
  assert.equal(await fs.readFile(path.join(outside, 'original'), 'utf8'), 'OUTSIDE')
})
