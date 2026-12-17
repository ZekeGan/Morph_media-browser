import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { browserRows } from '../src/shared/browse'
import { imageTypes } from '../src/shared/images'
import { chapterNumbered, countFile, emptySample, pageNumbered } from '../src/shared/kind'
import { DATA_DIR } from '../src/shared/model'

import { ensureFolder, exists, folderFile, readFolder, saveFolder } from '../src/backend/files'
import { detectGame, scanFolder } from '../src/backend/game-detection'
import { Library } from '../src/backend/library'
import { mediaTypes } from '../src/backend/media-files'
import { testBase } from './support/test-base'

const input = {
  name: 'Games',
  depth: { mode: 'through' as const, level: 1 },
  scanAll: true,
}

// Windows itself refuses to list the folder while `job` runs.
async function unlisted(dir: string, job: () => Promise<void>) {
  const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  const run = (name: string, args: string[]) =>
    promisify(execFile)(path.join(system32, name), args, { windowsHide: true })
  const { stdout } = await run('whoami.exe', ['/user', '/fo', 'csv', '/nh'])
  const user = '*' + stdout.match(/S-1-[\d-]+/)![0]
  await run('icacls.exe', [dir, '/deny', user + ':(RD)'])
  try {
    await job()
  } finally {
    await run('icacls.exe', [dir, '/remove:d', user])
  }
}

async function fixture(t: { after: (callback: () => Promise<void>) => void }) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'game-boundary-'))
  const media = path.join(root, 'media')
  await fs.mkdir(media)
  t.after(async () => {
    const target = await fs.realpath(root)
    assert.ok(target.startsWith(base + path.sep))
    await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const lib = new Library(path.join(root, 'local'), undefined, false)
  await lib.init()
  const files = async (dir: string, names: string[]) => {
    for (const name of names) {
      const target = path.join(dir, name)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, 'ORIGINAL')
    }
  }
  return { root, media, lib, files }
}

const tyranoMarkers = (base: string) =>
  [
    'package.json',
    'index.html',
    'main.js',
    'tyrano/tyrano.js',
    'tyrano/plugins/kag/kag.js',
    'data/system/Config.tjs',
    'data/scenario/first.ks',
  ].map((file) => base + '/' + file)
const nwMarkers = ['nw.pak', 'chrome_elf.dll', 'icudtl.dat', 'locales/ja.pak']
const wolfMarkers = ['Data/BasicData/Game.dat', 'Data/BasicData/DataBase.dat']

// Include historical metadata and empty directories; only the ROOT's own record may change.
async function internalTree(dir: string, root = true): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (root && entry.name === DATA_DIR) continue
    assert.equal(entry.isSymbolicLink(), false)
    if (entry.isDirectory()) {
      result[entry.name + '/'] = 'directory'
      for (const [name, bytes] of Object.entries(
        await internalTree(path.join(dir, entry.name), false)
      )) {
        result[entry.name + '/' + name] = bytes
      }
    } else result[entry.name] = (await fs.readFile(path.join(dir, entry.name))).toString('base64')
  }
  return result
}

test('embedded and packaged NW.js deployments stay unknown; WOLF unpacked and mixed data stop at their own root', async (t) => {
  const { media, lib, files } = await fixture(t)
  const samples = [
    {
      name: '包裝/game',
      engine: undefined,
      names: ['Custom.exe', ...nwMarkers, 'assets/sound/file.bin'],
    },
    {
      name: 'ModernNW',
      engine: undefined,
      names: [
        'Renamed.exe',
        'Config.exe',
        'nw.dll',
        'nw_100_percent.pak',
        'package.nw',
        'assets/image/file.bin',
      ],
    },
    {
      name: 'PlainNW',
      engine: undefined,
      names: [
        'Tool.exe',
        ...nwMarkers,
        'package.nw/package.json',
        'package.nw/index.html',
        'assets/file.bin',
      ],
    },
    {
      name: 'LegacyNW',
      engine: undefined,
      names: ['Renamed.exe', 'nw.pak', 'icudt.dll', 'assets/file.bin'],
    },
    {
      name: 'WolfUnpacked',
      engine: 'WOLF RPG',
      names: ['Renamed.exe', ...wolfMarkers, 'Data/MapData/Map001.mps', 'AutoBackup2/old.bin'],
    },
    {
      name: 'WolfMixed',
      engine: 'WOLF RPG',
      names: [
        'GamePro.exe',
        'Config.exe',
        ...wolfMarkers,
        'Data/任意素材.wolf',
        'Data/別名.wolf',
        'AutoBackup2/old.bin',
      ],
    },
  ]
  const before = new Map<string, Record<string, string>>()
  for (const sample of samples) {
    const dir = path.join(media, sample.name)
    await files(dir, sample.names)
    // Existing internal records must remain byte-for-byte unchanged during scan and visit.
    await ensureFolder(path.join(dir, sample.engine ? 'AutoBackup2' : 'assets'), false)
    before.set(dir, await internalTree(dir))
    const detected = await detectGame(dir)
    assert.ok(detected, sample.name)
    assert.deepEqual(detected.engines, sample.engine ? [sample.engine] : [], sample.name)
  }
  assert.equal(await detectGame(media), undefined)
  assert.equal(await detectGame(path.join(media, '包裝')), undefined)
  let state = await lib.create(media, input)
  for (let pass = 0; pass < 2; pass++) {
    state = await lib.scan()
    for (const sample of samples) {
      const dir = path.join(media, sample.name)
      const row = state.rows.find((row) => row.path === dir)!
      assert.equal(row.boundary?.state, 'candidate')
      assert.deepEqual(row.boundary.engines, sample.engine ? [sample.engine] : [])
      assert.equal(row.record?.schemaVersion, 2)
      state = await lib.visit(row.rowId)
      assert.equal(
        state.structure!.some((row) => row.path.startsWith(dir + path.sep)),
        false
      )
      assert.deepEqual(await internalTree(dir), before.get(dir))
    }
  }
  // Exact depth and a traversal left by an older version (R-510: ignored) still cannot reach internals.
  const game = state.rows.find((row) => row.path === path.join(media, 'WolfMixed'))!
  const unknown = state.rows.find((row) => row.path === path.join(media, 'ModernNW'))!
  state = await lib.saveProject({
    ...state.projects[0].project!,
    scanAll: false,
    depth: { mode: 'exact', level: 7 },
    traversal: { [game.record!.folderId]: true, [unknown.record!.folderId]: true },
  })
  assert.ok(state.structure!.find((row) => row.path === game.path)?.boundary)
  for (const root of [game.path, unknown.path]) {
    assert.ok(!state.structure!.some((row) => row.path.startsWith(root + path.sep)))
  }
  assert.equal(state.projects[0].project!.traversal, undefined, 'dropped when the project is saved')
  for (const [dir, tree] of before) assert.deepEqual(await internalTree(dir), tree)
})
test('NW.js and WOLF markers require coherent file types and paths, retaining engine conflicts', async (t) => {
  const { media, files } = await fixture(t)
  const negatives: Record<string, string[]> = {
    ExeOnly: ['Game.exe'],
    NWResourceOnly: ['Game.exe', 'nw.pak'],
    NWRuntimeOnly: ['Game.exe', 'nw.dll'],
    ChromiumOnly: ['Utility.exe', 'chrome_elf.dll', 'icudtl.dat', 'locales/ja.pak'],
    WolfArchiveOnly: ['Game.exe', 'Data/renamed.wolf'],
    WolfDataOnly: ['Game.exe', 'Data/file.bin'],
    WolfPartial: ['Game.exe', wolfMarkers[0]],
    WolfWithoutExe: wolfMarkers,
    SplitWolf: ['Game.exe', wolfMarkers[0], 'Other/BasicData/DataBase.dat'],
    SplitNW: ['Game.exe', 'A/nw.pak', 'B/chrome_elf.dll'],
  }
  for (const [name, names] of Object.entries(negatives)) {
    const dir = path.join(media, name)
    await files(dir, names)
    assert.equal(await detectGame(dir), undefined, name)
  }
  for (const [name, names, fake] of [
    ['FakeExe', nwMarkers, 'Game.exe'],
    ['FakeNW', ['Game.exe', 'chrome_elf.dll'], 'nw.pak'],
    ['FakeWolf', ['Game.exe', wolfMarkers[0]], wolfMarkers[1]],
  ] as [string, string[], string][]) {
    const dir = path.join(media, name)
    await files(dir, names)
    await fs.mkdir(path.join(dir, fake), { recursive: true })
    assert.equal(await detectGame(dir), undefined, name)
  }
  const conflict = path.join(media, 'Conflict')
  await files(conflict, [
    'Renamed.exe',
    ...nwMarkers,
    ...wolfMarkers,
    'www/js/rpg_core.js',
    'www/data/actors.json',
  ])
  assert.deepEqual((await detectGame(conflict))?.engines, ['RPG Maker MV', 'WOLF RPG'])
})
test('new runtime boundaries block stale shared writes and deep nested creation; manual corrections remain authoritative', async (t) => {
  const { media, lib, files } = await fixture(t)
  const game = path.join(media, 'Runtime')
  const child = path.join(game, 'assets/a/b/c/d/e')
  await fs.mkdir(child, { recursive: true })
  let state = await lib.create(media, input)
  let row = state.rows.find((row) => row.path === child)!
  let root = state.rows.find((row) => row.path === game)!
  const original = await fs.readFile(folderFile(child))
  await files(game, ['Renamed.exe', ...nwMarkers])
  await assert.rejects(lib.checkedRow(row.rowId, true), /受保護/)
  await assert.rejects(lib.saveValues(row.rowId, row.record!.revision, {}), /受保護/)
  await assert.rejects(lib.restore(row.rowId), /受保護/)
  await assert.rejects(lib.create(child, { ...input, name: 'Nested' }), /受保護/)
  assert.deepEqual(await fs.readFile(folderFile(child)), original)
  let record = await readFolder(game)
  record.details = {
    schemaVersion: 1,
    boundary: { state: 'root', engines: [], evidence: ['使用者指定 ROOT'] },
  }
  await saveFolder(game, record, record.revision)
  state = await lib.scan()
  root = state.rows.find((row) => row.path === game)!
  assert.equal(root.boundary?.state, 'root')
  assert.deepEqual(root.boundary.evidence, ['使用者指定 ROOT'])
  record = await readFolder(game)
  record.details!.boundary!.state = 'not-game'
  await saveFolder(game, record, record.revision)
  state = await lib.scan()
  assert.equal(state.rows.find((row) => row.path === game)!.boundary, undefined)
  row = state.rows.find((row) => row.path === child)!
  await lib.checkedRow(row.rowId, true)
  // No ancestor records exist here. A four-level probe cutoff would let this escape.
  const fresh = path.join(media, 'Fresh')
  const deep = path.join(fresh, 'assets/a/b/c/d/e')
  await files(fresh, ['Fresh.exe', ...nwMarkers, 'assets/a/b/c/d/e/file.bin'])
  await assert.rejects(lib.create(deep, { ...input, name: 'Deep nested' }), /受保護/)
  assert.equal(await exists(folderFile(deep)), false)
})
test('NW.js and WOLF marker links and probe failures stop branches; cancellation preserves all internals', async (t) => {
  const { root, media, lib, files } = await fixture(t)
  const outside = path.join(root, 'outside')
  await files(outside, ['Game.dat', 'DataBase.dat', 'original.bin'])
  const outsideBefore = await internalTree(outside, false)
  const wolf = path.join(media, 'WolfLinked')
  await files(wolf, ['Game.exe'])
  await fs.mkdir(path.join(wolf, 'Data'))
  await fs.symlink(
    outside,
    path.join(wolf, 'Data/BasicData'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const nw = path.join(media, 'NWLinked')
  await files(nw, ['Game.exe', 'chrome_elf.dll', 'assets/file.bin'])
  await fs.symlink(
    outside,
    path.join(nw, 'nw.pak'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  for (const dir of [wolf, nw]) await assert.rejects(detectGame(dir), /連結/)
  let state = await lib.create(media, input)
  for (const dir of [wolf, nw]) assert.ok(state.rows.find((row) => row.path === dir)!.error)
  assert.deepEqual(await internalTree(outside, false), outsideBefore)
  assert.equal(await exists(path.join(wolf, 'Data', DATA_DIR)), false)
  assert.equal(await exists(path.join(nw, 'assets', DATA_DIR)), false)
  const denied = path.join(media, 'DeniedWolf')
  await files(denied, ['Renamed.exe', ...wolfMarkers])
  await unlisted(path.join(denied, 'Data', 'BasicData'), async () => {
    state = await lib.scan()
  })
  assert.ok(state.rows.find((row) => row.path === denied)!.error)
  assert.equal(await exists(folderFile(denied)), false)
  assert.equal(await exists(path.join(denied, 'Data', DATA_DIR)), false)
  const controlled = path.join(root, 'cancel-media')
  await fs.mkdir(controlled)
  const snapshots = new Map<string, Record<string, string>>()
  for (let i = 0; i < 30; i++) {
    const dir = path.join(controlled, 'Game' + i)
    await files(dir, ['Game.exe', ...(i % 2 ? nwMarkers : wolfMarkers), 'assets/a/b/original.bin'])
    snapshots.set(dir, await internalTree(dir))
  }
  let cancel = true
  const cancellable = new Library(
    path.join(root, 'cancel-local'),
    (progress) => {
      if (cancel && progress.visited >= 20) cancellable.cancelScan()
    },
    false
  )
  await cancellable.init()
  state = await cancellable.create(controlled, input)
  assert.equal(state.progress.cancelled, true)
  for (const [dir, before] of snapshots) assert.deepEqual(await internalTree(dir), before)
  cancel = false
  state = await cancellable.scan()
  assert.equal(state.progress.cancelled, false)
  assert.equal(state.rows.length, 31)
  for (const [dir, before] of snapshots) assert.deepEqual(await internalTree(dir), before)
})
test('unpacked Tyrano app and app.asar directories stop at the outer launcher root, including renamed games', async (t) => {
  const { media, lib, files } = await fixture(t)
  const samples = [
    { name: 'ふたりぐらしver1.312', base: 'resources/app.asar', exe: 'hutarigurashi.exe' },
    { name: 'ROOM', base: 'resources/app', exe: 'Room.exe' },
  ]
  const history = new Map<string, Buffer>()
  for (const sample of samples) {
    const game = path.join(media, sample.name)
    await files(game, [
      sample.exe,
      ...tyranoMarkers(sample.base),
      sample.base + '/data/image/ring/page.png',
    ])
    const old = path.join(game, sample.base, 'data/image/ring')
    await ensureFolder(old, false)
    history.set(folderFile(old), await fs.readFile(folderFile(old)))
    assert.deepEqual((await detectGame(game))?.engines, ['TyranoScript'])
  }
  assert.equal(await detectGame(media), undefined)
  let state = await lib.create(media, input)
  assert.equal(state.rows.length, 3)
  for (let pass = 0; pass < 2; pass++) {
    state = await lib.scan()
    for (const sample of samples) {
      const game = path.join(media, sample.name)
      const row = state.rows.find((row) => row.path === game)!
      assert.deepEqual(row.boundary?.engines, ['TyranoScript'])
      state = await lib.visit(row.rowId)
      assert.equal(
        state.structure!.some((row) => row.path.startsWith(game + path.sep)),
        false
      )
      assert.equal(await exists(path.join(game, 'resources', DATA_DIR)), false)
      assert.equal(await fs.readFile(path.join(game, sample.exe), 'utf8'), 'ORIGINAL')
    }
  }
  for (const [file, bytes] of history) assert.deepEqual(await fs.readFile(file), bytes)
  const original = path.join(media, 'ROOM')
  const moved = path.join(media, '任意改名')
  await fs.rename(original, moved)
  await fs.rename(path.join(moved, 'Room.exe'), path.join(moved, 'CustomLauncher.exe'))
  await fs.rename(
    path.join(moved, 'resources/app/data/scenario/first.ks'),
    path.join(moved, 'resources/app/data/scenario/start.ks')
  )
  assert.deepEqual((await detectGame(moved))?.engines, ['TyranoScript'])
})
test('wrapped Tyrano rules keep generic apps uncertain and never combine markers across wrappers', async (t) => {
  const { media, files } = await fixture(t)
  for (const base of ['resources/app', 'resources/app.asar']) {
    for (const missing of [
      'package.json',
      'index.html',
      'tyrano/tyrano.js',
      'tyrano/plugins/kag/kag.js',
      'data/system/Config.tjs',
      'data/scenario/first.ks',
    ]) {
      const dir = path.join(media, base.replaceAll('/', '-') + '-' + missing.replaceAll('/', '-'))
      await files(dir, [
        'Game.exe',
        ...tyranoMarkers(base).filter((file) => file !== base + '/' + missing),
      ])
      assert.equal(
        (await detectGame(dir))?.engines.includes('TyranoScript') ?? false,
        false,
        missing
      )
    }
  }
  const split = path.join(media, 'Split')
  await files(split, [
    'Game.exe',
    ...tyranoMarkers('resources/app').filter(
      (file) => !file.includes('/kag/') && !file.includes('/data/')
    ),
    ...tyranoMarkers('resources/app.asar').filter(
      (file) => file.includes('/kag/') || file.includes('/data/')
    ),
  ])
  assert.equal((await detectGame(split))?.engines.includes('TyranoScript'), false)
  const generic = path.join(media, 'Utility')
  await files(generic, [
    'Utility.exe',
    'resources/app/package.json',
    'resources/app/index.html',
    'resources/app/assets/icon.png',
  ])
  assert.deepEqual((await detectGame(generic))?.engines, [])
  const packed = path.join(media, 'Packed')
  await files(packed, ['Game.exe', 'resources/app.asar', ...tyranoMarkers('resources/app')])
  assert.deepEqual((await detectGame(packed))?.engines, [])
  const fake = path.join(media, 'Fake')
  await files(fake, tyranoMarkers('resources/app'))
  await fs.mkdir(path.join(fake, 'Game.exe'))
  assert.equal(await detectGame(fake), undefined)
  const wrongType = path.join(media, 'WrongType')
  await files(wrongType, [
    'Game.exe',
    ...tyranoMarkers('resources/app').filter((file) => !file.endsWith('kag.js')),
  ])
  await fs.mkdir(path.join(wrongType, 'resources/app/tyrano/plugins/kag/kag.js'), {
    recursive: true,
  })
  assert.deepEqual((await detectGame(wrongType))?.engines, [])
})
test('wrapped Tyrano marker junctions are not traversed or written', async (t) => {
  const { root, media, lib, files } = await fixture(t)
  const outside = path.join(root, 'outside')
  const game = path.join(media, 'Linked')
  await files(outside, ['tyrano.js', 'plugins/kag/kag.js'])
  await files(game, [
    'Game.exe',
    ...tyranoMarkers('resources/app').filter((file) => !file.includes('/tyrano/')),
  ])
  await fs.symlink(
    outside,
    path.join(game, 'resources/app/tyrano'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const before = await fs.readFile(path.join(outside, 'tyrano.js'))
  await assert.rejects(detectGame(game), /連結/)
  const state = await lib.create(media, input)
  assert.ok(state.rows.find((row) => row.path === game)!.error)
  assert.equal(await exists(path.join(outside, DATA_DIR)), false)
  assert.equal(await exists(path.join(game, 'resources', DATA_DIR)), false)
  assert.deepEqual(await fs.readFile(path.join(outside, 'tyrano.js')), before)
})
test('Unreal cross-layer launchers without version info stop at the outer game; collections stay separate', async (t) => {
  const { media, lib, files } = await fixture(t)
  for (const name of ['UnrealSampleA', 'UnrealSampleB']) {
    await files(path.join(media, name), [
      name + '.exe',
      'Engine/base.bin',
      name + '/Binaries/Win64/' + name + '-Win64-Shipping.exe',
      name + '/Content/Paks/game.utoc',
      name + '/Content/Paks/game.ucas',
      name + '/Plugins/config.ini',
    ])
  }
  assert.equal(await detectGame(media), undefined)
  let state = await lib.create(media, input)
  assert.equal(state.rows.length, 3)
  for (const name of ['UnrealSampleA', 'UnrealSampleB']) {
    const row = state.rows.find((row) => row.name === name)!
    assert.deepEqual(row.boundary?.engines, ['Unreal'])
    assert.equal(await exists(folderFile(row.path)), true)
    assert.equal(await exists(path.join(row.path, name, DATA_DIR)), false)
    assert.equal(
      await fs.readFile(path.join(row.path, name, 'Content/Paks/game.utoc'), 'utf8'),
      'ORIGINAL'
    )
  }
  const collection = path.join(media, 'Mixed')
  await files(collection, [
    'One.exe',
    'Two.exe',
    'One/Binaries/Win64/One-Win64-Shipping.exe',
    'One/Content/Paks/a.pak',
    'Two/Binaries/Win64/Two-Win64-Shipping.exe',
    'Two/Content/Paks/b.pak',
  ])
  assert.equal(await detectGame(collection), undefined)
  state = await lib.scan()
  assert.equal(state.rows.find((row) => row.name === 'Mixed')!.boundary, undefined)
  assert.ok(state.rows.find((row) => row.name === 'One')!.boundary)
  assert.ok(state.rows.find((row) => row.name === 'Two')!.boundary)
})
test('visiting ASAR and Unreal roots never publishes internal folders in CARD/TABLE/TREE, even with historical records', async (t) => {
  const { media, lib, files } = await fixture(t)
  const samples: Record<string, string[]> = {
    TyranoDataSample: [
      'TyranoDataSample.exe',
      'resources/app.asar',
      'resources/app/data/sound/sound.bin',
      'locales/ja.pak',
      '_meta/old.txt',
    ],
    UnrealSampleB: [
      'UnrealSampleB.exe',
      'Engine/Binaries/runtime.bin',
      'UnrealSampleB/Binaries/Win64/UnrealSampleB-Win64-Shipping.exe',
      'UnrealSampleB/Content/Paks/game.utoc',
    ],
  }
  const history = new Map<string, Buffer>()
  for (const [name, names] of Object.entries(samples)) {
    const dir = path.join(media, name)
    await files(dir, names)
    for (const child of name === 'TyranoDataSample'
      ? ['resources', 'resources/app', 'resources/app/data']
      : ['Engine', 'UnrealSampleB', 'UnrealSampleB/Binaries/Win64']) {
      const target = path.join(dir, child)
      await ensureFolder(target, false)
      history.set(folderFile(target), await fs.readFile(folderFile(target)))
    }
  }
  let state = await lib.create(media, input)
  for (const name of Object.keys(samples)) {
    const game = state.rows.find((row) => row.name === name)!
    assert.ok(game.boundary)
    for (let i = 0; i < 2; i++) state = await lib.visit(game.rowId)
    const project = state.projects[0].project!
    const rows = state.structure!
    assert.deepEqual(browserRows(rows, project, media, 'TABLE', game.path), [])
    assert.deepEqual(
      browserRows(
        rows,
        { ...project, cardView: { mode: 'single', level: 2 } },
        media,
        'CARD',
        game.path
      ).map((row) => row.path),
      [game.path],
      'a folder without published children shows only its own card, never its internals'
    )
    for (const mode of ['TREE', 'CARD'] as const) {
      assert.ok(
        browserRows(rows, project, media, mode, '').every(
          (row) => !row.path.startsWith(game.path + path.sep)
        )
      )
    }
    assert.ok(state.rows.every((row) => !row.path.startsWith(game.path + path.sep)))
  }
  for (const [file, bytes] of history) assert.deepEqual(await fs.readFile(file), bytes)
})
test('a newly discovered boundary removes stale in-memory descendants without deleting existing records', async (t) => {
  const { media, lib, files } = await fixture(t)
  const game = path.join(media, 'TyranoDataSample')
  const child = path.join(game, 'resources/app/data')
  await fs.mkdir(child, { recursive: true })
  let state = await lib.create(media, input)
  let root = state.rows.find((row) => row.path === game)!
  let oldChild = state.rows.find((row) => row.path === child)!
  const before = await fs.readFile(folderFile(child))
  assert.equal(root.boundary, undefined)
  await files(game, ['TyranoDataSample.exe', 'resources/app.asar'])
  state = await lib.visit(root.rowId)
  assert.ok(state.structure!.find((row) => row.rowId === root.rowId)!.boundary)
  assert.equal(
    state.structure!.some((row) => row.rowId === oldChild.rowId),
    false
  )
  assert.equal(
    state.rows.some((row) => row.rowId === oldChild.rowId),
    false
  )
  assert.deepEqual(await fs.readFile(folderFile(child)), before)
  await assert.rejects(lib.visit(oldChild.rowId), /資料已更新/)
  // An explicit non-game correction permits normal read-only navigation again.
  const record = await readFolder(game)
  record.details = {
    schemaVersion: 1,
    boundary: { state: 'not-game', engines: [], evidence: ['使用者指定'] },
  }
  await saveFolder(game, record, record.revision)
  state = await lib.visit(root.rowId)
  assert.equal(state.structure!.find((row) => row.rowId === root.rowId)!.boundary, undefined)
  assert.ok(
    state.structure!.some((row) => row.path === path.join(game, 'resources') && !row.readonly)
  )
})
test('file types, matching names and coherent paths reject empty-shell and cross-game engine markers', async (t) => {
  const { media, files } = await fixture(t)
  for (const name of ['ExeDirectory', 'DataFile', 'UnrelatedData', 'Editor', 'Web', 'Split']) {
    await fs.mkdir(path.join(media, name))
  }
  await fs.mkdir(path.join(media, 'ExeDirectory', 'Game.exe'))
  await files(path.join(media, 'ExeDirectory'), ['UnityPlayer.dll', 'Game_Data/data.bin'])
  await files(path.join(media, 'DataFile'), ['Game.exe', 'UnityPlayer.dll', 'Game_Data'])
  await files(path.join(media, 'UnrelatedData'), [
    'Game.exe',
    'UnityPlayer.dll',
    'Other_Data/data.bin',
  ])
  await files(path.join(media, 'Editor'), ['Godot.windows.opt.tools.64.exe'])
  await files(path.join(media, 'Web'), ['package.json', 'www/js/rpg_core.js', 'www/data/data.bin'])
  await files(path.join(media, 'Split'), [
    'A.exe',
    'A/Binaries/Win64/A.exe',
    'B/Content/Paks/data.pak',
  ])
  for (const name of ['ExeDirectory', 'Editor', 'Web', 'Split']) {
    assert.equal(await detectGame(path.join(media, name)), undefined, name)
  }
  for (const name of ['DataFile', 'UnrelatedData']) {
    assert.deepEqual(
      (await detectGame(path.join(media, name)))?.engines,
      [],
      name + ' must stay uncertain, never confirmed Unity'
    )
  }
  await files(path.join(media, 'Conflict'), [
    'Game.exe',
    'UnityPlayer.dll',
    'Game_Data/a.bin',
    'Game.pck',
  ])
  assert.deepEqual((await detectGame(path.join(media, 'Conflict')))?.engines, ['Unity', 'Godot'])
})
test('existing engine families keep their bounded positive rules and manual fallback', async (t) => {
  const { media, files } = await fixture(t)
  const samples: Record<string, string[]> = {
    'RPG Maker XP/VX/Ace': ['Game.exe', 'Game.rgss3a'],
    'RPG Maker 2000/2003': ['Game.exe', 'RPG_RT.ldb', 'RPG_RT.lmt'],
    TyranoScript: ['Game.exe', 'index.html', 'tyrano/tyrano.js', 'data/scenario/main.ks'],
    'Ren’Py': ['Renamed.exe', 'renpy/runtime.bin', 'game/scripts/main.rpyc'],
    'WOLF RPG': ['Game.exe', 'Data.wolf'],
    GameMaker: ['Game.exe', 'data.win'],
    Defold: ['Game.exe', 'game.arcd', 'game.arci'],
    LÖVE: ['Game.exe', 'love.dll', 'Game.love'],
    Cocos: ['Game.exe', 'cocos2d.dll', 'resources/start.bin'],
    Construct: ['Game.exe', 'www/c2runtime.js'],
    KiriKiri: ['Game.exe', 'data.xp3'],
  }
  let index = 0
  for (const [engine, names] of Object.entries(samples)) {
    const dir = path.join(media, 'sample' + index++)
    await files(dir, names)
    assert.ok((await detectGame(dir))?.engines.includes(engine), engine)
  }
  await files(path.join(media, 'Unknown'), ['Custom.exe', 'Assets/packed.bin'])
  assert.equal(await detectGame(path.join(media, 'Unknown')), undefined)
})
test('Godot needs an EXE with its own PCK; a lone EXE (embedded PCK) and PAK files stay ordinary folders', async (t) => {
  const { media, files } = await fixture(t)
  await files(path.join(media, 'WithPck'), ['Renamed.exe', 'Renamed.pck'])
  assert.deepEqual((await detectGame(path.join(media, 'WithPck')))?.engines, ['Godot'])
  // A single-file Godot export has no external marker: unknown engine, not a game until marked by hand.
  await files(path.join(media, 'SingleExe'), ['Game.exe'])
  await files(path.join(media, 'OtherPck'), ['Game.exe', 'Other.pck'])
  // PAK is used by Unreal, id Tech and many mods; it is never Godot evidence.
  await files(path.join(media, 'PakOnly'), ['Game.exe', 'Game.pak'])
  for (const name of ['SingleExe', 'OtherPck', 'PakOnly']) {
    assert.equal(await detectGame(path.join(media, name)), undefined, name)
  }
  // SiglusEngine also ships Scene.pck; its own rule applies instead of Godot.
  await files(path.join(media, 'Siglus'), ['SiglusEngine.exe', 'Scene.pck', 'Gameexe.dat'])
  assert.deepEqual((await detectGame(path.join(media, 'Siglus')))?.engines, ['SiglusEngine'])
})
test('Godot single-file exports are recognised by their console wrapper, not by a lone EXE', async (t) => {
  const { media, files } = await fixture(t)
  await files(path.join(media, 'Train'), ['Train.exe', 'Train.console.exe'])
  assert.deepEqual((await detectGame(path.join(media, 'Train')))?.engines, ['Godot'])
  // The wrapper must belong to an EXE of the same name; an unrelated pair is not evidence.
  await files(path.join(media, 'Unrelated'), ['Other.exe', 'Tool.console.exe'])
  await files(path.join(media, 'WrapperOnly'), ['Tool.console.exe'])
  for (const name of ['Unrelated', 'WrapperOnly']) {
    assert.equal(await detectGame(path.join(media, name)), undefined, name)
  }
})
// A minimal app.asar: the 16-byte pickle header and the JSON file tree (no file contents).
const asar = (tree: object, patch?: (head: Buffer) => void) => {
  const json = Buffer.from(JSON.stringify({ files: tree }))
  const pad = (4 - (json.length % 4)) % 4
  const head = Buffer.alloc(16)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(8 + json.length + pad, 4)
  head.writeUInt32LE(4 + json.length + pad, 8)
  head.writeUInt32LE(json.length, 12)
  patch?.(head)
  return Buffer.concat([head, json, Buffer.alloc(pad)])
}
test('an Electron-packed TyranoScript game is recognised from the top of its app.asar tree, never its contents', async (t) => {
  const { media } = await fixture(t)
  const write = async (name: string, data: Buffer) => {
    const dir = path.join(media, name)
    await fs.mkdir(path.join(dir, 'resources'), { recursive: true })
    await fs.writeFile(path.join(dir, 'Game.exe'), 'x')
    await fs.writeFile(path.join(dir, 'resources', 'app.asar'), data)
  }
  const folder = { files: {} }
  const file = { size: 1, offset: '0' }
  await write('Tyrano', asar({ tyrano: folder, data: folder, 'index.html': file }))
  const found = await detectGame(path.join(media, 'Tyrano'))
  assert.deepEqual(found?.engines, ['TyranoScript'])
  assert.ok(!found!.evidence.some((line) => line.includes('像是包裝過的程式')))
  // Other packed apps stay the unknown candidate, and damaged or oversized headers never throw.
  await write('OtherApp', asar({ src: folder, 'package.json': file }))
  await write('NoData', asar({ tyrano: folder }))
  await write(
    'NotJson',
    Buffer.concat([asar({}).subarray(0, 12), Buffer.from('\0\0\0\x20{not json at all ...........')])
  )
  await write(
    'Huge',
    asar({ tyrano: folder, data: folder }, (head) => head.writeUInt32LE(0x7fffffff, 12))
  )
  await write('Tiny', Buffer.from('ASAR'))
  // A directory named app.asar (unpacked app) cannot be opened as a file: still the candidate, no exception.
  await fs.mkdir(path.join(media, 'AsarDir', 'resources', 'app.asar'), { recursive: true })
  await fs.writeFile(path.join(media, 'AsarDir', 'Game.exe'), 'x')
  for (const name of ['OtherApp', 'NoData', 'NotJson', 'Huge', 'Tiny', 'AsarDir']) {
    const result = await detectGame(path.join(media, name))
    assert.deepEqual(result?.engines, [], name)
    assert.match(result!.evidence.join(' '), /像是包裝過的程式|像是拆開的包裝程式/, name)
  }
})
test('ASAR remains an unknown candidate; manual ROOT/not-game and an old traversal never rewrite history', async (t) => {
  const { media, lib, files } = await fixture(t)
  for (const name of ['TyranoManualSample', 'TyranoAsarSample', 'TyranoDataSample']) {
    await files(path.join(media, name), [
      name + '.exe',
      'resources/app.asar',
      'resources/app/data/save.sav',
    ])
  }
  let state = await lib.create(media, input)
  for (const name of ['TyranoManualSample', 'TyranoAsarSample', 'TyranoDataSample']) {
    const row = state.rows.find((row) => row.name === name)!
    assert.deepEqual(row.boundary?.engines, [])
    assert.equal(await exists(path.join(row.path, 'resources', DATA_DIR)), false)
  }
  const game = state.rows.find((row) => row.name === 'TyranoManualSample')!
  const old = path.join(game.path, 'resources')
  await ensureFolder(old, false)
  const bytes = await fs.readFile(folderFile(old))
  let record = await readFolder(game.path)
  record.details = {
    schemaVersion: 1,
    boundary: { state: 'root', engines: [], evidence: ['使用者指定'] },
  }
  await saveFolder(game.path, record, record.revision)
  state = await lib.scan()
  assert.equal(state.rows.find((row) => row.rowId === game.rowId)!.boundary?.state, 'root')
  assert.deepEqual(await fs.readFile(folderFile(old)), bytes)
  const p = state.projects[0].project!
  state = await lib.saveProject({ ...p, traversal: { [record.folderId]: true } })
  assert.ok(!state.rows.some((row) => row.path === old), 'R-510: the inside stays hidden')
  assert.deepEqual(await fs.readFile(folderFile(old)), bytes)
  await assert.rejects(lib.create(old, { ...input, name: 'Nested' }), /受保護/)
  record = await readFolder(game.path)
  record.details!.boundary!.state = 'not-game'
  await saveFolder(game.path, record, record.revision)
  state = await lib.scan()
  assert.equal(state.rows.find((row) => row.rowId === game.rowId)!.boundary, undefined)
  assert.equal(state.rows.find((row) => row.path === old)?.readonly, false)
})
test('single wrapped MV game stops at the inner root; exact depth cannot bypass protection', async (t) => {
  const { media, lib, files } = await fixture(t)
  const wrapper = path.join(media, 'RpgMakerNwjsSample')
  const game = path.join(wrapper, 'GameFolder')
  await files(wrapper, [
    'readme.txt',
    'GameFolder/RpgMakerNwjsSample.exe',
    'GameFolder/www/index.html',
    'GameFolder/www/js/rpg_core.js',
    'GameFolder/www/data/actors.json',
  ])
  assert.equal(await detectGame(wrapper), undefined)
  let state = await lib.create(media, input)
  assert.deepEqual(state.rows.find((row) => row.path === game)?.boundary?.engines, ['RPG Maker MV'])
  assert.equal(await exists(path.join(game, 'www', DATA_DIR)), false)
  state = await lib.saveProject({
    ...state.projects[0].project!,
    scanAll: false,
    depth: { mode: 'exact', level: 5 },
  })
  assert.ok(state.structure!.find((row) => row.path === game)?.boundary)
  assert.equal(await exists(path.join(game, 'www', DATA_DIR)), false)
})
test('an existing nested project cannot bypass a newly detected parent game boundary', async (t) => {
  const { media, lib, files } = await fixture(t)
  const game = path.join(media, 'Game')
  const nested = path.join(game, 'Game_Data')
  await fs.mkdir(nested, { recursive: true })
  let state = await lib.create(nested, { ...input, name: 'Legacy nested' })
  const id = state.projects[0].projectId
  const definition = path.join(nested, DATA_DIR, 'projects', id + '.json')
  const old = await fs.readFile(definition)
  const record = await fs.readFile(folderFile(nested))
  await files(game, ['Game.exe', 'UnityPlayer.dll', 'Game_Data/child/file.bin'])
  state = await lib.create(media, input)
  assert.ok(state.projects.find((project) => project.projectId === id)!.error?.includes('受保護'))
  assert.deepEqual(await fs.readFile(definition), old)
  assert.deepEqual(await fs.readFile(folderFile(nested)), record)
  assert.equal(await exists(path.join(nested, 'child', DATA_DIR)), false)
  await assert.rejects(lib.restoreProject(id), /受保護/)
})
test('multi-platform bundles and every App variant remain untouched, even with old records or not-game', async (t) => {
  const { media, lib, files } = await fixture(t)
  const look = path.join(media, 'UnitySample')
  const app = path.join(look, 'MacOS/MacOS/改名.app')
  await files(look, [
    'Windows/UnitySample.exe',
    'Windows/UnityPlayer.dll',
    'Windows/UnitySample_Data/global.dat',
    'Android/UnitySample.apk',
    'MacOS/MacOS/改名.app/Contents/MacOS/UnitySample',
    'MacOS/MacOS/改名.app/Contents/Frameworks/UnityPlayer.dylib',
    'MacOS/MacOS/改名.app/Contents/Resources/Data/global.dat',
    'MacOS/MacOS/改名.app/Contents/Info.plist',
  ])
  for (const name of ['Binary', 'Broken', 'Ordinary']) {
    await files(path.join(media, name + '.app'), ['Contents/Info.plist', 'Contents/MacOS/app'])
  }
  await fs.writeFile(path.join(media, 'Binary.app/Contents/Info.plist'), Buffer.from('bplist00'))
  await fs.writeFile(
    path.join(media, 'Broken.app/Contents/Info.plist'),
    '<!DOCTYPE plist SYSTEM "https://invalid.example/test"><plist>'
  )
  const historical = path.join(app, 'Contents')
  await ensureFolder(historical, false)
  const old = await fs.readFile(folderFile(historical))
  const manual = await ensureFolder(app, false)
  manual.record.details = {
    schemaVersion: 1,
    boundary: { state: 'not-game', engines: [], evidence: ['歷史設定'] },
  }
  await saveFolder(app, manual.record, manual.record.revision)
  const before = await fs.readFile(folderFile(app))
  const state = await lib.create(media, input)
  assert.equal(state.rows.find((row) => row.path === look)!.boundary, undefined)
  assert.ok(state.rows.find((row) => row.path === app)!.readonly)
  assert.deepEqual(await fs.readFile(folderFile(app)), before)
  assert.deepEqual(await fs.readFile(folderFile(historical)), old)
  for (const name of ['Binary', 'Broken', 'Ordinary']) {
    assert.equal(await exists(path.join(media, name + '.app', DATA_DIR)), false)
  }
  await assert.rejects(lib.create(app, input), /受保護/)
  await assert.rejects(lib.create(path.join(app, 'Contents/MacOS'), input), /受保護/)
  assert.equal(await exists(path.join(app, 'Contents/MacOS', DATA_DIR)), false)
})
test('probe limits, permission failure and junction markers fail closed without initializing descendants', async (t) => {
  const { root, media, lib, files } = await fixture(t)
  const game = path.join(media, 'Large')
  await files(game, ['Game.exe', 'renpy/runtime.bin'])
  for (let i = 0; i < 64 + 2; i++) {
    await fs.mkdir(path.join(game, 'game', String(i)), { recursive: true })
  }
  await assert.rejects(detectGame(game), /判斷不完/)
  let state = await lib.create(media, input)
  assert.ok(
    state.rows
      .find((row) => row.path === game)!
      .boundary?.evidence.some((text) => text.includes('判斷不完'))
  )
  assert.equal(await exists(path.join(game, 'game', DATA_DIR)), false)
  const denied = path.join(media, 'Denied')
  await files(denied, ['Game.exe', 'Game_Data/a.bin', 'UnityPlayer.dll'])
  await unlisted(denied, async () => {
    state = await lib.scan()
  })
  assert.ok(state.rows.find((row) => row.path === denied)!.error)
  assert.equal(await exists(folderFile(denied)), false)
  const outside = path.join(root, 'outside')
  await fs.mkdir(outside)
  const linked = path.join(media, 'Linked')
  await files(linked, ['Game.exe', 'UnityPlayer.dll'])
  await fs.symlink(
    outside,
    path.join(linked, 'Game_Data'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  await assert.rejects(detectGame(linked), /連結/)
  state = await lib.scan()
  assert.ok(state.rows.find((row) => row.path === linked)!.error)
  assert.deepEqual(await fs.readdir(outside), [])
})

test('Japanese visual-novel engines are recognised from their runtime and archive layout, tools are not', async (t) => {
  const { media, files } = await fixture(t)
  const samples: { name: string; names: string[]; engines?: string[] }[] = [
    {
      name: 'Artemis',
      names: ['Game.exe', 'Game.pfs', 'Game.pfs.000', 'iarsys64.dll'],
      engines: ['Artemis'],
    },
    {
      name: 'AI6',
      names: ['AI6WIN.exe', 'AI6WIN_CN.exe', 'AI6Win.ini', 'data.arc', 'effect.arc'],
      engines: ['AI6WIN'],
    },
    {
      name: 'BGI',
      names: ['BGI.exe', 'BHVC.exe', 'BGI.hvl', 'data01098.arc', 'data02099.arc'],
      engines: ['BGI／Ethornell'],
    },
    {
      name: 'ONS',
      names: ['onscripter-ru.exe', 'ons.cfg', 'default.cfg', 'sound/a.ogg'],
      engines: ['ONScripter／NScripter'],
    },
    {
      name: 'AVG32',
      names: ['AVG3217D.EXE', 'GAMEEXE.INI', 'PDT/a.pdt', 'DAT/x.dat'],
      engines: ['RealLive／AVG32'],
    },
    { name: 'Siglus', names: ['Game.exe', 'Scene.pck', 'Gameexe.dat'], engines: ['SiglusEngine'] },
    { name: 'Yuris', names: ['Game.exe', 'ysbin.ypf', 'bgm.ypf'], engines: ['YU-RIS'] },
    {
      name: 'Nitro',
      names: ['game_cn.exe', 'cg.npa', 'nss.npa', 'sound.npa'],
      engines: ['Nitroplus NPA'],
    },
    {
      name: 'NitroNpk',
      names: ['launcher.exe', 'cg.npk', 'dx.npk', 'script.npk'],
      engines: ['Nitroplus NPK'],
    },
    {
      name: 'LiarSoft',
      names: ['game.exe', 'scr.xfl', 'grps.xfl', 'voice.xfl', 'bgm.xfl'],
      engines: ['Liar-soft'],
    },
    { name: 'LiarSoftStray', names: ['game.exe', 'scr.xfl', 'readme.txt'] },
    { name: 'LiarSoftNoCore', names: ['game.exe', 'a.xfl', 'b.xfl', 'c.xfl'] },
    {
      name: 'LucaGame',
      names: [
        'AIR.exe',
        'steam_api64.dll',
        'files/SCRIPT.PAK',
        'files/PARAM.PAK',
        'files/SYSSE.PAK',
      ],
      engines: ['LucaSystem'],
    },
    { name: 'ScriptPakOnly', names: ['Tool.exe', 'files/SCRIPT.PAK'] },
    {
      name: 'SteamUnknown',
      names: ['Game.exe', 'steam_api64.dll', 'files/image/a.pak'],
      engines: [],
    },
    {
      name: 'AI6Patched',
      names: ['AI6WIN.exe', 'AI6WIN_cn.exe', 'config.ini', 'ELFIMAGE/a.arc'],
      engines: ['AI6WIN'],
    },
    { name: 'CryGame', names: ['Game.exe', 'Bin64/CrySystem.dll'], engines: ['CRYENGINE'] },
    { name: 'AgsGame', names: ['Quest.exe', 'acsetup.cfg'], engines: ['Adventure Game Studio'] },
    {
      name: 'MonoGameGame',
      names: ['Game.exe', 'MonoGame.Framework.dll'],
      engines: ['MonoGame／FNA／XNA'],
    },
    { name: 'SourceGame', names: ['hl2.exe', 'hl2/gameinfo.txt'], engines: ['Source'] },
    {
      name: 'AirGame',
      names: ['Game.exe', 'META-INF/AIR/application.xml'],
      engines: ['Adobe AIR'],
    },
    { name: 'DosGame', names: ['dosbox.exe', 'dosbox.conf'], engines: ['DOSBox 套件'] },
    { name: 'Pc98Games', names: ['np21w.exe', 'Game1.hdi'], engines: ['PC-98 模擬器'] },
    { name: 'LoneDosboxConf', names: ['readme.txt', 'dosbox.conf'] },
    { name: 'ToolOnly', names: ['Tool.exe', 'notes.txt'] },
    { name: 'ArcWithoutRuntime', names: ['Viewer.exe', 'data.arc'] },
    { name: 'PfsWithoutExe', names: ['readme.txt', 'Game.pfs'] },
    { name: 'SingleNpa', names: ['Archiver.exe', 'pack.npa'] },
    // Layouts taken from the user's sample folders (names only).
    {
      name: 'Cs2',
      names: [
        'Patch.exe',
        'scene.int',
        'image.int',
        'bgm.int',
        'cs2conf.dll',
        'config/startup.xml',
      ],
      engines: ['CatSystem2'],
    },
    { name: 'IntWithoutConfig', names: ['Tool.exe', 'a.int', 'b.int'] },
    {
      name: 'SoftPalGame',
      names: ['Game.exe', 'data.pac', 'bgm.pac', 'voice.pac', 'dll/Pal.dll', 'dll/ogg.dll'],
      engines: ['SoftPal'],
    },
    { name: 'PacWithoutPal', names: ['Game.exe', 'data.pac', 'bgm.pac'] },
    {
      name: 'FusedLove',
      names: ['Moonring.exe', 'love.dll', 'lua51.dll', 'SDL2.dll', 'steam_api64.dll'],
      engines: ['LÖVE'],
    },
    { name: 'LoveDllOnly', names: ['Tool.exe', 'love.dll'] },
    // Layouts from the second set of user samples (names only).
    {
      name: 'CircusGame',
      names: [
        'Suika.exe',
        'AdvData/GRP/BLACK.CRX',
        'AdvData/MES/00701_00.mes',
        'AdvData/DAT/names.dat',
      ],
      engines: ['Circus'],
    },
    { name: 'AdvDataOnly', names: ['Tool.exe', 'AdvData/notes.txt'] },
    {
      name: 'LiveMakerGame',
      names: ['game.exe', 'live.dll', 'Readme.txt'],
      engines: ['LiveMaker'],
    },
    {
      name: 'BakinGame',
      names: ['Blade.exe', 'data/bakinplayer.exe', 'data/data.rbpack', 'data/bakinengine.dll'],
      engines: ['RPG Developer Bakin'],
    },
    {
      name: 'SgbGame',
      names: ['sgb_rpgplayer.exe', 'data.sgbpack', 'kmyCore.dll'],
      engines: ['SMILE GAME BUILDER'],
    },
  ]
  for (const sample of samples) {
    const dir = path.join(media, sample.name)
    await files(dir, sample.names)
    const detected = await detectGame(dir)
    if (sample.engines === undefined) assert.equal(detected, undefined, sample.name)
    else {
      assert.ok(detected, sample.name)
      assert.deepEqual(detected.engines, sample.engines, sample.name)
    }
  }
  // R-299: more engines, synthetic folders only. Archives that share a common extension are told by signature.
  const write = async (dir: string, entries: Record<string, string>) => {
    for (const [name, body] of Object.entries(entries)) {
      const target = path.join(dir, name)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, body, 'latin1')
    }
  }
  const more: { name: string; entries: Record<string, string>; engines?: string[] }[] = [
    { name: 'Srpg', entries: { 'Game.exe': 'x', 'data.dts': 'x' }, engines: ['SRPG Studio'] },
    { name: 'HspDpm', entries: { 'start.exe': 'x', 'data.dpm': 'DPMX....' }, engines: ['HSP'] },
    { name: 'HspDll', entries: { 'game.exe': 'x', 'hspogg.dll': 'x' }, engines: ['HSP'] },
    { name: 'DpmWrong', entries: { 'tool.exe': 'x', 'data.dpm': 'NOPE' } },
    { name: 'FlashGame', entries: { 'Projector.exe': 'x', 'game.swf': 'x' }, engines: ['Flash'] },
    {
      name: 'QlieGame',
      entries: { 'game.exe': 'x', 'GameData/data0.pack': 'x', 'GameData/data1.pack': 'x' },
      engines: ['QLIE'],
    },
    { name: 'MalieExe', entries: { 'malie.exe': 'x', 'data.dat': 'x' }, engines: ['Malie'] },
    { name: 'MalieLib', entries: { 'game.exe': 'x', 'data.lib': 'LIBP' }, engines: ['Malie'] },
    { name: 'LibWrong', entries: { 'tool.exe': 'x', 'helper.lib': '!<arch>' } },
    {
      name: 'EntisGame',
      entries: { 'game.exe': 'x', 'data.noa': 'Entis\x1a\x00\x00' },
      engines: ['Entis GLS／Cotopha'],
    },
    {
      name: 'EscudeGame',
      entries: { 'game.exe': 'x', 'script.bin': 'ESC-ARC2', 'gfx.bin': 'ESC-ARC2' },
      engines: ['Escu:de'],
    },
    { name: 'BinWrong', entries: { 'tool.exe': 'x', 'data.bin': 'ORIGINAL' } },
    {
      name: 'ExhibitGame',
      entries: { 'game.exe': 'x', 'resident.dll': 'x' },
      engines: ['ExHIBIT'],
    },
    { name: 'LightVn', entries: { 'Game.exe': 'x', 'data.vndat': 'x' }, engines: ['Light.vn'] },
    {
      name: 'MajiroGame',
      entries: { 'game.exe': 'x', 'scenario.arc': 'MajiroArcV3.000' },
      engines: ['Majiro'],
    },
    { name: 'ArcNotMajiro', entries: { 'viewer.exe': 'x', 'scenario.arc': 'PackFile    ' } },
    { name: 'FvpGame', entries: { 'game.exe': 'x', 'game.hcb': 'x' }, engines: ['FVP'] },
    { name: 'JavaExe', entries: { 'Game.exe': 'x', 'game.jar': 'x' }, engines: ['Java'] },
    { name: 'JavaBat', entries: { 'start.bat': 'x', 'game.jar': 'x' }, engines: ['Java'] },
    { name: 'LoneJar', entries: { 'library.jar': 'x', 'readme.txt': 'x' } },
    {
      name: 'PgmmvLike',
      entries: { 'Player.exe': 'x', 'Resources/data/a.json': 'x' },
      engines: [],
    },
  ]
  for (const sample of more) {
    const dir = path.join(media, sample.name)
    await write(dir, sample.entries)
    const detected = await detectGame(dir)
    if (sample.engines === undefined) assert.equal(detected, undefined, sample.name)
    else {
      assert.ok(detected, sample.name)
      assert.deepEqual(detected.engines, sample.engines, sample.name)
    }
  }
  const steam = await detectGame(path.join(media, 'SteamUnknown'))
  assert.match(steam!.evidence.join(' '), /Steam/)
  const specific = path.join(media, 'SteamSiglus')
  await files(specific, ['Game.exe', 'steam_api64.dll', 'Scene.pck', 'Gameexe.dat'])
  assert.deepEqual(
    (await detectGame(specific))!.engines,
    ['SiglusEngine'],
    'a named engine wins over the Steam fallback'
  )
})
test('cleanup inside a game ROOT only removes whole records, never rewrites them (R-245)', async (t) => {
  const { media, lib, files } = await fixture(t)
  const game = path.join(media, 'Leftover')
  const child = path.join(game, 'www/data')
  await fs.mkdir(child, { recursive: true })
  let state = await lib.create(media, input)
  const projectId = state.projects[0].projectId
  // A record from before the folder was recognised as a game, with a private override.
  let record = await readFolder(child)
  record.projectOverrides[projectId] = [
    { attributeId: 'note', key: 'note', type: 'string', value: 'old', source: 'manual' },
  ]
  await saveFolder(child, record, record.revision)
  state = await lib.scan()
  // The window still lists the folder when the game files appear; after a rescan rows inside a ROOT are gone.
  const row = state.rows.find((row) => row.path === child)!
  // A preview taken before the game files appeared is refused when it is carried out.
  const early = await lib.previewCleanup(row.rowId, 'private')
  await files(game, ['Leftover.exe', ...nwMarkers])
  const unchanged = await fs.readFile(folderFile(child))
  await assert.rejects(lib.cleanup(early.token, false), /受保護/)
  assert.deepEqual(await fs.readFile(folderFile(child)), unchanged)
  const before = await fs.readFile(folderFile(child))
  await assert.rejects(lib.previewCleanup(row.rowId, 'private'), /受保護/)
  assert.deepEqual(await fs.readFile(folderFile(child)), before)
  const preview = await lib.previewCleanup(row.rowId, 'folder')
  await lib.cleanup(preview.token, false)
  assert.equal(await exists(folderFile(child)), false)
})

test('R-457: tools among the games are told apart by their runtime files, and a game rule wins', async (t) => {
  const { media, lib, files } = await fixture(t)
  const samples: { name: string; names: string[]; tool?: boolean; engines?: string[] }[] = [
    { name: 'Inno', names: ['Tool.exe', 'unins000.exe', 'unins000.dat'], tool: true },
    { name: 'Qt', names: ['Editor.exe', 'Qt6Core.dll', 'platforms/qwindows.dll'], tool: true },
    { name: 'Cef', names: ['Viewer.exe', 'libcef.dll', 'locales/en-US.pak'], tool: true },
    {
      name: 'DotNet',
      names: ['Patcher.exe', 'Patcher.dll', 'Patcher.runtimeconfig.json'],
      tool: true,
    },
    { name: 'PyInst', names: ['Translator.exe', '_internal/python312.dll'], tool: true },
    {
      name: 'Deep',
      names: ['readme.txt', 'bin/Tool.exe', 'bin/Qt5Core.dll', 'bin/platforms/qwindows.dll'],
      tool: true,
    },
    // One file alone is not enough.
    { name: 'LoneUninstaller', names: ['Tool.exe', 'unins000.exe'] },
    { name: 'LoneQt', names: ['Tool.exe', 'Qt5Core.dll'] },
    { name: 'OtherConfig', names: ['Tool.exe', 'Other.runtimeconfig.json'] },
    {
      name: 'NoExe',
      names: ['unins000.exe.bak', 'unins000.dat', 'Qt6Core.dll', 'platforms/qwindows.dll'],
    },
    // A game installed with Inno Setup is still the game.
    {
      name: 'UnityInno',
      names: ['Game.exe', 'Game_Data/level0', 'UnityPlayer.dll', 'unins000.exe', 'unins000.dat'],
      engines: ['Unity'],
    },
  ]
  for (const sample of samples) await files(path.join(media, sample.name), sample.names)
  for (const sample of samples) {
    const found = await detectGame(path.join(media, sample.name))
    if (sample.tool) {
      assert.equal(found?.tool, true, sample.name)
      assert.deepEqual(found?.engines, [], sample.name)
    } else if (sample.engines) {
      assert.deepEqual(found?.engines, sample.engines, sample.name)
      assert.equal(found?.tool, undefined, sample.name)
    } else assert.equal(found, undefined, sample.name)
  }
  // A tool candidate stops the scan like a game candidate: nothing is created inside it.
  const state = await lib.create(media, { ...input, depth: { mode: 'through' as const, level: 3 } })
  for (const name of ['Qt', 'Deep']) {
    assert.equal(state.rows.find((r) => r.name === name)?.boundary?.tool, true, name)
  }
  assert.equal(await exists(path.join(media, 'Qt', 'platforms', DATA_DIR)), false)
  assert.equal(await exists(path.join(media, 'Deep', 'bin', DATA_DIR)), false)
  const inside = [path.join(media, 'Qt', 'platforms'), path.join(media, 'Deep', 'bin')]
  assert.ok(!state.rows.some((r) => inside.includes(r.path)))
  // A folder with no EXE keeps its inside listed (it is not a tool).
  assert.ok(state.rows.some((r) => r.path === path.join(media, 'NoExe', 'platforms')))
})

test('R-463: a source-code folder inside a project is a tool candidate; a parent repository or the project root is not', async (t) => {
  const { media, lib, files } = await fixture(t)
  await files(path.join(media, 'Downloader'), [
    '.git/HEAD',
    'novel_downloader.py',
    'android/app/src/main.kt',
    'scripts/hooks/pre-commit',
  ])
  await files(path.join(media, 'WebTool'), ['package.json', 'node_modules/x/index.js', 'src/a.js'])
  await files(path.join(media, 'Notes'), ['package.json', 'notes.md'])
  // Only the scan of a project's own folders looks for these signs.
  assert.equal(await detectGame(path.join(media, 'Downloader')), undefined)
  assert.equal((await detectGame(path.join(media, 'Downloader'), { sources: true }))?.tool, true)
  assert.equal((await detectGame(path.join(media, 'WebTool'), { sources: true }))?.tool, true)
  assert.equal(
    await detectGame(path.join(media, 'Notes'), { sources: true }),
    undefined,
    'package.json alone'
  )
  // The library itself is a git repository: it is still scanned, and only the repository inside stops.
  await files(media, ['.git/HEAD'])
  const state = await lib.create(media, { ...input, depth: { mode: 'through' as const, level: 4 } })
  assert.ok(
    state.rows.some((r) => r.name === 'Notes'),
    'the project root is scanned'
  )
  assert.equal(state.rows.find((r) => r.name === 'Downloader')?.boundary?.tool, true)
  for (const inner of ['android', 'scripts', 'src']) {
    assert.ok(!state.rows.some((r) => r.name === inner), inner + ' is not scanned into')
  }
  assert.equal(await exists(path.join(media, 'Downloader', 'android', DATA_DIR)), false)
})

test('R-641: the scan counts files as the window does, and names that end in a dot stay their own folder', async (t) => {
  const { media, files } = await fixture(t)
  const types = [...Object.keys(mediaTypes), ...Object.keys(imageTypes).map((type) => '.' + type)]
  const others = ['.cue', '.lrc', '.m3u', '.m3u8', '.log', '.exe', '.url']
  const names = [...new Set([...types, ...others])].flatMap((type) => [
    'a' + type,
    'B' + type.toUpperCase(),
  ])
  names.push('1.jpg', '2.jpg', '3.jpg', 'ch1.md', 'ch2.md', '.png', '.md', 'none')
  const counted = path.join(media, 'counted')
  await files(counted, names)
  await fs.mkdir(path.join(counted, 'Inner'))
  await fs.mkdir(path.join(counted, DATA_DIR))
  await fs.symlink(media, path.join(counted, 'Link'), 'junction')
  const wanted = emptySample()
  for (const name of names) {
    const type = path.extname(name).toLowerCase()
    const kind = imageTypes[type.slice(1)] ? 'image' : (mediaTypes[type]?.[0] ?? 'other')
    if (kind !== 'subtitle') countFile(wanted, kind, name)
  }
  wanted.pages = pageNumbered(
    names.filter((name) => imageTypes[path.extname(name).slice(1).toLowerCase()])
  )
  wanted.chapters = chapterNumbered(
    names.filter((name) => path.extname(name).toLowerCase() === '.md')
  )
  const look = { detect: true, sources: false, list: true }
  const { inside } = await scanFolder(counted, look)
  assert.deepEqual(inside, { folders: ['Inner'], links: ['Link'], contents: wanted })

  // Windows drops the dot from an ordinary path, so these two would be read as one.
  const plain = path.join(media, 'Same')
  const dotted = path.join(media, 'Same.')
  await files(plain, ['one.jpg'])
  await fs.mkdir(dotted)
  assert.equal((await scanFolder(plain, look)).inside!.contents.total, 1)
  assert.equal((await scanFolder(dotted, look)).inside!.contents.total, 0)
  await fs.rmdir(dotted)
})
