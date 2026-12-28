import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp, removeTestRoot, reportFailure } from './support/app'
import { tinyPng, zipFixture } from './support/archive-fixture'
import { readFolder } from './support/files'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-282: the novel reader. A TXT book with chapter headings and ruby, and an EPUB with a picture, in a folder of
// text books: pages turn, vertical text, contents, search and bookmarks work, and the place is kept.
const base = testBase
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'novel-ui-'))
const media = path.join(root, 'Novels')
const local = path.join(root, 'local')
await fs.mkdir(media)
const paragraph = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。'.repeat(6)
const story =
  '前書き\n\n' +
  [1, 2, 3]
    .map(
      (n) =>
        `第${n}章　章${n}\n` +
        `｜魔法使い《ウィザード》が${n}2回来た。\n` +
        Array.from({ length: 40 }, () => paragraph).join('\n') +
        (n === 2 ? '\n合言葉はペンギン。\n' : '\n')
    )
    .join('')
const storyBytes = Buffer.from(story, 'utf8')
await fs.writeFile(path.join(media, 'story.txt'), storyBytes)
// R-352: a long book whose contents list is taller than the side panel.
await fs.writeFile(
  path.join(media, 'zz-long.txt'),
  Array.from({ length: 80 }, (_, i) => `第${i + 1}章　長${i + 1}\n本文${i + 1}。\n`).join('')
)
const xml = (name: string, value: string) => ({ name, bytes: Buffer.from(value) })
await fs.writeFile(
  path.join(media, 'book.epub'),
  zipFixture([
    { name: 'mimetype', bytes: Buffer.from('application/epub+zip'), method: 0 },
    xml(
      'META-INF/container.xml',
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
    ),
    xml(
      'OPS/book.opf',
      '<package><metadata><dc:title>Picture Book</dc:title><dc:creator>Ann Author</dc:creator></metadata><manifest>' +
        '<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="p" href="p.png" media-type="image/png" properties="cover-image"/></manifest><spine><itemref idref="c1"/></spine></package>'
    ),
    xml(
      'OPS/c1.xhtml',
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Opening</h1><p>Hello <ruby>漢<rt>かん</rt></ruby></p><img src="p.png" alt="art"/><script>window.hacked=1</script></body></html>'
    ),
    { name: 'OPS/p.png', bytes: tinyPng },
  ])
)
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Novel test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1200, height: 820 })
const reader = () => page.getByRole('dialog', { name: '小說閱讀器', exact: true })
const info = () => reader().locator('.novel-info strong').innerText()
// R-336: layout choices are in the "Aa" settings.
const choose = async (name: string) => {
  await reader().getByRole('button', { name: '閱讀設定', exact: true }).click()
  await reader().locator('.novel-settings label').getByText(name, { exact: true }).click()
  await page.keyboard.press('Escape')
  await reader().locator('.novel-settings').waitFor({ state: 'hidden' })
}
const panel = () => reader().locator('.novel-panel')
const openList = async () => {
  await reader().getByRole('button', { name: '目錄、書籤與搜尋', exact: true }).click()
  await listStill()
}
// The list has slid in and no tab is sliding.
const listStill = () =>
  page.waitForFunction(
    () => {
      const panel = document.querySelector('.novel-panel.open')
      return (
        !!panel &&
        getComputedStyle(panel).transform === 'none' &&
        document.querySelectorAll('.novel-list').length === 1
      )
    },
    undefined,
    { timeout: 3000 }
  )
const listClosed = () => panel().waitFor({ state: 'detached', timeout: 3000 })
const closeList = async () => {
  await page.keyboard.press('Escape')
  await listClosed()
}
// R-784: choosing an entry marks it and leaves the list open, with the keys back on the text.
const stays = async (marked: string) => {
  await reader()
    .locator('.novel-list button[aria-current="true"]', { hasText: marked })
    .waitFor({ timeout: 3000 })
  assert.equal(await panel().and(reader().locator('.open')).count(), 1, 'the list stays open')
  assert.ok(
    await page.evaluate(() => document.activeElement?.matches('.novel-page')),
    'the text has the focus after choosing'
  )
}
const goToChapter = async (name: string) => {
  await openList()
  await reader()
    .getByRole('navigation', { name: '目錄' })
    .getByRole('button', { name, exact: true })
    .click()
  await stays(name)
  await closeList()
}
const listTop = () => page.evaluate(() => document.querySelector('.novel-list')!.scrollTop)
// Scrolls the list and waits until the reader has been told.
const scrollList = (top: number) =>
  page.evaluate(async (top) => {
    const list = document.querySelector('.novel-list')!
    list.scrollTop = top
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
    return list.scrollTop
  }, top)
let passed = false
try {
  await page.getByRole('button', { name: '開啟專案 Novel test', exact: true }).first().click()
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  // R-338: the folder lists its books with how far each has been read.
  await page.locator('.book-shelf').waitFor()
  assert.equal(await page.locator('.book-shelf li').count(), 3)
  await page.screenshot({ path: path.join(base, 'shot', 'r338-book-shelf.png') })
  await page.getByRole('button', { name: /^(開始|繼續)閱讀 story.txt$/ }).click()
  await reader().waitFor()
  // Chapter 0 is the foreword; the ruby renders as <ruby>.
  // The book loads after the dialog opens; wait for its chapter label.
  await page.waitForFunction(() => !!document.querySelector('.novel-info strong')?.textContent)
  assert.match(await info(), /第 1 \/ 4 章/)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() =>
    /第 2 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  assert.equal(await reader().locator('ruby', { hasText: '魔法使い' }).count(), 1)
  assert.equal(
    await reader().locator('.novel-tcy').count(),
    0,
    'no upright digits in horizontal text'
  )
  // Vertical text: the page reads right to left and short digit runs stand upright.
  // R-325: the settings button opens its panel.
  await reader().getByRole('button', { name: '閱讀設定', exact: true }).click()
  // The panel is on top of the page: the point at its slider belongs to the panel, not the reading area.
  const size = reader().getByText(/^字級 \d+$/)
  await size.waitFor({ timeout: 3000 })
  const sizeBox = (await size.boundingBox())!
  assert.ok(
    await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest('.mantine-Popover-dropdown'),
      [sizeBox.x + 4, sizeBox.y + sizeBox.height / 2]
    ),
    'settings panel is visible above the page'
  )
  await page.keyboard.press('Escape')
  await choose('直排')
  await page.waitForFunction(() =>
    getComputedStyle(document.querySelector('.novel-content')!).writingMode.startsWith('vertical')
  )
  assert.ok((await reader().locator('.novel-tcy').count()) > 0)
  await page.screenshot({ path: path.join(base, 'shot', 'r282-novel-vertical.png') })
  // Contents: jump to chapter 3.
  await reader().getByRole('button', { name: '目錄、書籤與搜尋', exact: true }).click()
  // R-624: the folder's other book is listed after this one, whose name heads its own chapters.
  const toc = reader().getByRole('navigation', { name: '目錄' })
  assert.equal(await toc.locator('.novel-book.is-current').count(), 1)
  assert.equal(await toc.locator('.novel-chapter').count(), 4)
  assert.equal(await toc.getByRole('button').last().innerText(), 'zz-long')
  await page.screenshot({ path: path.join(base, 'shot', 'r624-contents-txt.png') })
  await reader()
    .getByRole('navigation', { name: '目錄' })
    .getByRole('button', { name: '第3章　章3', exact: true }) // ui-names: ignore
    .click()
  await stays('第3章　章3')
  await page.waitForFunction(() =>
    /第 4 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  await closeList()
  // R-326: in vertical text a new chapter starts at its beginning, on the right, in view.
  await page.waitForTimeout(300)
  assert.ok(
    await page.evaluate(() => {
      const page = document.querySelector('.novel-page')!
      const walker = document.createTreeWalker(
        document.querySelector('.novel-content')!,
        NodeFilter.SHOW_TEXT
      )
      let node = walker.nextNode()
      while (node && !node.textContent?.trim()) node = walker.nextNode()
      const range = document.createRange()
      range.setStart(node!, 0)
      range.setEnd(node!, 1)
      const first = range.getBoundingClientRect()
      const frame = page.getBoundingClientRect()
      return (
        first.right <= frame.right + 1 && first.left >= frame.left - 1 && first.top >= frame.top - 1
      )
    }),
    'the chapter opens at its first line'
  )
  // Scrolling vertical text from chapter 2 on.
  await choose('捲動')
  await goToChapter('第2章　章2')
  await page.waitForFunction(() =>
    /第 3 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  // R-354: scroll mode has no scrollbar.
  assert.deepEqual(
    await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>('.novel-page')!
      return [getComputedStyle(element).scrollbarWidth, element.offsetHeight - element.clientHeight]
    }),
    ['none', 0]
  )
  // R-355: a page key glides over several frames instead of jumping.
  await reader().locator('.novel-page').focus()
  const glideFrom = await page.evaluate(() =>
    Math.abs(document.querySelector('.novel-page')!.scrollLeft)
  )
  await page.keyboard.press('PageDown')
  const trail = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const element = document.querySelector('.novel-page')!
        const list: number[] = []
        const frame = () => {
          list.push(Math.abs(element.scrollLeft))
          if (list.length < 45) requestAnimationFrame(frame)
          else resolve(list)
        }
        requestAnimationFrame(frame)
      })
  )
  const width = await page.evaluate(() => document.querySelector('.novel-page')!.clientWidth)
  assert.ok(new Set(trail).size >= 4, 'glides through several positions: ' + trail.join(','))
  assert.ok(
    Math.abs(trail[trail.length - 1] - glideFrom - width * 0.9) < 3,
    'ends one screen on: ' + glideFrom + ' → ' + trail[trail.length - 1]
  )
  await page.keyboard.press('PageUp')
  await page.waitForTimeout(800)
  // A mouse wheel notch glides too (sideways in vertical text).
  const wheelBox = (await reader().locator('.novel-page').boundingBox())!
  await page.mouse.move(wheelBox.x + wheelBox.width / 2, wheelBox.y + wheelBox.height / 2)
  const wheelFrom = await page.evaluate(() =>
    Math.abs(document.querySelector('.novel-page')!.scrollLeft)
  )
  await page.mouse.wheel(0, 100)
  const wheelTrail = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const element = document.querySelector('.novel-page')!
        const list: number[] = []
        const frame = () => {
          list.push(Math.abs(element.scrollLeft))
          if (list.length < 45) requestAnimationFrame(frame)
          else resolve(list)
        }
        requestAnimationFrame(frame)
      })
  )
  assert.ok(new Set(wheelTrail).size >= 3, 'the wheel glides: ' + wheelTrail.join(','))
  assert.ok(Math.abs(wheelTrail[wheelTrail.length - 1] - wheelFrom - 100) < 3, 'one notch is 100px')
  await page.mouse.wheel(0, -100)
  await page.waitForTimeout(800)
  // Spinning on into the next chapter keeps the distance: 40 notches move the text 4000px, no more.
  await page.evaluate(() => {
    const element = document.querySelector('.novel-page')!
    const next = element.querySelector('[data-chapter="3"]')!
    element.scrollLeft -=
      element.getBoundingClientRect().right - next.getBoundingClientRect().right - 2000
  })
  await page.waitForTimeout(300)
  const markedAt = await page.evaluate(() => {
    const element = document.querySelector('.novel-page')!
    const frame = element.getBoundingClientRect()
    const node = document.elementFromPoint(
      frame.left + frame.width / 2,
      frame.top + frame.height / 2
    )!
    node.setAttribute('data-glide-mark', '')
    return node.getBoundingClientRect().right
  })
  for (let notch = 0; notch < 40; notch++) {
    await page.mouse.wheel(0, 100)
    await page.waitForTimeout(25)
  }
  await page.waitForFunction(() =>
    /第 4 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  await page.waitForTimeout(1500)
  const travelled = await page.evaluate(
    (start) => document.querySelector('[data-glide-mark]')!.getBoundingClientRect().right - start,
    markedAt
  )
  assert.ok(Math.abs(travelled - 4000) < 5, 'crossing a chapter keeps the distance: ' + travelled)
  await goToChapter('第2章　章2')
  await page.waitForFunction(() =>
    /第 3 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  // R-336: in scroll mode the next chapter follows the text, with only a line between them.
  const divider = reader().locator('[data-chapter="2"] .novel-chapter-divider')
  await divider.waitFor({ state: 'attached' })
  assert.match(await divider.innerText(), /完/)
  assert.equal(
    await reader().locator('[data-chapter="3"]').count(),
    1,
    'the next chapter is laid out'
  )
  // Scrolling on until the next chapter passes the reading line makes it the current one, and the text stays put.
  const placed = await page.evaluate(() => {
    const element = document.querySelector('.novel-page')!
    const next = element.querySelector('[data-chapter="3"]')!
    const frame = element.getBoundingClientRect()
    element.scrollLeft -=
      frame.right - next.getBoundingClientRect().right - element.clientWidth * 0.05
    return frame.right - next.getBoundingClientRect().right
  })
  await page.waitForFunction(() =>
    /第 4 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  await page.waitForTimeout(200)
  const after = await page.evaluate(() => {
    const element = document.querySelector('.novel-page')!
    return (
      element.getBoundingClientRect().right -
      element.querySelector('[data-chapter="3"]')!.getBoundingClientRect().right
    )
  })
  assert.ok(Math.abs(after - placed) <= 3, `the text does not jump: ${placed} → ${after}`)
  await page.screenshot({ path: path.join(base, 'shot', 'r336-novel-continuous.png') })
  await choose('分頁')
  // Two wheel notches within a quarter second turn one page, not two.
  await page.locator('.novel-page').focus()
  await page.keyboard.press('Home')
  await page.waitForTimeout(300)
  const pagedBox = (await reader().locator('.novel-page').boundingBox())!
  await page.mouse.move(pagedBox.x + pagedBox.width / 2, pagedBox.y + pagedBox.height / 2)
  // The first chapter is one page long, so a turn shows as the next chapter.
  const chapterNow = () =>
    page.evaluate(() => document.querySelector('.novel-info strong')?.textContent ?? '')
  assert.match(await chapterNow(), /第 1 \/ 4 章/)
  await page.mouse.wheel(0, 100)
  await page.waitForTimeout(150)
  await page.mouse.wheel(0, 100)
  await page.waitForTimeout(400)
  assert.match(await chapterNow(), /第 2 \/ 4 章/, 'two quick wheel notches turn one page')
  // R-342: in paged mode the last page of a chapter is its end page; at the end of the book it says so.
  await page.locator('.novel-page').focus()
  await page.keyboard.press('End')
  const endCard = reader().locator('.novel-end-card')
  await endCard.getByText('全書完', { exact: true }).waitFor()
  const cardBox = (await endCard.boundingBox())!
  const pageBox = (await reader().locator('.novel-page').boundingBox())!
  assert.ok(
    cardBox.y >= pageBox.y - 1 && cardBox.y + cardBox.height <= pageBox.y + pageBox.height + 1,
    'the end page is on screen'
  )
  await page.screenshot({ path: path.join(base, 'shot', 'r342-novel-end-page.png') })
  // R-775, R-784: choosing a result marks it where it is; Ctrl+F brings back the words, the results and their place.
  await page.keyboard.press('Control+f')
  await listStill()
  const box = reader().getByRole('textbox', { name: '搜尋全文', exact: true })
  const resultOf = (text: string) =>
    reader().locator('.novel-list mark.novel-hit', { hasText: text }).first()
  await box.fill('名前')
  await box.press('Enter')
  await resultOf('名前').waitFor()
  const resultsAt = await scrollList(3000)
  assert.equal(resultsAt, 3000)
  const result = await page.evaluate(() => {
    const top = document.querySelector('.novel-list')!.getBoundingClientRect().top
    const hit = [...document.querySelectorAll('.novel-list > button')].find(
      (item) => item.getBoundingClientRect().top > top + 100
    )!
    const at = hit.getBoundingClientRect()
    return { x: at.left + at.width / 2, y: at.top + at.height / 2 }
  })
  await page.mouse.click(result.x, result.y)
  await reader().locator('.novel-list > button[aria-current="true"]').waitFor({ timeout: 3000 })
  assert.equal(await listTop(), resultsAt, 'the list stays where it was scrolled')
  await closeList()
  await page.keyboard.press('Control+f')
  await listStill()
  assert.equal(await box.inputValue(), '名前')
  assert.equal(await listTop(), resultsAt, 'the results are where they were')
  await box.fill('見当')
  await box.press('Enter')
  await resultOf('見当').waitFor()
  assert.equal(await listTop(), 0, 'a new search starts at the top')
  // Search finds the password in chapter 2 and goes there.
  await box.fill('ペンギン')
  await box.press('Enter')
  await reader().getByText('找到 1 處', { exact: true }).waitFor()
  // R-323: the result marks the keyword.
  assert.equal(
    await reader().locator('.novel-list mark.novel-hit', { hasText: 'ペンギン' }).count(),
    1
  )
  await reader().locator('.novel-list button', { hasText: 'ペンギン' }).click()
  await page.waitForFunction(() =>
    /第 3 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  await stays('ペンギン')
  await closeList()
  // R-784: a click on the text beside the open list closes it and turns no page; the wheel turns pages under it.
  const textState = () =>
    page.evaluate(() => {
      const text = document.querySelector('.novel-page')!
      const chapter = document.querySelector('.novel-info strong')?.textContent
      return [chapter, text.clientWidth, text.scrollLeft, text.scrollTop].join('|')
    })
  const beforeList = await textState()
  const textBox = (await reader().locator('.novel-page').boundingBox())!
  const beside = { x: textBox.x + textBox.width * 0.85, y: textBox.y + textBox.height / 2 }
  await openList()
  await page.mouse.click(beside.x, beside.y)
  await listClosed()
  assert.equal(await textState(), beforeList, 'the click only closes the list')
  await openList()
  await page.mouse.move(beside.x, beside.y)
  const scrolledTo = () =>
    page.evaluate(() => {
      const text = document.querySelector('.novel-page')!
      return text.scrollLeft + '|' + text.scrollTop
    })
  const pageAt = await scrolledTo()
  // Back a page (the found words are near the chapter's end) and on again.
  // Waits, not longer than three seconds, until the text is or is no longer where it was.
  const waitPage = async (same: boolean) => {
    const until = Date.now() + 3000
    while (((await scrolledTo()) === pageAt) !== same && Date.now() < until) {
      await page.waitForTimeout(50)
    }
    assert.equal((await scrolledTo()) === pageAt, same, 'the wheel turns the page under the list')
  }
  await page.mouse.wheel(0, -100)
  await waitPage(false)
  await page.waitForTimeout(300)
  await page.mouse.wheel(0, 100)
  await waitPage(true)
  assert.equal(await panel().count(), 1, 'the wheel leaves the list open')
  await closeList()
  // A bookmark at this place. R-776: a short note says so and the list stays closed; R-768: the icon is filled
  // wherever this place has a bookmark.
  const markButton = reader().getByRole('button', { name: '加入書籤', exact: true })
  const markFill = (fill: string) =>
    markButton.locator(`svg[fill="${fill}"]`).waitFor({ state: 'attached', timeout: 3000 })
  await markFill('none')
  await markButton.click()
  const markNote = reader().getByRole('status').filter({ hasText: '已加入書籤' })
  await markNote.waitFor({ timeout: 3000 })
  await markFill('currentColor')
  assert.equal(await panel().count(), 0, 'adding a bookmark leaves the list closed')
  await markNote.waitFor({ state: 'detached', timeout: 5000 })
  await page.keyboard.press('PageDown')
  await markFill('none')
  await page.keyboard.press('PageUp')
  await markFill('currentColor')
  await openList()
  await panel().locator('label', { hasText: '書籤' }).click()
  await reader().locator('.novel-mark').first().waitFor()
  await listStill()
  // R-348: the bookmark's name fills the row; its delete button stays icon sized.
  const deleteBox = (await reader()
    .locator('.novel-mark .mantine-ActionIcon-root')
    .first()
    .boundingBox())!
  assert.ok(deleteBox.width < 40, 'delete button width ' + deleteBox.width)
  await reader().locator('.novel-mark > button').first().click()
  await reader().locator('.novel-mark > button[aria-current="true"]').waitFor({ timeout: 3000 })
  await closeList()
  await markFill('currentColor')
  // R-347: the toolbar's last button sits at its right end.
  assert.ok(
    await page.evaluate(() => {
      const bar = document.querySelector('.novel-toolbar')!.getBoundingClientRect()
      const close = document
        .querySelector('.novel-toolbar [aria-label="退出 · ESC"]')!
        .getBoundingClientRect()
      return bar.right - close.right < 24
    }),
    'close button at the right end of the toolbar'
  )
  // R-351: in immersive reading the toolbar and the progress bar come and go together with a click in the middle.
  const barsVisible = () =>
    page.evaluate(() =>
      ['.novel-toolbar', '.novel-progress'].map(
        (selector) => getComputedStyle(document.querySelector(selector)!).opacity
      )
    )
  const waitBars = async (opacity: string) => {
    for (let i = 0; i < 30 && (await barsVisible()).some((value) => value !== opacity); i++) {
      await page.waitForTimeout(50)
    }
    assert.deepEqual(await barsVisible(), [opacity, opacity])
  }
  const middle = async () => {
    const box = (await reader().locator('.novel-page').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await reader().locator('.novel-page').focus()
  await page.keyboard.press('f')
  await page.locator('.novel-reader.novel-immersive').waitFor()
  await waitBars('0')
  assert.equal(await reader().locator('.novel-edge').count(), 0, 'no left-edge strip')
  // R-377: Tab on the text does not walk into the hidden bars.
  await page.keyboard.press('Tab')
  await page.waitForTimeout(150)
  assert.ok(
    await page.evaluate(() => document.activeElement?.matches('.novel-page')),
    'Tab leaves the focus on the text'
  )
  await middle()
  await waitBars('1')
  await middle()
  await waitBars('0')
  // The contents open from the toolbar and float over the page; the bars stay after they close (R-785).
  await middle()
  await waitBars('1')
  await reader().getByRole('button', { name: '目錄、書籤與搜尋', exact: true }).click()
  await panel().waitFor()
  // R-353: the panel sits between the bars instead of under them.
  await page.waitForTimeout(250)
  const between = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
    const panel = box('.novel-panel')
    const bar = box('.novel-toolbar')
    const progress = box('.novel-progress')
    return { top: panel.top - bar.bottom, bottom: progress.top - panel.bottom }
  })
  assert.ok(
    between.top >= -1 && between.bottom >= -1,
    'panel between the bars ' + JSON.stringify(between)
  )
  await closeList()
  await page.waitForTimeout(2300)
  await waitBars('1')
  await middle()
  await waitBars('0')
  // With the settings open the first click on the text only closes them.
  await middle()
  await waitBars('1')
  await reader().getByRole('button', { name: '閱讀設定', exact: true }).click()
  await reader().locator('.novel-settings').waitFor()
  const shownText = await textState()
  const stage = (await reader().locator('.novel-page').boundingBox())!
  await page.mouse.click(stage.x + stage.width * 0.15, stage.y + stage.height / 2)
  await reader().locator('.novel-settings').waitFor({ state: 'hidden' })
  await waitBars('1')
  assert.equal(await textState(), shownText, 'the click only closes the settings')
  await middle()
  await waitBars('0')
  // Bars that only came with the mouse at the edge still leave by themselves.
  await page.mouse.move(stage.x + stage.width / 2, stage.y + 8)
  await waitBars('1')
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2)
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.novel-toolbar')!).opacity === '0',
    undefined,
    { timeout: 6000 }
  )
  await page.keyboard.press('f')
  await page.locator('.novel-reader.novel-immersive').waitFor({ state: 'detached' })
  await reader().getByRole('button', { name: '退出 · ESC', exact: true }).click()
  await reader().waitFor({ state: 'detached' })
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
  // Saves are queued in order; wait for the last one (leaving the reader) to reach the record.
  let saved = (await readFolder(media)).details?.novels?.['story.txt']
  for (let i = 0; i < 50 && !(saved?.chapter === 2 && saved.bookmarks?.length); i++) {
    await page.waitForTimeout(100)
    saved = (await readFolder(media)).details?.novels?.['story.txt']
  }
  assert.equal(saved?.chapter, 2)
  assert.ok(saved && saved.percent > 0.4 && saved.percent < 0.9, 'percent ' + saved?.percent)
  assert.equal(saved?.bookmarks?.length, 1)
  assert.deepEqual(
    await fs.readFile(path.join(media, 'story.txt')),
    storyBytes,
    'the book is never written'
  )
  // R-390, R-469: the folder's one EPUB shows its title and author in the panel layout, and 繼續閱讀 goes back to the
  // book read last.
  await page
    .locator('.media-info-template')
    .filter({ hasText: 'Picture Book' })
    .filter({ hasText: 'Ann Author' })
    .waitFor()
  await page
    .locator('.book-actions')
    .filter({ hasText: 'story' })
    .getByRole('button', { name: '繼續閱讀', exact: true })
    .waitFor()
  // Opening it again returns to chapter 3.
  await page.getByRole('button', { name: /^(開始|繼續)閱讀 story.txt$/ }).click()
  await page.waitForFunction(() =>
    /第 3 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'detached' })
  // EPUB: allowed elements only (no script runs), ruby kept, the picture comes from inside the book.
  await page.getByRole('button', { name: /^(開始|繼續)閱讀 book.epub$/ }).click()
  await reader().locator('h1', { hasText: 'Opening' }).waitFor()
  assert.equal(await reader().locator('ruby rt', { hasText: 'かん' }).count(), 1)
  assert.equal(await reader().locator('script').count(), 0)
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.novel-image')
    return !!image && image.complete && image.naturalWidth > 0
  })
  assert.equal(
    await page.evaluate(() => (window as unknown as { hacked?: number }).hacked),
    undefined
  )
  await page.screenshot({ path: path.join(base, 'shot', 'r282-novel-epub.png') })
  // R-345: the next book opens at its own saved place (story.txt was left in chapter 3).
  await page.keyboard.press('End')
  await reader()
    .getByRole('button', { name: /^(開啟下一本|下一本：story)$/ })
    .first()
    .click()
  await page.waitForFunction(() =>
    /第 3 \/ 4 章/.test(document.querySelector('.novel-info strong')?.textContent ?? '')
  )
  await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'detached' })
  // R-352: with more chapters than fit, the tabs keep their height and only the list scrolls.
  await page.getByRole('button', { name: /^(開始|繼續)閱讀 zz-long.txt$/ }).click()
  await reader().getByRole('button', { name: '目錄、書籤與搜尋', exact: true }).click()
  const contents = reader().getByRole('navigation', { name: '目錄' })
  await contents
    .getByRole('button', { name: '第80章　長80', exact: true }) // ui-names: ignore
    .waitFor({ state: 'attached' })
  const panelLayout = await page.evaluate(() => {
    const panel = document.querySelector('.novel-panel')!.getBoundingClientRect()
    const tabs = document.querySelector('.novel-panel .ui-segments')!.getBoundingClientRect()
    const list = document.querySelector<HTMLElement>('.novel-panel .novel-list')!
    return {
      tabs: tabs.height,
      listTop: list.getBoundingClientRect().top,
      tabsBottom: tabs.bottom,
      listBottom: list.getBoundingClientRect().bottom,
      panelBottom: panel.bottom,
      scrolls: list.scrollHeight > list.clientHeight,
    }
  })
  assert.ok(panelLayout.tabs >= 24, 'tabs height ' + panelLayout.tabs)
  assert.ok(panelLayout.listTop >= panelLayout.tabsBottom - 1, 'the list starts below the tabs')
  assert.ok(
    panelLayout.listBottom <= panelLayout.panelBottom + 1,
    'the list stays inside the panel'
  )
  assert.ok(panelLayout.scrolls, 'the list scrolls')
  // R-766: changing tabs slides the lists: a tab further right comes in from the right while the old list leaves to
  // the left, and the other way round. The tabs themselves stay still.
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('.novel-panel')!).transform === 'none',
    undefined,
    { timeout: 3000 }
  )
  const slideTo = (name: string) =>
    page.evaluate(async (name) => {
      const labels = [...document.querySelectorAll<HTMLElement>('.novel-panel label')]
      const lists = document.querySelector('.novel-lists')!
      const tabs = document.querySelector('.novel-panel .ui-segments')!
      const tabsAt = new Set<number>()
      let came = 0
      let went = 0
      labels.find((label) => label.textContent === name)!.click()
      const end = performance.now() + 3000
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame)
        tabsAt.add(tabs.getBoundingClientRect().left)
        const start = lists.getBoundingClientRect().left
        for (const list of lists.children) {
          const offset = list.getBoundingClientRect().left - start
          if (list.hasAttribute('data-leaving')) went ||= Math.sign(Math.round(offset))
          else came ||= Math.sign(Math.round(offset))
        }
        if (lists.children.length === 1) break
      }
      return { came, went, tabsAt: tabsAt.size, lists: lists.children.length }
    }, name)
  // R-775: the contents, left halfway for another tab, come back where they were.
  const contentsAt = await scrollList(700)
  assert.equal(contentsAt, 700)
  const toRight = { came: 1, went: -1, tabsAt: 1, lists: 1 }
  const toLeft = { came: -1, went: 1, tabsAt: 1, lists: 1 }
  assert.deepEqual(await slideTo('書籤'), toRight, 'contents to bookmarks')
  assert.deepEqual(await slideTo('目錄'), toLeft, 'bookmarks to contents')
  assert.equal(await listTop(), contentsAt, 'the contents stay where they were scrolled to')
  assert.deepEqual(await slideTo('搜尋'), toRight, 'contents straight to search slides once')
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    '搜尋全文',
    'the search box takes typing at once'
  )
  // Quick clicks go straight to the last one, with never more than two lists on screen.
  const mostLists = await page.evaluate(async () => {
    const labels = [...document.querySelectorAll<HTMLElement>('.novel-panel label')]
    let most = 0
    for (const name of ['目錄', '書籤', '搜尋', '目錄', '書籤']) {
      labels.find((label) => label.textContent === name)!.click()
      await new Promise(requestAnimationFrame)
      most = Math.max(most, document.querySelectorAll('.novel-list').length)
    }
    return most
  })
  assert.ok(mostLists <= 2, 'lists at once: ' + mostLists)
  await reader().getByText('還沒有書籤', { exact: true }).waitFor()
  await reader().locator('.novel-list[data-leaving]').waitFor({ state: 'detached', timeout: 3000 })
  assert.equal(await reader().locator('.novel-list').count(), 1)
  assert.ok(await reader().getByRole('radio', { name: '書籤' }).isChecked())
  // R-776: closing and opening the list never changes the text's width or place, on any frame on the way.
  await choose('捲動')
  await page.locator('.novel-page').focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press('PageDown')
  await page.waitForTimeout(1200)
  const toggleList = () =>
    page.evaluate(async () => {
      const text = document.querySelector<HTMLElement>('.novel-page')!
      const seen = new Set<string>()
      const look = () =>
        seen.add(
          [
            text.getBoundingClientRect().left,
            text.clientWidth,
            text.scrollLeft,
            text.scrollTop,
          ].join('|')
        )
      look()
      document.querySelector<HTMLElement>('[aria-label="目錄、書籤與搜尋"]')!.click()
      await new Promise(requestAnimationFrame)
      const inert = document.querySelector<HTMLElement>('.novel-panel')?.inert
      const end = performance.now() + 700
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame)
        look()
      }
      return { inert, places: [...seen] }
    })
  await slideTo('目錄')
  await scrollList(100000)
  const closing = await toggleList()
  assert.equal(closing.inert, true, 'the leaving list takes no input')
  assert.equal(closing.places.length, 1, 'closing moves the text: ' + closing.places.join(' → '))
  assert.equal(await panel().count(), 0, 'the closed list is gone')
  const opening = await toggleList()
  assert.equal(opening.inert, false)
  assert.deepEqual(opening.places, closing.places, 'opening leaves the text alone')
  // R-346: opened afresh, the contents show the chapter being read, not where they were left.
  assert.ok(
    await page.evaluate(() => {
      const list = document.querySelector('.novel-list')!.getBoundingClientRect()
      const item = document
        .querySelector('.novel-list [aria-current="true"]')!
        .getBoundingClientRect()
      return item.top >= list.top - 1 && item.bottom <= list.bottom + 1
    }),
    'the current chapter is in view'
  )
  await page.keyboard.press('Escape')
  await reader().locator('.novel-panel').waitFor({ state: 'detached', timeout: 3000 })
  if (await reader().isVisible()) await page.keyboard.press('Escape')
  await reader().waitFor({ state: 'detached' })
  // R-337, R-338: one book in the right panel shows its cover, title, author and chapters.
  const filesSwitch = page.locator('.workspace-toolbar').getByText('檔案總覽', { exact: true })
  if (await filesSwitch.isVisible()) {
    await filesSwitch.click()
  } else {
    // R-578: when the center pane is <= 580px (1200px window with right panel open), the switch folds into 瀏覽方式.
    await page.getByRole('button', { name: '瀏覽方式', exact: true }).click()
    await page.getByRole('menuitem', { name: '檔案總覽', exact: true }).click()
  }
  await page.locator('.file-overview-item').filter({ hasText: 'book.epub' }).click()
  const filePage = page.locator('.file-page')
  await filePage.locator('h3', { hasText: 'Picture Book' }).waitFor()
  await filePage.getByText('Ann Author', { exact: true }).waitFor()
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.file-page-preview img')
    return !!image && image.complete && image.naturalWidth > 0
  })
  assert.match(await filePage.innerText(), /1 章/)
  await page.screenshot({ path: path.join(base, 'shot', 'r337-file-page-epub.png') })
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS novel reader: TXT chapters, ruby, vertical text, contents, search, bookmark, saved place; EPUB. ' +
      root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
