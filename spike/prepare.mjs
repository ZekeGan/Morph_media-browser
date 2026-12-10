// R-626 spike: gathers what the Tauri build packs. Run after `pnpm build` (which writes out/renderer).
//   spike/tauri/dist/          the renderer, CSP widened to the sidecar at http://127.0.0.1:*
//   spike/tauri/sidecar-dist/  sidecar.mjs (esbuild bundle) and sharp with its dependencies
//   spike/tauri/binaries/      node.exe under the name Tauri's externalBin expects
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tauri = path.join(root, 'spike/tauri')
const sidecarDist = path.join(tauri, 'sidecar-dist')

// 1. Sidecar bundle; 'electron' becomes the shim, sharp stays a real package.
rmSync(sidecarDist, { recursive: true, force: true })
const pnpmStore = path.join(root, 'node_modules/.pnpm')
const esbuildDir = readdirSync(pnpmStore).find((name) => name.startsWith('esbuild@'))
execFileSync(
  process.execPath,
  [
    path.join(pnpmStore, esbuildDir, 'node_modules/esbuild/bin/esbuild'),
    'spike/sidecar/sidecar.ts',
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--target=node22',
    '--alias:electron=./spike/sidecar/electron-shim.ts',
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

// 3. Renderer with the sidecar allowed by the page's Content-Security-Policy.
const dist = path.join(tauri, 'dist')
const renderer = path.join(root, 'out/renderer')
if (!existsSync(path.join(renderer, 'index.html'))) throw new Error('Run pnpm build first')
rmSync(dist, { recursive: true, force: true })
cpSync(renderer, dist, { recursive: true })
const indexFile = path.join(dist, 'index.html')
const sidecar = 'http://127.0.0.1:*'
writeFileSync(
  indexFile,
  readFileSync(indexFile, 'utf8').replace(
    /(img-src|media-src|frame-src|object-src|connect-src) ([^;"]*)/g,
    `$1 $2 ${sidecar}`
  )
)

// 4. node.exe for externalBin.
mkdirSync(path.join(tauri, 'binaries'), { recursive: true })
cpSync(process.execPath, path.join(tauri, 'binaries/node-x86_64-pc-windows-msvc.exe'))
console.log('spike prepared')
