// R-630: builds the Tauri version for other people's computers, into .output/release/morph <version> (<date> <time>)/,
// so that the last folder by name is the newest build (on GitHub without the date, for its workflows):
//   Morph-Setup-<version>.exe      the installer (NSIS, for this user only)
//   Morph-Portable-<version>.zip   the same program without installing; unpack and start Morph.exe
//   portable/                      what is in the zip, for `pnpm check:packaged`
//   pnpm dist            everything
//   pnpm dist --dir      only portable/, without the installer and the zip
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const two = (value) => String(value).padStart(2, '0')
const now = new Date()
const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-')
const stamp = process.env.CI ? '' : ` (${day} ${two(now.getHours())}${two(now.getMinutes())})`
const out = path.join(root, '.output/release', `morph ${version}${stamp}`)
const built = path.resolve(root, process.env.CARGO_TARGET_DIR || 'src-tauri/target', 'release')
const onlyDir = process.argv.includes('--dir')

const run = (command) => {
  const result = spawnSync(command, { cwd: root, stdio: 'inherit', shell: true })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (onlyDir) {
  run('pnpm tauri:build:release')
} else {
  run('pnpm build')
  run('node scripts/prepare-tauri.mjs')
  // Only this version's installer may be found below.
  rmSync(path.join(built, 'bundle'), { recursive: true, force: true })
  run('pnpm exec tauri build --ci -- --locked')
}

mkdirSync(out, { recursive: true })
const portable = path.join(out, 'portable')
rmSync(portable, { recursive: true, force: true })
mkdirSync(portable)
copyFileSync(path.join(built, 'morph.exe'), path.join(portable, 'Morph.exe'))
// From their sources, not from src-tauri/target, where files of an earlier build may remain.
cpSync(path.join(root, 'src-tauri/licenses'), portable, { recursive: true })

if (!onlyDir) {
  const bundles = path.join(built, 'bundle/nsis')
  const installers = readdirSync(bundles).filter((name) => name.endsWith('-setup.exe'))
  if (installers.length !== 1) throw new Error('Expected one installer in ' + bundles)
  copyFileSync(path.join(bundles, installers[0]), path.join(out, `Morph-Setup-${version}.exe`))
  const zip = path.join(out, `Morph-Portable-${version}.zip`)
  rmSync(zip, { force: true })
  // Windows' own tar writes zip files.
  const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/tar.exe')
  execFileSync(tar, ['-a', '-c', '-f', zip, '-C', portable, '.'], { stdio: 'inherit' })
}
console.log('Written to', out)
