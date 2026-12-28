import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { closeApp, launchApp } from './support/app'
import { folderFile } from './support/files'
import { Library } from './support/library'
import { testBase } from './support/test-base'
import { videoFixture } from './support/video-fixture'

const groups = ['controls', 'subtitles', 'appearance'] as const

type Group = (typeof groups)[number]

function selection(): Group[] {
  const args = process.argv.slice(2)

  if (args.length === 1 && args[0] === '--list') {
    console.log(groups.join('\n'))
    return []
  }

  if (!args.length) return [...groups]

  const requested: string[] = []

  while (args.length) {
    const arg = args.shift()!

    if (arg === '--group' && args.length) requested.push(args.shift()!)
    else if (arg.startsWith('--group=')) requested.push(arg.slice('--group='.length))
    else {
      throw new Error('使用 --list 或 --group <' + groups.join('|') + '>；不帶參數執行全部群組。')
    }
  }

  for (const group of requested) {
    if (!groups.includes(group as Group)) throw new Error('未知測試群組：' + group)
  }

  return [...new Set(requested)] as Group[]
}

const selectedGroups = selection()
if (selectedGroups.length) {
  const fixture = await videoFixture()

  for (const group of selectedGroups) await runGroup(group, fixture)
}

async function runGroup(group: Group, fixture: string) {
  const started = Date.now()

  const base = testBase
  await fs.mkdir(base, { recursive: true })

  const root = await fs.mkdtemp(path.join(base, 'video-controls-' + group + '-'))
  const local = path.join(root, 'local')
  const media = path.join(root, 'Videos')
  const screens = path.join(root, 'screens')

  await fs.mkdir(media)
  await fs.mkdir(screens)

  await fs.copyFile(fixture, path.join(media, '01-first.mp4'))

  for (const name of ['02-second.mp4', '03-last.mp4']) {
    await fs.copyFile(path.join(media, '01-first.mp4'), path.join(media, name))
  }

  await fs.mkdir(path.join(media, 'Nested'))
  await fs.copyFile(
    path.join(media, '01-first.mp4'),
    path.join(media, 'Nested/not-in-playlist.mp4')
  )

  await fs.writeFile(
    path.join(media, 'first.srt'),
    '1\n00:00:00,000 --> 00:00:30,000\nControlled subtitle\n'
  )

  await fs.writeFile(path.join(media, 'bad.srt'), 'not a subtitle')

  // R-723: the second video has subtitles of its name; the one in Simplified Chinese is written in GBK.
  await fs.writeFile(
    path.join(media, '02-second.chs.srt'),
    Buffer.concat([
      Buffer.from('1\n00:00:00,000 --> 00:00:30,000\n'),
      Buffer.from('d5e2cac7bcf2cce5d6d0cec4d7d6c4bb', 'hex'),
      Buffer.from('\n'),
    ])
  )
  await fs.writeFile(
    path.join(media, '02-second.en.srt'),
    '1\n00:00:00,000 --> 00:00:30,000\nSecond in English\n'
  )

  const originals = new Map<string, Buffer>()
  for (const name of ['01-first.mp4', '02-second.mp4', '03-last.mp4', 'first.srt', 'bad.srt']) {
    originals.set(name, await fs.readFile(path.join(media, name)))
  }

  const lib = new Library(local, undefined, false)
  await lib.init()
  await lib.create(media, {
    name: 'Player QA',
    scanAll: true,
    depth: { mode: 'through', level: 1 },
  })

  let record = await fs.readFile(folderFile(media))

  const errors: string[] = []
  const { app, page } = await launchApp(local, errors, { width: 1280, height: 850 })

  page.setDefaultTimeout(15000)

  const open = async () => {
    await page.getByRole('button', { name: '開啟專案 Player QA', exact: true }).first().click()
    await page.locator('.center-pane').waitFor()
    if (!(await page.locator('.folder-panel').count())) {
      await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
    }
    await page.locator('.mixed-media-browser').waitFor()
    await page.locator('.media-thumbnail').filter({ hasText: '01-first.mp4' }).click()
    await page.waitForFunction(() => {
      const video = document.querySelector('video')
      return video && video.readyState >= 1
    })
  }

  const stage = page.locator('.custom-video-stage')
  const controls = page.locator('.video-controls')
  const tool = (name: string) => controls.getByRole('button', { name, exact: true })

  // R-764: the controls hide while paused too; a move of the mouse brings them back.
  const wake = async () => {
    await stage.hover({ position: { x: 30, y: 30 } })
    await stage.hover({ position: { x: 15, y: 15 } })
  }

  const settingsPanel = page.getByRole('dialog', { name: '更多播放設定', exact: true })
  const openSettings = async () => {
    await wake()
    if ((await tool('更多播放設定').getAttribute('aria-expanded')) !== 'true') {
      await tool('更多播放設定').click()
    }
    await settingsPanel.waitFor()
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('.player-settings')!).opacity === '1'
    )
  }
  const look = settingsPanel.getByRole('button', { name: '字幕外觀', exact: true })
  const back = settingsPanel.getByRole('button', { name: '返回播放設定', exact: true })
  const focus = async () => {
    await stage.focus()
    await wake()
  }

  const checks: Record<Group, () => Promise<void>> = {
    controls: async () => {
      assert.equal(await page.getByRole('button', { name: '影片設定', exact: true }).count(), 0)
      await openSettings()
      // With no subtitle there is nothing to time, to decode or to style.
      assert.equal(await look.count(), 0)
      assert.equal(await settingsPanel.getByRole('button', { name: '保存字幕設定' }).count(), 0)
      await settingsPanel.getByRole('button', { name: '關閉播放設定', exact: true }).click()
      await settingsPanel.waitFor({ state: 'hidden' })
      assert.equal(await tool('快進 10 秒').count(), 0)
      assert.equal(await tool('快退 10 秒').count(), 0)
      assert.equal(
        await controls.evaluate((element) => getComputedStyle(element).backgroundColor),
        'rgba(0, 0, 0, 0)'
      )
      await focus()
      await page.waitForFunction(
        () => document.querySelector('.player-volume-reveal')!.getBoundingClientRect().width === 0
      )
      await page.screenshot({ path: path.join(screens, 'controls-collapsed.png') })
      await wake()
      await controls.locator('.player-audio').hover()
      await page.waitForFunction(
        () => document.querySelector('.player-volume-reveal')!.getBoundingClientRect().width >= 70
      )
      await page.screenshot({ path: path.join(screens, 'controls-volume.png') })
      await wake()
      await tool('播放').click()
      await page.waitForFunction(() => document.querySelector('video')!.currentTime > 0.1)
      await wake()
      await tool('暫停').click()

      await focus()
      // How far it played before the pause depends on the machine.
      const at = await page.evaluate(() => document.querySelector('video')!.currentTime)
      const reached = (time: number) =>
        page.waitForFunction(
          (wanted) => Math.abs(document.querySelector('video')!.currentTime - wanted) < 0.2,
          time
        )
      await stage.press('l')
      await reached(at + 10)

      await stage.press('j')
      await reached(at)

      const timeline = controls.getByRole('slider', { name: '播放進度', exact: true })
      await wake()
      await timeline.press('Home')
      await timeline.press('ArrowRight')
      await reached(5)

      const volume = controls.getByRole('slider', { name: '音量', exact: true })
      await wake()
      await controls.locator('.player-audio').hover()
      await page.waitForFunction(
        () => document.querySelector('.player-volume-reveal')!.getBoundingClientRect().width >= 70
      )
      const bounds = await volume.boundingBox()
      assert.ok(bounds)
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      await page.mouse.down()
      await page.mouse.move(bounds.x, bounds.y - 50)
      assert.equal(await controls.locator('.player-audio').getAttribute('data-dragging'), 'true')
      await page.mouse.up()
      await volume.press('End')
      await volume.press('ArrowLeft')

      await page.waitForFunction(
        () => Math.abs(document.querySelector('video')!.volume - 0.99) < 0.001
      )

      await tool('靜音').click()
      assert.equal(
        await page.locator('video').evaluate((element) => (element as HTMLVideoElement).muted),
        true
      )

      await focus()
      await stage.press('m')
      assert.equal(
        await page.locator('video').evaluate((element) => (element as HTMLVideoElement).muted),
        false
      )

      await page.waitForFunction(async () => {
        const prefs = (await window.desktop.workspace()).prefs.videoAudio
        return prefs && Math.abs(prefs.volume - 0.99) < 0.001 && !prefs.muted
      })

      await openSettings()
      const speed = settingsPanel.getByRole('textbox', { name: '播放速度', exact: true })
      await speed.click()
      await page.getByRole('option', { name: '1.5×', exact: true }).click() // ui-names: ignore
      await settingsPanel.waitFor()
      await speed.press('Escape')
      await settingsPanel.waitFor({ state: 'hidden' })

      assert.equal(
        await page
          .locator('video')
          .evaluate((element) => (element as HTMLVideoElement).playbackRate),
        1.5
      )
      assert.equal(
        await tool('更多播放設定').evaluate((element) => element === document.activeElement),
        true
      )

      await focus()
      await stage.press('k')
      await page.waitForFunction(() => !document.querySelector('video')!.paused)

      const isShown = async () => (await controls.getAttribute('data-visible')) === 'true'
      const hidden = (timeout: number) =>
        page.waitForFunction(
          () => document.querySelector('.video-controls')?.getAttribute('data-visible') === 'false',
          undefined,
          { timeout }
        )
      await hidden(8000)

      // R-764: a key pauses and resumes with an icon in the middle, and the controls stay away.
      await page.evaluate(() => {
        const seen = { icons: [] as string[], pointer: [] as string[], shown: 0 }
        ;(window as any).keySeen = seen
        document.querySelector('video')!.currentTime = 1
        const observer = new MutationObserver((changes) => {
          for (const change of changes) {
            if (change.type === 'attributes') seen.shown++
            for (const node of change.addedNodes) {
              if (!(node instanceof HTMLElement) || !node.matches('.video-key-icon')) continue
              seen.icons.push(node.dataset.icon!)
              seen.pointer.push(getComputedStyle(node).pointerEvents)
            }
          }
        })
        ;(window as any).keyObserver = observer
        observer.observe(document.querySelector('.custom-video-stage')!, {
          childList: true,
          subtree: true,
          attributeFilter: ['data-visible'],
        })
      })
      await stage.press('k')
      await page.waitForFunction(() => document.querySelector('video')!.paused)
      await stage.press('k')
      await page.waitForFunction(() => {
        const video = document.querySelector('video')!
        return !video.paused && video.currentTime > 1.2
      })
      await page.locator('.video-key-icon').waitFor({ state: 'detached' })
      assert.deepEqual(await page.evaluate(() => (window as any).keySeen), {
        icons: ['pause', 'play'],
        pointer: ['none', 'none'],
        shown: 0,
      })
      await page.evaluate(() => (window as any).keyObserver.disconnect())

      // Paused with the mouse left on the button: hidden after the same time as while playing, with the cursor. The
      // clicked button does not keep them, and the keys go on working.
      await wake()
      const clicked = Date.now()
      await tool('暫停').click()
      await tool('播放').waitFor()
      await hidden(8000)
      assert.ok(Date.now() - clicked >= 2400, 'not hidden at once after pausing')
      assert.deepEqual(
        await stage.evaluate((element) => [
          getComputedStyle(element).cursor,
          element === document.activeElement,
        ]),
        ['none', true]
      )
      await wake()
      await tool('播放').waitFor()

      // Out of the player: well before the 2.5 seconds are over.
      const area = await stage.boundingBox()
      assert.ok(area)
      const leave = () => page.mouse.move(area.x + 100, area.y - 10)
      await leave()
      await hidden(1500)

      await openSettings()
      await leave()
      await page.waitForTimeout(3000)
      assert.equal(await isShown(), true, 'the open settings keep the controls')
      await page.keyboard.press('Escape')
      await settingsPanel.waitFor({ state: 'hidden' })
      await hidden(8000)

      // Tab reaches the hidden controls, and they stay while it is on one of them.
      await stage.press('Tab')
      await page.waitForFunction(() =>
        document.querySelector('.video-controls')!.contains(document.activeElement)
      )
      await page.waitForTimeout(3000)
      assert.equal(await isShown(), true, 'a control reached with Tab keeps the controls')
    },

    subtitles: async () => {
      assert.equal(
        await controls.locator('[aria-label="載入字幕"],[aria-label="顯示／隱藏字幕"]').count(),
        0
      )
      await openSettings()
      const subtitles = settingsPanel
      await subtitles.getByRole('button', { name: 'first.srt', exact: true }).click()
      await page.keyboard.press('Escape')
      await subtitles.waitFor({ state: 'hidden' })

      await page
        .locator('.subtitle-overlay')
        .getByText('Controlled subtitle', { exact: true })
        .waitFor()

      await openSettings()
      await subtitles.locator('.player-section .mantine-Switch-track').click()
      await subtitles.getByRole('button', { name: '關閉播放設定', exact: true }).click()
      assert.equal(await page.locator('.subtitle-overlay').count(), 0)

      await focus()
      await stage.press('c')
      await page.locator('.subtitle-overlay').waitFor()

      await openSettings()
      await page.screenshot({
        path: path.join(screens, 'more-settings.png'),
        animations: 'disabled',
      })
      await subtitles.getByRole('button', { name: 'bad.srt', exact: true }).click()
      await subtitles.getByRole('alert').waitFor()
      await subtitles.getByRole('button', { name: 'first.srt', exact: true }).click()
      await subtitles.getByRole('alert').waitFor({ state: 'hidden' })

      await look.click()
      await subtitles.getByLabel('字幕大小', { exact: true }).fill('30')
      assert.equal(
        await page
          .locator('.subtitle-overlay')
          .evaluate((element) => getComputedStyle(element).fontSize),
        '30px'
      )
      await page.screenshot({ path: path.join(screens, 'subtitle-look.png') })
      await back.click()
      const encoding = subtitles.getByRole('textbox', { name: '文字編碼', exact: true })
      const shows = async (label: string) =>
        page.waitForFunction(([input, wanted]) => (input as HTMLInputElement).value === wanted, [
          await encoding.elementHandle(),
          label,
        ] as const)
      await encoding.click()
      await page.getByRole('option', { name: 'Big5', exact: true }).click()
      await shows('Big5')
      await subtitles.getByRole('button', { name: '延後 0.1 秒', exact: true }).click()
      assert.equal(
        await subtitles
          .getByRole('textbox', { name: '延後秒數（正值＝晚出現）', exact: true })
          .inputValue(),
        '0.1'
      )
      await subtitles.getByRole('button', { name: '保存字幕設定', exact: true }).waitFor()
      await page.screenshot({ path: path.join(screens, 'subtitle-settings.png') })
      await subtitles.getByRole('button', { name: '重設', exact: true }).click()
      await shows('自動')

      await page.keyboard.press('Escape')
      await subtitles.waitFor({ state: 'hidden' })

      await page.locator('video').dblclick()
      await page.waitForFunction(() =>
        document.fullscreenElement?.classList.contains('video-viewer')
      )

      assert.equal(
        await page.locator('video').evaluate((element) => (element as HTMLVideoElement).paused),
        true
      )

      await page.screenshot({ path: path.join(screens, 'fullscreen.png'), animations: 'disabled' })

      await openSettings()
      assert.equal(
        await subtitles.evaluate((element) => !!document.fullscreenElement?.contains(element)),
        true
      )

      await encoding.click()
      const option = page.getByRole('option', { name: 'Big5', exact: true })
      await option.waitFor()
      assert.equal(
        await option.evaluate((element) => !!document.fullscreenElement?.contains(element)),
        true
      )
      await option.click()
      await shows('Big5')
      await look.click()
      await subtitles.getByRole('textbox', { name: '字幕顏色', exact: true }).click()
      const colorPicker = page.locator('.mantine-ColorInput-dropdown')
      await colorPicker.waitFor()
      assert.equal(
        await colorPicker.evaluate((element) => !!document.fullscreenElement?.contains(element)),
        true
      )
      await page.screenshot({ path: path.join(screens, 'fullscreen-settings.png') })
      await back.click()
      await colorPicker.waitFor({ state: 'hidden' })

      await page.keyboard.press('Escape')
      await subtitles.waitFor({ state: 'hidden' })

      if (await page.evaluate(() => !!document.fullscreenElement)) {
        await focus()
        await stage.press('f')
      }

      await page.waitForFunction(() => !document.fullscreenElement)

      // R-723: the next video opens with the subtitle of its own name, Chinese before English, read as GBK. The one of
      // the first video is gone; a subtitle picked by hand stays.
      const show = async (name: string) => {
        await page.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()
        await stage.waitFor({ state: 'hidden' })
        await page.locator('.media-thumbnail').filter({ hasText: name }).click()
        await stage.waitFor()
      }
      await show('02-second.mp4')
      const caption = page.locator('.subtitle-overlay')
      await caption.getByText('这是简体中文字幕', { exact: true }).waitFor() // i18n-ignore: sample text
      await openSettings()
      const chinese = subtitles.getByRole('button', { name: '02-second.chs.srt', exact: true })
      assert.equal(await chinese.getAttribute('aria-pressed'), 'true')
      assert.equal(await subtitles.getByRole('button', { name: '保存字幕設定' }).count(), 0)
      await subtitles.getByRole('button', { name: '02-second.en.srt', exact: true }).click()
      await caption.getByText('Second in English', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await subtitles.waitFor({ state: 'hidden' })
      // The language picked last is preferred from now on; a video without subtitles of its name has none.
      await show('01-first.mp4')
      await openSettings()
      assert.equal(await subtitles.locator('.player-source[aria-pressed="true"]').count(), 0)
      await page.keyboard.press('Escape')
      await subtitles.waitFor({ state: 'hidden' })
      await show('02-second.mp4')
      await caption.getByText('Second in English', { exact: true }).waitFor()

      // Loading by itself wrote nothing. A subtitle saved for a video of another name comes back when it is opened
      // again, and GBK is kept as "automatic", which older versions can read.
      assert.deepEqual(await fs.readFile(folderFile(media)), record)
      await show('03-last.mp4')
      await openSettings()
      await chinese.click()
      await encoding.click()
      await page.getByRole('option', { name: 'GBK', exact: true }).click()
      await shows('GBK')
      const saveButton = subtitles.getByRole('button', { name: '保存字幕設定', exact: true })
      await saveButton.click()
      await subtitles.locator('.player-settings-footer button:disabled').waitFor()
      await page.keyboard.press('Escape')
      await subtitles.waitFor({ state: 'hidden' })
      await show('01-first.mp4')
      await show('03-last.mp4')
      await caption.getByText('这是简体中文字幕', { exact: true }).waitFor() // i18n-ignore: sample text
      record = await fs.readFile(folderFile(media))
      assert.match(record.toString(), /"encoding": ?"utf-8"/)
      assert.doesNotMatch(record.toString(), /gbk/)
    },

    appearance: async () => {
      const styles: Record<string, unknown> = {}
      // R-760: the colours of the settings panel, as each theme shows it.
      const panels: string[][] = []
      const captureStyles = async (name: string) => {
        await focus()
        styles[name] = await page.evaluate(() => {
          const properties = [
            'display',
            'position',
            'width',
            'height',
            'flex-direction',
            'object-fit',
            'padding',
            'margin',
            'gap',
            'background-color',
            'color',
            'border-radius',
            'border-top-width',
            'border-top-color',
            'overflow',
            'opacity',
            'visibility',
            'z-index',
            'outline-color',
            'outline-width',
            'container-type',
          ]
          const selectors = [
            '.video-viewer',
            '.video-stage',
            '.video-stage video',
            '.video-controls',
            '.player-timeline input',
            '.player-button',
            '.player-volume',
            '.player-time',
            '.player-bar',
            '.player-volume-reveal',
          ]
          return Object.fromEntries(
            selectors.map((selector) => {
              const element = document.querySelector(selector)
              if (!element) throw new Error('Missing player element: ' + selector)
              const computed = getComputedStyle(element)
              return [
                selector,
                Object.fromEntries(
                  properties.map((property) => [property, computed.getPropertyValue(property)])
                ),
              ]
            })
          )
        })
        await page.screenshot({ path: path.join(screens, name + '.png'), animations: 'disabled' })
      }
      const captureTheme = async (theme: string) => {
        await page.setViewportSize({ width: 1440, height: 900 })
        await captureStyles(theme + '-wide')
        await page.setViewportSize({ width: 800, height: 650 })
        await captureStyles(theme + '-narrow')
        const fits = await controls.evaluate((element) => {
          const stage = element.parentElement!.getBoundingClientRect()
          return [...element.querySelectorAll('button,input')]
            .filter((node) => getComputedStyle(node).display !== 'none')
            .every((node) => {
              const bounds = node.getBoundingClientRect()
              return (
                bounds.width === 0 ||
                (bounds.left >= stage.left - 1 && bounds.right <= stage.right + 1)
              )
            })
        })
        assert.equal(fits, true, theme + ': controls fit narrow stage')
        await wake()
        await controls.locator('button[aria-haspopup="dialog"]').click()
        const panel = page.locator('.player-settings')
        await panel.waitFor()
        await page.waitForFunction(
          () => getComputedStyle(document.querySelector('.player-settings')!).opacity === '1'
        )
        const contained = await panel.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          const stage = document.querySelector('.custom-video-stage')!.getBoundingClientRect()
          return (
            bounds.left >= stage.left - 1 &&
            bounds.right <= stage.right + 1 &&
            bounds.top >= stage.top - 1 &&
            bounds.bottom <= stage.bottom + 1
          )
        })
        assert.equal(contained, true, theme + ': settings fit narrow stage')
        const colours = await panel.evaluate((element) => [
          getComputedStyle(element).backgroundColor,
          getComputedStyle(element).color,
          getComputedStyle(element.querySelector('input')!).backgroundColor,
        ])
        // rgb() without a fourth number: nothing of the picture shows through.
        assert.match(colours[0]!, /^rgb\(/, theme + ': settings panel is opaque')
        panels.push(colours)
        await page.screenshot({
          path: path.join(screens, theme + '-narrow-settings.png'),
          animations: 'disabled',
        })
        if (process.env.KEEP_SCREENS) {
          await fs.copyFile(
            path.join(screens, theme + '-narrow-settings.png'),
            path.join(process.env.KEEP_SCREENS, theme + '-video-settings.png')
          )
        }
        await page.keyboard.press('Escape')
        await stage.press('f')
        await page.waitForFunction(() =>
          document.fullscreenElement?.classList.contains('video-viewer')
        )
        await captureStyles(theme + '-fullscreen')
        await stage.press('f')
        await page.waitForFunction(() => !document.fullscreenElement)
      }

      await captureTheme('dark')

      for (const theme of ['glass', 'paper'] as const) {
        await page.evaluate(
          (theme) => window.desktop.updateWorkspace({ action: 'appearance', theme, locale: 'en' }),
          theme
        )
        await page.reload()
        await page.waitForFunction(() => document.documentElement.lang === 'en')
        await page
          .getByRole('button', { name: 'Open project Player QA', exact: true })
          .first()
          .click()
        await page.locator('.mixed-media-browser').waitFor()
        await page.locator('.media-thumbnail').filter({ hasText: '01-first.mp4' }).click()
        await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 1)
        await wake()
        await controls.getByRole('button', { name: 'Fullscreen', exact: true }).waitFor()
        await captureTheme(theme)
      }
      for (const colours of panels) assert.deepEqual(colours, panels[0], 'panel follows no theme')
      await fs.writeFile(path.join(root, 'computed-styles.json'), JSON.stringify(styles, null, 2))
      if (process.env.VIDEO_CSS_REFERENCE) {
        assert.deepEqual(
          styles,
          JSON.parse(await fs.readFile(process.env.VIDEO_CSS_REFERENCE, 'utf8')),
          'Player styles changed'
        )
      }
    },
  }

  try {
    await page.bringToFront()
    await open()

    await page.locator('video').evaluate((element) => (element as HTMLVideoElement).pause())

    // R-725: the viewer's top bar moves the window, its buttons do not.
    assert.deepEqual(
      await page
        .locator('.media-viewer-shell>header')
        .evaluate((bar) =>
          [bar, bar.querySelector('strong')!, bar.querySelector('button')!].map((element) =>
            getComputedStyle(element).getPropertyValue('--drags-window').trim()
          )
        ),
      ['yes', 'yes', 'no']
    )

    await openSettings()
    // Autoplay and play-next are not player settings any more (play-next belongs to the play queue).
    assert.equal(await settingsPanel.getByRole('switch', { name: '播完接下一部' }).count(), 0) // ui-names: ignore (must be absent)
    assert.equal(
      await settingsPanel.getByRole('switch', { name: '進入資料夾時自動播放' }).count(), // ui-names: ignore (must be absent)
      0
    )
    await settingsPanel.getByRole('button', { name: '關閉播放設定', exact: true }).click()
    await settingsPanel.waitFor({ state: 'hidden' })

    await checks[group]()

    for (const [name, bytes] of originals) {
      assert.deepEqual(await fs.readFile(path.join(media, name)), bytes)
    }

    assert.deepEqual(await fs.readFile(folderFile(media)), record)

    assert.deepEqual(errors, [])

    console.log(
      'PASS ' +
        group +
        ' (' +
        ((Date.now() - started) / 1000).toFixed(1) +
        's); originals unchanged. Artifacts: ' +
        root
    )
  } catch (error) {
    await page.screenshot({ path: path.join(screens, 'failure.png') }).catch(() => {})
    console.error('Artifacts: ' + root)
    throw error
  } finally {
    await closeApp(app)
  }
}
