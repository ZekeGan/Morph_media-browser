// Deletes the leftovers of earlier test runs in .test-output (screenshots, scratch data, failure artifacts).
// The fixtures cache (generated sample videos) is kept because rebuilding it is slow.
//   node scripts/clean-test-output.mjs                    everything except fixtures
//   node scripts/clean-test-output.mjs --older-than 24    only entries untouched for 24 hours (what the unit and UI runners
//                                                         and pnpm shot do on start, so failure artifacts last a day)
// What is left is then kept under 2 GB (--limit <MB>): the oldest entries go first. Entries of the last hour stay, as a
// test may still be using them.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const directory = resolve('.test-output')
const index = process.argv.indexOf('--older-than')
const hours = index >= 0 ? Number(process.argv[index + 1]) : 0
const cutoff = Date.now() - (Number.isFinite(hours) ? hours : 0) * 3600 * 1000
// Deep scratch trees made Node's own recursive delete crash on Windows once, so the shell deletes there.
const remove = (path) =>
  process.platform === 'win32'
    ? spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', path], { windowsHide: true }).status === 0 ||
      !existsSync(path)
    : (rmSync(path, { recursive: true, force: true }), true)
const limitAt = process.argv.indexOf('--limit')
const limit = (limitAt >= 0 ? Number(process.argv[limitAt + 1]) : 2048) * 1024 * 1024
const HOUR = 3600 * 1000

// A link (the node_modules of a worktree) counts as nothing; what it points to is not in here.
function sizeOf(path) {
  const stat = lstatSync(path)
  if (!stat.isDirectory()) return stat.isFile() ? stat.size : 0
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0)
}

function keepUnder(limit) {
  const entries = []
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    try {
      entries.push({ name, path, size: sizeOf(path), at: statSync(path).mtimeMs })
    } catch {
      // Deleted by its test meanwhile.
    }
  }
  let total = entries.reduce((sum, entry) => sum + entry.size, 0)
  for (const { name, path, size, at } of entries.sort((a, b) => a.at - b.at)) {
    if (total <= limit) return
    if (name === 'fixtures' || at > Date.now() - HOUR) continue
    if (statSync(path).isDirectory() ? !remove(path) : (rmSync(path, { force: true }), false)) {
      continue
    }
    total -= size
    removed++
  }
  if (total > limit) console.log(`Still ${Math.round(total / 1024 / 1024)} MB in ${directory}.`)
}

let removed = 0
try {
  if (existsSync(directory)) {
    for (const entry of readdirSync(directory)) {
      if (entry !== 'fixtures') {
        const path = join(directory, entry)
        try {
          if (statSync(path).mtimeMs > cutoff) continue
          if (statSync(path).isDirectory()) {
            if (remove(path)) removed++
            else console.log(`Could not remove ${entry} (still in use?)`)
          } else {
            rmSync(path, { force: true })
            removed++
          }
        } catch {
          console.log(`Could not remove ${entry} (still in use?)`)
        }
      }
    }
    keepUnder(limit)
  }
} catch (error) {
  console.log('Cleanup skipped: ' + String(error))
}
console.log(`Removed ${removed} entries from ${directory} (fixtures kept).`)
