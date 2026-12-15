import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { Library } from '../src/backend/library'
import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'

// R-399, R-622: a Markdown file opens as a document (not in the novel reader) typeset (headings, lists, tables, code),
// with no HTML run and no picture loaded; the toolbar switches it back to the plain text and finds words in it.
const base = path.resolve('.test-output')
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'markdown-ui-'))
const media = path.join(root, 'Notes')
const local = path.join(root, 'local')
await fs.mkdir(media)
await fs.writeFile(
  path.join(media, 'note.md'),
  [
    '# Release notes',
    '',
    'A [site](https://example.com/page) and **bold** text.',
    '',
    '- first',
    '- second',
    '',
    '| name | value |',
    '| --- | --- |',
    '| a | 1 |',
    '',
    '```',
    'const x = 1',
    '```',
    '',
    '![remote](https://example.com/a.png)',
    '',
    '<script>window.hacked = 1</script>',
    '',
  ].join('\n')
)
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Markdown test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1200, height: 820 })
const reader = () => page.getByRole('dialog', { name: 'note.md', exact: true })
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 Markdown test', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.getByText('note.md', { exact: true }).dblclick()
  await reader().waitFor()
  await reader().locator('.novel-md h1').waitFor()
  assert.equal(await reader().locator('.novel-md h1').innerText(), 'Release notes')
  assert.equal(await reader().locator('.novel-md li').count(), 2)
  assert.equal(await reader().locator('.novel-md table td').count(), 2)
  assert.equal(await reader().locator('.novel-md pre code').innerText(), 'const x = 1\n')
  assert.equal(await reader().locator('.novel-md a[role="link"]').count(), 1)
  assert.equal(
    await reader().locator('.novel-md a[href]').count(),
    0,
    'links carry no address to navigate to'
  )
  assert.equal(await reader().locator('.markdown-body img, .markdown-body script').count(), 0)
  // A document, not a book: no novel reader, chapters or reading progress.
  assert.equal(await page.locator('.novel-reader, .novel-progress').count(), 0)
  assert.equal(
    await reader()
      .getByText(/第 1 部分|Part 1/)
      .count(),
    0
  )
  // Find: every hit is counted and the arrows step through them.
  const find = reader().getByRole('textbox', { name: '搜尋全文', exact: true })
  await find.fill('first')
  await reader().locator('.markdown-hit-count', { hasText: '1 / 1' }).waitFor()
  await find.fill('e')
  const count = reader().locator('.markdown-hit-count')
  assert.match(await count.innerText(), /^1 \/ \d+$/)
  await reader().getByRole('button', { name: '下一個結果', exact: true }).click()
  assert.match(await count.innerText(), /^2 \/ /)
  await find.fill('')
  assert.equal(await page.evaluate(() => (window as any).hacked), undefined)
  assert.match(await reader().locator('.novel-md').innerText(), /<script>/)
  await page.screenshot({ path: path.join(base, 'shot', 'r399-markdown.png') })
  // R-622: the document follows the app's theme and fits a narrow window.
  for (const theme of ['glass', 'paper']) {
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme)
    await page.screenshot({ path: path.join(base, 'shot', `r622-markdown-${theme}.png`) })
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 900, height: 820 })
  )
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(base, 'shot', 'r622-markdown-narrow.png') })
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 820 })
  )
  // Back to the plain text and again to the typeset view.
  const toggle = reader().getByRole('button', { name: 'Markdown 排版', exact: true })
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  assert.equal(await reader().locator('.novel-md').count(), 0)
  assert.match(await reader().locator('.markdown-plain').innerText(), /# Release notes/)
  await page.screenshot({ path: path.join(base, 'shot', 'r399-markdown-plain.png') })
  await toggle.click()
  await reader().locator('.novel-md h1').waitFor()
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS markdown: typeset, no HTML or pictures, switch to plain text. ' + root)
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
