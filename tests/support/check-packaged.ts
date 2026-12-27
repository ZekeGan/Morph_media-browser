// Packaged start check (R-278, R-630), step 6 of docs/architecture/RELEASING.md, after pnpm dist:
//   pnpm check:packaged [folder]
// Starts the unpacked program of this version's newest folder in .output/release (or an installed one in the given folder) with
// a throw-away data folder (never the real one), waits for the home page, and checks that the status bar shows this
// version, the window reports no errors, and the license texts are there.
import fs from 'node:fs/promises'
import path from 'node:path'

import { testEnv } from './app'
import { closeTauri, launchTauri } from './tauri'
import { testBase } from './test-base'

const version = JSON.parse(await fs.readFile('package.json', 'utf8')).version as string
const releases = '.output/release'
const newest = (await fs.readdir(releases).catch(() => []))
  .filter((name) => name.startsWith(`morph ${version}`))
  .filter((name) => /^( \(\d{4}-\d\d-\d\d \d{4}\))?$/.test(name.slice(`morph ${version}`.length)))
  .sort()
  .at(-1)
const folder = path.resolve(
  process.argv[2] ?? path.join(releases, newest ?? `morph ${version}`, 'portable')
)
const executable = path.join(folder, 'Morph.exe')
await fs.access(executable).catch(() => {
  console.error(`No packaged build at ${executable}; run pnpm dist first.`)
  process.exit(1)
})
const licenseFiles = [
  'LICENSE.txt',
  'NOTICE.txt',
  'LICENSES-libarchive.txt',
  'LICENSES-rust.txt',
  'LICENSES-web.txt',
]
for (const name of licenseFiles) await fs.access(path.join(folder, name))
const base = testBase
await fs.mkdir(base, { recursive: true })
const local = await fs.mkdtemp(path.join(base, 'packaged-'))
const app = await launchTauri(testEnv(local), executable)
const errors: string[] = []
try {
  const { page } = app
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('heading', { name: '你的資料夾，你的瀏覽方式' }).waitFor({ timeout: 30000 })
  const status = (await page.locator('.statusbar').textContent()) ?? ''
  if (!status.includes('v' + version)) {
    throw new Error(`Status bar shows "${status}", expected v${version}`)
  }
  if (errors.length) throw new Error('Window errors: ' + errors.join(' | '))
  console.log(
    `Packaged ${version} starts: home page shown, v${version} in the status bar, no window errors.`
  )
} finally {
  await closeTauri(app)
  await fs.rm(local, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })
}
process.exit(0)
