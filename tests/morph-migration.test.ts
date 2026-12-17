// R-587: Plan B migration and dual-read compatibility for .media-viewer -> .morph and %APPDATA%/media-viewer -> %APPDATA%/morph.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { plainMessage } from '../src/shared/message'
import { DATA_DIR, LEGACY_DATA_DIR } from '../src/shared/model'
import {
  checkManifest,
  EXPORT_KIND,
  EXPORT_VERSION,
  exportPathRole,
  normalizeExportPath,
} from '../src/shared/project-export'
import { FORMAT_VERSION } from '../src/shared/upgrade'

import { createBackup, previewBackup } from '../src/backend/backup'
import { Explorer } from '../src/backend/explorer'
import {
  ensureFolder,
  exists,
  folderFile,
  migrateMetaDir,
  projectFile,
  readFolder,
  saveFolder,
} from '../src/backend/files'
import { hiddenFileNames } from '../src/backend/hidden'
import { Library } from '../src/backend/library'
import { managedTree } from '../src/backend/maintenance'
import { resolveUserDataDir } from '../src/backend/userdata'
import { WorkspaceStore } from '../src/backend/workspace'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const desktop = {
  choose: async () => undefined,
  open: async () => {},
  launch: async () => {},
  thumbnail: async () => Buffer.alloc(0),
}

async function sandbox(t: { after: (fn: () => Promise<void>) => void }, name: string) {
  const base = await fs.realpath(path.resolve('.test-output')).catch(async () => {
    await fs.mkdir(path.resolve('.test-output'), { recursive: true })
    return fs.realpath(path.resolve('.test-output'))
  })
  const root = await fs.mkdtemp(path.join(base, `${name}-`))
  t.after(async () => {
    const target = await fs.realpath(root)
    if (!target.toLowerCase().startsWith((base + path.sep).toLowerCase())) {
      throw new Error('Unsafe test cleanup')
    }
    await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return root
}

// Helper: convert every .morph folder under a root back into legacy .media-viewer to simulate a pre-R-587 library.
async function downgradeToLegacyMeta(dir: string): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const full = path.join(dir, entry.name)
    if (entry.name === DATA_DIR) {
      await fs.rename(full, path.join(dir, LEGACY_DATA_DIR))
    } else {
      await downgradeToLegacyMeta(full)
    }
  }
}

test('R-587: resolveUserDataDir migrates legacy media-viewer to morph with conflict, error and link guards', async (t) => {
  const base = await sandbox(t, 'r587-userdata')

  // 1. Fresh install: neither exists -> uses morph without migrating.
  const fresh = path.join(base, 'fresh')
  await fs.mkdir(fresh)
  assert.deepEqual(resolveUserDataDir(fresh), {
    dir: path.join(fresh, 'morph'),
    migrated: false,
  })

  // 2. Legacy exists, target absent -> atomically renames to morph and preserves contents.
  const migrate = path.join(base, 'migrate')
  await fs.mkdir(path.join(migrate, 'media-viewer'), { recursive: true })
  await fs.writeFile(path.join(migrate, 'media-viewer', 'poc-projects.json'), '[{"ok":1}]')
  const migrated = resolveUserDataDir(migrate)
  assert.deepEqual(migrated, { dir: path.join(migrate, 'morph'), migrated: true })
  assert.equal(await exists(path.join(migrate, 'media-viewer')), false)
  assert.equal(
    await fs.readFile(path.join(migrate, 'morph', 'poc-projects.json'), 'utf8'),
    '[{"ok":1}]'
  )

  // 3. Empty morph directory + legacy media-viewer -> removes empty placeholder and migrates.
  const emptyTarget = path.join(base, 'empty-target')
  await fs.mkdir(path.join(emptyTarget, 'morph'), { recursive: true })
  await fs.mkdir(path.join(emptyTarget, 'media-viewer'), { recursive: true })
  await fs.writeFile(path.join(emptyTarget, 'media-viewer', 'workspace-ui.json'), '{"v":1}')
  assert.deepEqual(resolveUserDataDir(emptyTarget), {
    dir: path.join(emptyTarget, 'morph'),
    migrated: true,
  })
  assert.equal(await exists(path.join(emptyTarget, 'media-viewer')), false)
  assert.equal(
    await fs.readFile(path.join(emptyTarget, 'morph', 'workspace-ui.json'), 'utf8'),
    '{"v":1}'
  )

  // 4. Both exist and morph is non-empty -> conflict: keeps both untouched, uses morph.
  const conflict = path.join(base, 'conflict')
  await fs.mkdir(path.join(conflict, 'morph'), { recursive: true })
  await fs.mkdir(path.join(conflict, 'media-viewer'), { recursive: true })
  await fs.writeFile(path.join(conflict, 'morph', 'workspace-ui.json'), '{"new":true}')
  await fs.writeFile(path.join(conflict, 'media-viewer', 'workspace-ui.json'), '{"old":true}')
  assert.deepEqual(resolveUserDataDir(conflict), {
    dir: path.join(conflict, 'morph'),
    migrated: false,
    conflict: true,
  })
  assert.equal(
    await fs.readFile(path.join(conflict, 'morph', 'workspace-ui.json'), 'utf8'),
    '{"new":true}'
  )
  assert.equal(
    await fs.readFile(path.join(conflict, 'media-viewer', 'workspace-ui.json'), 'utf8'),
    '{"old":true}'
  )

  // 5. Rename failure (e.g. locked file) -> falls back safely to legacy so user data stays accessible.
  const locked = path.join(base, 'locked')
  await fs.mkdir(path.join(locked, 'media-viewer'), { recursive: true })
  await fs.writeFile(path.join(locked, 'media-viewer', 'poc-projects.json'), '[]')
  const fallback = resolveUserDataDir(locked, {
    renameSync: () => {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    },
  })
  assert.equal(fallback.dir, path.join(locked, 'media-viewer'))
  assert.equal(fallback.migrated, false)
  assert.match(fallback.fallbackReason ?? '', /EBUSY/)

  // 6. Legacy is a regular file (or junction/symlink) -> refused, never renamed.
  const notDir = path.join(base, 'not-dir')
  await fs.mkdir(notDir)
  await fs.writeFile(path.join(notDir, 'media-viewer'), 'FILE')
  assert.deepEqual(resolveUserDataDir(notDir), {
    dir: path.join(notDir, 'morph'),
    migrated: false,
  })
  assert.equal(await fs.readFile(path.join(notDir, 'media-viewer'), 'utf8'), 'FILE')

  const linkBase = path.join(base, 'link-base')
  const outside = path.join(base, 'outside')
  await fs.mkdir(linkBase)
  await fs.mkdir(outside)
  await fs.symlink(outside, path.join(linkBase, 'media-viewer'), 'junction')
  assert.deepEqual(resolveUserDataDir(linkBase), {
    dir: path.join(linkBase, 'morph'),
    migrated: false,
  })
  assert.equal(await exists(path.join(linkBase, 'morph')), false)
})

test('R-587: legacy .media-viewer reads without writing and atomically migrates to .morph on write', async (t) => {
  const root = await sandbox(t, 'r587-lazy-migrate')
  const media = path.join(root, 'Media')
  const local = path.join(root, 'local')
  const folderA = path.join(media, 'Folder A')
  await fs.mkdir(folderA, { recursive: true })
  await fs.writeFile(path.join(folderA, '001.png'), TINY_PNG)
  const coverSrc = path.join(root, 'cover.png')
  await fs.writeFile(coverSrc, TINY_PNG)

  const initLib = new Library(local, undefined, false)
  await initLib.init()
  await initLib.create(media, { name: 'Legacy', depth: { mode: 'through', level: 2 } })
  const project = initLib.snapshot().projects[0].project!
  project.fieldBindings.push({ alias: 'Note', attributeId: 'note', type: 'string' })
  await initLib.saveProject(project)
  const rowA0 = initLib.snapshot().rows.find((r) => r.name === 'Folder A')!
  await initLib.addImage(rowA0.rowId, rowA0.record!.revision, coverSrc)
  // Put an unknown file in Folder A's metadata dir to ensure migration moves everything intact.
  await fs.writeFile(path.join(folderA, DATA_DIR, 'user-note.txt'), 'KEEP')

  // Convert entire tree back to legacy .media-viewer.
  await downgradeToLegacyMeta(media)
  assert.equal(await exists(path.join(media, LEGACY_DATA_DIR)), true)
  assert.equal(await exists(path.join(media, DATA_DIR)), false)
  assert.equal(await exists(path.join(folderA, LEGACY_DATA_DIR)), true)
  assert.equal(await exists(path.join(folderA, DATA_DIR)), false)

  // Reopen: read-only operations (init, scan, projectsAt, asset, explorer.content, managedTree) MUST NOT rename.
  const lib = new Library(local, undefined, false)
  await lib.init()
  const snap = lib.snapshot()
  assert.equal(snap.projects[0].error, undefined)
  assert.equal(snap.projects[0].project?.name, 'Legacy')
  const rowA = snap.rows.find((r) => r.name === 'Folder A')!
  assert.ok(rowA.record)
  assert.equal(rowA.record.assets.length, 1)
  assert.equal((await lib.projectsAt(media)).length, 1)
  const asset = await lib.asset(rowA.rowId, rowA.record.assets[0].assetId)
  assert.ok(asset.file.includes(LEGACY_DATA_DIR))
  assert.equal((await fs.readFile(asset.file)).equals(TINY_PNG), true)

  const explorer = new Explorer(lib, local, desktop)
  try {
    const content = await explorer.content(rowA.rowId)
    assert.ok(!content.entries.some((e) => e.name === LEGACY_DATA_DIR || e.name === DATA_DIR))
    assert.equal(await exists(path.join(folderA, LEGACY_DATA_DIR)), true)
    assert.equal(await exists(path.join(folderA, DATA_DIR)), false)

    // Refused write (stale revision) MUST NOT rename .media-viewer -> .morph.
    await assert.rejects(lib.saveValues(rowA.rowId, rowA.record.revision + 99, { note: 'bad' }))
    assert.equal(await exists(path.join(folderA, LEGACY_DATA_DIR)), true)
    assert.equal(await exists(path.join(folderA, DATA_DIR)), false)

    // Valid write on Folder A atomically migrates Folder A's .media-viewer -> .morph (leaving root untouched).
    await lib.saveValues(rowA.rowId, rowA.record.revision, { note: 'migrated' })
    assert.equal(await exists(path.join(folderA, DATA_DIR)), true)
    assert.equal(await exists(path.join(folderA, LEGACY_DATA_DIR)), false)
    assert.equal(await exists(path.join(media, LEGACY_DATA_DIR)), true)
    assert.equal(await exists(path.join(media, DATA_DIR)), false)
    assert.equal((await readFolder(folderA)).attributes[0].value, 'migrated')
    assert.equal(await fs.readFile(path.join(folderA, DATA_DIR, 'user-note.txt'), 'utf8'), 'KEEP')
    // Asset continues to load from .morph now.
    const movedAsset = await lib.asset(rowA.rowId, rowA.record.assets[0].assetId)
    assert.ok(movedAsset.file.includes(DATA_DIR))
    assert.equal((await fs.readFile(movedAsset.file)).equals(TINY_PNG), true)

    // Project save migrates root's .media-viewer -> .morph.
    const currentProject = lib.snapshot().projects[0].project!
    await lib.saveProject({ ...currentProject, name: 'Legacy Renamed' })
    assert.equal(await exists(path.join(media, DATA_DIR)), true)
    assert.equal(await exists(path.join(media, LEGACY_DATA_DIR)), false)
    assert.equal(await exists(projectFile(media, currentProject.projectId)), true)
  } finally {
    await explorer.close()
  }
})

test('R-587: conflict (both .morph and .media-viewer), newer format, symlink and game protection safety', async (t) => {
  const root = await sandbox(t, 'r587-safety')
  const media = path.join(root, 'Media')
  const local = path.join(root, 'local')
  const both = path.join(media, 'Both')
  const newer = path.join(media, 'Newer')
  const game = path.join(media, 'MyGame')
  const gameInner = path.join(game, 'MyGame_Data')
  await fs.mkdir(both, { recursive: true })
  await fs.mkdir(newer, { recursive: true })
  await fs.mkdir(gameInner, { recursive: true })
  await fs.writeFile(path.join(game, 'MyGame.exe'), 'FAKE')
  await fs.writeFile(path.join(game, 'UnityPlayer.dll'), 'FAKE')

  const lib = new Library(local, undefined, false)
  await lib.init()
  await lib.create(media, { name: 'Safety', depth: { mode: 'through', level: 3 } })
  const proj = lib.snapshot().projects[0].project!
  proj.fieldBindings.push({ alias: 'Tag', attributeId: 'tag', type: 'string' })
  await lib.saveProject(proj)

  // 1. Conflict: place a legacy .media-viewer beside Both's .morph.
  await fs.cp(path.join(both, DATA_DIR), path.join(both, LEGACY_DATA_DIR), { recursive: true })
  await fs.writeFile(path.join(both, LEGACY_DATA_DIR, 'legacy-marker.txt'), 'OLD')

  // 2. Newer schemaVersion inside legacy .media-viewer must never be migrated or overwritten.
  await downgradeToLegacyMeta(newer)
  const newerFile = path.join(newer, LEGACY_DATA_DIR, 'folder.json')
  const newerRec = JSON.parse(await fs.readFile(newerFile, 'utf8'))
  newerRec.schemaVersion = FORMAT_VERSION.folder + 1
  await fs.writeFile(newerFile, JSON.stringify(newerRec, null, 2))

  // 3. Protected game internal folder with leftover .media-viewer must never be migrated.
  await fs.mkdir(path.join(gameInner, LEGACY_DATA_DIR), { recursive: true })
  await fs.writeFile(path.join(gameInner, LEGACY_DATA_DIR, 'keep.txt'), 'PROTECTED')

  const snap = await lib.scan()
  assert.ok(
    snap.problems.some((p) => p.includes('同時存在 .morph 與舊版 .media-viewer')),
    'scan reports conflict warning when both .morph and .media-viewer exist'
  )

  // Writing to Both updates .morph and leaves .media-viewer untouched.
  const bothRow = snap.rows.find((r) => r.name === 'Both')!
  await lib.saveValues(bothRow.rowId, bothRow.record!.revision, { tag: 'new-val' })
  assert.equal((await readFolder(both)).attributes[0].value, 'new-val')
  assert.equal(
    await fs.readFile(path.join(both, LEGACY_DATA_DIR, 'legacy-marker.txt'), 'utf8'),
    'OLD'
  )

  // managedTree skips legacy .media-viewer when .morph exists and never treats it as a media subfolder.
  const tree = await managedTree(media)
  assert.ok(tree.skipped.some((s) => plainMessage(s).includes(path.join(both, LEGACY_DATA_DIR))))
  assert.ok(!tree.files.some((f) => f.path.includes(path.join(both, LEGACY_DATA_DIR))))

  // Newer format in legacy .media-viewer stays untouched.
  assert.equal(await exists(path.join(newer, LEGACY_DATA_DIR)), true)
  assert.equal(await exists(path.join(newer, DATA_DIR)), false)
  await assert.rejects(saveFolder(newer, { ...newerRec, schemaVersion: 2 }, newerRec.revision))
  assert.equal(await exists(path.join(newer, LEGACY_DATA_DIR)), true)

  // Protected game inner .media-viewer stays untouched.
  assert.equal(await exists(path.join(gameInner, LEGACY_DATA_DIR, 'keep.txt')), true)
  assert.equal(await exists(path.join(gameInner, DATA_DIR)), false)

  // 4. Symlink/junction .media-viewer is rejected by migrateMetaDir and readFolder.
  const linkDir = path.join(root, 'LinkDir')
  const decoy = path.join(root, 'Decoy')
  await fs.mkdir(linkDir)
  await fs.mkdir(decoy)
  await fs.symlink(decoy, path.join(linkDir, LEGACY_DATA_DIR), 'junction')
  await assert.rejects(readFolder(linkDir), /符號連結|junction/)
  await assert.rejects(migrateMetaDir(linkDir, false), /符號連結|junction/)
})

test('R-587: Windows hidden attribute (+H) is set on newly created and migrated .morph folders', async (t) => {
  if (process.platform !== 'win32') return
  const root = await sandbox(t, 'r587-hidden')
  const media = path.join(root, 'Media')
  const child = path.join(media, 'Item')
  await fs.mkdir(child, { recursive: true })
  const local = path.join(root, 'local')

  // Create with hide=true -> new .morph is hidden.
  const lib = new Library(local, undefined, true)
  await lib.init()
  await lib.create(media, { name: 'Hidden', depth: { mode: 'through', level: 2 } })
  assert.equal((await hiddenFileNames(child)).has(DATA_DIR), true)

  // Downgrade child to unhidden .media-viewer, then write -> migrated .morph gets +H.
  await fs.rename(path.join(child, DATA_DIR), path.join(child, LEGACY_DATA_DIR))
  const rec = await readFolder(child)
  await saveFolder(child, rec, rec.revision, { hide: true })
  assert.equal(await exists(path.join(child, DATA_DIR)), true)
  assert.equal((await hiddenFileNames(child)).has(DATA_DIR), true)
})

test('R-587: cleanup, field maintenance, export and old .media-viewer backup import work seamlessly', async (t) => {
  const root = await sandbox(t, 'r587-ops-and-backup')
  const srcMedia = path.join(root, 'Src')
  const srcLocal = path.join(root, 'src-local')
  const childA = path.join(srcMedia, 'A')
  const childB = path.join(srcMedia, 'B')
  await fs.mkdir(childA, { recursive: true })
  await fs.mkdir(childB, { recursive: true })

  const lib = new Library(srcLocal, undefined, false)
  await lib.init()
  await lib.create(srcMedia, { name: 'Ops', depth: { mode: 'through', level: 2 } })
  const proj = lib.snapshot().projects[0].project!
  proj.fieldBindings.push({ alias: 'Maker', attributeId: 'maker', type: 'string' })
  await lib.saveProject(proj)
  const rowA = lib.snapshot().rows.find((r) => r.name === 'A')!
  const rowB = lib.snapshot().rows.find((r) => r.name === 'B')!
  await lib.saveValues(rowA.rowId, rowA.record!.revision, { maker: 'Studio A' })
  await lib.saveValues(rowB.rowId, rowB.record!.revision, { maker: 'Studio B' })

  // Downgrade whole project to legacy .media-viewer.
  await downgradeToLegacyMeta(srcMedia)

  // 1. Export & backup from an unmigrated .media-viewer project normalizes manifest paths to .morph without altering source.
  const store = new WorkspaceStore(srcLocal, ['zh-TW'])
  await store.init()
  const reopened = new Library(srcLocal, undefined, false)
  await reopened.init()
  const backupOut = path.join(root, 'backup-out')
  await fs.mkdir(backupOut)
  const backed = await createBackup(reopened, store, [proj.projectId], backupOut, '0.42.2-beta')
  assert.equal(await exists(path.join(srcMedia, LEGACY_DATA_DIR)), true)
  assert.equal(await exists(path.join(srcMedia, DATA_DIR)), false)

  // previewBackup locates the unmigrated legacy root definition.
  const bPreview = await previewBackup(reopened, store, [proj.projectId], backed.dir)
  assert.equal(bPreview.projects[0].state, 'ready')

  // 2. Construct an old-style export bundle whose manifest uses .media-viewer/... paths and import into:
  //    (a) a fresh destination -> lands in .morph/
  //    (b) an existing destination with .media-viewer/folder.json -> detects conflict/same and keeps existing record!
  const exportOut = path.join(root, 'export-out')
  await fs.mkdir(exportOut)
  const exp = await reopened.exportProject(proj.projectId, exportOut, '0.42.2-beta')
  const legacyBundle = path.join(root, 'legacy-bundle')
  await fs.cp(exp.dir, legacyBundle, { recursive: true })
  const manifestPath = path.join(legacyBundle, 'manifest.json')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  // Rewrite bundle files & manifest back to legacy .media-viewer paths.
  await downgradeToLegacyMeta(path.join(legacyBundle, 'files'))
  manifest.files = await Promise.all(
    manifest.files.map(async (entry: { path: string; sha256: string; size: number }) => {
      const legacyRel = entry.path.replace(/(^|\/)\.morph\//, `$1${LEGACY_DATA_DIR}/`)
      const fileBytes = await fs.readFile(path.join(legacyBundle, 'files', ...legacyRel.split('/')))
      assert.equal(exportPathRole(legacyRel) !== undefined, true)
      assert.equal(normalizeExportPath(legacyRel), entry.path)
      return {
        path: legacyRel,
        sha256: createHash('sha256').update(fileBytes).digest('hex'),
        size: fileBytes.length,
      }
    })
  )
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2))

  // (a) Import legacy bundle into fresh folder -> writes .morph/.
  const dstFresh = path.join(root, 'DstFresh')
  await fs.mkdir(path.join(dstFresh, 'A'), { recursive: true })
  await fs.mkdir(path.join(dstFresh, 'B'), { recursive: true })
  const dstFreshLib = new Library(path.join(root, 'dst-fresh-local'), undefined, false)
  await dstFreshLib.init()
  const freshPreview = await dstFreshLib.previewProjectImport(legacyBundle, dstFresh)
  assert.equal(freshPreview.blocker, undefined)
  assert.equal(freshPreview.conflicts, 0)
  await dstFreshLib.applyProjectImport(freshPreview.token, false)
  assert.equal(await exists(folderFile(path.join(dstFresh, 'A'))), true)
  assert.equal(await exists(path.join(dstFresh, 'A', LEGACY_DATA_DIR)), false)
  assert.equal((await readFolder(path.join(dstFresh, 'A'))).attributes[0].value, 'Studio A')

  // (b) Import legacy bundle into destination whose A already has .media-viewer/folder.json -> preserves existing A!
  const dstExisting = path.join(root, 'DstExisting')
  await fs.mkdir(path.join(dstExisting, 'A'), { recursive: true })
  await fs.mkdir(path.join(dstExisting, 'B'), { recursive: true })
  await fs.cp(path.join(childA, LEGACY_DATA_DIR), path.join(dstExisting, 'A', LEGACY_DATA_DIR), {
    recursive: true,
  })
  const existingRec = JSON.parse(
    await fs.readFile(path.join(dstExisting, 'A', LEGACY_DATA_DIR, 'folder.json'), 'utf8')
  )
  existingRec.attributes[0].value = 'KEEP EXISTING'
  await fs.writeFile(
    path.join(dstExisting, 'A', LEGACY_DATA_DIR, 'folder.json'),
    JSON.stringify(existingRec, null, 2)
  )
  const dstExistingLib = new Library(path.join(root, 'dst-existing-local'), undefined, false)
  await dstExistingLib.init()
  const existingPreview = await dstExistingLib.previewProjectImport(legacyBundle, dstExisting)
  assert.ok(
    existingPreview.conflicts >= 1,
    'detects conflict with existing legacy .media-viewer/folder.json'
  )
  await dstExistingLib.applyProjectImport(existingPreview.token, true)
  assert.equal((await readFolder(path.join(dstExisting, 'A'))).attributes[0].value, 'KEEP EXISTING')
  assert.equal(
    await exists(path.join(dstExisting, 'A', DATA_DIR)),
    false,
    'no split-brain .morph created beside existing .media-viewer'
  )

  // 3. Field deletion works on unmigrated .media-viewer project.
  const delPreview = await reopened.previewDeleteField(proj.projectId, 'maker')
  assert.equal(delPreview.folders, 2)
  await reopened.deleteField(delPreview.token)
  assert.equal((await readFolder(childA)).attributes.length, 0)

  // 4. Cleanup removes unmigrated .media-viewer folder cleanly.
  const cleanTarget = reopened.snapshot().rows.find((r) => r.name === 'B')!
  const cleanPreview = await reopened.previewCleanup(cleanTarget.rowId, 'folder')
  assert.equal(cleanPreview.count, 1)
  await reopened.cleanup(cleanPreview.token, false)
  assert.equal(await exists(path.join(childB, LEGACY_DATA_DIR)), false)
  assert.equal(await exists(path.join(childB, DATA_DIR)), false)

  // 5. Full removal cleans unmigrated .media-viewer tree cleanly.
  const fullPreview = await reopened.previewFullRemoval(proj.projectId)
  await reopened.fullRemoveProject(fullPreview.token)
  assert.equal(await exists(path.join(srcMedia, LEGACY_DATA_DIR)), false)
  assert.equal(await exists(path.join(childA, LEGACY_DATA_DIR)), false)
})

test('R-587 review regressions: non-retiring removeProject, concurrent userData, manifest dupes, symlink .morph, empty .morph shadow, import TOCTOU', async (t) => {
  const root = await sandbox(t, 'r587-regressions')

  // #1: removeProject on an unmigrated .media-viewer root that has BOTH a private override AND shared values
  // (so root is NOT retired) must archive project definitions without ENOENT.
  {
    const media = path.join(root, 'RemMedia')
    const local = path.join(root, 'rem-local')
    await fs.mkdir(media, { recursive: true })
    const lib = new Library(local, undefined, false)
    await lib.init()
    await lib.create(media, { name: 'NonRetiring', depth: { mode: 'through', level: 1 } })
    const proj = lib.snapshot().projects[0].project!
    proj.fieldBindings.push(
      { alias: 'Shared', attributeId: 'shared', type: 'string' },
      { alias: 'Priv', attributeId: 'priv', type: 'string' }
    )
    await lib.saveProject(proj)
    const rootRow = lib.snapshot().rows.find((r) => r.path === media)!
    await lib.saveValues(rootRow.rowId, rootRow.record!.revision, { shared: 'keep-me' })
    const updated = lib.snapshot().rows.find((r) => r.path === media)!
    await saveFolder(
      media,
      {
        ...updated.record!,
        projectOverrides: {
          [proj.projectId]: [
            {
              attributeId: 'priv',
              key: 'Priv',
              type: 'string',
              value: 'only-here',
              source: 'manual',
            },
          ],
        },
      },
      updated.record!.revision,
      { hide: false }
    )
    await downgradeToLegacyMeta(media)
    const lib2 = new Library(local, undefined, false)
    await lib2.init()
    const preview = await lib2.previewRemoveProject(proj.projectId)
    assert.equal(preview.rootCleanup, false)
    const res = await lib2.removeProject(preview.token)
    assert.deepEqual(res.failed, [])
    // Root was migrated after definitions were archived, and the archived definition exists under .morph/projects/.
    assert.equal(await exists(path.join(media, DATA_DIR)), true)
    assert.equal(await exists(path.join(media, LEGACY_DATA_DIR)), false)
    const projFiles = await fs.readdir(path.join(media, DATA_DIR, 'projects'))
    assert.ok(projFiles.some((f) => f.startsWith(`${proj.projectId}.json.removed-`)))
  }

  // #2: resolveUserDataDir concurrent rename ENOENT -> joins target instead of recreating legacy.
  {
    const appData = path.join(root, 'concurrent-appdata')
    await fs.mkdir(path.join(appData, 'media-viewer'), { recursive: true })
    const resolved = resolveUserDataDir(appData, {
      renameSync: (oldPath, newPath) => {
        // Simulate another instance finishing the rename right before our rename throws ENOENT.
        fsSync.renameSync(oldPath, newPath)
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
    })
    assert.deepEqual(resolved, { dir: path.join(appData, 'morph'), migrated: false })
  }

  // #3: checkManifest rejects manifests listing equivalent .morph and .media-viewer paths.
  assert.throws(
    () =>
      checkManifest({
        kind: EXPORT_KIND,
        schemaVersion: EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        appVersion: '0.42.2-beta',
        projectId: 'p1',
        projectName: 'P1',
        files: [
          { path: '.morph/folder.json', sha256: 'a'.repeat(64), size: 10 },
          { path: '.media-viewer/folder.json', sha256: 'b'.repeat(64), size: 10 },
        ],
      }),
    /重複項目/
  )

  // #4: managedTree does NOT fall through to .media-viewer when .morph is a symlink/file.
  {
    const dir = path.join(root, 'SymlinkPrimary')
    const decoy = path.join(root, 'SymlinkDecoy')
    await fs.mkdir(dir)
    await fs.mkdir(decoy)
    const lib = new Library(path.join(root, 'sym-local'), undefined, false)
    await lib.init()
    await lib.create(dir, { name: 'Sym', depth: { mode: 'through', level: 1 } })
    await downgradeToLegacyMeta(dir)
    await fs.symlink(decoy, path.join(dir, DATA_DIR), 'junction')
    const tree = await managedTree(dir)
    assert.equal(tree.files.length, 0)
    assert.ok(tree.skipped.some((s) => plainMessage(s).includes(path.join(dir, LEGACY_DATA_DIR))))
  }

  // #5: ensureFolder refuses to mint a blank .morph/folder.json when empty .morph sits beside populated .media-viewer.
  {
    const dir = path.join(root, 'EmptyMorphShadow')
    await fs.mkdir(dir)
    const lib = new Library(path.join(root, 'shadow-local'), undefined, false)
    await lib.init()
    await lib.create(dir, { name: 'Shadow', depth: { mode: 'through', level: 1 } })
    await downgradeToLegacyMeta(dir)
    await fs.mkdir(path.join(dir, DATA_DIR))
    await assert.rejects(ensureFolder(dir, false), /舊版 \.media-viewer/)
    assert.equal(await exists(folderFile(dir)), false)
  }

  // #6: applyProjectImport aborts if target dir's active metadata dir changes between preview and apply.
  {
    const src = path.join(root, 'ToctouSrc')
    const dst = path.join(root, 'ToctouDst')
    await fs.mkdir(path.join(src, 'Item'), { recursive: true })
    await fs.mkdir(path.join(dst, 'Item'), { recursive: true })
    const srcLib = new Library(path.join(root, 'toctou-src-local'), undefined, false)
    await srcLib.init()
    await srcLib.create(src, { name: 'Toctou', depth: { mode: 'through', level: 2 } })
    const projId = srcLib.snapshot().projects[0].projectId
    const out = path.join(root, 'toctou-exp')
    await fs.mkdir(out)
    const exp = await srcLib.exportProject(projId, out, '0.42.2-beta')

    const dstLib = new Library(path.join(root, 'toctou-dst-local'), undefined, false)
    await dstLib.init()
    const preview = await dstLib.previewProjectImport(exp.dir, dst)
    // Between preview (resolved to .morph) and apply, a legacy .media-viewer appears in dst/Item.
    await fs.cp(path.join(src, 'Item', DATA_DIR), path.join(dst, 'Item', LEGACY_DATA_DIR), {
      recursive: true,
    })
    await assert.rejects(dstLib.applyProjectImport(preview.token, false), /預覽後已改變/)
    assert.equal(await exists(path.join(dst, 'Item', DATA_DIR)), false)
  }
})
