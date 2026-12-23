import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  closeApp,
  hostCalls,
  launchApp,
  removeTestRoot,
  reportFailure,
  stubFetch,
} from './support/app'
import { testBase } from './support/test-base'

// R-696: the settings ask GitHub for a newer version only when the button is pressed, and only open its page.
await fs.mkdir(testBase, { recursive: true })
const root = await fs.mkdtemp(path.join(testBase, 'update-check-ui-'))
const releases = 'https://api.github.com/repos/ZekeGan/Morph_media-browser/releases'
const release = (tag: string, draft = false) => ({ tag_name: tag, draft, prerelease: true })

const errors: string[] = []
const { app, page } = await launchApp(path.join(root, 'local'), errors)
const button = (name: string) => page.getByRole('button', { name, exact: true })
let passed = false
try {
  await stubFetch(app, [[releases, [release('v99.1.0-beta.2'), release('v99.9.0', true)]]])
  await button('應用程式設定').click()
  await button('檢查新版本').waitFor()
  assert.equal(await page.getByText('有新版本', { exact: false }).count(), 0, 'nothing unasked')
  await button('檢查新版本').click()
  await page.getByText('有新版本 99.1.0-beta.2。', { exact: true }).waitFor()
  await button('開啟下載頁').click()
  await page.waitForTimeout(300)
  const calls = JSON.stringify(await hostCalls(app))
  assert.ok(calls.includes('https://github.com/ZekeGan/Morph_media-browser/releases'), calls)

  await stubFetch(app, [[releases, [release('v0.1.0')]]])
  await button('檢查新版本').click()
  await page.getByText('已經是最新版本。', { exact: true }).waitFor()
  assert.equal(await button('開啟下載頁').count(), 0)

  await stubFetch(app, [])
  await button('檢查新版本').click()
  await page.getByText('查不到版本，請確認網路後再試一次。', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(testBase, 'shot', 'update-check.png') })
  assert.deepEqual(errors, [])
  passed = true
  console.log('PASS checking for a new version: only on the press, only its page opens. ' + root)
} catch (error) {
  await reportFailure(page, root)
  throw error
} finally {
  await closeApp(app)
  if (passed) await removeTestRoot(root)
}
