import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { readDamaged } from './support/damage'
import { MediaFacts } from './support/rust-core'
import { testBase } from './support/test-base'

// A silent mono WAV of the given length in seconds (44.1 kHz, 16 bit), with tags such as IPRD (album).
function wav(seconds: number, tags: Record<string, string> = {}) {
  const chunk = (id: string, data: Buffer) => {
    const size = Buffer.alloc(4)
    size.writeUInt32LE(data.length)
    return Buffer.concat([Buffer.from(id), size, data, Buffer.alloc(data.length % 2)])
  }
  const info = Object.entries(tags).map(([id, text]) => chunk(id, Buffer.from(text + '\0')))
  const list = info.length ? chunk('LIST', Buffer.concat([Buffer.from('INFO'), ...info])) : ''
  const data = Buffer.alloc(44100 * 2 * seconds)
  const head = Buffer.alloc(44)
  head.write('RIFF')
  head.writeUInt32LE(36 + data.length + list.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(44100, 24)
  head.writeUInt32LE(88200, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data, Buffer.from(list)])
}

const open: MediaFacts[] = []
const opened = (path: string, pause?: number) => {
  const facts = new MediaFacts(path, pause)
  open.push(facts)
  return facts
}

async function sandbox(t: { after: (fn: () => Promise<void>) => void }) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'media-facts-'))
  t.after(async () => {
    // The index file is closed before its folder goes (Windows will not delete an open file).
    while (open.length) await open.pop()!.close()
    const target = await fs.realpath(root)
    if (!target.startsWith(base + path.sep)) throw new Error('Unsafe test cleanup')
    await fs.rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  return root
}

const until = async (check: () => Promise<boolean>) => {
  // Up to 15 s: with every test file running at once, reading lengths can take a while.
  for (let n = 0; n < 150; n++) {
    if (await check()) return true
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return false
}

test('R-438: a folder card gets counts at once and the total length once every track has been read', async (t) => {
  const root = await sandbox(t)
  const album = path.join(root, 'Album')
  const local = path.join(root, 'local')
  await fs.mkdir(album)
  await fs.writeFile(path.join(album, '01.wav'), wav(1))
  await fs.writeFile(path.join(album, '02.wav'), wav(2))
  await fs.writeFile(path.join(album, 'clip.mp4'), 'NOT A REAL VIDEO')
  await fs.writeFile(path.join(album, 'notes.txt'), 'ignored')
  const facts = opened(path.join(local, 'media-facts.sqlite'))
  const first = await facts.read(album)
  assert.equal(first.audio, 2)
  assert.equal(first.video, 1)
  assert.equal(first.duration, undefined, 'the length is not known until it has been read')
  assert.ok(await until(async () => (await facts.read(album)).duration !== undefined))
  assert.ok(Math.abs((await facts.read(album)).duration! - 3) < 0.05)
  // The folder's own files are only read: nothing was added to it.
  assert.deepEqual((await fs.readdir(album)).sort(), ['01.wav', '02.wav', 'clip.mp4', 'notes.txt'])
})

test("R-455: a folder name is read without waiting for another folder's lengths", async (t) => {
  const root = await sandbox(t)
  // A long album whose total length takes a while (each track read is slowed down here), then a second album.
  const facts = opened(path.join(root, 'local', 'media-facts.sqlite'), 50)
  const long = path.join(root, 'Long')
  const next = path.join(root, 'Next')
  for (const folder of [long, next]) await fs.mkdir(folder)
  for (let n = 1; n <= 40; n++) {
    await fs.writeFile(path.join(long, String(n).padStart(3, '0') + '.wav'), wav(1))
  }
  await fs.writeFile(path.join(next, 'Track.wav'), wav(1))
  await facts.read(long)
  // The long album's lengths are being read now; the next folder's facts come back before they are done.
  const second = await facts.read(next)
  assert.equal(second.audio, 1)
  assert.equal((await facts.read(long)).duration, undefined, 'the long album is still being read')
  assert.ok(await until(async () => (await facts.read(next)).duration !== undefined))
  assert.ok(Math.abs((await facts.read(long)).duration! - 40) < 1, 'it was read through first')
})

test('R-455: a damaged index is set aside and started again', async (t) => {
  const root = await sandbox(t)
  const album = path.join(root, 'Album')
  const file = path.join(root, 'local', 'media-facts.sqlite')
  await fs.mkdir(album)
  await fs.writeFile(path.join(album, '01.wav'), wav(1))
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, 'NOT A DATABASE'.repeat(400))
  const facts = opened(file)
  assert.equal((await facts.read(album)).audio, 1)
  assert.ok((await fs.readdir(path.dirname(file))).some((name) => name.endsWith('.sqlite.damaged')))
})

test('R-438: the index is dropped for a folder whose files changed, and unreadable audio gives no length', async (t) => {
  const root = await sandbox(t)
  const album = path.join(root, 'Album')
  await fs.mkdir(album)
  await fs.writeFile(path.join(album, '01.wav'), wav(1))
  const facts = opened(path.join(root, 'local', 'media-facts.sqlite'))
  await facts.read(album)
  assert.ok(await until(async () => (await facts.read(album)).duration !== undefined))
  await fs.writeFile(path.join(album, '02.wav'), wav(1))
  const again = await facts.read(album)
  assert.equal(again.audio, 2)
  assert.equal(again.duration, undefined, 'a changed folder is read again')
  // A track that cannot be read leaves the length out instead of showing a partial sum.
  const broken = path.join(root, 'Broken')
  await fs.mkdir(broken)
  await fs.writeFile(path.join(broken, '01.wav'), wav(1))
  await fs.writeFile(path.join(broken, '02.wav'), 'BROKEN')
  await facts.read(broken)
  await new Promise((resolve) => setTimeout(resolve, 600))
  const after = await facts.read(broken)
  assert.equal(after.audio, 2)
  assert.equal(after.duration, undefined)
})

test('R-642: the album, artist and year are shown when the first tracks agree on them', async (t) => {
  const root = await sandbox(t)
  const album = path.join(root, 'Album')
  await fs.mkdir(album)
  const tags = { IPRD: '專輯', IART: 'Band', ICRD: '2019-05-06' }
  await fs.writeFile(path.join(album, '1.wav'), wav(1, tags))
  await fs.writeFile(path.join(album, '2.wav'), wav(1, { ...tags, IART: 'Guest' }))
  // Named wrongly: its content counts.
  await fs.writeFile(path.join(album, '3.mp3'), wav(1, tags))
  // Not among the first three.
  await fs.writeFile(path.join(album, '10.wav'), wav(1, { IPRD: 'Other' }))
  const facts = opened(path.join(root, 'local', 'media-facts.sqlite'))
  assert.deepEqual(await facts.read(album), { audio: 4, video: 0, album: '專輯', year: 2019 })
})

test('R-653: damaged sound files neither stop the program nor hold it up', async (t) => {
  const root = await sandbox(t)
  const good = path.join(root, 'good.wav')
  await fs.writeFile(good, wav(1, { IPRD: 'Album', IART: 'Band' }).subarray(0, 4000))
  // The same bytes as other kinds: each reader gets content it does not expect.
  const named = ['mp3', 'flac', 'ogg', 'm4a', 'weba', 'aac'].map((kind) => good + '.' + kind)
  for (const file of named) await fs.copyFile(good, file)
  const facts = opened(path.join(root, 'local', 'media-facts.sqlite'))
  await readDamaged([good, ...named], path.join(root, 'bad'), { copies: 70 }, (file) =>
    facts.read(path.dirname(file))
  )
  assert.equal((await facts.read(root)).audio, 7, 'it still answers')
})

test('R-678: audioTags persists per-track tags & duration in media-facts.sqlite and refreshes on file change', async (t) => {
  const { openExplorer, openLibrary, testFolder } = await import('./support/workspace')
  const root = await testFolder(t, 'facts-r678')
  const album = path.join(root, 'Album')
  await fs.mkdir(album)
  const trackPath = path.join(album, '01.wav')
  await fs.writeFile(trackPath, wav(1, { IPRD: 'Persistent Album', IART: 'Band' }))

  const lib = await openLibrary(root)
  await lib.create(album, { name: 'Album', depth: { mode: 'through', level: 1 } })
  const row = lib.snapshot().rows[0]

  const explorer1 = openExplorer(root, lib)
  const list1 = await explorer1.request({ action: 'content', rowId: row.rowId })
  const fileId = list1.content!.entries[0].id
  const first = await explorer1.request({
    action: 'audioTags',
    rowId: row.rowId,
    fileIds: [fileId],
  })
  assert.equal(first.audioTags?.[fileId]?.album, 'Persistent Album')
  assert.equal(first.audioTags?.[fileId]?.duration, 1)

  // Reopen a fresh Explorer instance reading the same SQLite facts DB.
  const explorer2 = openExplorer(root, lib)
  const list2 = await explorer2.request({ action: 'content', rowId: row.rowId })
  const fileId2 = list2.content!.entries[0].id
  const second = await explorer2.request({
    action: 'audioTags',
    rowId: row.rowId,
    fileIds: [fileId2],
  })
  assert.equal(second.audioTags?.[fileId2]?.duration, 1)

  // Modify file size & duration: cache signature invalidates and reports the new 2-second length.
  await fs.writeFile(trackPath, wav(2, { IPRD: 'Persistent Album', IART: 'Band' }))
  const third = await explorer2.request({
    action: 'audioTags',
    rowId: row.rowId,
    fileIds: [fileId2],
  })
  assert.equal(third.audioTags?.[fileId2]?.duration, 2)
})
