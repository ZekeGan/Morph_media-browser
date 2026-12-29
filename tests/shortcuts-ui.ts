import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  closeApp,
  launchApp,
  openPanel,
  removeTestRoot,
  reportFailure,
  resizeApp,
} from './support/app'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-709, R-711, R-712, R-713, R-714: Space plays and pauses music from every player and from the page, the page's
// shortcuts, arrows that move the selection, and the window that lists the shortcuts and changes their keys.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'shortcuts-ui-'))
const place = path.join(root, 'Keys')
const local = path.join(root, 'local')
// A silent WAV (8 kHz, 8-bit mono).
const silence = (seconds: number) => {
  const samples = 8000 * seconds
  const wav = Buffer.alloc(44 + samples, 128)
  wav.write('RIFF')
  wav.writeUInt32LE(36 + samples, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples, 40)
  return wav
}
for (const name of ['A1', 'A2', 'A3', 'A4', 'A5']) {
  await fs.mkdir(path.join(place, name), { recursive: true })
}
await fs.mkdir(path.join(place, 'A1', 'Inner'))
await fs.writeFile(path.join(place, 'A2', 'one.wav'), silence(120))
await fs.writeFile(path.join(place, 'A2', 'two.wav'), silence(120))
const library = new Library(local, undefined, false)
await library.init()
await library.create(place, { name: 'Keys', scanAll: true, depth: { mode: 'through', level: 3 } })

const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1400, height: 900 })
page.setDefaultTimeout(8000)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const paused = (value: boolean, what: string) =>
  page
    .waitForFunction((want) => document.querySelector('audio')?.paused === want, value)
    .catch(() => assert.fail(what))
// Space must stop the music and start it again, wherever the focus is.
const spaceWorks = async (where: string) => {
  await paused(false, where + ': plays before')
  await page.keyboard.press('Space')
  await paused(true, where + ': Space pauses')
  await page.keyboard.press('Space')
  await paused(false, where + ': Space plays on')
}
const selected = () => page.locator('[data-row-id].selected').getAttribute('data-row-id')
const selects = async (name: string) => {
  await page
    .waitForFunction(
      (want) => document.querySelector('[data-row-id].selected')?.textContent?.includes(want),
      name
    )
    .catch(() => assert.fail('the arrow selects ' + name))
}
const row = (name: string) => page.locator('[data-row-id]').filter({ hasText: name }).first()
const opened = (selector: string) => page.locator(selector).first().waitFor()
const pathShows = (name: string) =>
  page
    .locator('.breadcrumb-current-name')
    .getByText(name, { exact: true })
    .waitFor()
    .catch(() => assert.fail('the path is at ' + name))
const line = (name: string) => page.locator('.shortcuts-row').filter({ hasText: name }).first()
const caps = (name: string) => line(name).locator('kbd').allInnerTexts()
// R-815: chooses a chapter and reads the first and a middle frame of the way there, with everything held still.
const slide = (name: string) =>
  page.evaluate(async (name) => {
    const body = document.querySelector('.shortcuts-body')!
    const list = body.querySelector('.shortcuts-list')!
    const find = (selector: string) => body.querySelector(selector)!
    const place = (node: Element) => {
      const { left, top, right, bottom } = node.getBoundingClientRect()
      return { left, top, right, bottom }
    }
    const from = place(find('.shortcuts-chapters [aria-current]'))
    const head = place(find('.shortcuts-row.is-head'))
    const chosen = [...body.querySelectorAll<HTMLElement>('.shortcuts-chapters button')].find(
      (node) => node.textContent === name
    )!
    chosen.click()
    await new Promise((done) => setTimeout(done))
    const motions = body.getAnimations({ subtree: true })
    // The part of a view that is drawn: up and down it is cut to the distance it moves.
    const drawn = (selector: string) => {
      const view = find(selector)
      const rect = place(view)
      const cut = getComputedStyle(view).clipPath
      if (!cut.startsWith('inset')) return rect
      const far = parseFloat(
        find('.shortcuts-views').getAttribute('style')!.split('--slide-far:')[1]
      )
      const past = view.hasAttribute('data-leaving')
        ? parseFloat(list.getAttribute('style')!.split('--slide-scrolled:')[1])
        : 0
      return { ...rect, bottom: Math.min(rect.bottom, rect.top + far + past) }
    }
    const at = (time: number) => {
      for (const motion of motions) {
        motion.pause()
        motion.currentTime = time
      }
      return {
        mark: place(find('.shortcuts-chapters .ui-mark')),
        entering: drawn('.shortcuts-view:not([data-leaving])'),
        leaving: drawn('.shortcuts-view[data-leaving]'),
      }
    }
    const first = at(0)
    const middle = at(60)
    const scroll = { height: list.scrollHeight, top: list.scrollTop }
    const headAfter = place(find('.shortcuts-row.is-head'))
    motions.forEach((motion) => motion.play())
    return { from, head, headAfter, first, middle, scroll, box: place(find('.shortcuts-views')) }
  }, name)
// Until only the chosen chapter is left, in its place.
const arrived = (chapterId: string) =>
  page
    .waitForFunction(
      (id) => {
        const views = [...document.querySelectorAll('.shortcuts-view')]
        const moving = document
          .querySelector('.shortcuts-body')!
          .getAnimations({ subtree: true })
          .some((motion) => motion.playState === 'running')
        return !moving && views.length === 1 && views[0].getAttribute('data-view') === id
      },
      chapterId,
      { timeout: 3000 }
    )
    .catch(() => assert.fail('only the chapter ' + chapterId + ' is left'))
// The columns of the rows stay under their names in the head.
const aligned = async () => {
  const [head, row] = await page.evaluate(() =>
    ['.shortcuts-row.is-head', '.shortcuts-view .shortcuts-row'].map((selector) =>
      [...document.querySelector(selector)!.children]
        .slice(0, 3)
        .map((node) => node.getBoundingClientRect().left)
    )
  )
  head.forEach((left, index) =>
    assert.ok(Math.abs(left - row[index]) <= 1, 'the columns line up: ' + [head, row].join(' / '))
  )
}
let passed = false
try {
  await button('開啟專案 Keys').first().click()
  await row('A1').waitFor()

  // Views, the side bar and the details, also right after a click on the view switch.
  await page.keyboard.press('Control+2')
  await opened('.folder-table')
  await page.locator('.center-mode label').first().click()
  await opened('.cards')
  await page.keyboard.press('Control+2')
  await opened('.folder-table')

  // Arrows in the table.
  await row('A2').click()
  await page.keyboard.press('ArrowDown')
  await selects('A3')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await selects('A1')

  // Into a folder and back.
  assert.ok(
    await page.evaluate(() => document.activeElement?.classList.contains('selected')),
    'the focus goes with the selection'
  )
  await page.keyboard.press('Enter')
  await pathShows('A1')
  await page.keyboard.press('Alt+ArrowLeft')
  await pathShows('Keys')
  await page.keyboard.press('Alt+ArrowRight')
  await pathShows('A1')
  await page.keyboard.press('Alt+ArrowUp')
  await pathShows('Keys')
  // Enter while the details have yet to follow the arrow key (150 ms): the folder is entered all the same.
  for (const wait of [0, 60, 120, 160]) {
    await row('A2').click()
    await page.keyboard.press('ArrowUp')
    await page.waitForTimeout(wait)
    await page.keyboard.press('Enter')
    await pathShows('A1')
    await page.keyboard.press('Alt+ArrowUp')
    await pathShows('Keys')
  }

  // Arrows among cards: right and on to the next line.
  await page.keyboard.press('Control+1')
  await opened('.cards')
  await row('A1').click()
  for (const name of ['A2', 'A3', 'A4', 'A5']) {
    await page.keyboard.press('ArrowRight')
    await selects(name)
  }
  await page.keyboard.press('ArrowRight')
  assert.ok(await selected(), 'the last folder stays selected')

  // R-733: a key pressed while the details are still following the selection is not lost.
  await page.evaluate(() => {
    const ask = window.explorer.request
    window.explorer.request = async (request) => {
      if (request.action !== 'visit') return ask(request)
      document.body.dataset.visiting = 'yes'
      await new Promise((done) => setTimeout(done, 1000))
      delete document.body.dataset.visiting
      window.explorer.request = ask
      return ask(request)
    }
  })
  await page.keyboard.press('ArrowLeft')
  await page.locator('body[data-visiting]').waitFor()
  await page.keyboard.press('ArrowLeft')
  // Its details follow after 150 ms, while the visit of the folder before still runs.
  await page.waitForTimeout(250)
  await page.locator('body[data-visiting]').waitFor()
  await page.keyboard.press('Control+2')
  await opened('.folder-table')
  await pathShows('Keys')
  await page.keyboard.press('Control+1')
  await opened('.cards')

  // The tree: right goes in, left comes back.
  await page.keyboard.press('Control+3')
  await opened('.react-flow__node')
  // Right after an arrow key, before the details have followed: the view changes, the place does not.
  await pathShows('Keys')
  const treeShows = (name: string) =>
    page
      .locator('.react-flow__node.selected')
      .filter({ hasText: name })
      .first()
      .waitFor()
      .catch(() => assert.fail('the tree selects ' + name))
  await page.locator('.react-flow__node').filter({ hasText: 'A2' }).first().click()
  await page.keyboard.press('ArrowUp')
  await treeShows('A1')
  if (!(await page.locator('.react-flow__node').filter({ hasText: 'Inner' }).count())) {
    await page.keyboard.press('ArrowRight')
    await page.locator('.react-flow__node').filter({ hasText: 'Inner' }).first().waitFor()
  }
  await page.keyboard.press('ArrowRight')
  await treeShows('Inner')
  await page.keyboard.press('ArrowLeft')
  await treeShows('A1')
  await page.keyboard.press('Control+4')
  await opened('.file-overview-row, .file-mode-toolbar')
  // The file overview went into the selected folder.
  await page.keyboard.press('Control+1')
  await pathShows('A1')
  await page.keyboard.press('Alt+ArrowUp')
  await pathShows('Keys')
  await opened('.cards')

  await page.keyboard.press('Control+b')
  await page.locator('.sidebar-slot[data-open="false"]').waitFor()
  await page.keyboard.press('Control+b')
  await page.locator('.sidebar-slot[data-open="true"]').waitFor()
  await row('A2').click()
  await openPanel(page)
  await page.keyboard.press('Control+i')
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="切換詳情內容"]')?.getAttribute('aria-pressed') ===
      'false'
  )
  await page.keyboard.press('Control+i')
  await openPanel(page)

  // Space in the small player, the big one, the bar below, and after a change of song.
  await button('全部播放').first().click()
  await paused(false, 'the album plays')
  await spaceWorks('small player, right after 全部播放')
  await button('回到大視窗').click()
  await opened('.playback-full')
  await spaceWorks('big player, just opened')
  await page.keyboard.press('Shift+N')
  await page.locator('.audio-viewer h2').getByText('two', { exact: true }).waitFor()
  await spaceWorks('big player, next song')
  // Pressed faster than the sound can start: the last press still counts.
  await page.evaluate(() => {
    for (let press = 0; press < 4; press++) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
      )
    }
  })
  await page.waitForTimeout(500)
  await paused(false, 'Space pressed four times at once ends with the music playing')
  assert.equal(await page.locator('.audio-viewer [role="alert"]').count(), 0)
  await page.keyboard.press('Shift+P')
  await page.locator('.audio-viewer h2').getByText('one', { exact: true }).waitFor()
  await paused(false, 'the first song plays')
  await page.keyboard.press('m')
  await page.waitForFunction(() => document.querySelector('audio')?.muted === true)
  await page.keyboard.press('m')
  await page.waitForFunction(() => document.querySelector('audio')?.muted === false)
  const volume = await page.evaluate(() => document.querySelector('audio')!.volume)
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction((was) => document.querySelector('audio')!.volume < was - 0.04, volume)
  await page
    .locator('.playback-full')
    .getByRole('button', { name: '背景播放', exact: true })
    .click()
  await opened('.playback-background')
  await spaceWorks('bar below')
  await row('A3').click()
  await spaceWorks('a folder clicked on the page')
  assert.ok(await page.locator('.playback-background').count(), 'the player stays as it was')
  // A button reached with Tab keeps Space; typing keeps it too.
  await button('重新整理').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Space')
  await page.waitForTimeout(300)
  await paused(false, 'Space presses the button reached with Tab')
  await page.keyboard.press('Control+k')
  const search = page.locator('.mantine-Modal-content input').first()
  await search.fill('A')
  await page.keyboard.press('Space')
  assert.equal(await search.inputValue(), 'A ')
  await paused(false, 'Space is typed')
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  await page.locator('.playback-background').getByRole('button', { name: '關閉媒體檢視器' }).click()

  // The shortcuts window.
  await page.keyboard.press('F1')
  await opened('.shortcuts-window .shortcuts-row')
  // The same key closes it and opens it again.
  await page.keyboard.press('F1')
  await page.locator('.shortcuts-window .shortcuts-row').first().waitFor({ state: 'detached' })
  await page.keyboard.press('F1')
  await opened('.shortcuts-window .shortcuts-row')
  assert.deepEqual(await caps('搜尋資料夾'), ['Ctrl', 'K'])
  // Every chapter in turn, twice, and a search between: the list changes each time.
  const chapter = (name: string) =>
    page.locator('.shortcuts-chapters').getByRole('button', { name, exact: true })
  for (const [name, first] of [
    ['播放', '播放／暫停'],
    ['閱讀', '翻頁'],
    ['版面編輯', '保存'],
    ['瀏覽', '搜尋資料夾'],
    ['閱讀', '翻頁'],
    ['瀏覽', '搜尋資料夾'],
  ]) {
    await chapter(name).click()
    await line(first).waitFor()
  }
  // R-815: down the list the mark travels down, the new chapter comes from below and the old one leaves upwards; up
  // the list the other way round. The head stays, and nothing gets a scrollbar it does not have afterwards.
  await arrived('browse')
  await aligned()
  for (const [name, id, way] of [
    ['閱讀', 'read', 1],
    ['播放', 'play', -1],
    ['版面編輯', 'edit', 1],
    ['瀏覽', 'browse', -1],
  ] as const) {
    const seen = await slide(name)
    const said = name + ' ' + JSON.stringify(seen)
    assert.ok(
      Math.abs(seen.first.mark.top - seen.from.top) <= 2,
      'the mark starts where it was: ' + said
    )
    assert.ok((seen.middle.mark.top - seen.from.top) * way > 1, 'the mark travels: ' + said)
    assert.ok(
      (seen.first.entering.top - seen.box.top) * way > 50,
      'the new one comes from there: ' + said
    )
    assert.ok(
      (seen.middle.leaving.top - seen.first.leaving.top) * way < -1,
      'the old one leaves: ' + said
    )
    const gap =
      way > 0
        ? seen.middle.entering.top - seen.middle.leaving.bottom
        : seen.middle.leaving.top - seen.middle.entering.bottom
    assert.ok(gap > -2, 'the two do not overlap: ' + said)
    assert.ok(Math.abs(seen.first.entering.left - seen.box.left) <= 1, 'not sideways: ' + said)
    assert.deepEqual(seen.headAfter, seen.head, 'the head row stays')
    assert.equal(seen.scroll.top, 0)
    await arrived(id)
    const height = await page.locator('.shortcuts-list').evaluate((node) => node.scrollHeight)
    assert.ok(Math.abs(seen.scroll.height - height) <= 1, 'no scrollbar for a moment: ' + said)
    await aligned()
  }
  // Quick clicks end at the last one.
  await page.evaluate(async () => {
    const buttons = [...document.querySelectorAll<HTMLElement>('.shortcuts-chapters button')]
    for (const name of ['播放', '閱讀', '版面編輯', '播放']) {
      buttons.find((node) => node.textContent === name)!.click()
      await new Promise((done) => setTimeout(done, 30))
    }
  })
  await arrived('play')
  assert.equal(await chapter('播放').getAttribute('aria-current'), 'true')
  assert.equal(await page.locator('.shortcuts-chapters .ui-mark').count(), 1)
  // A narrow window has the chapters in a row, so the way is sideways.
  await resizeApp(app, { width: 600, height: 700 })
  await page.waitForFunction(() => innerWidth <= 640)
  // The choice draws the window again, which then knows its width.
  await chapter('瀏覽').click()
  await arrived('browse')
  const sideways = await slide('閱讀')
  assert.ok(sideways.middle.mark.left - sideways.from.left > 1, 'the mark travels right')
  assert.ok(
    sideways.first.entering.left - sideways.box.left > 50,
    'the content comes from the right'
  )
  assert.ok(Math.abs(sideways.first.entering.top - sideways.box.top) <= 1, 'not from below')
  await arrived('read')
  await resizeApp(app, { width: 1400, height: 900 })
  await chapter('瀏覽').click()
  await arrived('browse')
  // Searching does not slide, neither does leaving the search.
  await page.evaluate(() => {
    const window_ = window as unknown as { slid: boolean }
    window_.slid = false
    new MutationObserver(() => {
      if (document.querySelector('.shortcuts-list [data-leaving]')) window_.slid = true
    }).observe(document.querySelector('.shortcuts-list')!, {
      subtree: true,
      childList: true,
      attributes: true,
    })
  })
  const filter = page.locator('.shortcuts-tools input')
  await filter.fill('Ctrl+B')
  await line('專案欄').waitFor()
  assert.equal(await page.locator('.shortcuts-chapters .ui-mark').count(), 0)
  await filter.fill('')
  await line('搜尋資料夾').waitFor()
  await filter.fill('Ctrl+B')
  await chapter('播放').click()
  await line('播放／暫停').waitFor()
  assert.equal(await page.evaluate(() => (window as unknown as { slid: boolean }).slid), false)
  await chapter('瀏覽').click()
  await arrived('browse')
  const find = page.locator('.shortcuts-tools input')
  await find.fill('Ctrl+B')
  await line('專案欄').waitFor()
  await find.fill('')
  await line('搜尋資料夾').waitFor()
  await find.focus()
  await page.waitForFunction(() => document.activeElement?.matches('.shortcuts-tools input'))
  await button('更換 重新整理').click()
  await line('重新整理').getByText('請按下新的按鍵…').waitFor()
  await page.keyboard.press('r')
  await line('重新整理').getByText('請加上 Ctrl 或 Alt').waitFor()
  await page.keyboard.press('Control+k')
  await line('重新整理').getByText('「搜尋資料夾」正在用這個按鍵。').waitFor()
  // The question pushes the rows below it down; they are on their way for a moment (R-791).
  await page.waitForFunction(
    () => {
      const boxes = [...document.querySelectorAll('.shortcuts-row')].map((node) => ({
        top: node.getBoundingClientRect().top,
        bottom: Math.max(
          ...[node, ...node.children].map((part) => part.getBoundingClientRect().bottom)
        ),
      }))
      return !boxes.some((box, i) => i && box.top < boxes[i - 1].bottom - 1)
    },
    undefined,
    { timeout: 3000 }
  )
  await button('改用在這裡').click()
  assert.deepEqual(await caps('重新整理'), ['Ctrl', 'K'])
  await line('搜尋資料夾').getByText('沒有按鍵').waitFor()
  // F1 while a key is asked for is the answer, not "close"; Esc then only stops asking.
  await button('更換 搜尋資料夾').click()
  await page.keyboard.press('F1')
  await line('搜尋資料夾').getByText('「快捷鍵」正在用這個按鍵。').waitFor()
  // The question of the other line is still folding away.
  await line('搜尋資料夾').getByRole('button', { name: '換一個', exact: true }).click()
  await page.keyboard.press('Escape')
  await line('搜尋資料夾').getByText('用名稱尋找資料夾').waitFor()
  await line('搜尋資料夾').getByRole('button', { name: '恢復預設' }).count()
  await button('更換 搜尋資料夾').click()
  await page.keyboard.press('F2')
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.shortcuts-row')].some((node) =>
      /F2/.test(node.textContent ?? '')
    )
  )
  await page.keyboard.press('Escape')
  await page.locator('.shortcuts-window .shortcuts-row').first().waitFor({ state: 'detached' })
  // The changed key works, its old one does not, and the launcher shows it.
  assert.equal(await page.locator('.search-launcher kbd').innerText(), 'F2')
  await page.keyboard.press('F2')
  await search.waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })

  // Kept after a restart of the page, then all defaults at once.
  await page.reload()
  await opened('.search-launcher')
  assert.equal(await page.locator('.search-launcher kbd').innerText(), 'F2')
  await button('快捷鍵').click()
  await button('播放').last().click()
  assert.deepEqual(await caps('播放／暫停'), ['空白鍵', 'K'])
  await button('全部恢復預設').click()
  await button('恢復預設').last().click()
  await page.locator('.search-launcher kbd').getByText('Ctrl K').waitFor()

  await resizeApp(app, { width: 900, height: 700 })
  await page.waitForTimeout(300)
  const fits = await page.evaluate(() => {
    const list = document.querySelector('.shortcuts-list')!
    return list.scrollWidth <= list.clientWidth + 1
  })
  assert.ok(fits, 'the window fits a narrow app')
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS shortcuts ' + root)
} finally {
  if (!passed) await reportFailure(page, root)
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
