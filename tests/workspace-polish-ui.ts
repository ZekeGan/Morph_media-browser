import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

import type { LocaleId } from '../src/shared/locales'

import { catalog } from '../src/ui/i18n/catalog'
import { closeApp, launchApp, resizeApp } from './support/app'
import { folderFile, projectFile, readFolder, saveFolder } from './support/files'
import { Library } from './support/library'
import { WorkspaceStore } from './support/settings'
import { testBase } from './support/test-base'

const base = testBase
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'workspace-polish-'))
const local = path.join(root, 'local')
const album = path.join(root, 'Album')
const game = path.join(root, 'Games')
const screens = path.join(root, 'screens')
await fs.mkdir(album)
await fs.mkdir(screens)
await fs.mkdir(path.join(game, 'Game', 'Game_Data'), { recursive: true })
for (const name of ['Game.exe', 'UnityPlayer.dll']) {
  await fs.writeFile(path.join(game, 'Game', name), 'CONTROLLED')
}
const exec = promisify(execFile)
for (const [index, size] of ['800x1200', '1600x800', '300x3000'].entries()) {
  await exec(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=size=${size}:rate=1`,
      '-frames:v',
      '1',
      path.join(album, `${index + 1}.png`),
    ],
    { windowsHide: true }
  )
}
for (let i = 0; i < 140; i++) {
  await fs.mkdir(
    path.join(
      album,
      `Folder-${String(i).padStart(3, '0')}-long-parent-name-for-path-search`,
      'Same-name'
    ),
    { recursive: true }
  )
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(album, {
  name: 'Polish Album',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
// An album of photos is not a comic: set its type so the plain image viewer is used.
{
  const record = await readFolder(album)
  record.details = { ...(record.details ?? { schemaVersion: 1 }), kind: 'general' }
  await saveFolder(album, record, record.revision)
}
const snapshot = await library.create(game, {
  name: 'Polish Game',
  scanAll: true,
  depth: { mode: 'through', level: 3 },
})
const workspace = new WorkspaceStore(local, ['zh-TW'])
await workspace.init()
const ids = snapshot.projects.map((project) => project.projectId)
for (const linked of snapshot.projects) {
  const row = snapshot.rows.find(
    (row) => row.projectId === linked.projectId && row.path === linked.root
  )!
  await workspace.update(
    {
      action: 'browse',
      projectId: linked.projectId,
      value: {
        mode: 'CARD',
        location: '',
        widths: {},
        panelWidth: 420,
        panelVisible: true,
        contentMode: 'folders',
        detailId: row.rowId,
      },
    },
    ids
  )
}
// A legacy original-size preference must open safely at the new height-fit baseline.
const albumRecord = JSON.parse(await fs.readFile(folderFile(album), 'utf8'))
albumRecord.details = {
  schemaVersion: 1,
  kind: 'general',
  reading: { page: 0, fit: 'original' },
}
await fs.writeFile(folderFile(album), JSON.stringify(albumRecord))
const originals = new Map<string, Buffer>()
for (const file of [
  path.join(album, '1.png'),
  path.join(album, '2.png'),
  path.join(album, '3.png'),
  path.join(game, 'Game', 'Game.exe'),
  folderFile(path.join(game, 'Game')),
  ...snapshot.projects.map((linked) => projectFile(linked.root, linked.projectId)),
]) {
  originals.set(file, await fs.readFile(file))
}
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1280, height: 850 })
page.setDefaultTimeout(15000)
let locale: LocaleId = 'zh-TW'
const tr = (text: string) => catalog[locale][text] ?? text
const button = (text: string) => page.getByRole('button', { name: tr(text), exact: true })
// R-603: the editor opens from the single Layout popover's edit button; names follow the active language.
const edit = async () => {
  await page
    .getByRole('button', { name: tr('版面'), exact: true })
    .filter({ visible: true })
    .first()
    .click()
  await page.getByRole('button', { name: tr('編輯預設版面'), exact: true }).click()
}
const open = async (name: string) => {
  await page
    .getByRole('button', { name: tr('開啟專案 {0}').replace('{0}', name), exact: true })
    .first()
    .click()
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
}
const fit = async (axis: 'width' | 'height') =>
  page.waitForFunction((axis) => {
    const stage = document.querySelector('.reader-stage')!.getBoundingClientRect()
    const image = document.querySelector('.is-active .reader-spread')!.getBoundingClientRect()
    return axis === 'width'
      ? Math.abs(image.left - stage.left) < 1 && Math.abs(image.right - stage.right) < 1
      : Math.abs(image.top - stage.top) < 1 && Math.abs(image.bottom - stage.bottom) < 1
  }, axis)
const resize = (width: number, height = 860) => resizeApp(app, { width, height })
try {
  await resize(1440)
  await page.evaluate(() => {
    window.confirm = () => true
  })
  await open('Polish Album')
  if (process.env.POLISH_SCOPE !== 'layout') {
    if (process.env.POLISH_SCOPE !== 'folders') {
      await page
        .locator('.gallery .media-thumbnail,.virtual-gallery .media-thumbnail')
        .first()
        .click()
      await page.locator('.is-active img').waitFor()
      await fit('height')
      assert.equal(await button('100%／原尺寸').count(), 0)
      for (const axis of ['width', 'height'] as const) {
        await button(axis === 'width' ? '寬度適應' : '高度適應').click()
        await fit(axis)
        await button('放大').click()
        await button('縮小').click()
        await button('重設縮放').click()
        await fit(axis)
      }
      // Batched wheel events cross the old scrollbar threshold without changing the fit base (R-742: the
      // wheel zooms, with Ctrl too).
      await page.locator('.reader-stage').evaluate((element) => {
        const box = element.getBoundingClientRect()
        for (let i = 0; i < 12; i++) {
          element.dispatchEvent(
            new WheelEvent('wheel', {
              deltaY: -60,
              ctrlKey: true,
              clientX: box.left + box.width / 2,
              clientY: box.top + box.height / 2,
              bubbles: true,
              cancelable: true,
            })
          )
        }
      })
      await page.waitForFunction(
        () =>
          Number(document.querySelector('.reader-zoom-value')?.textContent?.replace('%', '')) > 250
      )
      const geometry = await page.locator('.reader-stage').evaluate((element) => {
        const stage = element.getBoundingClientRect()
        const image = element.querySelector('.is-active .reader-spread')!.getBoundingClientRect()
        return {
          width: stage.width,
          height: stage.height,
          top: image.top,
          left: image.left,
          imageHeight: image.height,
        }
      })
      await page.waitForTimeout(250)
      assert.deepEqual(
        await page.locator('.reader-stage').evaluate((element) => {
          const stage = element.getBoundingClientRect()
          const image = element.querySelector('.is-active .reader-spread')!.getBoundingClientRect()
          return {
            width: stage.width,
            height: stage.height,
            top: image.top,
            left: image.left,
            imageHeight: image.height,
          }
        }),
        geometry,
        'geometry must settle without scrollbar feedback'
      )
      assert.ok(
        await page.locator('.reader-stage').evaluate((element) => {
          const stage = element.getBoundingClientRect()
          const image = element.querySelector('.is-active .reader-spread')!.getBoundingClientRect()
          return (
            Math.abs((image.top + image.bottom - stage.top - stage.bottom) / 2) < 1 &&
            Math.abs((image.left + image.right - stage.left - stage.right) / 2) < 1
          )
        }),
        'the center anchor must survive batched zoom'
      )
      const bounds = (await page.locator('.reader-stage').boundingBox())!
      const before = await page.locator('.reader-stage').evaluate((element) => element.scrollTop)
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.6)
      await page.mouse.down()
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height * 0.4)
      await page.mouse.up()
      assert.ok(
        (await page.locator('.reader-stage').evaluate((element) => element.scrollTop)) > before
      )
      await button('重設縮放').click()
      await fit('height')
      for (const number of ['2', '3']) {
        await button('下一頁').click()
        await page.waitForFunction(
          (number) => document.querySelector('.is-active')?.getAttribute('data-pages') === number,
          number
        )
        await fit('height')
        await button('寬度適應').click()
        await fit('width')
        await resize(800, 700)
        await fit('width')
        await resize(1440)
        await fit('width')
        await button('高度適應').click()
      }
      await button('沉浸閱讀').click()
      await page.waitForFunction(() => !!document.fullscreenElement)
      await fit('height')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => !document.fullscreenElement)
      await fit('height')
      await page.screenshot({ path: path.join(screens, 'image-reader.png') })
      await button('退出閱讀器').click()
      // A closed content pane unloads the reader/media as soon as it has slid away.
      await button('關閉資料夾內容').click()
      await page.waitForFunction(
        () => document.querySelector('.content-panel-slot')!.getBoundingClientRect().width === 0
      )
      await page.locator('.folder-panel').waitFor({ state: 'detached' })
      await button('切換詳情內容').click()
      await page.locator('.folder-panel').waitFor()
      for (let i = 0; i < 4; i++) {
        await button('切換詳情內容').click()
        await button('切換詳情內容').click()
      }
      await page.waitForFunction(
        () => document.querySelector('.content-panel-slot')!.getBoundingClientRect().width > 400
      )
      await button('切換專案欄').click()
      await page.waitForFunction(
        () => document.querySelector('.sidebar-slot')!.getBoundingClientRect().width === 0
      )
      assert.equal(
        await page.locator('.sidebar-slot').evaluate((element) => (element as HTMLElement).inert),
        true
      )
      await button('切換專案欄').click()
      await page.waitForFunction(
        () => document.querySelector('.sidebar-slot')!.getBoundingClientRect().width > 200
      )
      // R-778: opening and closing a side lays the center out once, when the side has stopped; the cards then travel
      // from their old places. Every frame is looked at.
      const settled = () =>
        page.waitForFunction(
          () =>
            !document.querySelector(
              '[data-sliding], [data-moving], .content-panel-slot[data-instant]'
            )
        )
      const toggleSide = async (name: string, times = 1) => {
        await settled()
        return page.evaluate(
          async ({ label, times }) => {
            const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
            const center = document.querySelector<HTMLElement>('.center-pane')!
            const list = document.querySelector<HTMLElement>('.browse-main')!
            const toggle = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
            const cards = () => [...document.querySelectorAll<HTMLElement>('.cards .folder-card')]
            const places = () =>
              new Map(cards().map((card) => [card.dataset.rowId!, card.getBoundingClientRect()]))
            const travelling = () =>
              cards().flatMap((card) => {
                const animation = card
                  .getAnimations()
                  .find((one) =>
                    (one.effect as KeyframeEffect).getKeyframes().some((key) => 'transform' in key)
                  )
                return animation ? [{ card, animation }] : []
              })
            const before = places()
            const scrollBefore = list.scrollTop
            const widths = [center.offsetWidth]
            const starts: { x: number; y: number; off: number }[] = []
            for (let i = 0; i < times; i++) {
              if (i) {
                await frame()
                await frame()
                // The sidebar's button waits while the first press is being saved.
                for (let k = 0; k < 120 && (toggle as HTMLButtonElement).disabled; k++) {
                  await frame()
                }
              }
              toggle.click()
            }
            // The left side answers after its setting is saved; 1.5 s is far more than both take.
            const until = performance.now() + 1500
            while (performance.now() < until) {
              await frame()
              if (widths.at(-1) !== center.offsetWidth) widths.push(center.offsetWidth)
              if (starts.length) continue
              for (const { card, animation } of travelling()) {
                const first = (animation.effect as KeyframeEffect).getKeyframes()[0]
                const from = new DOMMatrix(String(first.transform))
                const now = new DOMMatrix(getComputedStyle(card).transform)
                const box = card.getBoundingClientRect()
                const old = before.get(card.dataset.rowId!)!
                starts.push({
                  x: from.e,
                  y: from.f,
                  off: Math.max(
                    Math.abs(box.left - now.e + from.e - old.left),
                    Math.abs(box.top - now.f + from.f - old.top)
                  ),
                })
              }
            }
            return {
              widths,
              starts,
              left: travelling().length,
              marks: document.querySelectorAll('[data-sliding], [data-moving]').length,
              transforms: cards().filter((card) => getComputedStyle(card).transform !== 'none')
                .length,
              pressed: toggle.getAttribute('aria-pressed'),
              scroll: [scrollBefore, list.scrollTop],
            }
          },
          { label: tr(name), times }
        )
      }
      const isClean = (seen: Awaited<ReturnType<typeof toggleSide>>, what: string) => {
        const { left, marks, transforms } = seen
        assert.deepEqual({ left, marks, transforms }, { left: 0, marks: 0, transforms: 0 }, what)
      }
      await page.locator('.folder-card').nth(30).waitFor()
      // The panel draws a long list of subfolders in steps, so that it does not hold up the slide.
      const subfolders = page.locator('.media-subfolder')
      assert.equal(await subfolders.count(), 60)
      await page.waitForFunction(() => {
        const list = document.querySelector('.media-subfolders .ui-fold-body > div')!
        list.scrollTop = list.scrollHeight
        return document.querySelectorAll('.media-subfolder').length === 140
      })
      for (const name of ['切換詳情內容', '切換專案欄']) {
        await settled()
        await page.locator('.browse-main').evaluate((list) => (list.scrollTop = 900))
        await page.waitForTimeout(100)
        const scrolls: number[][] = []
        for (const what of [name + ' closing', name + ' opening']) {
          const seen = await toggleSide(name)
          assert.equal(seen.widths.length, 2, what + ', center widths: ' + seen.widths.join())
          assert.ok(seen.starts.length > 0, what + ': the cards travel')
          assert.ok(
            seen.starts.every((start) => start.off < 2),
            what + ', from their old places: ' + JSON.stringify(seen.starts)
          )
          isClean(seen, what)
          scrolls.push(seen.scroll)
        }
        assert.ok(
          Math.abs(scrolls[1][1] - scrolls[0][0]) <= 2,
          name + ': closed and opened again, the list is where it was: ' + JSON.stringify(scrolls)
        )
        // Turned round on the way: the last press counts, and the center was never laid out for the first one.
        const twice = await toggleSide(name, 2)
        assert.ok(
          name === '切換專案欄' || twice.widths.length === 1,
          name + ' twice, center widths: ' + twice.widths.join()
        )
        isClean(twice, name + ' twice')
      }
      assert.equal(
        await button('切換詳情內容').getAttribute('aria-pressed'),
        'true',
        'two presses leave the panel open'
      )
      await page.emulateMedia({ reducedMotion: 'reduce' })
      for (const name of ['切換詳情內容', '切換詳情內容', '切換專案欄', '切換專案欄']) {
        const seen = await toggleSide(name)
        assert.equal(seen.starts.length, 0, name + ': nothing travels with reduced motion')
        isClean(seen, name + ' with reduced motion')
      }
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await page.waitForFunction(
        () =>
          document.querySelector('.sidebar-slot')?.getAttribute('data-open') === 'true' &&
          document.querySelector('.content-panel-slot')?.getAttribute('data-open') === 'true'
      )
      const leftResize = page.getByRole('separator', { name: '調整專案欄寬', exact: true })
      await leftResize.press('End')
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="調整專案欄寬"]')?.getAttribute('aria-valuenow') ===
          '360'
      )
      await leftResize.press('Home')
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="調整專案欄寬"]')?.getAttribute('aria-valuenow') ===
          '200'
      )
      // R-500: dragging follows the pointer without rendering again (the reported width stays until the drag
      // ends), then the width is kept.
      // After letting go, the dragged side keeps its new width on every frame (no jump back to the old width and
      // no width animation from it).
      const watchAfterRelease = (pane: string, slot: string) =>
        page.evaluate(
          ({ pane, slot }) => {
            ;(window as unknown as { __afterRelease: Promise<number[]> }).__afterRelease =
              (async () => {
                const seen: number[] = []
                for (let k = 0; k < 15; k++) {
                  await new Promise((resolve) => requestAnimationFrame(resolve))
                  const a = document.querySelector(pane)!.getBoundingClientRect().width
                  const b = document.querySelector(slot)!.getBoundingClientRect().width
                  seen.push(Math.round(Math.min(a, b)))
                }
                return seen
              })()
          },
          { pane, slot }
        )
      const afterRelease = () =>
        page.evaluate(
          () => (window as unknown as { __afterRelease: Promise<number[]> }).__afterRelease
        )
      const leftBox = (await leftResize.boundingBox())!
      const centerWidth = () =>
        page.locator('.center-pane').evaluate((element) => (element as HTMLElement).offsetWidth)
      // The sidebar has just gone back to 200px; the center is measured once nothing slides any more.
      const sidebarSettled = () =>
        page.waitForFunction(
          () =>
            Math.abs(document.querySelector('.sidebar-slot')!.getBoundingClientRect().width - 206) <
              1 && !document.querySelector('[data-sliding]')
        )
      await sidebarSettled()
      const centerBefore = await centerWidth()
      await page.mouse.move(leftBox.x + 2, leftBox.y + 100)
      await page.mouse.down()
      await page.mouse.move(280, leftBox.y + 100, { steps: 4 })
      await page.waitForFunction(
        () =>
          Math.abs(
            document.querySelector('.project-sidebar')!.getBoundingClientRect().width - 280
          ) < 2
      )
      assert.equal(await leftResize.getAttribute('aria-valuenow'), '200')
      // R-579: meanwhile the sidebar lies over the center pane, which keeps its width until the drag ends.
      assert.equal(
        await centerWidth(),
        centerBefore,
        'the center pane is not laid out during the drag'
      )
      await page.mouse.up()
      await watchAfterRelease('.project-sidebar', '.sidebar-slot')
      assert.ok(
        (await afterRelease()).every((width) => width >= 278),
        'sidebar keeps 280 after release: ' + (await afterRelease()).join()
      )
      await page.waitForFunction(
        (width) => (document.querySelector('.center-pane') as HTMLElement).offsetWidth < width,
        centerBefore
      )
      // The keys are ignored while the dragged width is still being saved, so wait for the save too (a slow disk
      // made the next Home press get lost).
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="調整專案欄寬"]')?.getAttribute('aria-valuenow') ===
            '280' && !document.body.textContent?.includes('保存側欄設定…')
      )
      // Back to the narrow sidebar the later layout checks expect.
      await leftResize.press('Home')
      await page.waitForFunction(
        () =>
          document.querySelector('[aria-label="調整專案欄寬"]')?.getAttribute('aria-valuenow') ===
          '200'
      )
      const rightResize = (await page
        .getByRole('separator', { name: '調整資料夾內容寬度', exact: true })
        .boundingBox())!
      // R-579: while the panel is dragged it grows over the center pane, which keeps its width (nothing in it is laid
      // out again) until the drag ends, then takes the room that is left.
      const panelNow = () =>
        page.locator('.folder-panel').evaluate((element) => element.getBoundingClientRect().width)
      await sidebarSettled()
      const panelBefore = await panelNow()
      const centerAtStart = await centerWidth()
      await page.mouse.move(rightResize.x + 2, rightResize.y + 100)
      await page.mouse.down()
      await page.mouse.move(rightResize.x - 58, rightResize.y + 100, { steps: 4 })
      await page.waitForFunction(
        (start) =>
          document.querySelector('.folder-panel')!.getBoundingClientRect().width > start + 40,
        panelBefore
      )
      assert.equal(
        await centerWidth(),
        centerAtStart,
        'the center pane is not laid out during the drag'
      )
      // R-580: the strip a narrowing panel would leave carries the center's toolbar line across.
      const gapLine = await page.locator('.content-panel-slot').evaluate((slot) => {
        const toolbar = document.querySelector('.center-pane > .workspace-toolbar')!
        const box = slot.getBoundingClientRect()
        return {
          // The line is the bottom border of a box ending where the toolbar ends, like the toolbar's own.
          drawn: box.top + parseFloat(getComputedStyle(slot, '::before').height),
          own: toolbar.getBoundingClientRect().bottom,
        }
      })
      assert.ok(Math.abs(gapLine.drawn - gapLine.own) < 0.5, JSON.stringify(gapLine))
      const dragged = await panelNow()
      await page.mouse.up()
      await watchAfterRelease('.folder-panel', '.content-panel-slot')
      const widths = await afterRelease()
      assert.ok(
        widths.every((width) => width >= dragged - 2),
        'panel keeps ' + dragged + ' after release: ' + widths.join()
      )
      await page.waitForFunction(
        (width) => (document.querySelector('.center-pane') as HTMLElement).offsetWidth < width - 40,
        centerAtStart
      )
      assert.ok(
        (await page
          .locator('.content-panel-slot')
          .evaluate((element) => element.getBoundingClientRect().width)) > 450
      )
      await button('放大內容區').click()
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('.content-expanded').count(), 0)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(
        await page
          .locator('.sidebar-slot')
          .evaluate((element) => getComputedStyle(element).transitionDuration),
        '0s'
      )
      assert.equal(
        await page
          .locator('.content-panel-slot')
          .evaluate((element) => getComputedStyle(element).transitionDuration),
        '0s'
      )
      await page.emulateMedia({ reducedMotion: 'no-preference' })
    }
    // The files view follows the path bar and stays usable in a narrow window.
    await page.locator('[aria-label="展示內容"]').getByText('檔案總覽', { exact: true }).click()
    await resize(800, 700)
    if (await button('關閉資料夾內容').isVisible()) await button('關閉資料夾內容').click()
    await page.screenshot({ path: path.join(screens, 'file-view-narrow.png') })
    await resize(1440)
    await page.locator('[aria-label="展示內容"]').getByText('逐層瀏覽', { exact: true }).click()
  }
  if (process.env.POLISH_SCOPE !== 'folders') {
    for (const [theme, index] of ['dark', 'glass', 'paper'].map(
      (theme, index) => [theme, index] as const
    )) {
      await button('應用程式設定').click()
      await page.locator('.theme-option').nth(index).click()
      await page.waitForFunction(
        () => !!document.querySelector('.application-settings [role=status]')?.textContent?.trim()
      )
      await page.keyboard.press('Escape')
      await page.locator('[role=dialog]').waitFor({ state: 'hidden' })
      await edit()
      await page.locator('.scheme-toolbar').waitFor()
      const rects = await page.locator('.scheme-toolbar').evaluate((element) =>
        [...element.querySelectorAll('input,button')].map((item) => {
          const rect = item.getBoundingClientRect()
          return { height: rect.height, bottom: rect.bottom }
        })
      )
      assert.ok(
        rects
          .filter((rect) => rect.height > 0)
          .every(
            (rect) => Math.abs(rect.height - 30) < 1 && Math.abs(rect.bottom - rects[0].bottom) < 1
          )
      )
      await page.screenshot({ path: path.join(screens, `scheme-${theme}.png`) })
      await page
        .getByRole('button', { name: new RegExp('^(' + tr('放棄變更') + '|' + tr('關閉') + ')$') })
        .first() // the × of the dialog has the same name
        .click()
      await page.keyboard.press('Control+k')
      await page.locator('.folder-search-dialog').waitFor()
      await page.locator('.search-hint-bar').waitFor()
      await page.screenshot({ path: path.join(screens, `search-${theme}.png`) })
      await page.keyboard.press('Escape')
    }
    // Check translated controls and wrapping in the editor/search at a narrow width.
    for (const next of ['ja', 'zh-CN', 'en', 'es', 'zh-TW'] as const) {
      await button('應用程式設定').click()
      await page.getByRole('textbox', { name: tr('介面語言'), exact: true }).click()
      await page
        .getByRole('option', {
          name: {
            ja: '日本語',
            'zh-CN': '简体中文',
            en: 'English',
            es: 'Español',
            'zh-TW': '繁體中文',
          }[next],
          exact: true,
        })
        .click()
      locale = next
      await page.waitForFunction(
        () => !!document.querySelector('.application-settings [role=status]')?.textContent?.trim()
      )
      await page.keyboard.press('Escape')
      await resize(800, 700)
      if (await button('關閉資料夾內容').isVisible()) await button('關閉資料夾內容').click()
      await edit()
      await page.locator('.scheme-toolbar').waitFor()
      await button('卡片外觀').click()
      await page.getByRole('menuitem', { name: tr('新增外觀'), exact: true }).click()
      await page
        .getByRole('textbox', { name: tr('外觀名稱'), exact: true })
        .fill('Long scheme name · 長方案名稱 '.repeat(3))
      await button('確認').click()
      const visible = await page.locator('.scheme-toolbar').evaluate((element) =>
        [...element.querySelectorAll('input,button')]
          .filter((item) => item.getBoundingClientRect().height > 0)
          .every((item) => {
            const rect = item.getBoundingClientRect()
            return rect.left >= 0 && rect.right <= innerWidth
          })
      )
      assert.ok(visible)
      await page
        .getByRole('button', { name: new RegExp('^(' + tr('放棄變更') + '|' + tr('關閉') + ')$') })
        .first() // the × of the dialog has the same name
        .click()
      await page.keyboard.press('Control+k')
      await page.locator('.folder-search-dialog').waitFor()
      // Measured where it comes to, not on its way out of the search field.
      await page.waitForFunction(() =>
        document
          .querySelector('.mantine-Modal-content')!
          .getAnimations()
          .every((one) => one.playState === 'finished')
      )
      assert.ok(
        await page.locator('.search-hint-bar').evaluate((element) => {
          const rect = element.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= innerWidth
        })
      )
      await page.screenshot({ path: path.join(screens, `search-${next}-narrow.png`) })
      await page.keyboard.press('Escape')
      await resize(1440)
    }
  }
  await open('Polish Game')
  // R-826: the toolbar comes while the page is on its way.
  await page.locator('[aria-label="展示內容"]').waitFor()
  assert.equal(await page.locator('.file-overview').count(), 0)
  await page.reload()
  await page.getByRole('button', { name: '開啟專案 Polish Game', exact: true }).first().waitFor()
  await open('Polish Game')
  await page.locator('[aria-label="展示內容"]').waitFor()
  assert.equal(await page.locator('.file-overview').count(), 0)
  await open('Polish Album')
  await page.locator('[aria-label="展示內容"]').waitFor()
  for (const [file, bytes] of originals) assert.deepEqual(await fs.readFile(file), bytes, file)
  await assert.rejects(fs.access(path.join(game, 'Game', 'Game_Data', '.morph')))
  await assert.rejects(fs.access(path.join(game, 'Game', 'Game_Data', '.media-viewer')))
  assert.deepEqual(errors, [])
  console.log(
    'PASS ' +
      (process.env.POLISH_SCOPE ?? 'all') +
      ': ' +
      (process.env.POLISH_SCOPE === 'folders'
        ? 'compact searchable folders and keyboard path hints'
        : process.env.POLISH_SCOPE === 'layout'
          ? 'three themes/five languages and long scheme names'
          : 'stable album fit/zoom/pan/resize, compact searchable folders, pane lifecycle/reduced motion, three themes/five languages') +
      '; game fallback; unchanged originals/project records. ' +
      screens
  )
} catch (error) {
  await page.screenshot({ path: path.join(screens, 'failure.png') }).catch(() => {})
  console.error('ARTIFACTS ' + root)
  throw error
} finally {
  await closeApp(app).catch(() => {})
}
