import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { detectFolderKind, sampleOf } from '../src/shared/kind'
import {
  bookPercent,
  canPrefetchNovel,
  latestNovel,
  NOVEL_PREFETCH_MD_MAX_BYTES,
  NOVEL_PREFETCH_TXT_MAX_BYTES,
  packagePath,
  rubyPieces,
} from '../src/shared/novel'

import { tinyPng, zipFixture } from './support/archive-fixture'
import { readDamaged } from './support/damage'
import { readFolder } from './support/files'
import { validateDetails } from './support/modelValidation'
import { readNovel } from './support/rust-core'
import { testBase } from './support/test-base'
import { openExplorer, openLibrary, testFolder } from './support/workspace'

// Decoding, chapter headings and ISBNs are tested in src-tauri/core/src/novel.rs (R-646).

test('web-novel ruby, package paths and book progress', () => {
  assert.deepEqual(rubyPieces('彼は｜魔法使い《ウィザード》と漢字《かんじ》を'), [
    '彼は',
    { base: '魔法使い', ruby: 'ウィザード' },
    'と',
    { base: '漢字', ruby: 'かんじ' },
    'を',
  ])
  assert.equal(packagePath('OEBPS/text/ch1.xhtml', '../img/a.png'), 'OEBPS/img/a.png')
  assert.equal(packagePath('OEBPS/ch1.xhtml', '../../../etc/passwd'), undefined)
  assert.equal(packagePath('OEBPS/ch1.xhtml', 'https://example.com/a.png'), undefined)
  assert.equal(packagePath('OEBPS/ch1.xhtml', 'file:///C:/a.png'), undefined)
  assert.equal(bookPercent([100, 300], 1, 0.5), 0.625)
  assert.equal(
    latestNovel({
      a: { percent: 0.2, updated: '2026-01-01T00:00:00Z' },
      b: { percent: 0.9, updated: '2026-02-01T00:00:00Z' },
    })?.percent,
    0.9
  )
  // R-625: prefetch eligibility — Markdown up to 2 MB, TXT up to 512 KB (only with known size), never EPUB.
  assert.equal(canPrefetchNovel({ name: 'ch001.md', size: 12_000 }), true)
  assert.equal(canPrefetchNovel({ name: 'ch001.MD' }), true)
  assert.equal(canPrefetchNovel({ name: 'huge.md', size: NOVEL_PREFETCH_MD_MAX_BYTES + 1 }), false)
  assert.equal(canPrefetchNovel({ name: 'ch001.txt', size: NOVEL_PREFETCH_TXT_MAX_BYTES }), true)
  assert.equal(canPrefetchNovel({ name: 'big.txt', size: NOVEL_PREFETCH_TXT_MAX_BYTES + 1 }), false)
  assert.equal(canPrefetchNovel({ name: 'unknown.txt' }), false)
  assert.equal(canPrefetchNovel({ name: 'book.epub', size: 10_000 }), false)
})

test('an EPUB is read from its package, navigation and spine; scripts stay text and images stay inside', async (t) => {
  const root = await testFolder(t, 'novel')
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const file = path.join(root, 'book.epub')
  const text = (name: string, value: string) => ({ name, bytes: Buffer.from(value) })
  await fs.writeFile(
    file,
    zipFixture([
      { name: 'mimetype', bytes: Buffer.from('application/epub+zip'), method: 0 },
      text(
        'META-INF/container.xml',
        '<container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
      ),
      text(
        'OEBPS/content.opf',
        '<package><metadata><dc:title>Test &amp; Book</dc:title>' +
          '<dc:identifier>urn:uuid:1234</dc:identifier><dc:identifier>urn:isbn:978-4-06-123456-7</dc:identifier>' +
          '</metadata><manifest>' +
          '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
          '<item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>' +
          '<item id="c2" href="text/c2.xhtml" media-type="application/xhtml+xml"/>' +
          '<item id="img" href="img/a.png" media-type="image/png"/>' +
          '</manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
      ),
      text(
        'OEBPS/nav.xhtml',
        '<html><body><nav epub:type="toc"><ol><li><a href="text/c1.xhtml">一、始まり</a></li><li><a href="text/c2.xhtml#x">二、終わり</a></li></ol></nav></body></html>'
      ),
      text(
        'OEBPS/text/c1.xhtml',
        '<html><body><p>本文<script>alert(1)</script></p><img src="../img/a.png"/></body></html>'
      ),
      text('OEBPS/text/c2.xhtml', '<html><body><p>二章</p></body></html>'),
      { name: 'OEBPS/img/a.png', bytes: tinyPng },
    ])
  )
  // A crafted navigation file full of unclosed tags is read in linear time and simply yields no names.
  const crafted = path.join(root, 'crafted.epub')
  await fs.writeFile(
    crafted,
    zipFixture([
      text('META-INF/container.xml', '<rootfile full-path="o.opf"/>'),
      text(
        'o.opf',
        '<item id="n" href="n.xhtml" properties="nav"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><itemref idref="c"/>'
      ),
      text('n.xhtml', '<a href="c.xhtml">'.repeat(40000)),
      text('c.xhtml', '<p>x</p>'),
    ])
  )
  const started = performance.now()
  const craftedBook = await readNovel(crafted, () => '')
  assert.ok(performance.now() - started < 2000, 'scan time ' + (performance.now() - started))
  assert.deepEqual(
    craftedBook.chapters.map((c) => c.title),
    ['']
  )
  const book = await readNovel(file, (n) => 'media://archive/x/y/z/' + n)
  assert.equal(book.format, 'epub')
  assert.equal(book.title, 'Test & Book')
  // R-390: the identifier that is an ISBN, as digits; the UUID is skipped.
  assert.equal(book.isbn, '9784061234567')
  assert.deepEqual(
    book.chapters.map((c) => [c.title, c.path]),
    [
      ['一、始まり', 'OEBPS/text/c1.xhtml'],
      ['二、終わり', 'OEBPS/text/c2.xhtml'],
    ]
  )
  assert.deepEqual(book.images, { 'OEBPS/img/a.png': 'media://archive/x/y/z/0' })
})

test('a folder of text books opens in the novel reader and keeps its place in the record', async (t) => {
  const root = await testFolder(t, 'novel-folder')
  const media = path.join(root, 'Novels')
  await fs.mkdir(media)
  await fs.writeFile(path.join(media, 'story.txt'), '第一章\n本文\n第二章\n続き')
  const library = await openLibrary(root)
  const explorer = openExplorer(root, library)
  await library.create(media, { name: 'Novels', depth: { mode: 'through', level: 1 } })
  const row = () => library.snapshot().rows.find((r) => r.path === media)!
  const entries = (await explorer.content(row().rowId)).entries
  const story = entries.find((e) => e.name === 'story.txt')!
  assert.equal(story.kind, 'text')
  assert.equal(detectFolderKind(row(), sampleOf(entries)).kind, 'book')
  const book = (await explorer.request({ action: 'novel', rowId: row().rowId, fileId: story.id }))
    .novel!
  assert.deepEqual(
    book.chapters.map((c) => c.title),
    ['第一章', '第二章']
  )
  const progress = {
    chapter: 1,
    position: 0.5,
    percent: 0.75,
    updated: '2026-11-12T00:00:00.000Z',
    bookmarks: [{ chapter: 0, position: 0, label: '第一章' }],
  }
  await explorer.request({
    action: 'novelProgress',
    rowId: row().rowId,
    fileId: story.id,
    progress,
  })
  assert.deepEqual((await readFolder(media)).details!.novels!['story.txt'], progress)
  assert.equal(
    await fs.readFile(path.join(media, 'story.txt'), 'utf8'),
    '第一章\n本文\n第二章\n続き'
  )
  for (const bad of [
    { 'x.txt': { ...progress, extra: 'x'.repeat(1000) } },
    { 'x.txt': { ...progress, bookmarks: [{ chapter: 0, position: 0, label: 'a', more: 1 }] } },
    { 'a/b.txt': progress },
    { 'x.txt': { ...progress, position: 2 } },
    { 'x.txt': { ...progress, updated: 'yesterday' } },
  ]) {
    assert.throws(() => validateDetails({ schemaVersion: 1, novels: bad as never }))
  }
})

test('R-623: a Markdown chapter is named by its first heading, or left unnamed without one', async (t) => {
  const dir = await fs.mkdtemp(path.join(testBase, 'novel-md-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const named = path.join(dir, 'ch001.md')
  await fs.writeFile(
    named,
    'Some intro\r\n\r\n# 第一章 爐底四〇七號 #\r\n\r\n本文\r\n\r\n## 小節\r\n'
  )
  const book = await readNovel(named, () => '')
  assert.equal(book.markdown, true)
  assert.deepEqual(
    book.chapters.map((c) => c.title),
    ['第一章 爐底四〇七號']
  )
  assert.equal(book.chapters[0].text, 'Some intro\n\n# 第一章 爐底四〇七號 #\n\n本文\n\n## 小節\n')
  const plain = path.join(dir, 'notes.md')
  await fs.writeFile(plain, 'no heading here\n    # indented code, not a heading\n')
  assert.deepEqual(
    (await readNovel(plain, () => '')).chapters.map((c) => c.title),
    ['']
  )
})

test('damaged text books and EPUBs give an answer or an error, never a hang (R-646)', async (t) => {
  const root = await testFolder(t, 'novel-damaged')
  const text = (name: string, value: string) => ({ name, bytes: Buffer.from(value) })
  const epub = path.join(root, 'book.epub')
  await fs.writeFile(
    epub,
    zipFixture([
      { name: 'mimetype', bytes: Buffer.from('application/epub+zip'), method: 0 },
      text('META-INF/container.xml', '<container><rootfile full-path="OPS/book.opf"/></container>'),
      text(
        'OPS/book.opf',
        '<package><metadata><dc:title>壊れる本</dc:title></metadata><manifest>' +
          '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>' +
          '<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>' +
          '<item id="img" href="a.png" properties="cover-image" media-type="image/png"/>' +
          '</manifest><spine><itemref idref="c1"/></spine></package>'
      ),
      text('OPS/nav.xhtml', '<html><body><a href="c1.xhtml">第一章</a></body></html>'),
      text('OPS/c1.xhtml', '<html><body><p>本文</p></body></html>'),
      { name: 'OPS/a.png', bytes: tinyPng },
    ])
  )
  const txt = path.join(root, 'story.txt')
  // 「第一章 吾輩は猫である。」 and more in Shift_JIS, so a damaged copy goes through the encoding guess.
  await fs.writeFile(
    txt,
    Buffer.from('91e688ea8fcd0a8ce1946382cd944c82c582a082e98142'.repeat(40), 'hex')
  )
  const md = path.join(root, 'notes.md')
  await fs.writeFile(md, '# 見出し\n本文\n'.repeat(50))
  await readDamaged([epub, txt, md], path.join(root, 'bad'), { copies: 120 }, (file) =>
    readNovel(file, () => '')
  )
})
