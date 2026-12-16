// R-628: gathers what the Tauri program carries besides its page (rust/dist, from `pnpm build`): the Node sidecar,
// node.exe and the license texts. `pnpm dev` and `pnpm tauri:build` run it first.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { nodeLicense, writeRustLicenses } from './rust-licenses.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tauri = path.join(root, 'rust')
const sidecarDist = path.join(tauri, 'sidecar-dist')

// 1. Sidecar bundle; sharp stays a real package.
rmSync(sidecarDist, { recursive: true, force: true })
const pnpmStore = path.join(root, 'node_modules/.pnpm')
const esbuildDir = readdirSync(pnpmStore).find((name) => name.startsWith('esbuild@'))
execFileSync(
  process.execPath,
  [
    path.join(pnpmStore, esbuildDir, 'node_modules/esbuild/bin/esbuild'),
    'src/backend/sidecar/sidecar.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--target=node22',
    '--external:sharp',
    "--banner:js=import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    `--outfile=${path.join(sidecarDist, 'sidecar.mjs')}`,
    '--log-level=warning',
  ],
  { cwd: root, stdio: 'inherit' }
)

// 2. sharp and the packages next to it in pnpm's store (its own dependencies), resolved as real folders.
const sharpDir = readdirSync(pnpmStore).find((name) => name.startsWith('sharp@'))
const sharpModules = path.join(pnpmStore, sharpDir, 'node_modules')
for (const name of ['sharp', 'detect-libc', 'semver', '@img/colour', '@img/sharp-win32-x64']) {
  cpSync(path.join(sharpModules, name), path.join(sidecarDist, 'node_modules', name), {
    recursive: true,
    dereference: true,
  })
}

// 3. node.exe for externalBin.
mkdirSync(path.join(tauri, 'binaries'), { recursive: true })
cpSync(process.execPath, path.join(tauri, 'binaries/node-x86_64-pc-windows-msvc.exe'))

// 4. License texts (R-630).
const licenses = path.join(tauri, 'licenses')
rmSync(licenses, { recursive: true, force: true })
mkdirSync(licenses)
cpSync(path.join(root, 'LICENSE'), path.join(licenses, 'LICENSE.txt'))
cpSync(path.join(root, 'NOTICE.md'), path.join(licenses, 'NOTICE.txt'))
cpSync(
  path.join(root, 'src/backend/vendor/libarchive-LICENSES.txt'),
  path.join(licenses, 'LICENSES-libarchive.txt')
)
writeFileSync(path.join(licenses, 'LICENSE-node.txt'), nodeLicense())
writeRustLicenses(path.join(tauri, 'Cargo.toml'), path.join(licenses, 'LICENSES-rust.txt'))
console.log('tauri prepared')
