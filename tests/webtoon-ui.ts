import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { readFolder } from './support/files'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-256: webtoon mode. Tall pages suggest it once; it shows one gapless column whose width the toolbar slider and
// +/- change, keys scroll a window height, and the mode, width and answered suggestion stay with the book.
const base = testBase
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'webtoon-ui-'))
const comic = path.join(root, 'Strip')
const local = path.join(root, 'local')
await fs.mkdir(comic)
const exec = promisify(execFile)
for (let i = 1; i <= 12; i++) {
  await exec(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=c=${i % 2 ? '#526c85' : '#ac997f'}:s=100x400`,
      '-frames:v',
      '1',
      path.join(comic, String(i).padStart(3, '0') + '.png'),
    ],
    { windowsHide: true }
  )
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(comic, {
  name: 'Webtoon test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1100, height: 800 })
const reader = () => page.getByRole('dialog', { name: '漫畫閱讀器', exact: true })
const shownPage = () =>
  page.evaluate(() => document.querySelector('.reader-info strong')?.textContent ?? '')
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 Webtoon test', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.manga-gallery .media-thumbnail').first().click()
  await reader().waitFor()
  await page.getByText('這本看起來是條漫', { exact: true }).waitFor()
  await page.getByRole('button', { name: '切換到條漫', exact: true }).click()
  await page.locator('.reader-webtoon').waitFor()
  assert.equal(await page.locator('.reader-webtoon-page').count(), 12)
  assert.equal(await reader().getByRole('button', { name: '下一頁', exact: true }).count(), 0)
  assert.equal(
    await reader().getByRole('button', { name: '條漫', exact: true }).getAttribute('aria-pressed'),
    'true'
  )
  // R-375: the pages ahead load before they are scrolled to (each page here is several windows tall, so the
  // browser's own lazy loading would wait).
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLImageElement>('.reader-webtoon-page')]
        .slice(0, 7)
        .every((image) => image.complete && image.naturalWidth > 0) &&
      document.querySelector('.reader-webtoon')!.scrollTop === 0
  )
  // Pages touch: no gap between one page and the next.
  await page.waitForFunction(
    () => document.querySelectorAll('.reader-webtoon-page:not(.pending)').length >= 2
  )
  const gap = await page.evaluate(() => {
    const [a, b] = [...document.querySelectorAll('.reader-webtoon-page')].map((node) =>
      node.getBoundingClientRect()
    )
    return b.top - a.bottom
  })
  assert.ok(Math.abs(gap) < 1, 'gap ' + gap)
  await page.keyboard.press('+')
  await page.waitForFunction(
    () => (document.querySelector('.reader-webtoon-column') as HTMLElement)?.style.width === '65%'
  )
  assert.match(await shownPage(), /第 1 \/ 12 頁/)
  // Where the column is once it no longer slides.
  const settled = async () => {
    let last = -1
    for (const until = Date.now() + 8000; Date.now() < until; await page.waitForTimeout(80)) {
      const now = await page.locator('.reader-webtoon').evaluate((element) => element.scrollTop)
      if (now === last) return now
      last = now
    }
    throw new Error('the column keeps moving')
  }
  // R-746: a press slides most of a window instead of jumping, and further presses add up.
  const height = await page.locator('.reader-webtoon').evaluate((element) => element.clientHeight)
  // The wider column above has already moved a little, to keep the middle of the window in place.
  const from = await settled()
  const trail = page.evaluate(
    () =>
      new Promise<number[]>((done) => {
        const seen: number[] = []
        const next = () => {
          seen.push(document.querySelector('.reader-webtoon')!.scrollTop)
          if (seen.length < 60) requestAnimationFrame(next)
          else done(seen)
        }
        next()
      })
  )
  await page.keyboard.press('Space')
  assert.ok(new Set(await trail).size >= 6, 'the column slides: ' + [...new Set(await trail)])
  const once = (await settled()) - from
  assert.ok(Math.abs(once - height * 0.9) < 2, 'one press goes on by most of a window: ' + once)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Space')
  const four = (await settled()) - from
  assert.ok(Math.abs(four - height * 3.6) < 4, 'presses in a row add up: ' + four)
  await page.waitForFunction(
    () => !/第 1 \//.test(document.querySelector('.reader-info strong')?.textContent ?? '')
  )
  const reached = Number(/第 (\d+)/.exec(await shownPage())![1])
  assert.ok(reached > 1, 'scrolled to page ' + reached)
  // R-414: changing the width keeps the page on screen (the page under the middle of the window), down to 10%.
  const before = await shownPage()
  for (const key of ['-', '-', '+']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(150)
    assert.equal(await shownPage(), before, 'page after ' + key)
  }
  for (let i = 0; i < 12; i++) await page.keyboard.press('-')
  await page.waitForFunction(
    () => (document.querySelector('.reader-webtoon-column') as HTMLElement)?.style.width === '10%'
  )
  for (let i = 0; i < 11; i++) await page.keyboard.press('+')
  await page.waitForFunction(
    () => (document.querySelector('.reader-webtoon-column') as HTMLElement)?.style.width === '65%'
  )
  // The bottom of the last page shows the same end notice as page-by-page reading; scrolling up takes it away.
  await page.keyboard.press('End')
  await reader().locator('.reader-end').waitFor()
  assert.match((await reader().locator('.reader-end').textContent()) ?? '', /已是最後一頁/)
  await page.screenshot({ path: path.join(base, 'shot', 'r414-webtoon-end.png') })
  // Moving off the end takes the notice away; sliding back to it brings it again.
  await page.keyboard.press('ArrowUp')
  await reader().locator('.reader-end').waitFor({ state: 'detached' })
  await page.keyboard.press('ArrowDown')
  await reader().locator('.reader-end').waitFor()
  await page.keyboard.press('Home')
  await reader().locator('.reader-end').waitFor({ state: 'detached' })
  await page.screenshot({ path: path.join(base, 'shot', 'r256-webtoon.png') })
  await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'detached' })
  // R-448: reading preferences are saved in the background (the app is not marked busy): wait for the record.
  let saved = (await readFolder(comic)).details?.reading
  for (let i = 0; i < 50 && !saved?.webtoon; i++) {
    await page.waitForTimeout(100)
    saved = (await readFolder(comic)).details?.reading
  }
  assert.equal(saved?.webtoon, true)
  assert.equal(saved?.webtoonWidth, 65)
  assert.equal(saved?.webtoonAsked, true)
  // Opening the book again goes straight to webtoon mode at the page it was left on, without the suggestion.
  await page.locator('.manga-gallery .media-thumbnail').first().click()
  await page.locator('.reader-webtoon').waitFor()
  assert.equal(await page.getByText('這本看起來是條漫', { exact: true }).count(), 0)
  await page.waitForFunction(
    (at) =>
      (document.querySelector('.reader-info strong')?.textContent ?? '').includes(`第 ${at} /`),
    saved?.page !== undefined ? saved.page + 1 : 1
  )
  // V leaves webtoon mode for page-by-page reading.
  await page.keyboard.press('v')
  await page.locator('.reader-frame-layer.is-active').waitFor()
  assert.equal(await page.locator('.reader-webtoon').count(), 0)
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS webtoon suggestion, gapless column, width, scrolling, saved mode and resume. ' + root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
