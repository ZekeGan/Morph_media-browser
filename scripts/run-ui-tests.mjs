// Runs Electron UI tests (tests/*-ui.ts) against .output/app/ (rebuilt automatically when missing or older than the sources).
//   node scripts/run-ui-tests.mjs                 every UI test (parallel, default 2 workers)
//   node scripts/run-ui-tests.mjs --jobs 2        override worker count (also UI_TEST_JOBS; 1 for serial)
//   node scripts/run-ui-tests.mjs --tauri …        the same tests on the Tauri version (R-629; not every test can yet)
//   node scripts/run-ui-tests.mjs --smoke         the fast core set (~1 min)
//   node scripts/run-ui-tests.mjs --changed       tests mapped from files changed vs origin/main (+ working tree)
//   node scripts/run-ui-tests.mjs --failed        only what failed in the last run (with --tauri: of the Tauri version)
//   node scripts/run-ui-tests.mjs video media     tests whose file name contains any of the words
//   node scripts/run-ui-tests.mjs game --repeat 8 run each chosen test 8 times (no retry) to measure flakiness;
//                                                 always use this instead of looping `tsx tests/x-ui.ts` by hand,
//                                                 so every run keeps the timeout and the stray-Electron cleanup
//   node scripts/run-ui-tests.mjs novel --verbose also show everything the tests print (console.log while debugging)
// The output stays short: the build says only that it ran (its full output only when it fails), and a failed test
// shows its error, the line of the test it stopped at and where its screenshots are, not the whole log.
import { spawn, spawnSync } from 'node:child_process'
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
import { failureSummary, plain } from './test-report.mjs'

// Leftovers older than a day (failure artifacts, old screenshots) are pruned on every start.
spawnSync(process.execPath, ['scripts/clean-test-output.mjs', '--older-than', '24'], {
  stdio: 'inherit',
})

// Fast set that exercises navigation, the right panel, settings, the editor and the media browser.
// Which UI tests cover which source files lives in docs/areas.json (one registry for tests, docs and stale checks).
const git = (...args) =>
  spawnSync('git', args, { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
const all = readdirSync('tests')
  .filter((name) => name.endsWith('-ui.ts'))
  .map((name) => name.replace(/\.ts$/, ''))
  .sort()

// An Electron left over from an interrupted run can make the next run hang. Only test windows are stopped: Electron
// from this project's node_modules that Playwright started (its command line carries --remote-debugging-port=0),
// with their helper processes. `pnpm dev`'s window and other Electron-based programs are left alone (R-456).
function stopStrayElectron() {
  if (process.platform !== 'win32') return
  const script = [
    '$root = $env:PROJECT_MODULES',
    '$all = @(Get-CimInstance Win32_Process -Filter "Name=\'electron.exe\'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root) })',
    "$tests = @($all | Where-Object { $_.CommandLine -like '*--remote-debugging-port=0*' } | ForEach-Object { $_.ProcessId })",
    // The Tauri version: its WebView2 profile is in the folder of test profiles.
    `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -like '*\\morph-test-webview\\*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { Stop-Process -Id $_.ParentProcessId, $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    '$all | Where-Object { $tests -contains $_.ProcessId -or $tests -contains $_.ParentProcessId } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
  ].join('; ')
  spawnSync('powershell', ['-NoProfile', '-Command', script], {
    env: { ...process.env, PROJECT_MODULES: resolve('node_modules') },
    stdio: 'ignore',
  })
}

// Where tests/support/tauri.ts puts the WebView2 profiles of the Tauri version.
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

stopStrayElectron()
removeProfiles()

// The tests launch `electron .` against .output/app/, so a build older than its sources shows the old UI. Rebuild first when
// .output/app/ is missing or any source/config file is newer than the build output.
function newestMtime(path) {
  if (!existsSync(path)) return 0
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.mtimeMs
  return readdirSync(path).reduce(
    (latest, name) => Math.max(latest, newestMtime(join(path, name))),
    0
  )
}

// R-629: the Tauri version carries the same renderer and backend inside rust/target, so it is rebuilt the same way.
const tauri = process.argv.includes('--tauri')
if (tauri) {
  const exe = 'rust/target/release/morph.exe'
  const inputs = [
    'src',
    'rust/src',
    'rust/adapter.js',
    'rust/capabilities',
    'rust/Cargo.toml',
    'rust/tauri.conf.json',
    'scripts/prepare-tauri.mjs',
    'package.json',
  ]
  if (inputs.some((path) => newestMtime(path) > newestMtime(exe))) {
    console.log('The Tauri build is older than the sources; building it first (2 to 5 minutes).')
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
  }
}

const buildInputs = ['src', 'electron.vite.config.ts', 'package.json', 'tsconfig.json']
const built = '.output/app'
const builtAt =
  newestMtime(built + '/main') && newestMtime(built + '/renderer') ? newestMtime(built) : 0
if (!tauri && (!builtAt || buildInputs.some((path) => newestMtime(path) > builtAt))) {
  console.log(
    `Build is ${builtAt ? 'older than the sources' : 'missing'}; running typecheck and build first.`
  )
  const started = Date.now()
  const tscBin = resolve('node_modules/typescript/bin/tsc')
  const viteBin = resolve('node_modules/electron-vite/bin/electron-vite.js')
  let build = spawnSync(process.execPath, [tscBin, '--noEmit'], { encoding: 'utf8' })
  if (build.status === 0) {
    build = spawnSync(process.execPath, [viteBin, 'build'], { encoding: 'utf8' })
  }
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
if (!tauri) console.log('Build time:', new Date(newestMtime(built)).toLocaleString())

// Kills only one timed-out test's own process tree (tsx + its Electron + helpers), leaving sibling parallel tests intact (R-582).
function killProcessTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already exited
      }
    }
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
const lastFailed = resolve('.test-output', `last-failed-${tauri ? 'tauri' : 'electron'}.json`)
let chosen
if (args.includes('--smoke')) chosen = smoke
else if (args.includes('--failed')) {
  chosen = existsSync(lastFailed) ? JSON.parse(readFileSync(lastFailed, 'utf8')) : []
  console.log('Failed in the last run:', chosen.join(', ') || '(none)')
} else if (args.includes('--changed')) {
  const files = [
    ...new Set([
      ...git('diff', '--name-only', 'origin/main'),
      ...git('ls-files', '--others', '--exclude-standard'),
    ]),
  ]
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
// A test that has not finished in UI_TEST_TIMEOUT seconds (default 240; the slowest normally takes under a minute)
// is stuck, usually on a prompt nobody answers: it is stopped, reported as TIMEOUT and not run again.
const limit = Number(process.env.UI_TEST_TIMEOUT || 240) * 1000
const tsHook = './scripts/node-ts-hooks.mjs'
const execute = (name, workerId = 0) =>
  new Promise((resolveRun) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const child = spawn(
      process.execPath,
      ['--experimental-transform-types', '--import', tsHook, `tests/${name}.ts`],
      {
        env: {
          ...process.env,
          UI_TEST_WORKER: String(workerId),
          MORPH_UI_HOST: tauri ? 'tauri' : '',
        },
        detached: process.platform !== 'win32',
      }
    )
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child.pid)
    }, limit)
    child.on('close', (status) => {
      clearTimeout(timer)
      const output = { status: timedOut ? null : status, stdout, stderr, timedOut }
      if (verbose) {
        console.log(`--- ${name} output ---\n` + plain(output.stdout + output.stderr).trimEnd())
      }
      resolveRun(output)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveRun({ status: 1, stdout, stderr: stderr + '\n' + String(error), timedOut })
    })
  })

const wallStart = Date.now()
// Repeat mode: every run counts, nothing is retried, so the pass count shows how flaky a test really is.
for (const name of repeat > 1 ? files : []) {
  const started = Date.now()
  let passed = 0
  let firstFailure
  for (let round = 1; round <= repeat; round++) {
    const run = await execute(name, 0)
    const verdict = run.status === 0 ? 'PASS' : run.timedOut ? 'TIMEOUT' : 'FAIL'
    console.log(`  ${name} run ${round}/${repeat}: ${verdict}`)
    if (run.status === 0) passed++
    else firstFailure ??= failureSummary(run.stdout + run.stderr, name)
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
  let nextIndex = 0
  const runWorker = async (workerId) => {
    while (nextIndex < files.length) {
      const name = files[nextIndex++]
      const started = Date.now()
      let run = await execute(name, workerId)
      let flaky = false
      // A window that did not open was tried again already (tests/support/tauri.ts).
      const noWindow = (run.stdout + run.stderr).includes('did not open its window:')
      if (run.status !== 0 && !run.timedOut && !noWindow) {
        const first = run
        run = await execute(name, workerId)
        if (run.status === 0) {
          flaky = true
          console.log('First run failed:\n' + failureSummary(first.stdout + first.stderr, name))
        }
      }
      const seconds = Math.round((Date.now() - started) / 1000)
      results.push({ name, ok: run.status === 0, seconds, flaky })
      const verdict =
        run.status === 0 ? (flaky ? 'FLAKY' : 'PASS') : run.timedOut ? 'TIMEOUT' : 'FAIL'
      console.log(`${verdict} ${name} (${seconds}s)`)
      if (run.status !== 0) {
        console.log(
          run.timedOut
            ? `Stopped after ${limit / 1000}s (waiting on a prompt?). ` +
                failureSummary(run.stdout + run.stderr, name)
            : failureSummary(run.stdout + run.stderr, name)
        )
      }
    }
  }
  await Promise.all(Array.from({ length: jobs }, (_, id) => runWorker(id + 1)))
}

const wallSeconds = Math.round((Date.now() - wallStart) / 1000)
const failed = results.filter((r) => !r.ok)
mkdirSync('.test-output', { recursive: true })
writeFileSync(lastFailed, JSON.stringify(failed.map((r) => r.name)))
stopStrayElectron()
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
    if (!existing.has(entry) && entry !== 'fixtures' && !entry.startsWith('last-failed-')) {
      try {
        rmSync(join(outputDir, entry), { recursive: true, force: true })
      } catch {
        // A folder still held by a process is left for the next `pnpm clean:test`.
      }
    }
  }
}
process.exit(failed.length ? 1 : 0)
