import assert from 'node:assert/strict'
import { test } from 'node:test'

import { expandsOnOpen, treeStructure, worksBelow } from '../src/shared/browse'
import { emptySample } from '../src/shared/kind'
import type { FolderRecord, FolderRow } from '../src/shared/model'

const none = emptySample()
const pictures = { ...none, images: 20, total: 20 }
let n = 0
const row = (path: string, extra: Partial<FolderRow> = {}): FolderRow => ({
  rowId: 'r' + n++,
  path,
  name: path.split('/').pop()!,
  depth: path.split('/').length - 1,
  projectId: 'p',
  stopped: false,
  duplicate: false,
  contents: none,
  ...extra,
})
const names = (rows: FolderRow[]) => rows.map((r) => r.name).sort()

test('R-340: "all works" follows each branch to its first work and passes collections through', () => {
  const rows = [
    row('L'),
    // A game on level 2, another inside a category on level 3.
    row('L/Game A', { boundary: { engines: ['Unity'], evidence: [], state: 'root' } }),
    row('L/RPG'),
    row('L/RPG/Game B', { boundary: { engines: ['RPG Maker'], evidence: [], state: 'candidate' } }),
    // A manga series: volumes are one work.
    row('L/Manga'),
    row('L/Manga/Series'),
    row('L/Manga/Series/Vol.1', { contents: pictures }),
    row('L/Manga/Series/Vol.2', { contents: pictures }),
    // A single manga holds its pictures itself.
    row('L/Manga/One shot', { contents: pictures }),
    // A collection with one stray image is still a collection.
    row('L/Music', { contents: { ...none, images: 1, total: 1 } }),
    row('L/Music/Album', { contents: { ...none, audio: 12, total: 12 } }),
  ]
  assert.deepEqual(names(worksBelow(rows, 'L', Infinity)), [
    'Album',
    'Game A',
    'Game B',
    'One shot',
    'Series',
  ])
  // A depth limit stops at that level even inside collections.
  assert.deepEqual(names(worksBelow(rows, 'L', 1)), ['Game A', 'Manga', 'Music', 'RPG'])
  // Folders named without numbers are separate works, not volumes.
  const plain = [
    row('M'),
    row('M/Comics'),
    row('M/Comics/Alpha', { contents: pictures }),
    row('M/Comics/Beta', { contents: pictures }),
  ]
  assert.deepEqual(names(worksBelow(plain, 'M', Infinity)), ['Alpha', 'Beta'])
})

test('R-566: expandsOnOpen distinguishes works with auxiliary subfolders from pure categories and volume series', () => {
  const withDetails = (details: Partial<FolderRecord['details']>): Partial<FolderRow> => ({
    record: {
      kind: 'media-viewer.folder',
      schemaVersion: 2,
      folderId: 'f',
      revision: 1,
      attributes: [],
      projectOverrides: {},
      assets: [],
      details: { schemaVersion: 1, ...details },
    },
  })
  const rows = [
    row('R'),
    // Pure category folder (no media, has subfolder).
    row('R/Category'),
    row('R/Category/Leaf', { contents: pictures }),
    // Work with direct media AND an auxiliary subfolder (e.g. extras / subtitles).
    row('R/Artbook', { contents: pictures }),
    row('R/Artbook/Extras', { contents: pictures }),
    row('R/Movie', { contents: { ...none, videos: 1, total: 1 } }),
    row('R/Movie/Subtitles'),
    // Manually typed work folder with subfolders.
    row('R/TypedBook', withDetails({ kind: 'book' })),
    row('R/TypedBook/Bonus'),
    // Explicitly general folder with subfolders and one stray image stays a category.
    row('R/GeneralCat', {
      ...withDetails({ kind: 'general' }),
      contents: { ...none, images: 1, total: 1 },
    }),
    row('R/GeneralCat/Sub'),
    // Pure volume series (no direct media on parent, numbered image subfolders).
    row('R/Series'),
    row('R/Series/Vol.1', { contents: pictures }),
    row('R/Series/Vol.2', { contents: pictures }),
    // Game folder with internal subfolders.
    row('R/Game', { boundary: { engines: ['Unity'], evidence: [], state: 'root' } }),
    row('R/Game/Data'),
    // Tool / not-game folder with subfolders and no direct media drills down.
    row(
      'R/Tool',
      withDetails({ boundary: { engines: [], evidence: [], state: 'root', role: 'tool' } })
    ),
    row('R/Tool/Bin'),
  ]
  const { children } = treeStructure(rows)
  const byName = (name: string) => rows.find((r) => r.name === name)!

  // Step-by-step / TABLE / TREE (inWorksView = false)
  assert.equal(expandsOnOpen(byName('Leaf'), children, false), true)
  assert.equal(expandsOnOpen(byName('Artbook'), children, false), true)
  assert.equal(expandsOnOpen(byName('Movie'), children, false), true)
  assert.equal(expandsOnOpen(byName('TypedBook'), children, false), true)
  assert.equal(expandsOnOpen(byName('Game'), children, false), true)
  assert.equal(expandsOnOpen(byName('Category'), children, false), false)
  assert.equal(expandsOnOpen(byName('GeneralCat'), children, false), false)
  assert.equal(expandsOnOpen(byName('Series'), children, false), false)
  assert.equal(expandsOnOpen(byName('Tool'), children, false), false)

  // CARD "all works" view (inWorksView = true): every listed card expands full-width.
  assert.equal(expandsOnOpen(byName('Series'), children, true), true)
  assert.equal(expandsOnOpen(byName('Category'), children, true), true)
  assert.equal(expandsOnOpen(byName('Artbook'), children, true), true)
})
