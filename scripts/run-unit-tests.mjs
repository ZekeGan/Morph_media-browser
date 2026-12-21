// Runs unit tests (tests/*.test.ts) with Node 24 built-in type stripping, several files at once (R-583).
//   node scripts/run-unit-tests.mjs                 all unit tests
//   node scripts/run-unit-tests.mjs album browse    filtered by filename substring
//   node scripts/run-unit-tests.mjs --jobs 4        how many files at once (default min(8, CPUs))
//   node scripts/run-unit-tests.mjs album --verbose also show everything the tests print
// Other options go to Node (--test-name-pattern=…). Failures are shown as they happen. A file in which nothing happens
// for much longer than usual is stopped at once, with the place it waits at (R-650).
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'

import { limitFor, remember, runTest, saveTimes } from './test-process.mjs'
import { plain } from './test-report.mjs'

// Seconds. The disk of this project can be slow when several files write at once.
const limits = { least: 30, unknown: process.env.CI ? 180 : 60 }
const SHOWN = 60

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const jobsAt = args.indexOf('--jobs')
const defaultJobs = Math.max(2, Math.min(8, availableParallelism()))
const jobs =
  jobsAt >= 0 ? Math.max(1, Math.min(16, Number(args[jobsAt + 1]) || defaultJobs)) : defaultJobs
const rest = args.filter(
  (arg, i) => arg !== '--verbose' && (jobsAt < 0 || (i !== jobsAt && i !== jobsAt + 1))
)
const passthrough = rest.filter((arg) => arg.startsWith('--'))
const filters = rest.filter((arg) => !arg.startsWith('--'))

const all = readdirSync('tests')
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
const chosen = filters.length ? all.filter((name) => filters.some((f) => name.includes(f))) : all

if (!chosen.length) {
  console.log('No matching unit tests.')
  process.exit(0)
}

spawnSync(process.execPath, ['scripts/clean-test-output.mjs', '--older-than', '24'], {
  stdio: 'ignore',
})

// The file work done by Rust answers through this small program (src-tauri/core, morph-core.exe).
const built = spawnSync(
  'cargo',
  ['build', '--quiet', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '-p', 'morph-core'],
  { stdio: 'inherit' }
)
if (built.status !== 0) process.exit(built.status ?? 1)

const reporters = [
  '--test-reporter=spec',
  '--test-reporter-destination=stdout',
  '--test-reporter=./scripts/test-events.mjs',
  '--test-reporter-destination=stderr',
]

// What went wrong: the failed tests as the reporter lists them at the end, or the end of the output.
function failures(output) {
  const lines = plain(output).trimEnd().split(/\r?\n/)
  const at = lines.findIndex((line) => line.startsWith('✖ failing tests:'))
  const shown = at >= 0 ? lines.slice(at + 1) : lines.slice(-SHOWN)
  return shown.slice(0, SHOWN).join('\n')
}

const started = Date.now()
const failed = []
let passed = 0
const waiting = [...chosen]

async function work() {
  for (let name; (name = waiting.shift());) {
    const limit = limitFor(name, limits)
    const run = await runTest({ args: [...reporters, ...passthrough, 'tests/' + name], limit })
    passed += Number(/^ℹ pass (\d+)/m.exec(plain(run.output))?.[1] ?? 0)
    if (verbose) console.log(`--- ${name} ---\n${plain(run.output).trimEnd()}`)
    if (run.status === 0) {
      if (!passthrough.length) remember(name, run.quiet)
      continue
    }
    failed.push(name)
    if (run.stuck) console.log(`STUCK ${name}\n  ${run.stuck}`)
    else console.log(`FAIL ${name}${verbose ? '' : '\n' + failures(run.output)}`)
  }
}

await Promise.all(Array.from({ length: jobs }, work))
saveTimes()
const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(
  `${passed} unit tests passed; ${failed.length} of ${chosen.length} files failed` +
    `${failed.length ? ': ' + failed.join(', ') : ''} (${seconds}s, jobs=${jobs}).`
)
process.exit(failed.length ? 1 : 0)
