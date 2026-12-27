// R-628 / R-664: gathers the license texts that the Tauri program carries besides its page (src-tauri/dist, from
// `pnpm build`). `pnpm dev` and `pnpm tauri:build` run it first.
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { writeRustLicenses } from './rust-licenses.mjs'
import { writeWebLicenses } from './web-licenses.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tauri = path.join(root, 'src-tauri')

// License texts (R-630, R-664: Node sidecar removed).
const licenses = path.join(tauri, 'licenses')
rmSync(licenses, { recursive: true, force: true })
mkdirSync(licenses)
cpSync(path.join(root, 'LICENSE'), path.join(licenses, 'LICENSE.txt'))
cpSync(path.join(root, 'NOTICE.md'), path.join(licenses, 'NOTICE.txt'))
cpSync(
  path.join(root, 'src-tauri/core/libarchive/LICENSES.txt'),
  path.join(licenses, 'LICENSES-libarchive.txt')
)
writeRustLicenses(path.join(tauri, 'Cargo.toml'), path.join(licenses, 'LICENSES-rust.txt'))
await writeWebLicenses(root, path.join(licenses, 'LICENSES-web.txt'))
console.log('tauri prepared')
