import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import {
  closeApp,
  launchApp,
  openLayoutConfig,
  openPanel,
  removeTestRoot,
  resizeApp,
} from './support/app'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'
import {
  auditPage,
  type Finding,
  iconCentres,
  overflowPage,
  queueOverlap,
} from './support/visual-audit'

// R-753, R-754, R-757: the bottom line of the visual standard (docs/specs/UI_STYLE.md, UI_RULES.md), on every main
// screen in the three themes: readable text and icons, named controls, visible keyboard focus, tooltips that wait and
// no overflow in a narrow window. Everything wrong is collected and reported together.
const root = await fs.mkdtemp(path.join(testBase, 'visual-standard-ui-'))
const media = path.join(root, 'Library')
const local = path.join(root, 'local')
const folders = { manga: '漫畫作品', music: '音樂專輯', game: '遊戲作品' }
for (const name of Object.values(folders)) {
  await fs.mkdir(path.join(media, name), { recursive: true })
}
await fs.mkdir(path.join(media, folders.game, 'Game_Data'))
await fs.writeFile(path.join(media, folders.game, 'Game.exe'), 'x')
const ffmpeg = (...args: string[]) =>
  promisify(execFile)('ffmpeg', ['-v', 'error', ...args], { windowsHide: true })
const picture = (file: string) =>
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=size=300x420', '-frames:v', '1', file)
await Promise.all([
  ...[1, 2, 3, 4].map((n) => picture(path.join(media, folders.manga, `00${n}.png`))),
  picture(path.join(media, folders.game, '1.png')),
  // Next to silent: the test plays them.
  ...['Morning', 'Ferry', 'Stop'].map((title, n) =>
    ffmpeg(
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${220 + n * 60}:duration=60,volume=0.001`,
      path.join(media, folders.music, `0${n + 1} ${title}.mp3`)
    )
  ),
])
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: '視覺檢查',
  scanAll: true,
  depth: { mode: 'through', level: 2 },
})
const store = new WorkspaceStore(local, ['zh-TW'])
await store.init()

const WIDE = { width: 1280, height: 850 }
const NARROW = { width: 900, height: 700 }
const errors: string[] = []
const { app, page } = await launchApp(local, errors, WIDE)

// KEEP_SCREENS=<folder> puts a picture of every screen there (not in a new folder of .test-output: the runner clears
// those after a pass), to look at the whole app after a change.
const keptScreens = process.env.KEEP_SCREENS
if (keptScreens) await fs.mkdir(keptScreens, { recursive: true })
const themes = { dark: '深色經典', glass: '霧白玻璃', paper: '暖紙墨橘' } as const

type Theme = keyof typeof themes

const findings: (Finding & { theme: Theme; screen: string })[] = []
const checked = { screens: 0, texts: 0, icons: 0, centres: 0, names: 0, focus: 0 }
let theme: Theme = 'dark'

const button = (name: string) => page.getByRole('button', { name, exact: true })
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true })
// Until what is opening has arrived: no animation that ends is still running.
const settle = async () => {
  await page.waitForTimeout(120)
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
    undefined,
    { timeout: 3000 }
  )
}
const centres = async () => {
  const result = await page.evaluate(iconCentres)
  checked.centres += result.checked
  return result.findings
}
const add = async (screen: string, found: Finding[]) => {
  if (!found.length && !keptScreens) return
  findings.push(...found.map((finding) => ({ ...finding, theme, screen })))
  await page.screenshot({ path: path.join(keptScreens || root, `${theme}-${screen}.png`) })
}
const audit = async (screen: string, needs: ('selectedCard' | 'treeNode' | 'segmented')[] = []) => {
  // Focus rings ask for data-input="keyboard", which only Tab sets (R-447) and every click takes back. What Tab
  // focused is let go again, so its tooltip is not measured or covering anything.
  await page.keyboard.press('Tab')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await settle()
  const result = await page.evaluate(auditPage)
  checked.screens++
  for (const key of ['texts', 'icons', 'names', 'focus'] as const) {
    checked[key] += result.checked[key]
  }
  const unseen = needs.filter((need) => !result.focused[need])
  await add(screen, [
    ...result.findings,
    ...(await centres()),
    ...unseen.map((need) => ({
      kind: 'missing' as const,
      selector: need,
      value: 'was not given the focus',
      text: '',
    })),
  ])
}
const narrow = async (screen: string, more: () => Promise<Finding[]> = async () => []) => {
  await resizeApp(app, NARROW)
  await settle()
  await add(screen + ' 900px', [
    ...(await page.evaluate(overflowPage)),
    ...(await centres()),
    ...(await more()),
  ])
  await resizeApp(app, WIDE)
}

const card = (name: string) => page.locator('.folder-card').filter({ hasText: name }).first()
const mode = (name: string) => page.locator('.center-mode').getByText(name, { exact: true }).click()

const screens = async () => {
  await button('首頁').click()
  await button('開啟專案 視覺檢查').first().waitFor()
  await audit('首頁')

  await button('開啟專案 視覺檢查').first().click()
  await page.locator('.center-mode').waitFor()
  await mode('卡片')
  await openPanel(page)
  await card(folders.game).click()
  await page.locator('.folder-card.selected').waitFor()
  await page.locator('.folder-panel-header').getByText(folders.game).first().waitFor()
  await audit('卡片與詳情', ['selectedCard', 'segmented'])
  // R-787: an icon 2 px too high, as it was, is found.
  const off = await page.evaluate(`(() => {
    const count = () => (${iconCentres})().findings.length
    const before = count()
    const icon = document.querySelector('.center-mode svg')
    icon.style.translate = '0 -2px'
    const found = count() - before
    icon.style.translate = ''
    return found
  })()`)
  assert.equal(off, 1, 'the check of centred icons notices one that is 2 px off')
  await narrow('卡片與詳情')

  await mode('表格')
  await page.locator('.folder-table tbody tr').first().waitFor()
  await audit('表格', ['segmented'])

  await page.locator('.content-switch').getByText('逐層瀏覽', { exact: true }).click()
  await mode('樹狀圖')
  const node = page.locator('.react-flow__node').filter({ hasText: folders.game })
  await node.click()
  await page.locator('.react-flow__node.selected').waitFor()
  await audit('樹狀圖', ['treeNode'])
  await mode('卡片')

  await button('應用程式設定').click()
  const settings = dialog('應用程式設定')
  await settings.waitFor()
  for (const tab of ['外觀與語言', '外部工具', '網站金鑰', '備份與還原']) {
    await settings.getByRole('tab', { name: tab, exact: true }).click()
    await audit('應用程式設定-' + tab)
  }
  await narrow('應用程式設定')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })

  await page.keyboard.press('Control+k')
  const search = page.locator('.folder-search-dialog')
  await search.locator('.search-results > button').first().waitFor()
  await page.keyboard.press('ArrowDown')
  await search.locator('.search-results > button[aria-pressed=true]').waitFor()
  await audit('搜尋')
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'hidden' })

  await openLayoutConfig(page)
  const layout = dialog('版面配置')
  await layout.locator('.layout-config-item').first().waitFor()
  await audit('版面配置')
  await page.keyboard.press('Escape')
  await layout.waitFor({ state: 'hidden' })

  // The game is still selected from the first screens; another click would let go of it.
  await page.locator('.folder-card.selected').filter({ hasText: folders.game }).waitFor()
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  const folder = page.locator('.folder-settings')
  await folder.getByRole('tab').first().waitFor()
  const count = await folder.getByRole('tab').count()
  for (let index = 0; index < count; index++) {
    const tab = folder.getByRole('tab').nth(index)
    await tab.click()
    await audit('資料夾設定-' + (await tab.innerText()).split('\n')[0])
  }
  await narrow('資料夾設定')
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await folder.waitFor({ state: 'hidden' })

  await card(folders.manga).click()
  await page.locator('.manga-gallery .media-thumbnail').first().click()
  const reader = dialog('漫畫閱讀器')
  await reader.locator('.reader-spread img').first().waitFor()
  await audit('漫畫閱讀器')
  // R-747: the queue beside the page, with two pages in one frame.
  const spread = reader.getByRole('button', { name: '雙頁', exact: true })
  if ((await spread.getAttribute('aria-pressed')) !== 'true') await spread.click()
  await button('切換媒體佇列').click()
  await page.locator('.media-queue-row.together.current').waitFor()
  await audit('漫畫佇列')
  await narrow('漫畫佇列')
  await button('退出閱讀器').click()
  await reader.waitFor({ state: 'hidden' })

  await card(folders.music).click()
  await button('全部播放').click()
  await page.locator('audio').waitFor({ state: 'attached' })
  const player = dialog('播放佇列')
  // 全部播放 starts in the small window, or in the size chosen last: the bar, after the theme before.
  const enlarge = page.getByRole('button', { name: /^回到大視窗/ })
  await enlarge.or(player).first().waitFor()
  if (await enlarge.isVisible()) await enlarge.click()
  await player.waitFor()
  const queueTab = player.getByRole('tab', { name: '播放佇列', exact: true })
  if (!(await queueTab.isVisible())) await button('切換媒體佇列').click()
  await queueTab.click()
  await player.getByRole('button', { name: '暫停', exact: true }).first().click()
  await player.getByRole('button', { name: '播放', exact: true }).first().waitFor()
  await audit('音樂播放器')
  await narrow('音樂播放器', () => player.evaluate(queueOverlap))
  await button('縮小播放').click()
  await player.waitFor({ state: 'hidden' })
  await page.locator('.playback-mini').waitFor()
  await audit('音樂小視窗')
  await button('切換媒體佇列').click()
  await page.locator('.playback-tray').waitFor()
  await audit('音樂小視窗的佇列')
  await page
    .locator('.playback-mini')
    .getByRole('button', { name: '背景播放', exact: true })
    .click()
  const bar = page.locator('.playback-background')
  await bar.waitFor()
  await audit('底部播放列')
  await narrow('底部播放列')
  await button('切換媒體佇列').click()
  await page.locator('.playback-tray').waitFor()
  await audit('底部播放列的佇列')
  await narrow('底部播放列的佇列')
  // Stops it, so the next theme starts without a player.
  await bar.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()
  await bar.waitFor({ state: 'hidden' })
}

// A tooltip waits while the pointer only passes, but not for the keyboard or the neighbouring button.
const tooltips = async () => {
  const wrong: Finding[] = []
  const fail = (selector: string, value: string, text: string) =>
    wrong.push({ kind: 'tooltip', selector, value, text })
  const first = button('快捷鍵')
  const second = button('應用程式設定')
  const visible = (name: string) =>
    page.evaluate(
      (name) =>
        [...document.querySelectorAll('[role=tooltip]')].some(
          (tip) =>
            tip.textContent!.startsWith(name) &&
            tip.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        ),
      name
    )
  // Milliseconds until the tooltip shows, or undefined within `limit`.
  const appears = async (name: string, limit: number) => {
    const from = Date.now()
    while (Date.now() - from <= limit) {
      if (await visible(name)) return Date.now() - from
      await page.waitForTimeout(20)
    }
  }
  const away = async () => {
    await page.mouse.move(640, 500)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.waitForTimeout(700)
  }

  await away()
  await first.hover()
  const passing = await appears('快捷鍵', 150)
  await page.mouse.move(640, 500)
  const after = await appears('快捷鍵', 600)
  if (passing !== undefined || after !== undefined) {
    fail('快捷鍵', `shown ${passing ?? 'after leaving'}ms`, 'appears when the pointer only passes')
  }

  await away()
  await first.hover()
  const rested = await appears('快捷鍵', 1200)
  if (rested === undefined || rested < 300 || rested > 900) {
    fail('快捷鍵', `${rested ?? 'not'} ms`, 'should appear after resting about 500 ms')
  }
  await second.hover()
  const neighbour = await appears('應用程式設定', 250)
  if (neighbour === undefined) {
    fail('應用程式設定', 'not within 250 ms', 'neighbour of an open tooltip waits again')
  }

  await away()
  await second.focus()
  await page.keyboard.press('Shift+Tab')
  assert.ok(await first.evaluate((el) => el === document.activeElement), 'Shift+Tab reaches 快捷鍵')
  if ((await appears('快捷鍵', 250)) === undefined) {
    fail('快捷鍵', 'not within 250 ms', 'no tooltip on keyboard focus')
  }
  await away()
  await add('提示', wrong)
}

// R-808: at the scalings of Windows the thumb of a switch keeps the same space above, below and at its outer side, in
// whole pixels of the screen. The layout is read, as an emulated scale does not paint as a real one does.
const switches = async () => {
  // The folder list's; the files in the panel have one of their own.
  await page.locator('.sort-menu-button').click()
  const track = page.locator('.sort-menu .mantine-Switch-track')
  await track.waitFor()
  const session = await page.context().newCDPSession(page)
  for (const scale of [1, 1.25, 1.5]) {
    // Another width each time: without a change of size the page does not report the new scale.
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: WIDE.width - Math.round(scale * 4),
      height: WIDE.height,
      deviceScaleFactor: scale,
      mobile: false,
    })
    // The page hears of the new scale (ThemeProvider).
    await page.waitForFunction(
      (scale) => {
        const unit = document.documentElement.style.getPropertyValue('--device-px')
        return [devicePixelRatio, 1 / parseFloat(unit)].every((at) => Math.abs(at - scale) < 0.001)
      },
      scale,
      { timeout: 3000 }
    )
    const states = new Set<boolean>()
    // Twice: off and on, and back to what it was.
    for (let press = 0; press < 2; press++) {
      await track.click()
      await settle()
      const { isOn, gaps } = await track.evaluate((node, scale) => {
        const outer = node.getBoundingClientRect()
        const thumb = node.querySelector('.mantine-Switch-thumb')!.getBoundingClientRect()
        const isOn = (node.previousElementSibling as HTMLInputElement).checked
        const side = isOn ? outer.right - thumb.right : thumb.left - outer.left
        const gaps = [thumb.top - outer.top, outer.bottom - thumb.bottom, side]
        return { isOn, gaps: gaps.map((gap) => gap * scale) }
      }, scale)
      states.add(isOn)
      const said = `scale ${scale}, ${isOn ? 'on' : 'off'}: ${gaps.join(' ')}`
      assert.ok(Math.max(...gaps) - Math.min(...gaps) < 0.5, 'the same space all round; ' + said)
      assert.ok(
        gaps.every((gap) => Math.abs(gap - Math.round(gap)) < 0.1),
        'whole screen pixels; ' + said
      )
    }
    assert.equal(states.size, 2, 'both states were looked at')
  }
  await session.detach()
  await resizeApp(app, WIDE)
  await page.keyboard.press('Escape')
  await track.waitFor({ state: 'hidden' })
}

const report = () => {
  const lines: string[] = []
  for (const name of Object.keys(themes) as Theme[]) {
    // The same thing on several screens (the title bar, the sidebar) is listed under the first.
    const seen = new Map<string, { screen: string; line: string; also: number }>()
    for (const f of findings.filter((finding) => finding.theme === name)) {
      const key = [f.kind, f.selector, f.value, f.text].join('|')
      const known = seen.get(key)
      if (known) known.also++
      else {
        const line = `  ${f.kind} ${f.selector}: ${f.value}${f.text ? ` "${f.text}"` : ''}`
        seen.set(key, { screen: f.screen, line, also: 0 })
      }
    }
    let screen = ''
    for (const entry of seen.values()) {
      if (entry.screen !== screen) lines.push(`[${name}] ${(screen = entry.screen)}`)
      lines.push(entry.line + (entry.also ? ` (+${entry.also})` : ''))
    }
  }
  return lines
}

const started = Date.now()
let passed = false
try {
  for (theme of Object.keys(themes) as Theme[]) {
    // The saved setting, then a fresh page: nothing of the last theme's run stays open.
    await page.evaluate(
      (theme) => window.desktop.updateWorkspace({ action: 'appearance', theme, locale: 'zh-TW' }),
      theme
    )
    await page.reload()
    await page.locator(`html[data-theme="${theme}"]`).waitFor()
    await button('應用程式設定').waitFor()
    await screens()
    if (theme === 'dark') await tooltips()
  }
  await switches()
  assert.deepEqual(errors, [])
  const lines = report()
  console.log(
    `Checked ${checked.screens} screens: ${checked.texts} texts, ${checked.icons} icons (${checked.centres} centred), ${checked.names} names, ` +
      `${checked.focus} focus rings in ${((Date.now() - started) / 1000).toFixed(1)}s`
  )
  if (lines.length) {
    const file = path.join(root, 'findings.txt')
    await fs.writeFile(file, lines.join('\n'))
    console.log(lines.join('\n'))
    console.error('Artifacts: ' + root)
    const distinct = lines.filter((line) => line.startsWith('  ')).length
    assert.fail(`${distinct} findings below the visual standard; all of them in ${file}`)
  }
  passed = true
  console.log('PASS the visual standard holds on every screen in the three themes')
} catch (error) {
  if (!(error instanceof assert.AssertionError)) {
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {})
    console.log(report().join('\n'))
    console.error(`Artifacts: ${root} (theme ${theme})`)
  }
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
