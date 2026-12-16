// Runs unit tests (tests/*.test.ts) with Node 24 built-in type stripping and parallel workers (R-583).
//   node scripts/run-unit-tests.mjs                 all unit tests in parallel
//   node scripts/run-unit-tests.mjs album browse    filtered by filename substring
//   node scripts/run-unit-tests.mjs --jobs 4        override test concurrency (default min(8, CPUs))
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
const jobsAt = args.indexOf('--jobs')
const defaultJobs = Math.max(2, Math.min(8, availableParallelism()))
const jobs =
  jobsAt >= 0 ? Math.max(1, Math.min(16, Number(args[jobsAt + 1]) || defaultJobs)) : defaultJobs
const passthrough = []
const filters = []
for (let i = 0; i < args.length; i++) {
  if (i === jobsAt) {
    i++
    continue
  }
  if (args[i].startsWith('--')) passthrough.push(args[i])
  else filters.push(args[i])
}

const all = readdirSync('tests')
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
const chosen = filters.length ? all.filter((name) => filters.some((f) => name.includes(f))) : all

if (!chosen.length) {
  console.log('No matching unit tests.')
  process.exit(0)
}

// The file work done by Rust answers through this small program (src/backend/core.ts).
const built = spawnSync(
  'cargo',
  ['build', '--quiet', '--locked', '--manifest-path', 'rust/Cargo.toml', '-p', 'morph-core'],
  { stdio: 'inherit' }
)
if (built.status !== 0) process.exit(built.status ?? 1)

const started = Date.now()
const run = spawnSync(
  process.execPath,
  [
    '--experimental-transform-types',
    '--import',
    './scripts/node-ts-hooks.mjs',
    '--test',
    `--test-concurrency=${jobs}`,
    ...passthrough,
    ...chosen.map((name) => resolve('tests', name)),
  ],
  { stdio: 'inherit' }
)
const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(`Unit tests (${chosen.length} files, jobs=${jobs}) finished in ${seconds}s.`)
process.exit(run.status ?? 1)
