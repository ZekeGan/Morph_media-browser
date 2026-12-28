import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defaultTreeCollapsed, visibleTreeRows } from '../src/shared/browse'
import { mediaUrl, sizedImageUrl, viewerImageUrl } from '../src/shared/mediaUrl'
import type { FolderRow } from '../src/shared/model'
import {
  bookFinished,
  queueRows,
  readerArrowStep,
  readingGroups,
  savedPlace,
  spreadGeometry,
} from '../src/shared/reader'

test('reader groups preserve first-page and odd-page rules; RTL reverses only arrow navigation', () => {
  assert.deepEqual(readingGroups(5, true, false), [[0, 1], [2, 3], [4]])
  assert.deepEqual(readingGroups(5, true, true), [[0], [1, 2], [3, 4]])
  assert.deepEqual(readingGroups(2, false, true), [[0], [1]])
  assert.deepEqual(readingGroups(0, true, false), [])
  // R-374: a wide page stands alone, and so does the page left without a partner before it.
  const wide = (index: number) => index === 3
  assert.deepEqual(readingGroups(8, true, false, wide), [[0, 1], [2], [3], [4, 5], [6, 7]])
  assert.deepEqual(readingGroups(6, true, true, wide), [[0], [1, 2], [3], [4, 5]])
  assert.deepEqual(readingGroups(5, false, false, wide), [[0], [1], [2], [3], [4]])
  assert.equal(readerArrowStep('ArrowLeft', false), -1)
  assert.equal(readerArrowStep('ArrowRight', false), 1)
  assert.equal(readerArrowStep('ArrowLeft', true), 1)
  assert.equal(readerArrowStep('ArrowRight', true), -1)
})
test('width and height adaptation use the measured viewport and preserve page aspect ratios', () => {
  const sizes = [
    { width: 1000, height: 2000 },
    { width: 1200, height: 2000 },
  ]
  const box = { width: 1100, height: 800 }
  const height = spreadGeometry(sizes, 'height', box, 1)
  const width = spreadGeometry(sizes, 'width', box, 1)
  assert.equal(height.height, 800)
  assert.ok(Math.abs(height.width - 880) < 0.001)
  assert.deepEqual(height.widths, [400, 480])
  assert.ok(Math.abs(width.width - 1100) < 0.001)
  assert.ok(Math.abs(width.height - 1000) < 0.001)
  const zoom = spreadGeometry(sizes, 'height', box, 2)
  assert.equal(zoom.height, 1600)
  assert.ok(Math.abs(zoom.width - 1760) < 0.001)
  assert.deepEqual(spreadGeometry([{ width: 500, height: 2000 }], 'original', box, 1), {
    width: 500,
    height: 2000,
    widths: [500],
  })
  const resized = spreadGeometry(sizes, 'width', { width: 550, height: 400 }, 1)
  assert.ok(Math.abs(resized.width - 550) < 0.001)
  const contained = spreadGeometry(sizes, 'contain', { width: 550, height: 800 }, 1)
  assert.ok(Math.abs(contained.width - 550) < 0.001)
  assert.ok(contained.height <= 800)
  const manga = spreadGeometry(
    [
      { width: 100, height: 160 },
      { width: 120, height: 160 },
    ],
    'height',
    { width: 400, height: 700 },
    1
  )
  assert.equal(manga.height, 700)
  assert.ok(manga.width > 400) // Height is the viewport limit, not original pixels or width.
  assert.equal(
    spreadGeometry([{ width: 100, height: 160 }], 'height', { width: 400, height: 700 }, 0.5)
      .height,
    350
  )
})
const row = (id: string, path: string, depth: number): FolderRow => ({
  rowId: id,
  path,
  name: id,
  depth,
  projectId: 'project',
  stopped: false,
  duplicate: false,
})
test('collapsed TREE branches are excluded from layout input; deep collections start with a bounded frontier', () => {
  const rows = [row('root', '/root', 1)]
  for (let i = 0; i < 10; i++) {
    rows.push(row('branch' + i, '/root/' + i, 2))
    for (let j = 0; j < 500; j++) rows.push(row('leaf' + i + '-' + j, '/root/' + i + '/' + j, 3))
  }
  const defaults = defaultTreeCollapsed(rows)
  assert.equal(visibleTreeRows(rows, defaults).length, 11)
  assert.equal(
    visibleTreeRows(
      rows,
      defaults.filter((id) => id !== 'branch0')
    ).length,
    511
  )
  assert.equal(visibleTreeRows(rows, ['root']).length, 1)
  assert.equal(visibleTreeRows(rows, []).length, 5011)
  const flat = [
    row('root', '/root', 1),
    ...Array.from({ length: 250 }, (_, i) => row('child' + i, '/root/' + i, 2)),
  ]
  assert.deepEqual(defaultTreeCollapsed(flat), ['root'])
  assert.equal(visibleTreeRows(flat, defaultTreeCollapsed(flat)).length, 1)
  const drive = [row('drive', 'C:\\', 1), row('child', 'C:\\Child', 2)]
  assert.equal(visibleTreeRows(drive, []).length, 2)
})

test('the saved place of a manga: page out of pictures, and whether the reader continues from it (R-390)', () => {
  assert.equal(savedPlace(undefined, 180), undefined)
  assert.equal(savedPlace({}, 180), undefined)
  assert.equal(savedPlace({ page: 0 }, 180), undefined, 'the first page is no progress')
  assert.equal(savedPlace({ page: 31 }, 0), undefined, 'no pictures, nothing to say')
  assert.deepEqual(savedPlace({ page: 31 }, 180), { page: 32, total: 180, resumes: true })
  // Left on the last page (the last two in spread mode): finished, the reader opens from the start.
  assert.deepEqual(savedPlace({ page: 179 }, 180), { page: 180, total: 180, resumes: false })
  assert.deepEqual(savedPlace({ page: 178 }, 180), { page: 179, total: 180, resumes: true })
  // R-426: a spread book finished on its last spread shows its last page, not the left page of that spread.
  assert.deepEqual(savedPlace({ page: 178, spread: true }, 180), {
    page: 180,
    total: 180,
    resumes: false,
  })
  assert.deepEqual(savedPlace({ page: 177, spread: true }, 180), {
    page: 178,
    total: 180,
    resumes: true,
  })
  assert.equal(bookFinished(99, 100, true), true)
  assert.equal(
    bookFinished(98, 100, true),
    true,
    'records that kept the left page of the last spread'
  )
  assert.equal(bookFinished(97, 100, true), false)
  assert.equal(bookFinished(98, 100), false)
  assert.equal(bookFinished(99, 100), true)
  // Pictures were removed since: never more than there are.
  assert.deepEqual(savedPlace({ page: 500 }, 180), { page: 180, total: 180, resumes: false })
})

test('R-634: sizedImageUrl quantizes viewport limits for static images and leaves GIF/thumbnails untouched', () => {
  const photo = mediaUrl('file/row1/f1')
  const archive = mediaUrl('archive/row1/f1/tok/0')
  const thumb = mediaUrl('thumb/row1/f1')
  assert.equal(sizedImageUrl(photo, 'image/jpeg', { h: 900 }), photo + '?h=960')
  assert.equal(sizedImageUrl(photo, 'image/png', { w: 1500 }), photo + '?w=1600')
  assert.equal(sizedImageUrl(archive, 'image/webp', { h: 900 }), archive + '?h=960')
  assert.equal(sizedImageUrl(photo, 'image/jpeg', undefined), photo)
  assert.equal(sizedImageUrl(photo, 'image/gif', { h: 900 }), photo)
  assert.equal(sizedImageUrl(photo, 'image/avif', { h: 900 }), photo)
  assert.equal(sizedImageUrl(thumb, 'image/jpeg', { h: 900 }), thumb)
  assert.equal(sizedImageUrl(photo, 'image/jpeg', { h: 5000 }), photo + '?h=3840')
  assert.equal(sizedImageUrl(photo, 'image/jpeg', { w: 100 }), photo + '?w=320')
  // R-670: viewerImageUrl switches file/archive loads onto the dedicated view_port origin when provided.
  const prevMedia = globalThis.__MORPH_MEDIA_BASE__
  const prevView = globalThis.__MORPH_VIEW_BASE__
  try {
    globalThis.__MORPH_MEDIA_BASE__ = 'http://127.0.0.1:40001/m/tok/'
    globalThis.__MORPH_VIEW_BASE__ = 'http://127.0.0.1:40002/m/tok/'
    assert.equal(
      viewerImageUrl('http://127.0.0.1:40001/m/tok/file/r/f', 'image/jpeg', { h: 900 }),
      'http://127.0.0.1:40002/m/tok/file/r/f?h=960'
    )
    assert.equal(
      viewerImageUrl('http://127.0.0.1:40001/m/tok/file/r/f', 'image/gif', { h: 900 }),
      'http://127.0.0.1:40002/m/tok/file/r/f'
    )
    assert.equal(
      viewerImageUrl('http://127.0.0.1:40001/m/tok/archive/r/f/t/0', 'image/webp', { h: 900 }),
      'http://127.0.0.1:40002/m/tok/archive/r/f/t/0?h=960'
    )
    assert.equal(
      viewerImageUrl('http://127.0.0.1:40001/m/tok/thumb/r/f', 'image/jpeg', { h: 900 }),
      'http://127.0.0.1:40001/m/tok/thumb/r/f'
    )
  } finally {
    globalThis.__MORPH_MEDIA_BASE__ = prevMedia
    globalThis.__MORPH_VIEW_BASE__ = prevView
  }
})

test('the queue follows the pages the reader shows together (R-747)', () => {
  assert.deepEqual(queueRows(5, 2), [[0, 1], [2, 3], [4]])
  assert.deepEqual(queueRows(3, 1), [[0], [1], [2]])
  assert.deepEqual(queueRows(0, 2), [])
  const groups = readingGroups(5, true, true)
  assert.equal(queueRows(5, 2, groups), groups)
  // Groups of a list that has grown since are not used.
  assert.deepEqual(queueRows(7, 2, groups), [[0, 1], [2, 3], [4, 5], [6]])
})
