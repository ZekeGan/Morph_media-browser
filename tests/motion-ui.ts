import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, openPanel, removeTestRoot, reportFailure } from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-786, R-787, R-789, R-798: what slides, which way, and that nothing does with reduced motion.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'motion-'))
const local = path.join(root, 'local')
const media = path.join(root, 'Folders')
for (const name of ['One', 'Two', 'Three']) {
  await fs.mkdir(path.join(media, name), { recursive: true })
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Motion',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})

interface Move {
  name: string
  view: string
  from: string
  to: string
}

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 850 })
let passed = false
try {
  await page.evaluate(() => {
    const moves: Move[] = []
    ;(window as any).__moves = moves
    const original = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = original.apply(this, args)
      const frames = (animation.effect as KeyframeEffect).getKeyframes()
      moves.push({
        name: String(this.className),
        view: (this as HTMLElement).dataset.view ?? '',
        from: String(frames[0]?.transform ?? ''),
        to: String(frames.at(-1)?.transform ?? ''),
      })
      return animation
    }
  })
  // What moved since the last call.
  const moves = (part: string) =>
    page.evaluate((name) => {
      const all = (window as any).__moves as Move[]
      return all.splice(0).filter((move) => move.name.includes(name))
    }, part)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const selected = (name: string) =>
    page.getByRole('tab', { name, exact: true, selected: true }).waitFor()
  const still = () => page.waitForFunction(() => !document.querySelector('[data-leaving]'))
  const comesFromRight = async (view: string) => {
    const entering = (await moves('ui-slide-view')).find((move) => move.view === view)
    assert.equal(entering?.from, 'translateX(100%)', view + ' comes from the right')
  }
  const comesFromLeft = async (view: string) => {
    const entering = (await moves('ui-slide-view')).find((move) => move.view === view)
    assert.equal(entering?.from, 'translateX(-100%)', view + ' comes from the left')
  }

  await button('開啟專案 Motion').first().click()

  // The mark of a row of segments starts where the last choice was.
  const modes = page.getByRole('radiogroup', { name: '瀏覽模式', exact: true })
  await modes.waitFor()
  await page.locator('.folder-card').first().waitFor()
  await moves('')
  await modes.getByText('表格', { exact: true }).click()
  await modes.getByRole('radio', { name: '表格', exact: true, checked: true }).waitFor()
  const [right] = await moves('ui-mark')
  assert.match(right.from, /^translateX\(-\d/, 'the mark comes from the segment on the left')
  await modes.getByText('卡片', { exact: true }).click()
  await modes.getByRole('radio', { name: '卡片', exact: true, checked: true }).waitFor()
  const [left] = await moves('ui-mark')
  assert.match(left.from, /^translateX\(\d/, 'and from the one on the right')

  // Content and settings of the right panel.
  await openPanel(page)
  await page.locator('.folder-card').first().click()
  await tab('設定').waitFor()
  await moves('')
  await tab('設定').click()
  await selected('設定')
  await page.locator('.folder-settings').waitFor()
  const panel = (await moves('ui-slide-view')).filter((move) => move.from.includes('100%'))
  assert.equal(panel[0]?.from, 'translateX(100%)', 'the settings come from the right')
  await still()
  await tab('進階').click()
  await selected('進階')
  await comesFromRight('advanced')
  await still()
  await tab('資料').click()
  await selected('資料')
  await comesFromLeft('fields')
  await still()

  // A dialog grows out of its button, its tabs slide, and it shrinks back into the button.
  await moves('')
  await button('應用程式設定').click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.waitFor()
  await page.waitForFunction(() =>
    ((window as any).__moves as Move[]).some((move) => move.name.includes('Modal-content'))
  )
  const [grown] = await moves('Modal-content')
  assert.match(grown.from, /^translate\(.+\) scale\(0\.\d+\)$/, 'grows out of the button')
  await tab('備份與還原').click()
  await selected('備份與還原')
  await comesFromRight('data')
  // Quickly on: the last one chosen is there, and only one tab is left behind at a time.
  await tab('外部工具').click()
  await tab('外觀與語言').click()
  await selected('外觀與語言')
  assert.ok((await page.locator('[data-leaving]').count()) <= 2)
  await still()
  assert.equal(await settings.getByRole('tabpanel').count(), 1)
  await moves('')
  await settings.getByRole('button', { name: '關閉應用程式設定', exact: true }).click()
  await settings.waitFor({ state: 'hidden' })
  const [shrunk] = await moves('Modal-content')
  assert.match(shrunk.to, /^translate\(.+\) scale\(0\.\d+\)$/, 'shrinks back into it')

  // With the keyboard there is no button to come from.
  await page.keyboard.press('Control+k')
  const search = page.locator('.folder-search-dialog')
  await search.waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })
  assert.deepEqual(await moves('Modal-content'), [])

  // Reduced motion: everything is simply in its new place.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await moves('')
  await tab('進階').click()
  await selected('進階')
  await modes.getByText('表格', { exact: true }).click()
  await modes.getByRole('radio', { name: '表格', exact: true, checked: true }).waitFor()
  await button('應用程式設定').click()
  await settings.waitFor()
  const left0 = (await moves('')).filter((move) => /ui-|Modal/.test(move.name))
  assert.deepEqual(left0, [], 'nothing slides with reduced motion')

  assert.deepEqual(errors, [])
  passed = true
  console.log('Motion passed')
} finally {
  if (!passed) await reportFailure(page, root)
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
