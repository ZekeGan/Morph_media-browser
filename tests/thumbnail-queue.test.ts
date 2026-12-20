import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { coreOperation } from './support/core'

// R-646 / R-662: Rust keeps the thumbnails under the names the backend gave them before, so those already kept
// are reused, and trims the ones used longest ago.
const jpeg = Buffer.from([255, 216, 1, 2, 3, 255, 217])

test('kept thumbnails keep their names, and the oldest are trimmed first', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'thumb-cache-'))
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const cache = path.join(root, 'thumbnails')
  await fs.mkdir(cache)
  const file = path.join(root, '寫真 1.png')
  const modified = 1734512345678.1235
  const before = createHash('sha256').update(`${file}/2048/${modified}/640`).digest('hex')
  await fs.writeFile(path.join(cache, before + '.jpg'), jpeg)
  const old = new Date('2020-01-01')
  await fs.utimes(path.join(cache, before + '.jpg'), old, old)

  const readThumb = async (madeAt: string) => {
    const reply = await coreOperation<
      { name: string } | { value: { name: string }; bytes: Buffer }
    >('thumbRead', { root, file, size: 2048, modified, madeAt })
    return 'value' in reply
      ? { name: reply.value.name, bytes: reply.bytes }
      : { name: reply.name, bytes: undefined }
  }

  const read1 = await readThumb('640')
  assert.equal(read1.name, before)
  assert.deepEqual(read1.bytes, jpeg, 'the thumbnail kept before is used')
  assert.ok(
    (await fs.stat(path.join(cache, before + '.jpg'))).mtimeMs > old.getTime(),
    'and counts as used now'
  )

  const read2 = await readThumb('480')
  assert.equal(read2.bytes, undefined)
  await coreOperation('thumbWrite', {
    root,
    name: read2.name,
    bytes: jpeg.toString('base64'),
  })
  const read2Hit = await readThumb('480')
  assert.deepEqual(read2Hit.bytes, jpeg)

  // Non-JPEG payloads and traversal names are refused.
  await assert.rejects(
    coreOperation('thumbWrite', {
      root,
      name: read2.name,
      bytes: Buffer.from('not a picture').toString('base64'),
    }),
    /縮圖解碼失敗/
  )
  await assert.rejects(
    coreOperation('thumbWrite', { root, name: '../x', bytes: jpeg.toString('base64') }),
    /invalid thumbnail/
  )

  // Trimming: the least recently used go first, until the limits hold; other files stay.
  await fs.writeFile(path.join(cache, 'notes.txt'), 'kept')
  const names = (await fs.readdir(cache)).filter((name) => name.endsWith('.jpg'))
  assert.equal(names.length, 2)
  await fs.utimes(path.join(cache, before + '.jpg'), old, old)
  assert.equal(await coreOperation('thumbTrim', { root, files: 1, bytes: 1 << 30 }), 1)
  assert.deepEqual(
    (await fs.readdir(cache)).sort(),
    [...names.filter((name) => name !== before + '.jpg'), 'notes.txt'].sort()
  )
  assert.equal(await coreOperation('thumbCount', { root }), 2)
})
