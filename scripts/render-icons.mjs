// Renders the brand SVGs in docs/brand to PNG and packs src-tauri/icons/icon.ico (PNG-compressed entries).
// Edge draws the SVG:  node scripts/render-icons.mjs
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const brand = path.join(root, 'docs', 'brand')
const out = path.join(root, 'src-tauri', 'icons')
// Small sizes use the heavier drawing so the colon stays visible.
const sizes = [16, 24, 32, 48, 64, 128, 256, 512]
const source = (size) => (size <= 32 ? 'morph-icon-small.svg' : 'morph-icon.svg')

function ico(entries) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  let offset = 6 + entries.length * 16
  const directory = entries.map(({ size, png }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += png.length
    return entry
  })
  return Buffer.concat([header, ...directory, ...entries.map((entry) => entry.png)])
}

const browser = await chromium.launch({ channel: 'msedge' })
const page = await browser.newPage({ deviceScaleFactor: 1 })
const entries = []
for (const size of sizes) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<!doctype html><style>html,body{margin:0;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>` +
      fs.readFileSync(path.join(brand, source(size)), 'utf8')
  )
  const png = await page.screenshot({ omitBackground: true })
  fs.writeFileSync(path.join(out, `${size}x${size}.png`), png)
  if (size <= 256) entries.push({ size, png })
  else fs.writeFileSync(path.join(out, 'icon.png'), png)
}
fs.writeFileSync(path.join(out, 'icon.ico'), ico(entries))
await browser.close()
console.log('icons written to', out)
