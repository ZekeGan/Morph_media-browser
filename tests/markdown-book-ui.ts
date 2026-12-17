import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { Library } from '../src/backend/library'
import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { testBase } from './support/test-base'

// R-623: a folder of Markdown files numbered as chapters is a book: it gets the book shelf, and a chapter opens in
// the novel reader named by its first heading, as a TXT book would (a lone Markdown note stays a document, R-622).
const base = testBase
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'markdown-book-ui-'))
const media = path.join(root, 'Novel')
const local = path.join(root, 'local')
await fs.mkdir(media)
await fs.writeFile(path.join(media, 'ch001.md'), '# 第一章 爐底四〇七號\n\n頭頂那根黃銅抽氣管。\n')
await fs.writeFile(path.join(media, 'ch002.md'), '# 第二章 無核的門\n\n鐵鏽與機油。\n')
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Markdown book',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1200, height: 820 })
const reader = () => page.getByRole('dialog', { name: '小說閱讀器', exact: true })
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 Markdown book', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.book-shelf').waitFor()
  assert.deepEqual(await page.locator('.book-shelf li .book-shelf-name span').allInnerTexts(), [
    'ch001',
    'ch002',
  ])
  await page.locator('.book-actions').getByRole('button', { name: '開始閱讀', exact: true }).click()
  await reader().waitFor()
  await reader().locator('.novel-md h1').waitFor()
  assert.equal(await reader().locator('.novel-heading small').innerText(), '第一章 爐底四〇七號')
  assert.equal(await page.locator('.markdown-document').count(), 0, 'not the document view')
  await page.screenshot({ path: path.join(base, 'shot', 'r623-markdown-book.png') })
  // R-624: the contents lists every chapter file by its first heading, this one marked; another opens that file.
  await reader().getByRole('button', { name: '目錄、書籤與搜尋', exact: true }).click()
  const contents = reader().getByRole('navigation', { name: '目錄', exact: true })
  await contents.getByRole('button', { name: '第二章 無核的門', exact: true }).waitFor()
  assert.deepEqual(await contents.getByRole('button').allInnerTexts(), [
    '第一章 爐底四〇七號',
    '第二章 無核的門',
  ])
  assert.equal(await contents.locator('[aria-current="true"]').innerText(), '第一章 爐底四〇七號')
  await page.screenshot({ path: path.join(base, 'shot', 'r624-contents.png') })
  // The bar is watched on every frame while the next file opens: the same height throughout, and the chapter name
  // the contents already read shown from the start, never the loading text.
  await page.evaluate(() => {
    const samples: string[] = []
    ;(window as unknown as { samples: string[] }).samples = samples
    const take = () => {
      const heading = document.querySelector<HTMLElement>('.novel-heading')
      samples.push(
        `${heading?.offsetHeight}|${heading?.querySelector('small')?.textContent}|${!!document.querySelector('.novel-message')}`
      )
      const w = window as unknown as { probe: string[] }
      w.probe ??= []
      const list = document.querySelector('.novel-list')
      const items = [...(list?.querySelectorAll('button') ?? [])].map((b) =>
        Math.round(b.getBoundingClientRect().top)
      )
      // The contents entries and their places (R-624: the opening file's entry does not drop out while it loads).
      w.probe.push(`${list?.scrollTop}|${items.join(',')}`)
      if (samples.length < 90) requestAnimationFrame(take)
    }
    requestAnimationFrame(take)
  })
  await contents.getByRole('button', { name: '第二章 無核的門', exact: true }).click()
  await reader().locator('.novel-heading small', { hasText: '第二章 無核的門' }).waitFor()
  await page.waitForFunction(
    () => (window as unknown as { samples: string[] }).samples.length >= 90
  )
  const samples = await page.evaluate(() => (window as unknown as { samples: string[] }).samples)
  const places = await page.evaluate(() => (window as unknown as { probe: string[] }).probe)
  assert.equal(
    new Set(places).size,
    1,
    'the contents entries keep their places: ' + [...new Set(places)].join(' / ')
  )
  const switched = samples.slice(samples.findIndex((s) => s.includes('第二章')))
  assert.equal(new Set(samples.map((s) => s.split('|')[0])).size, 1, 'the bar keeps its height')
  assert.ok(
    switched.every((s) => s.endsWith('|第二章 無核的門|false')),
    'the chapter name stays from the first frame: ' + switched.join(', ')
  )
  // The contents stays open in the next file's reader, as it does when the chapter changes.
  await reader()
    .getByRole('navigation', { name: '目錄', exact: true })
    .locator('[aria-current="true"]', { hasText: '第二章 無核的門' })
    .waitFor()
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS markdown book: numbered chapters make a book shelf and open in the novel reader. ' + root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
