import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { readFolder } from './support/files'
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

// R-723: "auto" tells the encoding from the bytes, for files of a few lines too.
test('the encoding of a subtitle file is told from its bytes', async (t) => {
  const root = await testFolder(t, 'subtitle-encodings')
  const media = path.join(root, 'media')
  const work = path.join(media, 'Work')
  await fs.mkdir(work, { recursive: true })
  // Node only decodes these encodings: every two-byte code is decoded once to find the bytes of a character.
  const encode = (label: string, text: string) => {
    const decoder = new TextDecoder(label)
    const codes = new Map<string, number[]>()
    for (let lead = 0x81; lead < 0xff; lead++) {
      for (let trail = 0x40; trail < 0xff; trail++) {
        const char = decoder.decode(Buffer.from([lead, trail]))
        if (!codes.has(char)) codes.set(char, [lead, trail])
      }
    }
    return Buffer.from([...text].flatMap((c) => (c < '\x80' ? [c.charCodeAt(0)] : codes.get(c)!)))
  }
  const cues = (...lines: string[]) =>
    lines
      .map((line, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i + 1},000\n${line}\n`)
      .join('\n')
  const samples = {
    gbk: cues('你在这里做什么？', '我们得走了，快点。', '他说的是真的吗？'),
    big5: cues('你在這裡做什麼？', '我們得走了，快點。', '他說的是真的嗎？'),
    shift_jis: cues('ここで何をしているの？', 'もう行かないと。', '本当のことですか？'),
    'utf-8': cues('你在這裡做什麼？', 'ここで何をしているの？'),
  }
  for (const [label, text] of Object.entries(samples)) {
    await fs.writeFile(
      path.join(work, label + '.srt'),
      label === 'utf-8' ? text : encode(label, text)
    )
  }
  const lib = await openLibrary(root)
  const explorer = openExplorer(root, lib)
  await lib.create(media, { name: 'P', depth: { mode: 'through', level: 2 } })
  const rowId = lib.snapshot().rows.find((r) => r.name === 'Work')!.rowId
  for (const entry of (await explorer.content(rowId)).entries) {
    const read = await explorer.request({
      action: 'subtitle',
      rowId,
      fileId: entry.id,
      encoding: 'auto',
    })
    const label = entry.name.replace('.srt', '') as keyof typeof samples
    assert.equal(read.subtitle!.text, samples[label], label)
  }
})

// R-659: every subtitle kind the picker offers can be copied in, whatever the case of its extension.
test('subtitles of every kind and extension case can be imported', async (t) => {
  const root = await testFolder(t, 'subtitle-import-kinds')
  const media = path.join(root, 'media')
  const work = path.join(media, 'Work')
  const outside = path.join(root, 'outside')
  await fs.mkdir(work, { recursive: true })
  await fs.mkdir(outside)
  const ass =
    '[Script Info]\nScriptType: v4.00+\n\n[Events]\n' +
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,hi\n'
  const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nhi\n'
  const files = {
    'a.srt': srt,
    'b.SRT': srt,
    'c.vtt': vtt,
    'd.ass': ass,
    'e.ASS': ass,
    'f.Ssa': ass,
  }
  for (const [name, text] of Object.entries(files)) {
    await fs.writeFile(path.join(outside, name), text)
  }
  const lib = await openLibrary(root)
  const chosen: string[] = []
  const explorer = openExplorer(root, lib, { choose: async () => chosen.shift() })
  await lib.create(media, { name: 'P', depth: { mode: 'through', level: 2 } })
  const row = () => lib.snapshot().rows.find((r) => r.name === 'Work')!
  for (const name of Object.keys(files)) {
    chosen.push(path.join(outside, name))
    const picked = await explorer.request({ action: 'chooseSubtitle', rowId: row().rowId })
    const copied = await explorer
      .request({
        action: 'subtitle',
        rowId: row().rowId,
        externalToken: picked.subtitle!.token,
        import: true,
      })
      .catch((error: Error) => assert.fail(`${name}: ${error.message}`))
    assert.equal(copied.subtitle!.portable, true, name)
  }
  const listed = (await readFolder(work)).details!.subtitles!
  assert.deepEqual(
    listed.map((one) => one.name),
    Object.keys(files)
  )
  for (const one of listed) {
    assert.equal(
      one.relativePath,
      one.relativePath.toLowerCase(),
      'stored with a lower case extension'
    )
    await fs.access(path.join(work, '.morph', one.relativePath))
  }
  // Copied in, each is read back from the folder's data as the video's subtitle.
  const entries = (await explorer.content(row().rowId)).entries
  for (const one of listed) {
    const entry = entries.find((item) => item.id === one.id)!
    const read = await explorer.request({
      action: 'subtitle',
      rowId: row().rowId,
      fileId: entry.id,
    })
    assert.equal(read.subtitle!.text, files[one.name as keyof typeof files], one.name)
  }
})
