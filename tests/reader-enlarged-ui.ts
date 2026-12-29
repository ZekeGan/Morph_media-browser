import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-745: switching to two pages while enlarged, with originals so large that the second page is still loading. It used
// to be dropped, which counted as a page that failed and brought the toolbar out in immersive reading.
const root = await fs.mkdtemp(path.join(testBase, 'reader-enlarged-ui-'))
const comic = path.join(root, 'Book')
const local = path.join(root, 'local')
await fs.mkdir(comic)
const exec = promisify(execFile)
await Promise.all(
  [1, 2, 3, 4, 5, 6].map((number) =>
    exec(
      'ffmpeg',
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=s=4200x6000,noise=alls=60:allf=t',
        '-frames:v',
        '1',
      ].concat(path.join(comic, '00' + number + '.jpg')),
      { windowsHide: true }
    )
  )
)
const library = new Library(local, undefined, false)
await library.init()
await library.create(comic, {
  name: 'Enlarged test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1100, height: 800 })
const pages = (label: string) =>
  page.waitForFunction(
    (wanted) =>
      document.querySelector('.reader-frame-layer.is-active')?.getAttribute('data-pages') ===
      wanted,
    label,
    { timeout: 15000 }
  )
const undisturbed = async (when: string) => {
  assert.equal(await page.locator('.reader [role="alert"]').count(), 0, when + ': no page failed')
  assert.equal(await page.locator('.reader:not(.reader-focused)').count(), 0, when + ': no toolbar')
  assert.ok(await page.evaluate(() => !!document.fullscreenElement), when + ': full screen')
}
let passed = false
try {
  await page.evaluate(() => {
    const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
    const counts = window as unknown as { __emptied: number }
    counts.__emptied = 0
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      ...source,
      set(value: string) {
        if (!value) counts.__emptied++
        source.set!.call(this, value)
      },
    })
  })
  await page.getByRole('button', { name: '開啟專案 Enlarged test', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.manga-gallery .media-thumbnail').first().click()
  await pages('1')
  // The pictures measured for the webtoon hint are let go once each, not over and over (which starved the reader).
  await page.waitForTimeout(1000)
  const emptied = await page.evaluate(() => (window as unknown as { __emptied: number }).__emptied)
  assert.ok(emptied < 100, 'pictures let go: ' + emptied)
  await page.keyboard.press('f')
  await page.waitForFunction(() => !!document.fullscreenElement)
  for (const [single, pair, wait] of [
    ['1', '1–2', 0],
    ['3', '3–4', 100],
  ] as const) {
    const small = await page
      .locator('.reader-frame-layer.is-active img')
      .first()
      .getAttribute('src')
    await page.mouse.move(600, 300)
    await page.mouse.wheel(0, -400)
    // The original has just taken the place of the small copy; the next page's original starts loading now.
    await page.waitForFunction(
      (src) =>
        document.querySelector('.reader-frame-layer.is-active img')?.getAttribute('src') !== src,
      small
    )
    await page.waitForTimeout(wait)
    await page.keyboard.press('d')
    await pages(pair)
    await undisturbed('two pages from ' + single)
    await page.keyboard.press('d')
    await pages(single)
    await undisturbed('back to ' + single)
    if (single === '1') {
      await page.keyboard.press('r')
      await page.keyboard.press('ArrowLeft')
      await pages('2')
      await page.keyboard.press('ArrowLeft')
      await pages('3')
    }
  }
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS switching to two pages while enlarged keeps immersive reading')
} catch (error) {
  await reportFailure(page, local)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
