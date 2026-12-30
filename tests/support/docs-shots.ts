// English screenshots and demo GIFs for the documentation, from the generated sample library, and the store pictures.
// Needs a current build (`pnpm tauri:build`) and `ffmpeg` on PATH.
//   pnpm shot:docs [name…]    writes PNGs & GIFs under docs/images/ and docs/brand/store/ (all when no name is given;
//                             the store pictures are named "store")
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'

import type { Cell } from '../../src/shared/model'
import type { ThemeId } from '../../src/shared/themes'

import { chooseNext, closeApp, launchApp, removeTestRoot } from './app'
import { buildDemoLibrary, demoDetails } from './demo-data'
import { kindLayouts, playedGame, recordUse } from './demo-layouts'
import { readFolder, saveFolder } from './files'
import { Library } from './library'
import { WorkspaceStore } from './settings'
import { drawStorePictures, takeCards, takeTree } from './store-pictures'
import type { TauriApp } from './tauri'
import { testBase } from './test-base'

const out = path.resolve('docs/images')
const want = process.argv.slice(2)

type Shot = {
  name: string
  width?: number
  height?: number
  theme?: ThemeId
  // Changes the saved state before the app starts.
  setup?: (copyDir: string) => Promise<void>
  run: (page: Page, app: TauriApp) => Promise<void>
  // Where the pointer rests in the picture (out of the way when left out).
  hover?: (page: Page) => Locator
}

type GifDemo = {
  name: string
  width?: number
  height?: number
  setup?: (copyDir: string) => Promise<void>
  prepare: (page: Page) => Promise<void>
  run: (page: Page, pause: (on: boolean) => void) => Promise<void>
}

const openProject = async (page: Page) => {
  await page
    .getByRole('button', { name: 'Open project Sample Collection', exact: true })
    .first()
    .click()
  await page.locator('.workspace-toolbar').waitFor()
}
const mode = (label: string) => async (page: Page) => {
  await openProject(page)
  await page.locator('.center-mode').getByText(label, { exact: true }).click()
}
const openEnglishLayoutEditor = async (page: Page) => {
  await page
    .getByRole('button', { name: 'Layout', exact: true })
    .filter({ visible: true })
    .first()
    .click()
  await page.getByRole('button', { name: 'Edit default layout', exact: true }).click()
}
const select = (name: string) => async (page: Page) => {
  await mode('Card')(page)
  const card = page.locator('.folder-card').filter({ hasText: name }).first()
  // The list only renders the cards near the viewport.
  for (let step = 0; step < 8 && !(await card.count()); step++) {
    await page.mouse.move(700, 500)
    await page.mouse.wheel(0, 500)
    await page.waitForTimeout(300)
  }
  await card.click()
  await page.locator('.folder-panel-header').filter({ hasText: name }).waitFor()
  // Selecting may have scrolled the list; the first row is shown whole.
  await page.mouse.move(700, 500)
  await page.mouse.wheel(0, -3000)
}

// Injects a subtle pointer indicator and click pulse so recorded GIFs clearly show each interaction.
const installCursor = async (page: Page) => {
  await page.evaluate(() => {
    if (document.getElementById('__demo-cursor')) return
    const style = document.createElement('style')
    style.textContent = `
      #__demo-cursor {
        position: fixed; left: -40px; top: -40px; width: 18px; height: 18px;
        margin: -9px 0 0 -9px; border-radius: 50%; pointer-events: none; z-index: 999999;
        background: rgba(255, 146, 43, 0.35); border: 2px solid #ff922b;
        box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.45);
        transition: transform 90ms ease-out;
      }
      #__demo-cursor.down { transform: scale(0.75); background: rgba(255, 146, 43, 0.65); }
    `
    document.head.appendChild(style)
    const dot = document.createElement('div')
    dot.id = '__demo-cursor'
    document.body.appendChild(dot)
    window.addEventListener('mousemove', (e) => {
      dot.style.left = e.clientX + 'px'
      dot.style.top = e.clientY + 'px'
    })
    window.addEventListener('mousedown', () => dot.classList.add('down'))
    window.addEventListener('mouseup', () => dot.classList.remove('down'))
  })
}

// Pictures further down load only when they are scrolled to.
const waitImages = async (page: Page, selector: string) => {
  await page.waitForFunction(
    (sel) => {
      const imgs = [...document.querySelectorAll<HTMLImageElement>(sel)].filter(
        (img) => img.getBoundingClientRect().top < innerHeight
      )
      return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0)
    },
    selector,
    { timeout: 10000 }
  )
}

const glideClick = async (page: Page, target: Locator, pauseAfter = 450) => {
  const box = await target.boundingBox()
  if (!box) throw new Error('Target has no bounding box')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y, { steps: 18 })
  await page.waitForTimeout(160)
  await target.click()
  await page.waitForTimeout(pauseAfter)
}

// The panel's settings, on one of its tabs.
const openSettings = async (page: Page, name: string, tab: string) => {
  await select(name)(page)
  await page.locator('.folder-panel').getByRole('tab', { name: 'Settings', exact: true }).click()
  const settings = page.locator('.folder-panel-dock-settings')
  await settings.getByRole('tab', { name: tab, exact: true }).click()
  return settings
}

// Answers a website search and preview with made-up data, so no website is asked.
const fakeWebsite = async (page: Page, cover: string) => {
  await page.evaluate(async (image) => {
    await window.desktop.updateWorkspace({
      action: 'searchSources',
      kind: 'book',
      value: ['mangadex', 'openlibrary'],
    })
    const ask = window.explorer.request
    const site = 'https://mangadex.org/title/00000000-0000-4000-8000-00000000000'
    window.explorer.request = async (request) => {
      if (request.action === 'metadataSearch') {
        // Each source is asked on its own (R-828).
        if (!request.sources?.includes('mangadex')) return { candidates: [] }
        return {
          candidates: [
            {
              provider: 'mangadex',
              title: 'Moonlit Garden',
              detail: '2024 · Sample Author',
              url: site + 1,
            },
            {
              provider: 'mangadex',
              title: 'Moonlit Garden: Side Stories',
              detail: '2025 · Sample Author',
              url: site + 2,
            },
          ],
        }
      }
      if (request.action === 'metadataPreview') {
        return {
          preview: {
            provider: 'mangadex',
            token: 'sample',
            title: 'Moonlit Garden',
            source: site + 1,
            image,
            values: [
              { key: 'TITLE', type: 'string', value: 'Moonlit Garden' },
              { key: 'AUTHORS', type: 'tags', value: ['Sample Author'] },
              { key: 'TAGS', type: 'tags', value: ['Fantasy', 'Short', 'Cats'] },
              { key: 'LANGUAGE', type: 'string', value: 'English' },
              {
                key: 'DESCRIPTION',
                type: 'string',
                value: 'A cat keeps watch over a garden that only blooms at night.',
              },
            ],
          },
        }
      }
      return ask(request)
    }
  }, cover)
}

const shots: Shot[] = [
  { name: '01-main-card', run: select('Moonlit Garden') },
  { name: '02-table', run: mode('Table') },
  { name: '03-tree', run: mode('Tree') },
  {
    name: '04-editor',
    run: async (page) => {
      await openProject(page)
      await openEnglishLayoutEditor(page)
      await page.locator('.editor-page').waitFor()
      await page.getByRole('textbox', { name: 'Preview with actual data' }).click()
      await page.getByRole('option').filter({ hasText: 'Moonlit Garden' }).first().click()
      await page.locator('.editor-cell').first().click()
    },
  },
  {
    name: '05-create-project',
    run: async (page) => {
      await page.getByRole('button', { name: 'New project', exact: true }).first().click()
      await page.getByRole('dialog').waitFor()
    },
  },
  { name: '06-theme-glass', theme: 'glass', run: select('Moonlit Garden') },
  { name: '07-theme-paper', theme: 'paper', run: select('Moonlit Garden') },
  {
    name: 'web-import',
    run: async (page) => {
      const file = await fs.readFile(
        path.join(root, 'Sample Collection', 'Moonlit Garden', '01.png')
      )
      await fakeWebsite(page, 'data:image/png;base64,' + file.toString('base64'))
      const settings = await openSettings(page, 'Moonlit Garden', 'Data')
      await settings.getByRole('button', { name: 'Import from website…', exact: true }).click()
      await settings.getByRole('button', { name: 'Search', exact: true }).click()
      await settings.locator('.source-candidates button').first().click()
      await settings.locator('.source-preview-list').waitFor()
      await settings.locator('.source-import-panel').evaluate((el) => el.scrollIntoView())
    },
  },
  {
    name: 'web-reader',
    run: async (page) => {
      await select('Moonlit Garden')(page)
      await page.getByRole('button', { name: 'Start reading', exact: true }).first().click()
      await page.getByRole('button', { name: 'Next page', exact: true }).click()
      await page.getByRole('button', { name: 'Reading settings', exact: true }).click()
      await page.locator('.reader-settings-popover').waitFor()
    },
  },
  {
    name: 'web-music',
    run: async (page) => {
      await select('Low Tide Radio')(page)
      await page
        .locator('.folder-panel')
        .getByRole('button', { name: 'Play all', exact: true })
        .click()
      await page.getByRole('button', { name: 'Expand content panel', exact: true }).click()
      await page.waitForTimeout(4000)
    },
  },
  {
    name: 'web-game-actions',
    // One action is set up here, the other still needs its file.
    setup: async (copyDir) => {
      const lib = new Library(copyDir, undefined, false)
      await lib.init()
      await lib.saveProject({
        ...lib.snapshot().projects[0].project!,
        actionTemplates: [
          { id: 'default-launch-game', label: '啟動遊戲', kind: 'exe', color: '#168c77' },
          { id: 'manual', label: 'Open manual', kind: 'file', color: '#456b8f' },
        ],
      })
    },
    hover: (page) => page.getByRole('button', { name: /^Test launch/ }).first(),
    run: async (page, app) => {
      const settings = await openSettings(page, 'Stardust Train', 'Game actions')
      await chooseNext(app, path.join(root, 'Sample Collection', 'Stardust Train', 'Game.exe'))
      await settings.getByRole('button', { name: 'Choose file', exact: true }).first().click()
      await settings.getByRole('button', { name: 'Confirm as a game', exact: true }).click()
      await settings.getByText('Unbound project actions (1)', { exact: true }).click()
      await settings.getByText('Open manual', { exact: true }).waitFor()
      await settings.getByRole('button', { name: /^Test launch/ }).waitFor()
    },
  },
  {
    name: 'web-backup',
    run: async (page) => {
      await openProject(page)
      await page.getByRole('button', { name: 'Application settings', exact: true }).click()
      const settings = page.getByRole('dialog', { name: 'Application settings', exact: true })
      await settings.getByRole('tab', { name: 'Backup & restore', exact: true }).click()
      await settings.getByRole('button', { name: 'Create backup', exact: true }).click()
      await settings.getByRole('listitem').filter({ hasText: 'Manual' }).waitFor()
      await page.locator('.mantine-Notification-closeButton').first().click()
    },
  },
]

const base = testBase
await fs.mkdir(base, { recursive: true })
await fs.mkdir(out, { recursive: true })
// The sample library sits at the top of the drive, so no personal folder name shows in the screenshots.
const root = path.join(path.parse(base).root, 'Morph-Demo')
const local = path.join(base, 'docs-shots-local')
await fs.rm(root, { recursive: true, force: true })
await fs.rm(local, { recursive: true, force: true })
await fs.mkdir(root, { recursive: true })
// A card with a cover, name, tags, rating and status, so the screenshots show what a finished layout looks like.
const style = { textColor: '#e4e6e8', backgroundColor: 'transparent' }
const ids = { tags: 'demo-tags', score: 'demo-score', status: 'demo-status' }
const at = (y: number, h: number, x = 0, w = 12) => ({ x, y, w, h })
const cells: Cell[] = [
  {
    cellId: 'cover',
    kind: 'image',
    attributeId: 'demo-cover',
    imageIndex: 1,
    imageFit: 'cover',
    grid: at(0, 5),
    style,
  },
  { cellId: 'name', kind: 'name', grid: at(5, 1), style: { ...style, weight: 'bold' } },
  { cellId: 'tags', kind: 'field-tags', attributeId: ids.tags, grid: at(6, 1), style },
  {
    cellId: 'score',
    kind: 'field-number',
    attributeId: ids.score,
    presentation: 'rating',
    maximum: 5,
    grid: at(7, 1, 0, 7),
    style,
  },
  {
    cellId: 'status',
    kind: 'field-enum',
    attributeId: ids.status,
    presentation: 'badge',
    grid: at(7, 1, 7, 5),
    style,
  },
]
const fieldBindings = [
  { alias: 'Tags', attributeId: ids.tags, type: 'tags' as const },
  { alias: 'Rating', attributeId: ids.score, type: 'number' as const },
  {
    alias: 'Status',
    attributeId: ids.status,
    type: 'enum' as const,
    options: ['Active', 'Done', 'Next'],
  },
]

// Writes the sample works (`names`: only these) under `dir` and sets M:orph up with them in `data`.
// `cards`: give each kind of work a card of its own, and draw the tree's nodes as cards.
async function setUpLibrary(
  data: string,
  dir: string,
  names?: string[],
  cards?: 'large' | 'small'
) {
  const media = await buildDemoLibrary(dir, names)
  const library = new Library(data, undefined, false)
  await library.init()
  const created = await library.create(media, {
    name: 'Sample Collection',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })
  const project = created.projects[0].project!
  await library.saveProject({
    ...project,
    cells,
    fieldBindings,
    ...(cards ? kindLayouts(cells, cards) : {}),
  })
  let played = ''
  for (const name of names ?? Object.keys(demoDetails)) {
    const info = demoDetails[name]
    const folder = path.join(media, name)
    const record = await readFolder(folder)
    record.attributes = [
      { attributeId: ids.tags, key: 'Tags', type: 'tags', value: info.tags, source: 'manual' },
      {
        attributeId: ids.score,
        key: 'Rating',
        type: 'number',
        value: info.score,
        source: 'manual',
      },
      {
        attributeId: ids.status,
        key: 'Status',
        type: 'enum',
        value: info.status,
        source: 'manual',
      },
    ]
    if (cards) record.details = { ...record.details, schemaVersion: 1, ...recordUse(name) }
    await saveFolder(folder, record, record.revision)
    if (name === playedGame) played = record.folderId
  }
  await library.scan()
  const workspace = new WorkspaceStore(data)
  await workspace.init()
  if (cards && played) await workspace.recordPlay(played, 0, 12.5 * 3600_000)
  await workspace.update(
    {
      action: 'browse',
      projectId: project.projectId,
      value: {
        mode: 'CARD',
        treeCards: !!cards,
        location: '',
        widths: { name: 190, path: 320, [ids.tags]: 170, [ids.score]: 110, [ids.status]: 130 },
        panelWidth: 420,
        columnOrder: ['name', ids.tags, ids.score, ids.status],
      },
    },
    [project.projectId]
  )
  return project
}

// The store pictures have a library of their own; alone they do not need all the works here.
const storeOnly = want.length > 0 && want.every((name) => name === 'store')
const project = await setUpLibrary(local, root, storeOnly ? ['Moonlit Garden'] : undefined)

const setAppearance = async (dir: string, theme: ThemeId = 'dark') => {
  const workspace = new WorkspaceStore(dir)
  await workspace.init()
  await workspace.update({ action: 'appearance', theme, locale: 'en' }, [project.projectId])
}
await setAppearance(local, 'dark')

const gifDemos: GifDemo[] = [
  {
    name: 'demo-editor',
    width: 1280,
    height: 720,
    // Start without Rating on the card so the demo shows dragging Rating onto the canvas and switching it to Stars.
    setup: async (copyDir) => {
      const lib = new Library(copyDir, undefined, false)
      await lib.init()
      const current = lib.snapshot().projects[0].project!
      await lib.saveProject({
        ...project,
        revision: current.revision,
        cells: cells.filter((c) => c.cellId !== 'score'),
        fieldBindings,
      })
    },
    prepare: async (page) => {
      await openProject(page)
      await page.locator('.folder-card').first().waitFor()
      await waitImages(page, '.folder-card img')
      await installCursor(page)
    },
    run: async (page, pause) => {
      await page.waitForTimeout(700)
      await glideClick(
        page,
        page.getByRole('button', { name: 'Layout', exact: true }).filter({ visible: true }).first(),
        350
      )
      const editBtn = page.getByRole('button', { name: 'Edit default layout', exact: true })
      const editBox = await editBtn.boundingBox()
      if (editBox) {
        await page.mouse.move(editBox.x + editBox.width / 2, editBox.y + editBox.height / 2, {
          steps: 16,
        })
        await page.waitForTimeout(160)
      }
      // Pause capture across the lazy editor chunk load so no blank dark frame appears in the GIF.
      pause(true)
      await editBtn.click()
      await page.locator('.editor-page').waitFor()
      await page.locator('.editor-cell').first().waitFor()
      await page.waitForTimeout(200)
      pause(false)
      await page.waitForTimeout(450)

      await glideClick(page, page.getByRole('textbox', { name: 'Preview with actual data' }), 350)
      await glideClick(
        page,
        page.getByRole('option').filter({ hasText: 'Moonlit Garden' }).first(),
        350
      )
      await waitImages(page, '.editor-page img')
      await page.waitForTimeout(550)

      const rating = page.locator('.palette-field').filter({ hasText: 'Rating' }).first()
      const grid = page.locator('.react-grid-layout')
      const before = await page.locator('.editor-cell').count()
      const rBox = await rating.boundingBox()
      if (rBox) await page.mouse.move(rBox.x + 50, rBox.y + rBox.height / 2, { steps: 16 })
      await page.waitForTimeout(220)
      for (
        let attempt = 0;
        attempt < 3 && (await page.locator('.editor-cell').count()) === before;
        attempt++
      ) {
        await rating.dragTo(grid, {
          sourcePosition: { x: 50, y: 14 },
          targetPosition: { x: 90, y: 335 },
          steps: 22,
        })
        await page.waitForTimeout(250)
      }
      await page.waitForTimeout(450)
      const starsOption = page
        .locator('.inspector-display-mode')
        .getByText('Stars', { exact: true })
      await glideClick(page, starsOption, 850)

      const saveBtn = page.getByRole('button', { name: 'Save', exact: true })
      const saveBox = await saveBtn.boundingBox()
      if (saveBox) {
        await page.mouse.move(saveBox.x + saveBox.width / 2, saveBox.y + saveBox.height / 2, {
          steps: 18,
        })
        await page.waitForTimeout(160)
      }
      pause(true)
      await saveBtn.click()
      await page.locator('.folder-card').first().waitFor()
      await waitImages(page, '.folder-card img')
      await page.waitForTimeout(200)
      pause(false)
      await page.waitForTimeout(1600)
    },
  },
  {
    name: 'demo-views',
    width: 1400,
    height: 788,
    setup: async (copyDir) => {
      const lib = new Library(copyDir, undefined, false)
      await lib.init()
      const current = lib.snapshot().projects[0].project!
      await lib.saveProject({ ...project, revision: current.revision, cells, fieldBindings })
    },
    prepare: async (page) => {
      await openProject(page)
      await page.locator('.folder-card').first().waitFor()
      await waitImages(page, '.folder-card img')
      await installCursor(page)
    },
    run: async (page) => {
      await page.waitForTimeout(900)
      await glideClick(page, page.locator('.center-mode').getByText('Table', { exact: true }), 1300)
      await glideClick(page, page.locator('.center-mode').getByText('Tree', { exact: true }), 1300)
      await glideClick(page, page.locator('.center-mode').getByText('Card', { exact: true }), 300)
      await waitImages(page, '.folder-card img')
      await page.waitForTimeout(250)
      const card = page.locator('.folder-card').filter({ hasText: 'Moonlit Garden' }).first()
      await glideClick(page, card, 250)
      await page.locator('.folder-panel-header').filter({ hasText: 'Moonlit Garden' }).waitFor()
      await waitImages(page, '.folder-panel img')
      await page.waitForTimeout(1600)
    },
  },
]

const matchWant = (name: string) => !want.length || want.some((n) => name.includes(n))

try {
  for (const shot of shots.filter((s) => matchWant(s.name))) {
    const errors: string[] = []
    // Every shot starts from the same saved state; the app remembers the folder it was left in.
    const copy = local + '-run'
    await fs.rm(copy, { recursive: true, force: true })
    await fs.cp(local, copy, { recursive: true })
    if (shot.theme) await setAppearance(copy, shot.theme)
    if (shot.setup) await shot.setup(copy)
    const { app, page } = await launchApp(copy, errors, {
      width: shot.width ?? 1500,
      height: shot.height ?? 900,
    })
    try {
      await shot.run(page, app)
      if (shot.hover) await shot.hover(page).hover()
      else await page.mouse.move(5, 890)
      await page.waitForTimeout(1200)
      const file = path.join(out, shot.name + '.png')
      // The same sharpness whatever the screen's scale is.
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setDeviceMetricsOverride', {
        ...page.viewportSize()!,
        deviceScaleFactor: 1.25,
        mobile: false,
      })
      await page.waitForTimeout(800)
      const { data } = await session.send('Page.captureScreenshot', { format: 'png' })
      await fs.writeFile(file, Buffer.from(data, 'base64'))
      console.log(file)
      if (errors.length) console.log('Renderer errors:', errors.join(' | '))
    } finally {
      await closeApp(app)
    }
  }

  if (matchWant('store')) {
    // The same four works as cards and in the tree, so nothing has to be cut off.
    const works = ['Harbor Lights', 'Low Tide Radio', 'Moonlit Garden', 'Stardust Train']
    const open = async <T>(cards: 'large' | 'small', take: (page: Page) => Promise<T>) => {
      const data = local + '-store'
      await fs.rm(data, { recursive: true, force: true })
      await setUpLibrary(data, path.join(root, cards), works, cards)
      await setAppearance(data)
      const errors: string[] = []
      const { app, page } = await launchApp(data, errors, { width: 1060, height: 1000 })
      try {
        await openProject(page)
        return await take(page)
      } finally {
        await closeApp(app)
        if (errors.length) console.log('Renderer errors:', errors.join(' | '))
      }
    }
    await drawStorePictures(
      await open('large', takeCards),
      await open('small', takeTree),
      path.resolve('docs/brand/store')
    )
  }

  for (const demo of gifDemos.filter((d) => matchWant(d.name))) {
    const errors: string[] = []
    const copy = local + '-gif-run'
    const framesDir = path.join(base, 'docs-gif-frames')
    await fs.rm(copy, { recursive: true, force: true })
    await fs.rm(framesDir, { recursive: true, force: true })
    await fs.cp(local, copy, { recursive: true })
    await fs.mkdir(framesDir, { recursive: true })
    if (demo.setup) await demo.setup(copy)
    const size = { width: demo.width ?? 1280, height: demo.height ?? 720 }
    console.log(`[gif] launching ${demo.name}...`)
    const { app, page } = await launchApp(copy, errors, size)
    const frames: { file: string; at: number }[] = []
    let writing = Promise.resolve()
    let endAt = 0
    try {
      await demo.prepare(page)
      await page.waitForTimeout(350)
      const cdp = await page.context().newCDPSession(page)
      const pushFrame = (buf: Buffer, at: number) => {
        const index = frames.length
        const file = path.join(framesDir, `f${String(index).padStart(4, '0')}.png`)
        frames.push({ file, at })
        writing = writing.then(() => fs.writeFile(file, buf))
      }
      let paused = false
      let pausedAt = 0
      let pausedTotal = 0
      const now = () => Date.now() - pausedTotal
      const pause = (on: boolean) => {
        if (on && !paused) {
          paused = true
          pausedAt = Date.now()
        } else if (!on && paused) {
          pausedTotal += Date.now() - pausedAt
          paused = false
          // Capture the fresh post-transition frame right away.
          void page
            .screenshot()
            .then((buf) => pushFrame(buf, now()))
            .catch(() => {})
        }
      }
      pushFrame(await page.screenshot(), now())
      cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
        if (!paused) pushFrame(Buffer.from(data, 'base64'), now())
        void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
      })
      await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
      console.log(`[gif] recording ${demo.name}...`)
      await demo.run(page, pause)
      await cdp.send('Page.stopScreencast').catch(() => {})
      endAt = now()
      pushFrame(await page.screenshot(), endAt)
      await writing
      if (errors.length) console.log('Renderer errors:', errors.join(' | '))
    } finally {
      await closeApp(app)
    }
    const listLines: string[] = []
    for (let i = 0; i < frames.length; i++) {
      const nextAt = i + 1 < frames.length ? frames[i + 1].at : endAt + 120
      const dur = Math.max(0.04, (nextAt - frames[i].at) / 1000).toFixed(3)
      listLines.push(`file '${frames[i].file.replace(/\\/g, '/')}'`)
      listLines.push(`duration ${dur}`)
    }
    if (frames.length) {
      listLines.push(`file '${frames[frames.length - 1].file.replace(/\\/g, '/')}'`)
    }
    const listFile = path.join(framesDir, 'frames.txt')
    await fs.writeFile(listFile, listLines.join('\n') + '\n')
    const gifFile = path.join(out, demo.name + '.gif')
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        // Stills and recorded frames differ in size; without this ffmpeg starts the GIF over at each change.
        '-reinit_filter',
        '0',
        '-i',
        listFile,
        '-vf',
        'fps=12,scale=720:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=192:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
        gifFile,
      ],
      { stdio: 'pipe' }
    )
    const stat = await fs.stat(gifFile)
    console.log(`${gifFile} (${(stat.size / 1024).toFixed(0)} KB, ${frames.length} frames)`)
    await fs.rm(framesDir, { recursive: true, force: true })
  }
} finally {
  if (path.basename(root) === 'Morph-Demo') await fs.rm(root, { recursive: true, force: true })
  await removeTestRoot(local)
  await removeTestRoot(local + '-run')
  await removeTestRoot(local + '-gif-run')
  await removeTestRoot(local + '-store')
}
