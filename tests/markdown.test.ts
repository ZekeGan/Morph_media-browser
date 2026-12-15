import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { countFile, emptySample } from '../src/shared/kind'

import { readNovel } from '../src/backend/novel'
import { MarkdownChapter } from '../src/ui/novel/MarkdownChapter'

const html = (text: string) => renderToStaticMarkup(createElement(MarkdownChapter, { text }))

test('R-399: headings, lists, tables and code blocks are typeset', () => {
  const out = html(
    '# Title\n\n- one\n- two\n\n1. a\n2. b\n\n| h1 | h2 |\n| -- | -- |\n| x | y |\n\n```\nlet a = 1\n```\n\n**bold** and `code`\n'
  )
  for (const part of [
    '<h1>Title</h1>',
    '<ul>',
    '<ol>',
    '<table>',
    '<th>h1</th>',
    '<pre><code>',
    '<strong>bold</strong>',
  ]) {
    assert.ok(out.includes(part), part)
  }
})

test('R-399: raw HTML stays text, pictures are never loaded, only http(s) links are links', () => {
  const out = html(
    '<script>alert(1)</script>\n\n<img src="x.png" onerror="alert(1)">\n\n![alt text](https://example.com/a.png)\n\n' +
      '[web](https://example.com/page) [bad](javascript:alert(1)) [file](file:///C:/x) [rel](other.md)\n'
  )
  // Escaped HTML is only text: no real script or image element, no attribute that navigates or loads.
  assert.ok(!/<(script|img|iframe)|<[a-z]+[^>]* (href|src|onerror)=/i.test(out), out)
  assert.ok(out.includes('[alt text]'))
  assert.equal((out.match(/role="link"/g) ?? []).length, 1)
  assert.ok(out.includes('title="https://example.com/page"'))
})

test('R-399: a .md file is one text chapter (named by its first heading, R-623) and is not a text book', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'md-'))
  try {
    const file = path.join(dir, 'note.md')
    await fs.writeFile(file, '# Head\r\n\r\ntext\r\n')
    const book = await readNovel(file, () => '')
    assert.equal(book.markdown, true)
    assert.equal(book.title, 'note')
    assert.deepEqual(book.chapters, [{ title: 'Head', text: '# Head\n\ntext\n' }])
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  const sample = emptySample()
  countFile(sample, 'text', 'README.md')
  countFile(sample, 'text', 'a.txt')
  assert.equal(sample.texts, 1)
})

test('a single line break shows as a line break, as novels and notes are written; a blank line starts a paragraph', () => {
  assert.equal(
    html('約莫一刻鐘後，灰渣溝的另一端。\n一名青年正緩步走出暗巷。\n\n白塔魔導鑑識首席。'),
    '<div class="novel-md"><p>約莫一刻鐘後，灰渣溝的另一端。<br/>一名青年正緩步走出暗巷。</p><p>白塔魔導鑑識首席。</p></div>'
  )
})
