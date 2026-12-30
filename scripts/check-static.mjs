// Single static-check entrypoint shared by .githooks/pre-commit and .github/workflows/ci.yml.
// Runs UI-name, i18n, layer, visual and area checks, plus hard checks against broken doc file refs, unused i18n keys
// and retired names in living docs.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { root } from './areas.mjs'
import { retiredProblems } from './retired-terms.mjs'

const steps = [
  ['scripts/check-ui-names.mjs'],
  ['scripts/check-i18n.mjs'],
  ['scripts/check-layers.mjs'],
  ['scripts/check-visual.mjs'],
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
    else if (/\.(ts|tsx|rs)$/.test(entry.name)) out.push(full)
  }
  return out
}

let failed = false

// 1. Docs must not reference deleted repo files.
const docs = ['CLAUDE.md', 'README.md', ...walkDocs(path.join(root, 'docs'))].filter(
  (file) => file !== 'docs/DECISIONS.md' && fs.existsSync(path.join(root, file))
)
const missingRefs = []
for (const file of docs) {
  for (const match of read(file).matchAll(/`((?:src|src-tauri|tests|scripts)\/[\w./-]+\.\w+)`/g)) {
    // What a build makes is not in a fresh checkout, as on GitHub.
    if (match[1].startsWith('src-tauri/target/')) continue
    if (!fs.existsSync(path.join(root, match[1])) && !match[1].includes('*')) {
      missingRefs.push(`${file}: ${match[1]}`)
    }
  }
}
if (missingRefs.length) {
  console.error('Docs reference non-existent files:\n  ' + missingRefs.join('\n  '))
  failed = true
}

// 2. Translations in src/ui/i18n/messages.json must be referenced by source code.
const codeFiles = [
  ...['src', 'src-tauri/core/src', 'src-tauri/src'].flatMap((dir) =>
    walkCode(path.join(root, dir))
  ),
  path.join(root, 'src-tauri/adapter.js'),
]
const corpus = codeFiles
  .map((file) => fs.readFileSync(file, 'utf8').replace(/\s+/g, ' '))
  .join('\n')
const messages = JSON.parse(read('src/ui/i18n/messages.json'))
const unusedKeys = Object.keys(messages).filter((key) => !corpus.includes(key.replace(/\s+/g, ' ')))
if (unusedKeys.length) {
  console.error(
    `Unused i18n keys in src/ui/i18n/messages.json (${unusedKeys.length}):\n  ` +
      unusedKeys.slice(0, 20).join('\n  ')
  )
  failed = true
}

// 3. Living docs must not describe retired features as current (R-683). WORK_ITEMS may name them: it says what changes.
const retiredHits = docs
  .filter((file) => file !== 'docs/WORK_ITEMS.md')
  .flatMap((file) =>
    retiredProblems(read(file)).map(
      ({ line, term, use }) => `${file}:${line}: 「${term}」已退役 → ${use}`
    )
  )
if (retiredHits.length) {
  console.error(
    'Docs use retired terms (scripts/retired-terms.mjs):\n  ' + retiredHits.join('\n  ')
  )
  failed = true
}

if (failed) process.exit(1)
console.log('Static checks passed (0 missing doc refs, 0 unused i18n keys, 0 retired terms).')
