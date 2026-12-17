import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { disposeArchive, openArchive, readArchiveEntry } from '../src/backend/archive'
import { rarFixture, sevenZipPages, tinyPng, zipFixture } from './support/archive-fixture'
import { testBase } from './support/test-base'

// R-407, R-620, R-640: CBR (RAR) and CB7 (7z) archives are read by libarchive in a process of its own; the real
// content picks the format.
async function folder(t: { after: (fn: () => Promise<void>) => void }) {
  const base = testBase
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'archive-foreign-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return root
}

const pages = [
  { name: '10.png', bytes: tinyPng },
  { name: '2.png', bytes: tinyPng },
  { name: 'sub/漫畫 01.png', bytes: tinyPng },
  { name: 'notes.txt', bytes: Buffer.from('not a page') },
]
test('a RAR archive lists its pictures in natural order and gives each one back unchanged', async (t) => {
  const file = path.join(await folder(t), 'book.cbr')
  await fs.writeFile(file, rarFixture(pages))
  const index = await openArchive(file)
  assert.equal(index.format, 'rar')
  assert.deepEqual(
    index.images.map((entry) => entry.name),
    ['2.png', '10.png', 'sub/漫畫 01.png']
  )
  for (const entry of index.images) {
    assert.deepEqual(await readArchiveEntry(file, index, entry), tinyPng)
  }
  await disposeArchive(index)
})
test('a compressed 7z archive lists and reads pictures, including names outside ASCII', async (t) => {
  const file = path.join(await folder(t), 'book.cb7')
  await fs.writeFile(file, await sevenZipPages())
  const index = await openArchive(file)
  assert.equal(index.format, '7z')
  assert.deepEqual(
    index.images.map((entry) => entry.name),
    ['2.png', '10.png', 'sub/漫畫 01.png']
  )
  for (const entry of index.images) {
    assert.deepEqual(await readArchiveEntry(file, index, entry), tinyPng)
  }
  await disposeArchive(index)
})
test('the content, not the extension, decides: a ZIP named .cbr opens as ZIP', async (t) => {
  const file = path.join(await folder(t), 'zip.cbr')
  await fs.writeFile(file, zipFixture([{ name: '1.png', bytes: tinyPng }]))
  const index = await openArchive(file)
  assert.equal(index.format, undefined)
  assert.equal(index.images.length, 1)
})
test('damaged, changed and unsupported archives are refused without writing anything', async (t) => {
  const root = await folder(t)
  // Damaged compressed data fails its CRC while decoding. (libarchive does not check the CRC of stored RAR entries;
  // their size and image signature are still checked.)
  const damaged = path.join(root, 'damaged.cb7')
  const bytes = await sevenZipPages()
  bytes[40] ^= 0xff
  await fs.writeFile(damaged, bytes)
  const broken = await openArchive(damaged)
  await assert.rejects(readArchiveEntry(damaged, broken, broken.images[0]), /校驗|無法解壓/)
  await disposeArchive(broken)
  const bad = path.join(root, 'bad.cbr')
  await fs.writeFile(bad, rarFixture([{ name: '1.png', bytes: tinyPng }]))
  const index = await openArchive(bad)
  // A changed file must be reopened.
  await fs.appendFile(bad, 'x')
  await assert.rejects(readArchiveEntry(bad, index, index.images[0]), /已變更/)
  await disposeArchive(index)
  // A disposed archive is not read from freed memory.
  await assert.rejects(readArchiveEntry(bad, index, index.images[0]), /已變更/)
  const text = path.join(root, 'text.cb7')
  await fs.writeFile(text, 'just text, not an archive')
  await assert.rejects(openArchive(text), /不是支援/)
  const cut = path.join(root, 'cut.cb7')
  await fs.writeFile(cut, (await sevenZipPages()).subarray(0, 40))
  await assert.rejects(openArchive(cut))
  const cutRar = path.join(root, 'cut.cbr')
  await fs.writeFile(cutRar, rarFixture(pages).subarray(0, 60))
  await assert.rejects(openArchive(cutRar))
  assert.deepEqual((await fs.readdir(root)).sort(), [
    'bad.cbr',
    'cut.cb7',
    'cut.cbr',
    'damaged.cb7',
    'text.cb7',
  ])
})
test('names that could escape or act as command options are refused', async (t) => {
  const root = await folder(t)
  for (const name of ['../evil.png', '-o.png', '@list.png', 'C:/x.png', '/abs.png']) {
    const file = path.join(root, 'evil.cbr')
    await fs.writeFile(file, rarFixture([{ name, bytes: tinyPng }]))
    const result = await openArchive(file).then(
      (index) => index.images.map((entry) => entry.name),
      () => 'refused'
    )
    assert.ok(
      !Array.isArray(result) || result.every((entry) => !/(^|\/)\.\.(\/|$)|^[-@/]|:/.test(entry)),
      name + ' -> ' + JSON.stringify(result)
    )
  }
  assert.deepEqual(await fs.readdir(root), ['evil.cbr'])
})
test('a file that is not a page still counts toward the size limits', async (t) => {
  // In a solid archive every earlier file is decoded to reach a page, so a small file claiming 3 GB is refused.
  const file = path.join(await folder(t), 'bomb.cbr')
  await fs.writeFile(
    file,
    rarFixture([
      { name: 'junk.bin', bytes: Buffer.from('x'), declared: 3_000_000_000 },
      { name: '1.png', bytes: tinyPng },
    ])
  )
  await assert.rejects(openArchive(file), /大小超出限制/)
})
