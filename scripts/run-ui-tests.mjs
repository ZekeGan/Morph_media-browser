// Runs the UI tests (tests/*-ui.ts) on the built app, rebuilt first when missing or older than the sources.
//   node scripts/run-ui-tests.mjs                 every UI test (parallel, default 2 workers)
//   node scripts/run-ui-tests.mjs --jobs 2        override worker count (also UI_TEST_JOBS; 1 for serial)
//   node scripts/run-ui-tests.mjs --smoke         the fast core set (~1 min)
//   node scripts/run-ui-tests.mjs --changed       tests mapped from the files changed since everything passed
//                                                 (scripts/ui-passed.mjs)
//   node scripts/run-ui-tests.mjs --failed        only what failed in the last run
//   node scripts/run-ui-tests.mjs video media     tests whose file name contains any of the words
//   node scripts/run-ui-tests.mjs game --repeat 8 run each chosen test 8 times (no retry) to measure flakiness;
//                                                 always use this instead of looping `tsx tests/x-ui.ts` by hand,
//                                                 so every run keeps the timeout and the cleanup of left-over windows
//   node scripts/run-ui-tests.mjs novel --verbose also show everything the tests print (console.log while debugging)
// The output stays short: the build says only that it ran (its full output only when it fails), and a failed test
// shows its error, the line of the test it stopped at and where its screenshots are, not the whole log.
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { areasOf, isSource, smoke, uiTestsOf } from './areas.mjs'
import { limitFor, remember, runTest, saveTimes } from './test-process.mjs'
import { failureSummary, plain } from './test-report.mjs'
import { changedSince, settle, snapshot } from './ui-passed.mjs'

// Leftovers older than a day (failure artifacts, old screenshots) are pruned on every start.
spawnSync(process.execPath, ['scripts/clean-test-output.mjs', '--older-than', '24'], {
  stdio: 'inherit',
})

// Fast set that exercises navigation, the right panel, settings, the editor and the media browser.
// Which UI tests cover which source files lives in docs/areas.json (one registry for tests, docs and stale checks).
const all = readdirSync('tests')
  .filter((name) => name.endsWith('-ui.ts'))
  .map((name) => name.replace(/\.ts$/, ''))
  .sort()

// A window left over from an interrupted run can make the next run hang. Only test windows are stopped: their WebView2
// profile is in the folder of test profiles. The installed app and `pnpm dev` are left alone (R-456).
function stopStrayWindows() {
  const script = `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*\\morph-test-webview\\*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { Stop-Process -Id $_.ParentProcessId, $_.ProcessId -Force -ErrorAction SilentlyContinue }`
  spawnSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'ignore' })
}

// Where tests/support/tauri.ts puts the WebView2 profiles.
function removeProfiles() {
  try {
    rmSync(join(tmpdir(), 'morph-test-webview'), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    })
  } catch {
    // One still held by a process is left for the next run.
  }
}

stopStrayWindows()
removeProfiles()

// The program carries the page and the backend inside src-tauri/target, so a build older than its sources shows the old app.
function newestMtime(path) {
  if (!existsSync(path)) return 0
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.mtimeMs
  return readdirSync(path).reduce(
    (latest, name) => Math.max(latest, newestMtime(join(path, name))),
    0
  )
}

const targetDir = process.env.CARGO_TARGET_DIR || 'src-tauri/target'
const exeMtime = Math.max(
  newestMtime(join(targetDir, 'release-fast', 'morph.exe')),
  newestMtime(join(targetDir, 'release', 'morph.exe'))
)
const inputs = [
  'src',
  'src-tauri/src',
  'src-tauri/core',
  'src-tauri/adapter.js',
  'src-tauri/build.rs',
  'src-tauri/capabilities',
  'src-tauri/icons',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'src-tauri/tauri.conf.json',
  'scripts/prepare-tauri.mjs',
  'vite.config.ts',
  'tsconfig.json',
  'package.json',
]
if (inputs.some((path) => newestMtime(path) > exeMtime)) {
  console.log('The build is missing or older than the sources; building it first.')
  const started = Date.now()
  const build = spawnSync('pnpm tauri:build', { encoding: 'utf8', shell: true })
  if (build.status !== 0) {
    console.log(
      plain((build.stdout ?? '') + (build.stderr ?? ''))
        .split('\n')
        .slice(-60)
        .join('\n')
    )
    console.log('Build failed; UI tests not run.')
    process.exit(1)
  }
  console.log(`Built in ${Math.round((Date.now() - started) / 1000)}s.`)
}

// UI test data setup talks to morph-core.exe directly (R-660); ensure a current binary exists (reuses release-fast).
const coreInputs = ['src-tauri/core', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']
const coreReady = Math.max(
  newestMtime(join(targetDir, 'debug', 'morph-core.exe')),
  newestMtime(join(targetDir, 'release-fast', 'morph-core.exe')),
  newestMtime(join(targetDir, 'release', 'morph-core.exe'))
)
if (coreInputs.some((input) => newestMtime(input) > coreReady)) {
  const coreBuild = spawnSync(
    'cargo',
    [
      'build',
      '--profile',
      'release-fast',
      '--locked',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      '-p',
      'morph-core',
      '--bin',
      'morph-core',
    ],
    { encoding: 'utf8' }
  )
  if (coreBuild.status !== 0) {
    console.log(
      plain((coreBuild.stdout ?? '') + (coreBuild.stderr ?? ''))
        .split('\n')
        .slice(-60)
        .join('\n')
    )
    console.log('morph-core build failed; UI tests not run.')
    process.exit(1)
  }
}

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const repeatAt = args.indexOf('--repeat')
const repeat = repeatAt >= 0 ? Math.max(1, Math.min(50, Number(args[repeatAt + 1]) || 1)) : 1
const jobsAt = args.indexOf('--jobs')
const requestedJobs = jobsAt >= 0 ? Number(args[jobsAt + 1]) : Number(process.env.UI_TEST_JOBS || 2)
const words = args.filter(
  (word, index) =>
    !word.startsWith('--') &&
    (repeatAt < 0 || index !== repeatAt + 1) &&
    (jobsAt < 0 || index !== jobsAt + 1)
)
const lastFailed = resolve('.test-output', 'last-failed.json')
let chosen
if (args.includes('--smoke')) chosen = smoke
else if (args.includes('--failed')) {
  chosen = existsSync(lastFailed) ? JSON.parse(readFileSync(lastFailed, 'utf8')) : []
  console.log('Failed in the last run:', chosen.join(', ') || '(none)')
} else if (args.includes('--changed')) {
  const files = changedSince()
  const direct = files
    .filter((file) => /^tests\/.+-ui\.ts$/.test(file))
    .map((file) => file.slice(6, -3))
  const mapped = uiTestsOf(files)
  // A new source file not yet in docs/areas.json still gets the smoke set, and is named so it can be added.
  const unmapped = files.filter((file) => isSource(file) && !areasOf(file).length)
  chosen = [...new Set([...direct, ...mapped, ...(unmapped.length ? smoke : [])])]
  if (unmapped.length) {
    console.log(
      'Not in any area of docs/areas.json (running smoke; add them there):\n  ' +
        unmapped.join('\n  ')
    )
  }
  console.log('Changed files:', files.length, '-> tests:', chosen.join(', ') || '(none)')
} else if (words.length) chosen = all.filter((name) => words.some((word) => name.includes(word)))
else chosen = all

// Test runs leave their working folders in .test-output. When everything passes the new ones are removed again;
// after a failure they stay, because they hold the screenshots and data needed to see what went wrong.
const outputDir = '.test-output'
const existing = new Set(existsSync(outputDir) ? readdirSync(outputDir) : [])
const files = all.filter((name) => chosen.includes(name))
const jobs =
  repeat > 1 || files.length <= 1
    ? 1
    : Math.max(1, Math.min(8, Number.isFinite(requestedJobs) ? Math.floor(requestedJobs) : 2))
const results = []
// Native drag and drop and window focus make a few tests sensitive to the machine being used at the same time, so a
// failure is run once more; a pass on the second run is reported as flaky instead of hiding the first failure.
// A test that takes much longer than it ever did is stuck, usually on a prompt nobody answers: it is stopped, reported
// with the place it waits at and not run again (R-650). UI_TEST_TIMEOUT sets the seconds for every test.
const fixed = Number(process.env.UI_TEST_TIMEOUT) || undefined
const limits = { least: 60, unknown: 240 }
const execute = async (name, workerId = 0) => {
  const run = await runTest({
    args: [`tests/${name}.ts`],
    env: { UI_TEST_WORKER: String(workerId) },
    limit: fixed ?? limitFor(name, limits),
  })
  if (run.status === 0) remember(name, run.quiet)
  if (verbose) console.log(`--- ${name} output ---\n` + plain(run.output).trimEnd())
  return run
}

const wallStart = Date.now()
const tested = snapshot()
// R-654: the first start after a build is slow; it happens here once instead of inside the tests that run first.
if (files.length) {
  const warm = await runTest({ args: ['tests/support/warm-up.ts'], limit: 90 })
  if (warm.status === 0) console.log(plain(warm.output).trim().split('\n').at(-1))
  else {
    console.log(
      'Starting the app once beforehand failed; the tests run anyway:\n' +
        (warm.stuck ? `  ${warm.stuck}\n` : '') +
        plain(warm.output).trim().split('\n').slice(-8).join('\n')
    )
  }
}
// Repeat mode: every run counts, nothing is retried, so the pass count shows how flaky a test really is.
for (const name of repeat > 1 ? files : []) {
  const started = Date.now()
  let passed = 0
  let firstFailure
  for (let round = 1; round <= repeat; round++) {
    const run = await execute(name, 0)
    const verdict = run.status === 0 ? 'PASS' : run.stuck ? 'STUCK' : 'FAIL'
    console.log(`  ${name} run ${round}/${repeat}: ${verdict}`)
    if (run.status === 0) passed++
    else firstFailure ??= failureSummary(run.output, name)
  }
  const seconds = Math.round((Date.now() - started) / 1000)
  results.push({ name, ok: passed === repeat, seconds, flaky: false })
  console.log(
    `${passed === repeat ? 'PASS' : 'FAIL'} ${name}: ${passed}/${repeat} runs passed (${seconds}s)`
  )
  if (firstFailure) console.log('First failure:\n' + firstFailure)
}

if (repeat === 1 && files.length) {
  if (jobs > 1) console.log(`Running ${files.length} UI tests with ${jobs} parallel workers.`)
  // R-715: with sound playing in several windows at once their pages stop answering for seconds to minutes (also in
  // 0.45), so only one of these tests runs at a time. They start first, or they would be left over.
  const sounds = (name) => /^(audio|podcast|video|media|shortcuts)-/.test(name)
  const queue = [...files.filter(sounds), ...files.filter((name) => !sounds(name))]
  let sounding = false
  const take = () => {
    const at = queue.findIndex((name) => !sounding || !sounds(name))
    return at < 0 ? undefined : queue.splice(at, 1)[0]
  }
  const runWorker = async (workerId) => {
    for (;;) {
      // Nothing for this worker: the one with the sound goes on with what is left.
      const name = take()
      if (!name) return
      if (sounds(name)) sounding = true
      const started = Date.now()
      let run = await execute(name, workerId)
      let flaky = false
      // A window that did not open was tried again already (tests/support/tauri.ts).
      const noWindow = run.output.includes('did not open its window:')
      if (run.status !== 0 && !run.stuck && !noWindow) {
        const first = run
        run = await execute(name, workerId)
        if (run.status === 0) {
          flaky = true
          console.log('First run failed:\n' + failureSummary(first.output, name))
        }
      }
      if (sounds(name)) sounding = false
      const seconds = Math.round((Date.now() - started) / 1000)
      results.push({ name, ok: run.status === 0, seconds, flaky })
      const verdict = run.status === 0 ? (flaky ? 'FLAKY' : 'PASS') : run.stuck ? 'STUCK' : 'FAIL'
      console.log(`${verdict} ${name} (${seconds}s)`)
      if (run.status !== 0) {
        console.log((run.stuck ? `  ${run.stuck}\n` : '') + failureSummary(run.output, name))
      }
    }
  }
  await Promise.all(Array.from({ length: jobs }, (_, id) => runWorker(id + 1)))
}

const wallSeconds = Math.round((Date.now() - wallStart) / 1000)
const failed = results.filter((r) => !r.ok)
mkdirSync('.test-output', { recursive: true })
writeFileSync(lastFailed, JSON.stringify(failed.map((r) => r.name)))
saveTimes()
if (repeat === 1) {
  const kind = args.includes('--changed')
    ? 'changed'
    : files.length === all.length
      ? 'all'
      : undefined
  settle(kind, tested, results)
}
stopStrayWindows()
removeProfiles()
if (results.some((r) => r.flaky)) {
  console.log(
    'Passed only on the second run:',
    results
      .filter((r) => r.flaky)
      .map((r) => r.name)
      .join(', ')
  )
}
const sumSeconds = results.reduce((a, r) => a + r.seconds, 0)
console.log(
  `${results.length - failed.length}/${results.length} passed in ${wallSeconds}s` +
    (jobs > 1 ? ` (sum ${sumSeconds}s, jobs=${jobs})` : '')
)
if (!failed.length && existsSync(outputDir)) {
  for (const entry of readdirSync(outputDir)) {
    if (!existing.has(entry) && entry !== 'fixtures' && !entry.startsWith('last-failed')) {
      try {
        rmSync(join(outputDir, entry), { recursive: true, force: true })
      } catch {
        // A folder still held by a process is left for the next `pnpm clean:test`.
      }
    }
  }
}
process.exit(failed.length ? 1 : 0)
