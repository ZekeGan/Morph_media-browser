// Single static-check entrypoint shared by .githooks/pre-commit and .github/workflows/ci.yml.
// Runs UI-name, i18n, layer, and area checks, plus hard checks against broken doc file refs and unused i18n keys.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { root } from './areas.mjs'

const steps = [
  ['scripts/check-ui-names.mjs'],
  ['scripts/check-i18n.mjs'],
  ['scripts/check-layers.mjs'],
  ['scripts/areas.mjs', 'check'],
]

for (const args of steps) {
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (res.status !== 0) process.exit(res.status ?? 1)
}

const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const skipDirs = new Set(['archive', 'history', 'design', 'decisions', 'brand', 'images'])
const walkDocs = (dir, prefix = 'docs') => {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) {
        out.push(...walkDocs(path.join(dir, entry.name), `${prefix}/${entry.name}`))
      }
    } else if (entry.name.endsWith('.md')) {
      out.push(`${prefix}/${entry.name}`)
    }
  }
  return out
}

const walkCode = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkCode(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

let failed = false

// 1. Docs must not reference deleted repo files.
const docs = [
  'CLAUDE.md',
  'README.md',
  'README.zh-TW.md',
  'README.ja.md',
  ...walkDocs(path.join(root, 'docs')),
].filter((file) => file !== 'docs/DECISIONS.md' && fs.existsSync(path.join(root, file)))
const missingRefs = []
for (const file of docs) {
  for (const match of read(file).matchAll(
    /`((?:src|electron|shared|tests|scripts)\/[\w./-]+\.\w+)`/g
  )) {
    if (!fs.existsSync(path.join(root, match[1])) && !match[1].includes('*')) {
      missingRefs.push(`${file}: ${match[1]}`)
    }
  }
}
if (missingRefs.length) {
  console.error('Docs reference non-existent files:\n  ' + missingRefs.join('\n  '))
  failed = true
}

// 2. Translations in src/i18n/messages.json must be referenced by source code.
const codeFiles = [
  ...walkCode(path.join(root, 'src')),
  ...walkCode(path.join(root, 'shared')),
  ...walkCode(path.join(root, 'electron')),
]
const corpus = codeFiles
  .map((file) => fs.readFileSync(file, 'utf8').replace(/\s+/g, ' '))
  .join('\n')
const messages = JSON.parse(read('src/i18n/messages.json'))
const unusedKeys = Object.keys(messages).filter((key) => !corpus.includes(key.replace(/\s+/g, ' ')))
if (unusedKeys.length) {
  console.error(
    `Unused i18n keys in src/i18n/messages.json (${unusedKeys.length}):\n  ` +
      unusedKeys.slice(0, 20).join('\n  ')
  )
  failed = true
}

if (failed) process.exit(1)
console.log('Static checks passed (0 missing doc refs, 0 unused i18n keys).')
