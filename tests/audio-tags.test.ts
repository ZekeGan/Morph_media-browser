import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import type { AudioTags } from '../src/shared/album'

import { audioCover, audioTags, readAudioCover } from '../src/backend/explorer-stream'
import { readDamaged } from './support/damage'
import { testFolder } from './support/workspace'

// R-646: the album page's tags and the embedded cover are read by Rust (rust/core/src/audio.rs).

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000d49444154789c636060f80f0000010100005f5ba3f50000000049454e44ae426082',
  'hex'
)
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.alloc(40), 0xff, 0xd9])

// Twenty silent MPEG 1 layer III frames, 128 kbps at 44.1 kHz.
const frames = Buffer.concat(
  Array.from({ length: 20 }, () =>
    Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)])
  )
)
const id3Frame = (id: string, body: Buffer) => {
  const head = Buffer.alloc(10)
  head.write(id, 0, 'latin1')
  head.writeUInt32BE(body.length, 4)
  return Buffer.concat([head, body])
}
const text = (id: string, value: string) =>
  id3Frame(id, Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(value, 'utf16le')]))
// type 3 is the front cover, 4 the back.
const picture = (type: number, data: Buffer) =>
  id3Frame(
    'APIC',
    Buffer.concat([Buffer.from([0]), Buffer.from('image/png\0'), Buffer.from([type, 0]), data])
  )

function mp3(...parts: Buffer[]) {
  const body = Buffer.concat(parts)
  const size = [21, 14, 7, 0].map((shift) => (body.length >> shift) & 0x7f)
  return Buffer.concat([Buffer.from('ID3\x03\x00\x00', 'latin1'), Buffer.from(size), body, frames])
}

const mimes: Record<string, string> = { '.mp3': 'audio/mpeg', '.txt': 'text/plain' }

function explorerOf(folder: string) {
  const ex = {
    audioCoverTail: Promise.resolve() as Promise<unknown>,
    async file(_rowId: string, id: string) {
      const file = path.join(folder, id)
      return { file, mime: mimes[path.extname(id)], stat: await fs.stat(file) }
    },
    readAudioCover: (rowId: string, id: string) => readAudioCover(ex as never, rowId, id),
  }
  return ex as never
}

test('R-646: tags of the album page come from the file, numbers as their first number', async (t) => {
  const folder = await testFolder(t, 'audio-tags')
  await fs.writeFile(
    path.join(folder, 'song.mp3'),
    mp3(
      text('TIT2', ' 雪の華 '),
      text('TPE1', 'Ünïcödé'),
      text('TPE2', 'Band'),
      text('TALB', 'Record'),
      text('TRCK', '3/12'),
      text('TPOS', '02'),
      text('TYER', '1999')
    )
  )
  await fs.writeFile(path.join(folder, 'plain.mp3'), mp3(text('TRCK', '0'), text('TPOS', '100')))
  await fs.writeFile(path.join(folder, 'notes.txt'), 'not a sound')
  const tags = await audioTags(explorerOf(folder), 'row', [
    'song.mp3',
    'plain.mp3',
    'notes.txt',
    'missing.mp3',
  ])
  const { duration, ...song } = tags['song.mp3']
  assert.deepEqual(song, {
    title: '雪の華',
    artist: 'Ünïcödé',
    albumArtist: 'Band',
    album: 'Record',
    year: 1999,
    track: 3,
    disc: 2,
  } satisfies AudioTags)
  assert.ok(
    duration && Math.abs(duration - 0.52) < 0.02,
    `the header gives the length: ${duration}`
  )
  assert.equal(tags['plain.mp3'].track, undefined, 'a track 0 and a disc 100 are not shown')
  assert.equal(tags['plain.mp3'].disc, undefined)
  assert.deepEqual(tags['notes.txt'], {}, 'not a sound file')
  assert.deepEqual(tags['missing.mp3'], {}, 'a file that cannot be read gives an empty entry')
})

test('R-646: the cover is the front one, or else the first picture, by its content', async (t) => {
  const folder = await testFolder(t, 'audio-cover')
  const files = {
    'front.mp3': mp3(picture(4, JPEG), picture(3, PNG)),
    'back.mp3': mp3(picture(4, JPEG)),
    'none.mp3': mp3(text('TIT2', 'No cover')),
    'fake.mp3': mp3(picture(3, Buffer.from('this is not a picture'))),
  }
  for (const [name, bytes] of Object.entries(files)) {
    await fs.writeFile(path.join(folder, name), bytes)
  }
  await fs.writeFile(path.join(folder, 'notes.txt'), 'not a sound')
  const ex = explorerOf(folder)
  const front = await audioCover(ex, 'row', 'front.mp3')
  assert.equal(front.status, 200)
  assert.equal(
    front.headers.get('content-type'),
    'image/png',
    'the type is read from the picture, not the tag'
  )
  assert.equal(front.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(Buffer.from(await front.arrayBuffer()), PNG)
  const back = await audioCover(ex, 'row', 'back.mp3')
  assert.equal(back.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), JPEG)
  assert.equal((await audioCover(ex, 'row', 'none.mp3')).status, 204)
  assert.equal((await audioCover(ex, 'row', 'fake.mp3')).status, 415)
  assert.equal((await audioCover(ex, 'row', 'notes.txt')).status, 415)
  assert.equal((await audioCover(ex, 'row', 'missing.mp3')).status, 422)
  const cancelled = new AbortController()
  cancelled.abort()
  assert.equal((await audioCover(ex, 'row', 'front.mp3', cancelled.signal)).status, 499)
})

test('R-646: damaged sound files neither stop the program nor hold it up', async (t) => {
  const folder = await testFolder(t, 'audio-damaged')
  const good = path.join(folder, 'good.mp3')
  await fs.writeFile(good, mp3(text('TIT2', 'Song'), text('TRCK', '1'), picture(3, PNG)))
  await readDamaged([good], path.join(folder, 'bad'), { copies: 120 }, async (file) => {
    const ex = explorerOf(path.dirname(file))
    await audioTags(ex, 'row', [path.basename(file)])
    const cover = await audioCover(ex, 'row', path.basename(file))
    if (cover.status !== 200) throw new Error('no cover')
  })
})
