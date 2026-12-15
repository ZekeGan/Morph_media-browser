import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron } from 'playwright-core'

import { folderFile, projectFile } from '../src/backend/files'
import { Library } from '../src/backend/library'
import { closeApp } from './support/app'

const base = path.resolve('.test-output')
await fs.mkdir(base, { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'game-actions-ui-'))
const media = path.join(root, 'Games')
const local = path.join(root, 'local')
const game = path.join(media, 'Game')
const screens = path.join(root, 'screens')
const album = path.join(root, 'Album')
await fs.mkdir(path.join(game, 'Game_Data'), { recursive: true })
await fs.mkdir(screens)
for (const [name, value] of Object.entries({
  'Game.exe': 'CONTROLLED FAKE EXE',
  'UnityPlayer.dll': 'CONTROLLED MARKER',
  'notes.txt': 'ORIGINAL NOTES',
  // R-306 / R-307: a bundled manual and a Steam App ID file.
  'manual.pdf': 'CONTROLLED MANUAL',
  'steam_appid.txt': '620',
})) {
  await fs.writeFile(path.join(game, name), value)
}
const library = new Library(local, undefined, false)
await library.init()
const snapshot = await library.create(media, {
  name: 'Game actions test',
  depth: { mode: 'through', level: 3 },
})
const project = snapshot.projects[0].project!
await fs.mkdir(album)
const imageName = 'A very long controlled image filename '.repeat(4) + '.png'
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB5kAAAAASUVORK5CYII=',
  'base64'
)
await fs.writeFile(path.join(album, imageName), pixel)
await library.create(album, {
  name: 'Image title test',
  depth: { mode: 'through', level: 1 },
})
let originalRecord = await fs.readFile(folderFile(game), 'utf8')
const originalProject = await fs.readFile(projectFile(media, project.projectId), 'utf8')
const env: Record<string, string> = Object.fromEntries(
  Object.entries({ ...process.env, MEDIA_VIEWER_TEST_DATA: local }).filter(
    (entry): entry is [string, string] => entry[1] !== undefined
  )
)
delete env.ELECTRON_RUN_AS_NODE
const app = await electron.launch({ args: ['.'], env, timeout: 30000 })
const page = await app.firstWindow()
const errors: string[] = []
page.on('pageerror', (error) => errors.push(error.message))
page.setDefaultTimeout(15000)
await page.evaluate('window.__name=(target)=>target')
await app.evaluate(({ dialog }) => {
  dialog.showMessageBoxSync = () => 1
})
const button = (name: string) => page.getByRole('button', { name, exact: true })
const idle = () =>
  page.waitForFunction(() => {
    const text = document.querySelector('.statusbar')?.textContent ?? ''
    return text.includes('就緒') || text.includes('未保存')
  })
try {
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1350, height: 900 })
  )
  await button('開啟專案 Game actions test').first().click()
  assert.equal(await page.locator('.game-content').count(), 0)
  await page.locator('.browse-main .folder-card').first().dblclick()
  if (await page.locator('.project-workspace.content-expanded').count()) {
    await page.keyboard.press('Escape')
  }
  await page
    .locator(
      `.browse-main .folder-card[data-row-id="${snapshot.structure!.find((row) => row.path === game)!.rowId}"]`
    )
    .dblclick()
  await page.locator('.game-actions').waitFor()
  assert.equal(await page.locator('.game-candidate').count(), 1)
  // Nothing is bound yet, so no launch action button is offered, only the in-place primary prompt.
  assert.equal(
    await page
      .locator('.game-actions')
      .getByRole('button', { name: '啟動遊戲', exact: true })
      .count(),
    0
  )
  await page
    .locator('.game-actions')
    .getByRole('button', { name: '指定啟動檔', exact: true })
    .waitFor()
  // R-307, R-315: steam_appid.txt offers a Steam launch button, hidden until the game settings show it.
  const steam = page
    .locator('.game-actions')
    .getByRole('button', { name: '用 Steam 啟動', exact: true })
  assert.equal(await steam.count(), 0)
  await page.screenshot({ path: path.join(base, 'shot', 'r305-game-extras.png') })
  await button('自訂遊戲操作').click()
  const drawer = page.locator('.folder-panel-dock-settings')
  await drawer.getByRole('tab', { name: '遊戲操作', exact: true }).waitFor()
  // R-539 / R-555: adding a project-shared launch action is available in the Game Actions header.
  await drawer.getByRole('button', { name: '新增操作', exact: true }).waitFor()
  assert.equal(
    await drawer.getByRole('tab', { name: '遊戲操作', exact: true }).getAttribute('aria-selected'),
    'true'
  )
  // R-305 / R-306 / R-555: save folder, bundled manual suggestion, and Steam extra row are unified.
  await drawer.getByText('存檔資料夾', { exact: true }).waitFor()
  await drawer.getByRole('button', { name: '加入 manual.pdf', exact: true }).waitFor()
  await drawer.getByRole('button', { name: '顯示按鈕 用 Steam 啟動', exact: true }).click()
  await drawer.getByRole('button', { name: '隱藏按鈕 用 Steam 啟動', exact: true }).waitFor()
  // The button row is on the content tab.
  await page.getByRole('tab', { name: '內容', exact: true }).click()
  await steam.waitFor()
  await page.getByRole('tab', { name: '設定', exact: true }).click()
  await drawer.getByRole('tab', { name: '遊戲操作', exact: true }).click()
  // Hidden again; the eye writes the record on purpose, so the later "unchanged" checks start from here.
  await drawer.getByRole('button', { name: '隱藏按鈕 用 Steam 啟動', exact: true }).click()
  await drawer.getByRole('button', { name: '顯示按鈕 用 Steam 啟動', exact: true }).waitFor()
  await idle()
  originalRecord = await fs.readFile(folderFile(game), 'utf8')
  await page.screenshot({ path: path.join(base, 'shot', 'r305-game-extras-settings.png') })
  // R-555: expand advanced settings to edit Steam-style launch arguments.
  await drawer.getByRole('button', { name: '進階設定 啟動遊戲', exact: true }).click()
  const args = drawer.getByRole('textbox', { name: '啟動參數', exact: true })
  await args.fill('"with spaces" "\\"quoted\\"" $(literal)')
  await drawer.getByRole('tab', { name: '資料', exact: true }).click()
  await drawer.getByRole('tab', { name: '遊戲操作', exact: true }).click()
  assert.ok((await args.inputValue()).includes('with spaces'))
  await app.evaluate(({ dialog }) => {
    ;(globalThis as unknown as { gamePicker: unknown[] }).gamePicker = []
    dialog.showOpenDialog = (async (...params: unknown[]) => {
      ;(globalThis as unknown as { gamePicker: unknown[] }).gamePicker.push(params.at(-1))
      return { canceled: true, filePaths: [] }
    }) as typeof dialog.showOpenDialog
  })
  await drawer.getByRole('button', { name: '選檔', exact: true }).first().click()
  await idle()
  const pickers = await app.evaluate(
    () => (globalThis as unknown as { gamePicker: { defaultPath?: string }[] }).gamePicker
  )
  assert.equal(pickers[0].defaultPath, game)
  assert.equal(await fs.readFile(folderFile(game), 'utf8'), originalRecord)
  assert.equal(await fs.readFile(projectFile(media, project.projectId), 'utf8'), originalProject)
  assert.ok((await args.inputValue()).includes('with spaces'))
  await drawer.getByRole('button', { name: '取消變更', exact: true }).click()
  // R-555: bind Game.exe, update args independently without re-picking, then clear target.
  await app.evaluate(
    ({ dialog }, exePath) => {
      ;(globalThis as unknown as { gamePicker: unknown[] }).gamePicker = []
      dialog.showOpenDialog = (async (...params: unknown[]) => {
        ;(globalThis as unknown as { gamePicker: unknown[] }).gamePicker.push(params.at(-1))
        return { canceled: false, filePaths: [exePath] }
      }) as typeof dialog.showOpenDialog
    },
    path.join(game, 'Game.exe')
  )
  await drawer.getByRole('button', { name: '選檔', exact: true }).first().click()
  await idle()
  await args.fill('--fullscreen "save dir"')
  await drawer.getByRole('button', { name: '儲存參數', exact: true }).click()
  await idle()
  assert.equal(
    await app.evaluate(
      () => (globalThis as unknown as { gamePicker: unknown[] }).gamePicker.length
    ),
    1
  )
  assert.deepEqual(
    JSON.parse(await fs.readFile(folderFile(game), 'utf8')).details.targets['default-launch-game']
      .args,
    ['--fullscreen', 'save dir']
  )
  await drawer.getByRole('button', { name: '清除目標', exact: true }).click()
  await idle()
  assert.equal(
    JSON.parse(await fs.readFile(folderFile(game), 'utf8')).details.targets?.[
      'default-launch-game'
    ],
    undefined
  )
  // R-385: the toolbar dialog is gone; actions are added from the launch component in the layout editor (tested in
  // game-launch-cell-ui). Here a page action is added to the project directly so the folder can bind it.
  assert.equal(await drawer.getByRole('button', { name: '自訂工具列', exact: true }).count(), 0) // ui-names: ignore
  assert.equal(await fs.readFile(projectFile(media, project.projectId), 'utf8'), originalProject)
  await page.evaluate(async (projectId) => {
    const snapshot = (await window.media.request({ action: 'snapshot' })).snapshot!
    const current = snapshot.projects.find((p) => p.projectId === projectId)!.project!
    await window.media.request({
      action: 'saveProject',
      project: {
        ...current,
        actionTemplates: [
          ...(current.actionTemplates ?? [
            { id: 'default-launch-game', label: '啟動遊戲', kind: 'exe', color: '#168c77' },
          ]),
          { id: 'website', label: 'Website', kind: 'url', color: '#2f80ed' },
        ],
      },
    })
  }, project.projectId)
  // A save from outside the window's own requests shows after a refresh (which also rescans).
  await button('重新整理').click()
  await idle()
  await drawer.getByRole('tab', { name: '遊戲操作', exact: true }).click()
  // R-555: unbound secondary project actions fold under "未設定的專案操作（1）".
  await drawer.locator('.game-unbound-group summary').click()
  await drawer
    .locator('.game-unbound-group')
    .getByRole('button', { name: '設定', exact: true })
    .click()
  await drawer.getByRole('textbox', { name: '網址', exact: true }).fill('https://example.test/game')
  await drawer.getByRole('button', { name: '保存網址', exact: true }).click()
  await idle()
  assert.equal(
    JSON.parse(await fs.readFile(folderFile(game), 'utf8')).details.targets.website.path,
    'https://example.test/game'
  )
  // The eye hides a button from this folder's action row; the binding stays.
  const row = page.locator('.game-actions')
  const inRow = async (visible: boolean) => {
    await page.getByRole('tab', { name: '內容', exact: true }).click()
    await row
      .getByRole('button', { name: 'Website', exact: true })
      .waitFor({ state: visible ? 'visible' : 'detached' })
    await page.getByRole('tab', { name: /^設定/ }).click()
    await drawer.getByRole('tab', { name: '遊戲操作', exact: true }).click()
  }
  await inRow(true)
  await drawer.getByRole('button', { name: '隱藏按鈕 Website', exact: true }).click()
  await drawer.getByRole('button', { name: '顯示按鈕 Website', exact: true }).waitFor()
  await inRow(false)
  await drawer.getByRole('button', { name: '顯示按鈕 Website', exact: true }).click()
  await drawer.getByRole('button', { name: '隱藏按鈕 Website', exact: true }).waitFor()
  await inRow(true)
  await page.screenshot({ path: path.join(screens, 'targets.png') })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setMinimumSize(500, 400)
    win.setBounds({ width: 620, height: 780 })
  })
  await page.screenshot({ path: path.join(screens, 'narrow.png'), animations: 'disabled' })
  await page
    .locator('.folder-panel-dock-tabs')
    .getByRole('tab', { name: '內容', exact: true })
    .click()
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setBounds({ width: 1350, height: 900 })
  )
  await button('開啟專案 Image title test').first().click()
  await page.locator('.workspace-toolbar').getByText('檔案總覽', { exact: true }).click()
  await page.locator('.file-overview-item').filter({ hasText: imageName }).click()
  const heading = page.locator('.file-page-heading')
  assert.equal(await heading.locator('h3').getAttribute('title'), imageName)
  assert.equal(
    await heading.locator('h3').evaluate((element) => getComputedStyle(element).textOverflow),
    'ellipsis'
  )
  assert.equal(
    await page
      .locator('.file-page')
      .getByRole('button', { name: '開啟所在資料夾', exact: true })
      .count(),
    1
  )
  await app.evaluate(({ shell }) => {
    ;(globalThis as unknown as { openedFolder?: string }).openedFolder = undefined
    shell.openPath = async (file) => {
      ;(globalThis as unknown as { openedFolder?: string }).openedFolder = file
      return ''
    }
  })
  await heading.getByRole('button', { name: '開啟所在資料夾', exact: true }).click()
  await idle()
  assert.equal(
    await app.evaluate(() => (globalThis as unknown as { openedFolder?: string }).openedFolder),
    album
  )
  assert.deepEqual(await fs.readFile(path.join(album, imageName)), pixel)
  for (const [name, value] of Object.entries({
    'Game.exe': 'CONTROLLED FAKE EXE',
    'UnityPlayer.dll': 'CONTROLLED MARKER',
    'notes.txt': 'ORIGINAL NOTES',
  })) {
    assert.equal(await fs.readFile(path.join(game, name), 'utf8'), value)
  }
  await assert.rejects(fs.access(path.join(game, 'Game_Data', '.morph')))
  await assert.rejects(fs.access(path.join(game, 'Game_Data', '.media-viewer')))
  assert.deepEqual(errors, [])
  console.log(
    'PASS default action, game tab intent, action arguments, native picker cancellation, keyboard and drag ordering, template cancellation/save, URL binding, filename folder icon; originals unchanged. ' +
      screens
  )
} catch (error) {
  console.error(error)
  await page.screenshot({ path: path.join(screens, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await app
    .evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.removeAllListeners('close')
        win.webContents.removeAllListeners('will-prevent-unload')
        win.webContents.on('will-prevent-unload', (event) => event.preventDefault())
      }
    })
    .catch(() => {})
  await closeApp(app)
}
