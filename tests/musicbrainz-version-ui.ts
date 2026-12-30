import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

import { closeApp, launchApp, removeTestRoot, reportFailure, stubFetch } from './support/app'
import { readFolder } from './support/files'
import { Library } from './support/library'
import { testBase } from './support/test-base'

// R-449: a MusicBrainz album preview offers its versions, picks the one whose track count matches the folder's music
// files, and switching versions keeps what was ticked. Main's fetch is replaced: no request leaves the computer.
const base = testBase
await fs.mkdir(path.join(base, 'shot'), { recursive: true })
const root = await fs.mkdtemp(path.join(base, 'musicbrainz-version-ui-'))
const media = path.join(root, 'Album')
const local = path.join(root, 'local')
await fs.mkdir(media, { recursive: true })
for (let n = 1; n <= 10; n++) {
  await fs.writeFile(path.join(media, String(n).padStart(2, '0') + '.mp3'), '')
}
const library = new Library(local, undefined, false)
await library.init()
await library.create(media, {
  name: 'Album test',
  depth: { mode: 'through', level: 1 },
  scanAll: true,
})
const group = '11111111-2222-3333-4444-000000000001'
const cd = '11111111-2222-3333-4444-00000000000a'
const digital = '11111111-2222-3333-4444-00000000000b'
const same = '11111111-2222-3333-4444-00000000000c'
const errors: string[] = []
const { app, page } = await launchApp(local, errors, { width: 1300, height: 900 })
let passed = false
// A plain square of one colour: a cover that can be told apart on a screenshot.
const square = async (background: string) => ({
  base64: (
    await sharp({ create: { width: 200, height: 200, channels: 3, background } })
      .png()
      .toBuffer()
  ).toString('base64'),
})
try {
  const release = (id: string, date: string, tracks: number, format: string) => ({
    id,
    date,
    status: 'Official',
    country: 'JP',
    'label-info': [{ label: { name: 'Label' }, 'catalog-number': 'CAT-' + id.slice(-1) }],
    media: [{ format, 'track-count': tracks }],
  })
  const releases = [
    release(cd, '2004-03-04', 10, 'CD'),
    release(digital, '2010-01-01', 12, 'Digital Media'),
    release(same, '2015-01-01', 11, 'CD'),
  ]
  const api = 'https://musicbrainz.org/ws/2/'
  await stubFetch(app, [
    ['https://coverartarchive.org/release/' + cd, await square('#b3541e')],
    ['https://coverartarchive.org/release/' + digital, await square('#1e6fb3')],
    ['https://coverartarchive.org/release/' + same, await square('#3f8f4f')],
    ['https://coverartarchive.org/release-group/' + group, await square('#3f8f4f')],
    [
      api + 'release-group/' + group,
      {
        id: group,
        title: 'Test Album',
        'first-release-date': '2004-03-04',
        'artist-credit': [{ name: 'Band' }],
      },
    ],
    [api + 'release?release-group=' + group, { releases }],
    ...releases.map((raw): [string, unknown] => [
      api + 'release/' + raw.id + '?',
      {
        ...raw,
        barcode: 'BAR-' + raw.id.slice(-1),
        'release-group': { id: group },
        media: raw.media.map((m) => ({
          ...m,
          tracks: Array.from({ length: m['track-count'] }, (_, i) => ({ title: 'T' + i })),
        })),
      },
    ]),
  ])
  await page.getByRole('button', { name: '開啟專案 Album test', exact: true }).first().click()
  await page.getByRole('button', { name: '目前資料夾設定', exact: true }).click()
  const drawer = page.locator('.folder-panel-dock-settings')
  await drawer.getByRole('tab', { name: /^資料/ }).click()
  await drawer.getByRole('button', { name: '從網站匯入…', exact: true }).click()
  await drawer
    .getByRole('textbox', { name: '搜尋名稱或貼上網址', exact: true })
    .fill('https://musicbrainz.org/release-group/' + group)
  // R-676: detected source pill sits outside the input and is never clipped.
  const pill = drawer.locator('.source-detected-pill')
  await pill.waitFor({ state: 'visible' })
  const pillOk = await pill.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  assert.equal(pillOk, true, 'detected source pill is not clipped')
  await drawer.getByRole('button', { name: '取得預覽', exact: true }).click()
  const menu = drawer.getByRole('textbox', { name: '版本', exact: true })
  await menu.waitFor()
  // The 10-track CD matches the folder's 10 music files.
  assert.match(await menu.inputValue(), /^✓ 曲數相符 · 2004-03-04 · JP · CD · 10 首 · Label CAT-a$/)
  const preview = drawer.locator('.source-preview')
  const barcode = preview.getByRole('checkbox', { name: '條碼', exact: true })
  await preview.getByText('BAR-a', { exact: true }).waitFor()
  await preview.getByText('最早發行日', { exact: true }).waitFor()
  // Untick one field, switch to the digital version: the field stays unticked, the values are the new version's.
  await barcode.uncheck()
  await page.screenshot({ path: path.join(base, 'shot', 'r449-versions.png') })
  await menu.click()
  await page.getByRole('option', { name: /^2010-01-01 · JP · Digital Media · 12 首/ }).click()
  await preview.getByText('BAR-b', { exact: true }).waitFor()
  assert.equal(await barcode.isChecked(), false, 'what was unticked stays unticked')
  assert.equal(
    await preview.getByRole('checkbox', { name: '本版發行日', exact: true }).isChecked(),
    true
  )
  // R-830: the cover is one question below the version; its picture and year follow the version.
  const covers = preview.getByRole('group', { name: '資料夾封面', exact: true })
  const versionCover = covers.getByRole('radio', { name: /^這個版本/ })
  const albumCover = covers.getByRole('radio', { name: /^專輯通用/ })
  const noCover = covers.getByRole('radio', { name: /^不存封面/ })
  assert.equal(await versionCover.isChecked(), true, 'a folder without a cover gets one')
  await covers.getByText('2010 · JP', { exact: true }).waitFor()
  assert.equal(await covers.getByRole('radio').count(), 3)
  const [menuBox, coversBox] = [await menu.boundingBox(), await covers.boundingBox()]
  assert.ok(menuBox!.y + menuBox!.height <= coversBox!.y, 'the version is asked first')
  await covers.scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(base, 'shot', 'r830-covers.png') })
  // Clicking a picture picks it; the arrow keys do too.
  await covers.getByText('專輯通用').click()
  assert.equal(await albumCover.isChecked(), true)
  await page.keyboard.press('ArrowRight')
  assert.equal(await noCover.isChecked(), true)
  await page.keyboard.press('ArrowLeft')
  assert.equal(await albumCover.isChecked(), true)
  // The choice outlives a version whose cover is the album's own, where only one picture is left to choose.
  await menu.click()
  await page.getByRole('option', { name: /^2015-01-01/ }).click()
  await preview.getByText('BAR-c', { exact: true }).waitFor()
  assert.equal(await covers.getByRole('radio').count(), 2)
  await menu.click()
  await page.getByRole('option', { name: /^2010-01-01/ }).click()
  await preview.getByText('BAR-b', { exact: true }).waitFor()
  assert.equal(await albumCover.isChecked(), true, 'still the whole album')
  // Album data only: the version's values go away.
  await menu.click()
  await page.getByRole('option', { name: '不選版本，只用專輯資料', exact: true }).click()
  await barcode.waitFor({ state: 'detached' })
  assert.equal(await menu.inputValue(), '不選版本，只用專輯資料')
  // Without a version there is only the album's cover to choose, and it is written as the folder's cover.
  await versionCover.waitFor({ state: 'detached' })
  assert.equal(await albumCover.isChecked(), true)
  await drawer.getByRole('button', { name: '匯入選定資料', exact: true }).click()
  await preview.waitFor({ state: 'detached' })
  const saved = await readFolder(media)
  assert.equal(saved.assets.length, 1)
  assert.equal(saved.details?.bannerAssetId, saved.assets[0].assetId)
  // A folder that has a cover keeps it unless another one is picked.
  await drawer.getByRole('button', { name: '取得預覽', exact: true }).click()
  await covers.waitFor()
  assert.equal(await noCover.isChecked(), true, 'the cover it has is not replaced by default')
  assert.deepEqual(errors, [])
  passed = true
  console.log(
    'PASS MusicBrainz version menu: matching pick, switching keeps ticks, album only. ' + root
  )
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
