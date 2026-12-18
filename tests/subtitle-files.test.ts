import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { readFolder } from '../src/backend/files'
import { openExplorer, openLibrary, testFolder } from './support/workspace'

// R-646: subtitle files are read and decoded by Rust as the page's TextDecoder did: the encoding by its label, only
// its own byte order mark left out, and unreadable bytes refused when the user picked an encoding.
const srt = '1\n00:00:01,000 --> 00:00:02,000\nhi\n'

test('subtitles are decoded by their label, strictly, and a file changed after reading is not copied in', async (t) => {
  const root = await testFolder(t, 'subtitle-files')
  const media = path.join(root, 'media')
  const work = path.join(media, 'Work')
  const outside = path.join(root, 'outside')
  await fs.mkdir(work, { recursive: true })
  await fs.mkdir(outside)
  const lines = (bytes: number[]) =>
    Buffer.concat([Buffer.from(srt.slice(0, -3)), Buffer.from(bytes)])
  await fs.writeFile(path.join(work, 'sjis.srt'), lines([0x82, 0xa0, 0x0a]))
  await fs.writeFile(
    path.join(work, 'u16.srt'),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srt, 'utf16le')])
  )
  await fs.writeFile(
    path.join(outside, 'bom.srt'),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(srt)])
  )
  const lib = await openLibrary(root)
  const chosen: string[] = []
  const explorer = openExplorer(root, lib, { choose: async () => chosen.shift() })
  await lib.create(media, { name: 'P', depth: { mode: 'through', level: 2 } })
  const row = () => lib.snapshot().rows.find((r) => r.name === 'Work')!
  const ids = Object.fromEntries(
    (await explorer.content(row().rowId)).entries.map((entry) => [entry.name, entry.id])
  )
  const read = (name: string, encoding?: string) =>
    explorer.request({ action: 'subtitle', rowId: row().rowId, fileId: ids[name], encoding })

  assert.equal((await read('sjis.srt', 'shift_jis')).subtitle!.text, srt.slice(0, -3) + 'あ\n')
  await assert.rejects(read('sjis.srt'), /not valid for encoding utf-8/)
  await assert.rejects(read('sjis.srt', 'klingon'), /"klingon" encoding is not supported/)
  assert.equal((await read('u16.srt', 'utf-16le')).subtitle!.text, srt, 'its own mark is left out')

  // A chosen file: its mark is left out too; replaced before it is copied in, the new bytes are refused.
  chosen.push(path.join(outside, 'bom.srt'))
  const picked = await explorer.request({ action: 'chooseSubtitle', rowId: row().rowId })
  assert.equal(picked.subtitle!.text, srt)
  await assert.rejects(
    lib.importSubtitle(row().rowId, path.join(outside, 'bom.srt'), '0'.repeat(64)),
    /被更換/
  )
  assert.equal((await readFolder(work)).details?.subtitles, undefined)
  const copied = await explorer.request({
    action: 'subtitle',
    rowId: row().rowId,
    externalToken: picked.subtitle!.token,
    import: true,
  })
  assert.equal(copied.subtitle!.portable, true)
  assert.equal((await readFolder(work)).details!.subtitles!.length, 1)
})
