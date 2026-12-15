import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron, type Locator } from 'playwright-core'

import { DATA_DIR } from '../src/shared/model'

import packageInfo from '../package.json'
import { folderFile } from '../src/backend/files'
import { Library } from '../src/backend/library'
import { closeApp, openLayoutEditor } from './support/app'

const base = path.resolve('.test-output')
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'workspace05-'))
const local = path.join(root, 'local')
const album = path.join(root, 'Album')
const game = path.join(root, 'Games')
const video = path.join(root, 'Video')
const fresh = path.join(root, 'Fresh')
const screens = path.join(base, 'workspace05-screens')
for (const p of [
  path.join(album, 'A', 'B'),
  path.join(album, 'C'),
  path.join(game, 'Game', 'Game_Data'),
  video,
  fresh,
  screens,
]) {
  await fs.mkdir(p, { recursive: true })
}
const exec = promisify(execFile)
for (const ext of ['png', 'jpg', 'webp', 'gif', 'bmp', 'avif', 'ico']) {
  await exec(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=32x32:rate=1',
      '-frames:v',
      '1',
      ...(ext === 'avif'
        ? ['-c:v', 'libaom-av1', '-cpu-used', '8', '-still-picture', '1', '-pix_fmt', 'yuv420p']
        : []),
      path.join(album, '測試.' + ext),
    ],
    { windowsHide: true }
  )
}
await exec(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=160x90:r=12',
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    path.join(video, 'sample.mp4'),
  ],
  { windowsHide: true }
)
for (const name of ['Game.exe', 'UnityPlayer.dll']) {
  await fs.writeFile(path.join(game, 'Game', name), 'ORIGINAL')
}
const lib = new Library(local, undefined, false)
await lib.init()
const input = { depth: { mode: 'through' as const, level: 1 }, scanAll: true }
await lib.create(album, { ...input, name: '相簿收藏' })
await lib.create(game, { ...input, name: '遊戲收藏' })
await lib.create(video, { ...input, name: '影片收藏' })
const env: Record<string, string> = Object.fromEntries(
  Object.entries({ ...process.env, MEDIA_VIEWER_TEST_DATA: local }).filter(
    (e): e is [string, string] => e[1] !== undefined
  )
)
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env, timeout: 30000 })
const page = await app.firstWindow()
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
page.setDefaultTimeout(15000)
const open = async (name: string) => {
  await page
    .getByRole('button', { name: '開啟專案 ' + name, exact: true })
    .first()
    .click()
  await page.locator('.center-pane').waitFor()
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
}
// HTML5 drag-and-drop through real mouse moves; a single dragTo can miss the drop target, so retry until it lands.
const dragUntil = async (source: Locator, target: Locator, landed: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const from = (await source.boundingBox())!
    const to = (await target.boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8, { steps: 4 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()
    for (let wait = 0; wait < 10; wait++) {
      if (await landed()) return
      await page.waitForTimeout(100)
    }
  }
  assert.ok(await landed(), 'drag did not land')
}
const card = (name: string) =>
  page
    .locator('.folder-card')
    .filter({ has: page.locator('.cell-name').filter({ hasText: new RegExp('^' + name + '$') }) })
const mode = async (name: string) => {
  await page
    .locator('.center-mode')
    .getByText(
      ({ CARD: '卡片', TABLE: '表格', TREE: '樹狀圖' } as Record<string, string>)[name] ?? name,
      { exact: true }
    )
    .click()
}
const header = () => page.locator('.folder-panel-header strong')
try {
  await page.getByRole('heading', { name: '你的資料夾，你的瀏覽方式' }).waitFor()
  await page.evaluate(() => {
    window.confirm = () => true
  })
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), packageInfo.version)
  await open('相簿收藏')
  // R-533: a fresh project starts with the detail panel closed; clicking the toggle opens it on root.
  assert.equal(await page.locator('.folder-panel').count(), 0)
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await header().getByText('Album', { exact: true }).waitFor()
  for (let i = 0; i < 7; i++) {
    const tile = page.locator('.media-thumbnail').nth(i)
    await tile.scrollIntoViewIfNeeded()
    await tile.locator('img').waitFor()
    await page.waitForFunction((index) => {
      const img = document.querySelectorAll('.media-thumbnail')[index]?.querySelector('img')
      return !!img && img.complete && img.naturalWidth > 0
    }, i)
  }
  const formats = await page.evaluate(async () => {
    const s = (await window.media.request({ action: 'snapshot' })).snapshot
    const row = s.structure!.find((r) => r.path.endsWith('Album'))!
    const content = (await window.explorer.request({ action: 'content', rowId: row.rowId }))
      .content!
    return Promise.all(
      content.entries
        .filter((e) => e.kind === 'image')
        .map(async (e) => {
          const thumb = await fetch(e.thumb!)
          return {
            name: e.name,
            thumb: thumb.status,
            bytes: (await thumb.arrayBuffer()).byteLength,
          }
        })
    )
  })
  assert.ok(
    formats.every((f) => f.thumb === 200 && f.bytes > 10),
    JSON.stringify(formats)
  )
  console.log('PASS original and thumbnail decode: PNG/JPEG/WebP/GIF/BMP/AVIF/ICO', formats)
  const stat = await fs.stat(path.join(album, '測試.webp'))
  const cache = path.join(
    local,
    'thumbnails',
    createHash('sha256')
      .update(path.join(album, '測試.webp') + '/' + stat.size + '/' + stat.mtimeMs)
      .digest('hex') + '.jpg'
  )
  await fs.writeFile(cache, 'broken cache')
  const recovered = await page.evaluate(async () => {
    const s = (await window.media.request({ action: 'snapshot' })).snapshot
    const row = s.structure!.find((r) => r.path.endsWith('Album'))!
    const entries = (await window.explorer.request({ action: 'content', rowId: row.rowId }))
      .content!.entries
    const url = entries.find((e) => e.name === '測試.webp')!.thumb!
    return Promise.all(
      Array.from({ length: 4 }, async () => {
        const response = await fetch(url)
        return { status: response.status, bytes: (await response.arrayBuffer()).byteLength }
      })
    )
  })
  assert.ok(recovered.every((r) => r.status === 200 && r.bytes > 10))
  assert.equal(
    (await fs.readdir(path.join(local, 'thumbnails'))).some((f) => f.endsWith('.tmp')),
    false
  )
  await page.locator('.media-thumbnail img[alt="測試.webp"]').evaluate((e) => {
    ;(e as HTMLImageElement).src = 'media://thumb/missing/missing'
  })
  await page.waitForFunction(() => {
    const i = document.querySelector('.media-thumbnail img[alt="測試.webp"]') as HTMLImageElement
    return i.src.startsWith('media://file/') && i.complete && i.naturalWidth > 0
  })
  console.log('PASS corrupt thumbnail cache, concurrent requests and original-image fallback')
  const tops = await page.evaluate(() => [
    document.querySelector('.workspace-toolbar')!.getBoundingClientRect().top,
    document.querySelector('.folder-panel-header')!.getBoundingClientRect().top,
  ])
  assert.equal(tops[0], tops[1])
  await page.locator('.titlebar').hover()
  // The actions fade out (visibility flips once the short fade is over), so wait for it instead of reading at once.
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector('.sidebar-project.selected .project-actions')!)
        .visibility === 'hidden'
  )
  assert.equal(await page.getByRole('button', { name: '新增專案', exact: true }).count(), 1)
  await page.getByRole('button', { name: '新增群組', exact: true }).click()
  await page.getByLabel('群組名稱').fill('測試群組')
  await page.getByRole('button', { name: '保存群組', exact: true }).click()
  const group = page
    .locator('.sidebar-section')
    .filter({ has: page.getByRole('button', { name: '收合 測試群組', exact: true }) })
  await group.waitFor()
  await dragUntil(
    page.getByRole('button', { name: '開啟專案 遊戲收藏', exact: true }).first().locator('..'),
    group,
    async () =>
      (await group.getByRole('button', { name: '開啟專案 遊戲收藏', exact: true }).count()) > 0
  )
  const firstInGroup = () =>
    page.evaluate(
      () =>
        [...document.querySelectorAll('.sidebar-section')]
          .find((e) => e.textContent?.includes('測試群組'))
          ?.querySelector('.project-name')?.textContent
    )
  await dragUntil(
    page.getByRole('button', { name: '開啟專案 相簿收藏', exact: true }).first().locator('..'),
    group.getByRole('button', { name: '開啟專案 遊戲收藏', exact: true }).locator('..'),
    async () => (await firstInGroup()) === '相簿收藏'
  )
  await dragUntil(
    group.getByRole('button', { name: '開啟專案 遊戲收藏', exact: true }).locator('..'),
    group.getByRole('button', { name: '開啟專案 相簿收藏', exact: true }).locator('..'),
    async () => (await firstInGroup()) === '遊戲收藏'
  )
  console.log('PASS project drag/drop across groups and manual ordering')
  // R-535: right-clicking a folder card opens the short folder menu.
  await card('A').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '資料夾設定', exact: true }).waitFor()
  await page.getByRole('menuitem', { name: '在檔案總管開啟', exact: true }).waitFor()
  await page.getByRole('menuitem', { name: '變更類型', exact: true }).waitFor()
  await page.getByRole('menuitem', { name: '指定版面…', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await card('A').dblclick()
  await header().getByText('A', { exact: true }).waitFor()
  // The header can show A before its cards are drawn; wait for them instead of counting at once (R-462).
  await card('B').waitFor()
  assert.equal(await card('B').count(), 1)
  assert.ok((await page.locator('.breadcrumb-path').innerText()).endsWith('A'))
  await mode('TREE')
  await page.locator('.react-flow__node').first().waitFor()
  await page.getByRole('button', { name: '展開 A 子資料夾', exact: true }).click()
  const nodes = await page.evaluate(async () =>
    ((await window.media.request({ action: 'snapshot' })).snapshot.structure ?? [])
      .map((row) => row.rowId)
      .sort()
  )
  // R-535: right-clicking a tree node opens the menu, and left-clicking the tree canvas closes it.
  const nodeB = page
    .locator('.react-flow__node')
    .filter({ has: page.getByText('B', { exact: true }) })
  await nodeB.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '資料夾設定', exact: true }).waitFor()
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 200 } })
  await page.getByRole('menuitem', { name: '資料夾設定', exact: true }).waitFor({ state: 'hidden' })
  await nodeB.dblclick()
  await header().getByText('B', { exact: true }).waitFor()
  // R-534 & R-537: double-clicking a leaf folder expands details full-width; Esc returns to TREE.
  await page.locator('.project-workspace.content-expanded').waitFor()
  // R-613: double-clicking into a work enters full-width without playing a width transition.
  const expandTransition = await page.locator('.content-panel-slot').evaluate((el) => {
    const cs = getComputedStyle(el)
    return { instant: el.getAttribute('data-instant'), transition: cs.transitionDuration }
  })
  assert.ok(
    expandTransition.instant === 'true' || expandTransition.transition === '0s',
    `expected instant full-width expand, got ${JSON.stringify(expandTransition)}`
  )
  await page.keyboard.press('Escape')
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })
  assert.deepEqual(
    await page.evaluate(async () =>
      ((await window.media.request({ action: 'snapshot' })).snapshot.structure ?? [])
        .map((row) => row.rowId)
        .sort()
    ),
    nodes
  )
  assert.equal(await page.getByLabel('組件 卡片外觀').count(), 0)
  assert.equal(await page.getByRole('button', { name: '卡片 顯示設定', exact: true }).count(), 0)
  // R-466 & R-547: the nodes can be drawn as the folders' cards, toggled from View Options.
  await page
    .locator('.workspace-toolbar')
    .getByRole('button', { name: '檢視選項', exact: true })
    .click()
  const cardNodes = page.getByRole('switch', { name: '以卡片顯示節點', exact: true })
  await cardNodes.click()
  await page.locator('.react-flow__node-card .folder-card .card-grid').first().waitFor()
  assert.equal(await cardNodes.isChecked(), true)
  const cardHeight = await page
    .locator('.react-flow__node-card')
    .first()
    .evaluate((node) => parseFloat((node as HTMLElement).style.height))
  assert.ok(cardHeight > 76, 'a card node is as tall as its card layout')
  await cardNodes.click()
  await page.locator('.react-flow__node-card').first().waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await mode('TABLE')
  await page.locator('.folder-table').waitFor()
  assert.equal(
    await page.locator('[aria-label="資料夾路徑"] [aria-current="page"]').innerText(),
    'A'
  )
  await page
    .getByRole('navigation', { name: '資料夾路徑' })
    .getByRole('button', { name: 'Album', exact: true })
    .click()
  await header().getByText('Album', { exact: true }).waitFor()
  assert.equal(await page.locator('.folder-table tbody tr').count(), 2)
  await page.locator('.folder-table tbody tr').filter({ hasText: 'A' }).first().dblclick()
  await page.locator('.folder-table').getByText('B', { exact: true }).waitFor()
  await header().getByText('A', { exact: true }).waitFor()
  await page.locator('.toolbar-nav').getByRole('button', { name: '返回', exact: true }).click()
  await header().getByText('Album', { exact: true }).waitFor()
  const original = await fs.readFile(folderFile(path.join(album, 'A')))
  await fs.unlink(folderFile(path.join(album, 'A')))
  await page
    .locator('.folder-table tbody tr')
    .filter({ has: page.getByText('A', { exact: true }) })
    .dblclick()
  await page.getByText(/此資料夾尚未建立資料/).waitFor()
  assert.equal(await header().innerText(), 'Album')
  await assert.rejects(fs.access(folderFile(path.join(album, 'A'))))
  await fs.writeFile(folderFile(path.join(album, 'A')), original)
  await mode('CARD')
  await page
    .getByRole('navigation', { name: '資料夾路徑' })
    .getByRole('button', { name: 'Album', exact: true })
    .click()
  await card('A').waitFor()
  assert.equal(await card('B').count(), 0)
  await card('A').dblclick()
  await card('B').waitFor()
  await header().getByText('A', { exact: true }).waitFor()
  await page.getByRole('button', { name: '關閉資料夾內容', exact: true }).click()
  await page.locator('.folder-panel').waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await header().getByText('A', { exact: true }).waitFor()
  await page.getByRole('button', { name: '目前資料夾設定', exact: true }).click()
  const drawer = page.getByRole('region', { name: '資料夾設定 · A', exact: true })
  await drawer.waitFor()
  assert.equal(await page.locator('.folder-panel-header strong').innerText(), 'A')
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  await drawer.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await openLayoutEditor(page)
  await page.getByRole('button', { name: '卡片外觀', exact: true }).click()
  await page.getByRole('menuitem', { name: '新增外觀', exact: true }).click()
  await page.getByLabel('外觀名稱', { exact: true }).fill('第二方案')
  await page.getByRole('button', { name: '確認', exact: true }).click()
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await page.locator('.center-pane').waitFor()
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.media.request({ action: 'snapshot' })).snapshot.projects.find(
          (p) => p.project?.name === '相簿收藏'
        )!.project!.layoutPresets!.length
    ),
    2
  )
  await page.getByRole('button', { name: '應用程式設定', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '應用程式設定', exact: true })
  await settings.getByRole('tab', { name: '備份與還原', exact: true }).click()
  await settings.getByRole('button', { name: '建立備份', exact: true }).waitFor()
  assert.equal(await settings.getByLabel('專案名稱', { exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await page
    .getByRole('button', { name: '開啟專案 相簿收藏', exact: true })
    .first()
    .locator('..')
    .hover()
  await page.getByRole('button', { name: '專案選單 相簿收藏', exact: true }).first().click()
  await page.getByRole('menuitem', { name: '專案設定', exact: true }).click()
  const projectSettings = page.getByRole('dialog', { name: '專案設定 · 相簿收藏', exact: true })
  assert.equal(
    await projectSettings.getByLabel('專案名稱', { exact: true }).inputValue(),
    '相簿收藏'
  )
  await page.keyboard.press('Escape')
  await projectSettings.waitFor({ state: 'hidden' })
  await page.screenshot({ path: path.join(screens, 'card.png') })
  console.log(
    'PASS mode-specific navigation, missing-record guard, presets, drawer, pane and settings'
  )
  await open('遊戲收藏')
  // R-465: game projects have no all/boundary folder switch.
  assert.equal(await page.getByRole('textbox', { name: '遊戲資料夾篩選' }).count(), 0)
  // R-533: a fresh project starts closed; single-clicking a card slides the panel out.
  assert.equal(await page.locator('.folder-panel').count(), 0)
  await card('Game').click()
  await header().getByText('Game', { exact: true }).waitFor()
  // R-534 & R-537: double-clicking a game expands full-width; Esc returns to the list with Game still open.
  await card('Game').dblclick()
  await page.locator('.project-workspace.content-expanded').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.project-workspace.content-expanded').waitFor({ state: 'detached' })
  // R-469: the game page shows its built-in right-panel layout (a wide cover with the name), not a fixed banner.
  await page.locator('.game-content .media-info-template').waitFor()
  assert.equal(await page.locator('.game-banner').count(), 0)
  // R-390: the game page has no field table; its fields are in the folder details.
  assert.equal(await page.locator('.game-fields').count(), 0)
  const grip = (await page.getByRole('separator', { name: '調整資料夾內容寬度' }).boundingBox())!
  await page.mouse.move(grip.x + 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x - 320, grip.y + grip.height / 2, { steps: 6 })
  await page.mouse.up()
  assert.equal(await page.locator('.game-content .media-info-template').count(), 1)
  assert.equal(await page.locator('.game-content .game-actions').count(), 1)
  assert.equal(await page.locator('.game-content .content-subfolders').count(), 0)
  await app.evaluate(
    ({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [file],
      })) as typeof dialog.showOpenDialog
    },
    path.join(album, '測試.webp')
  )
  // R-437: the cover is changed in the folder settings' picture page, for every kind alike.
  await page.getByRole('button', { name: '自訂遊戲操作', exact: true }).click()
  await page.getByRole('tab', { name: '圖片', exact: true }).click()
  await page.getByRole('button', { name: '封面圖片', exact: true }).click()
  await page.getByRole('menuitem', { name: '匯入新圖片…', exact: true }).click()
  // Back to the content, where the page shows the new cover.
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await page.waitForFunction(() => {
    const i = document.querySelector('.game-content .media-info-template img') as HTMLImageElement
    return i?.complete && i.naturalWidth > 0
  })
  assert.equal(
    await fs.readdir(path.join(game, 'Game', 'Game_Data')).then((a) => a.includes(DATA_DIR)),
    false
  )
  // The cover is written as asset then banner reference; wait for the settled record.
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
  for (let n = 0; n < 50; n++) {
    if (
      (await fs.readFile(folderFile(path.join(game, 'Game')), 'utf8')).includes('bannerAssetId')
    ) {
      break
    }
    await page.waitForTimeout(100)
  }
  const beforeCancel = await fs.readFile(folderFile(path.join(game, 'Game')), 'utf8')
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = (async () => ({
      canceled: true,
      filePaths: [],
    })) as typeof dialog.showOpenDialog
  })
  await page.getByRole('tab', { name: /^設定/ }).click()
  await page.getByRole('tab', { name: '圖片', exact: true }).click()
  await page.getByRole('button', { name: '封面圖片', exact: true }).click()
  await page.getByRole('menuitem', { name: '匯入新圖片…', exact: true }).click()
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
  assert.equal(await fs.readFile(folderFile(path.join(game, 'Game')), 'utf8'), beforeCancel)
  await page.screenshot({ path: path.join(screens, 'game.png') })
  console.log('PASS game three-zone content and portable WebP cover')
  await open('影片收藏')
  await page.getByRole('button', { name: '切換詳情內容', exact: true }).click()
  await page.locator('.mixed-media-browser .media-thumbnail').first().click()
  await page.locator('.video-stage video').waitFor()
  await page.waitForFunction(() => {
    const v = document.querySelector('video')
    return v && v.readyState >= 2
  })
  // R-409: a video folder's right panel is its built-in layout (the video count with Play).
  assert.equal(await page.locator('.video-panel .media-info-template').count(), 1)
  await page.evaluate(async () => {
    const v = document.querySelector('video')!
    await v.play()
  })
  await page.waitForFunction(() => document.querySelector('video')!.currentTime > 0.15)
  await page.evaluate(() => document.querySelector('video')!.pause())
  await page.waitForFunction(() =>
    document.querySelector('.statusbar')?.textContent?.includes('就緒')
  )
  console.log('PASS minimal video pane and actual H.264 playback')
  await page.getByRole('button', { name: '關閉媒體檢視器', exact: true }).click()
  await page.getByRole('dialog', { name: '播放佇列', exact: true }).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '新增專案', exact: true }).click()
  const create = page.getByRole('dialog', { name: '新增專案', exact: true })
  await create.getByLabel('專案名稱').fill('新專案')
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [folder],
    })) as typeof dialog.showOpenDialog
  }, fresh)
  await create.getByRole('button', { name: '選擇資料夾', exact: true }).click()
  await create.getByLabel('已選資料夾').filter({ hasText: fresh }).waitFor()
  await assert.rejects(fs.access(path.join(fresh, DATA_DIR)))
  await create.getByRole('button', { name: '完成建立', exact: true }).click()
  await create.waitFor({ state: 'hidden' })
  const created = await page.evaluate(
    async () =>
      (await window.media.request({ action: 'snapshot' })).snapshot.projects.find(
        (p) => p.project?.name === '新專案'
      )!.project!
  )
  assert.equal(created.scanAll, true)
  assert.deepEqual(created.cardView, { mode: 'single', level: 1 })
  console.log('PASS staged native folder choice and create defaults')
  // R-533: the newly created project already starts with the detail panel closed.
  assert.equal(await page.locator('.folder-panel').count(), 0)
  // R-609: switching from a TREE project to another project and back must not flash CARD first.
  await open('相簿收藏')
  await mode('TREE')
  await page.locator('.tree-canvas').waitFor()
  await open('新專案')
  await page.locator('.cards').waitFor()
  await page.evaluate(() => {
    const win = window as unknown as {
      __r609CardsAdded?: boolean
      __r609Observer?: MutationObserver
    }
    win.__r609CardsAdded = false
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches('.cards') || node.querySelector('.cards'))) {
            win.__r609CardsAdded = true
          }
        }
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    win.__r609Observer = observer
  })
  await open('相簿收藏')
  await page.locator('.tree-canvas').waitFor()
  const flashedCards = await page.evaluate(() => {
    const win = window as unknown as {
      __r609CardsAdded?: boolean
      __r609Observer?: MutationObserver
    }
    win.__r609Observer?.disconnect()
    return !!win.__r609CardsAdded
  })
  assert.equal(flashedCards, false, 'switching back to TREE project must not flash CARD view')
  console.log('PASS switching back to TREE project does not flash CARD view')
  // R-610: leaving a project from a subfolder and coming back resets location to ROOT while keeping view mode.
  await mode('TABLE')
  await page.locator('.folder-table').waitFor()
  await page.locator('.folder-table tbody tr').filter({ hasText: 'A' }).first().dblclick()
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="資料夾路徑"] [aria-current="page"]')?.textContent === 'A'
  )
  await open('新專案')
  await page.locator('.cards').waitFor()
  await open('相簿收藏')
  await page.locator('.folder-table').waitFor()
  assert.equal(
    await page.locator('[aria-label="資料夾路徑"] [aria-current="page"]').innerText(),
    'Album'
  )
  console.log('PASS leaving a project and returning resets location to ROOT')
  await mode('CARD')
  await page.locator('.cards').waitFor()
  await page.setViewportSize({ width: 800, height: 650 })
  await page.screenshot({ path: path.join(screens, 'narrow.png') })
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    false
  )
  await page.reload()
  await page.getByRole('heading', { name: '你的資料夾，你的瀏覽方式' }).waitFor()
  await open('相簿收藏')
  const restored = await page.evaluate(() => window.desktop.workspace())
  assert.equal(
    Object.values(restored.prefs.browse ?? {}).find(
      (b) => b.mode === 'CARD' && b.panelVisible === false
    )?.panelVisible,
    false
  )
  assert.deepEqual(errors, [])
  console.log('PASS reload, 800px and no renderer exceptions; screenshots: ' + screens)
} catch (e) {
  console.log(
    'UI diagnostics',
    await page.evaluate(() => ({
      dialogs: [...document.querySelectorAll('[role=dialog]')].map((e) =>
        e.textContent?.slice(0, 300)
      ),
      labels: [...document.querySelectorAll('label')].map((e) => e.textContent),
      toast: document.querySelector('.app-toasts')?.textContent,
    }))
  )
  await page.screenshot({ path: path.join(screens, 'failure.png') }).catch(() => {})
  throw e
} finally {
  await closeApp(app)
}
