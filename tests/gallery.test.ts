import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { MediaEntry } from '../src/shared/explorer'
import { galleryLayout, galleryWindow, groupedGalleryLayout } from '../src/shared/gallery'

import { knownRatio, learnRatio, ratioKey } from '../src/ui/gallery/pictureRatios'

test('source groups keep original indices and collapse removes rendering work in every presentation', () => {
  for (const mode of ['manga', 'list', 'masonry'] as const) {
    const groups = [
      { id: 'A', indices: [0, 2] },
      { id: 'B', indices: [1, 3] },
    ]
    const full = groupedGalleryLayout(groups, 430, mode, new Map([[2, 0.5]]), new Set())
    const closed = groupedGalleryLayout(groups, 430, mode, new Map(), new Set(['A']))
    assert.deepEqual(
      full.tiles.map((tile) => tile.index),
      [0, 2, 1, 3]
    )
    assert.deepEqual(
      closed.tiles.map((tile) => tile.index),
      [1, 3]
    )
    assert.equal(closed.headers.length, 2)
    assert.ok(
      full.tiles
        .filter((tile) => tile.index === 1 || tile.index === 3)
        .every((tile) => tile.y > full.headers[1].top)
    )
    assert.ok(closed.height < full.height)
  }
})
test('gallery window bounds mounted work and retains keyboard focus outside the viewport', () => {
  for (const mode of ['manga', 'list', 'masonry'] as const) {
    const layout = galleryLayout(200, 430, mode, new Map())
    const visible = galleryWindow(layout, 3000, 600)
    assert.ok(visible.length < 40)
    assert.ok(visible.every((tile) => tile.y + tile.height >= 2760 && tile.y <= 3840))
    assert.ok(galleryWindow(layout, 3000, 600, 240, 0).some((tile) => tile.index === 0))
    assert.equal(layout.tiles.length, 200)
  }
})
test('late image ratios retain masonry column membership and resize without overlapping neighbors', () => {
  const initial = galleryLayout(200, 430, 'masonry', new Map())
  const loaded = galleryLayout(
    200,
    430,
    'masonry',
    new Map([
      [0, 0.2],
      [1, 3],
      [5, 0.5],
    ])
  )
  assert.ok(loaded.tiles[0].height > initial.tiles[0].height)
  for (let index = 0; index < 200; index++) {
    assert.equal(loaded.tiles[index].x, initial.tiles[index].x)
    const next = loaded.tiles[index + loaded.columns]
    if (next) assert.ok(next.y >= loaded.tiles[index].y + loaded.tiles[index].height)
  }
  const narrow = galleryLayout(200, 240, 'masonry', new Map())
  assert.equal(narrow.columns, 1)
  assert.ok(narrow.tiles.every((tile) => tile.width === 240))
  assert.equal(galleryLayout(0, 400, 'manga', new Map()).height, 0)
})
test('R-813: a picture keeps its first measured shape; an edited one is measured again', () => {
  const picture = { url: 'file/row/1', size: 10, modified: 5 } as MediaEntry
  const key = ratioKey(picture)
  assert.equal(knownRatio(key), undefined)
  for (const wrong of [0, NaN, Infinity]) assert.equal(learnRatio(key, wrong), undefined)
  assert.equal(learnRatio(key, 1.5), 1.5)
  assert.equal(learnRatio(key, 2), 1.5)
  assert.equal(knownRatio(key), 1.5)
  assert.equal(knownRatio(ratioKey({ ...picture, modified: 6 })), undefined)
  assert.equal(knownRatio(ratioKey({ ...picture, url: 'file/other/1' })), undefined)
})
