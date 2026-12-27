import assert from 'node:assert/strict'
import { test } from 'node:test'

import { artistLine, trackNames } from '../src/shared/album'
import { restoreUpcoming, shuffleUpcoming } from '../src/shared/play-queue'

const queue = (ids: string) => [...ids].map((id) => ({ id }))
const order = (items: { id: string }[]) => items.map((item) => item.id).join('')
// Always the first of what is left to choose from, so the mixed order is known: ABCD becomes BCDA.
const first = () => 0

test('shuffle mixes only what comes after the current song (R-748)', () => {
  const mixed = shuffleUpcoming(queue('ABCDEF'), 'B', first)
  assert.equal(order(mixed.items), 'ABDEFC')
  assert.deepEqual(mixed.original, [...'ABCDEF'])
})

test('shuffle keeps every song once, whatever the chance says', () => {
  for (let round = 0; round < 50; round++) {
    const mixed = order(shuffleUpcoming(queue('ABCDEFGH'), 'C').items)
    assert.equal(mixed.slice(0, 3), 'ABC')
    assert.equal([...mixed].sort().join(''), 'ABCDEFGH')
  }
})

test('without a current song in the queue everything is still to come', () => {
  assert.equal(order(shuffleUpcoming(queue('ABCD'), undefined, first).items), 'BCDA')
  assert.equal(order(shuffleUpcoming(queue('ABCD'), 'a trial', first).items), 'BCDA')
  assert.deepEqual(shuffleUpcoming([], undefined).items, [])
})

test('the last song has nothing after it to mix', () => {
  assert.equal(order(shuffleUpcoming(queue('ABC'), 'C', first).items), 'ABC')
})

test('shuffle off puts what is left back in the original order', () => {
  const { items, original } = shuffleUpcoming(queue('ABCDEF'), 'A', first)
  assert.equal(order(items), 'ACDEFB')
  assert.equal(order(restoreUpcoming(items, original, 'A')), 'ABCDEF')
  // C and D were played meanwhile: they stay before the current song and are not played again.
  assert.equal(order(restoreUpcoming(items, original, 'D')), 'ACDBEF')
})

test('songs added while shuffle is on stay at the end in both orders', () => {
  const { items, original } = shuffleUpcoming(queue('ABCD'), 'A', first)
  const longer = [...items, ...queue('XY')]
  assert.equal(order(longer), 'ACDBXY')
  assert.equal(order(restoreUpcoming(longer, original, 'A')), 'ABCDXY')
})

test('songs removed or dragged while shuffle is on', () => {
  const { original } = shuffleUpcoming(queue('ABCDE'), 'A', first)
  // C was removed and E dragged to the front of what is left.
  assert.equal(order(restoreUpcoming(queue('AEDB'), original, 'A')), 'ABDE')
  // The current song was removed: the queue has no current one and all of it is sorted.
  assert.equal(order(restoreUpcoming(queue('EDB'), original, 'A')), 'BDE')
})

test('the input lists are not changed', () => {
  const items = queue('ABCD')
  const { original } = shuffleUpcoming(items, 'A', first)
  const mixed = queue('ADCB')
  restoreUpcoming(mixed, original, 'A')
  assert.equal(order(items), 'ABCD')
  assert.equal(order(mixed), 'ADCB')
})

test('names of a song come from its tags, else from the file (R-755)', () => {
  assert.deepEqual(trackNames('01 - song.mp3', { title: 'Song', artist: 'Someone', album: 'LP' }), {
    title: 'Song',
    artist: 'Someone',
    album: 'LP',
  })
  assert.deepEqual(trackNames('01 - song.v2.mp3'), { title: '01 - song.v2', artist: '', album: '' })
  assert.equal(trackNames('a.mp3', { albumArtist: 'Band' }).artist, 'Band')
  assert.equal(artistLine({ artist: 'Someone', album: 'LP' }), 'Someone · LP')
  assert.equal(artistLine({ artist: '', album: 'LP' }), 'LP')
  assert.equal(artistLine({ artist: '', album: '' }), '')
})
