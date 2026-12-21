// Asks the old and the present program the same questions and shows where the answers differ (R-653), for a part that is
// written anew in Rust.
//   node scripts/compare-old.mjs <script.ts> [--ref <commit>] [script arguments]     (default ref: HEAD)
// The script is run in both, in the folder of that version, and gets the file for its answers first. It writes one JSON
// object there, question → answer; what it prints (times, say) is shown. It imports the program relative to the folder
// it is run in: import(pathToFileURL(path.resolve('src/backend/x.ts')).href). Keep such scripts out of the repository.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const root = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const refAt = args.indexOf('--ref')
const ref = refAt >= 0 ? args.splice(refAt, 2)[1] : 'HEAD'
const script = args.shift()
if (!script) {
  console.error(
    'Usage: node scripts/compare-old.mjs <script.ts> [--ref <commit>] [script arguments]'
  )
  process.exit(2)
}
const SHOWN = 10
const out = path.join(root, '.test-output')
const old = path.join(out, 'compare-' + Date.now())
// Compiled crates of the old version are kept between runs.
const target = path.join(root, '.output', 'compare-old')
const links = { node_modules: path.join(root, 'node_modules'), 'src-tauri/target': target }

function run(command, commandArgs, options = {}) {
  const done = spawnSync(command, commandArgs, { stdio: 'inherit', ...options })
  if (done.status !== 0) throw new Error(`${command} ${commandArgs[0]} failed`)
}

function answers(folder, name) {
  const file = path.join(out, `answers-${name}.json`)
  run(
    'cargo',
    ['build', '--quiet', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '-p', 'morph-core'],
    {
      cwd: folder,
    }
  )
  console.log(`--- ${name} ---`)
  const hooks = pathToFileURL(path.join(root, 'scripts/node-ts-hooks.mjs')).href
  const options = ['--experimental-transform-types', '--no-warnings', '--import', hooks]
  run(process.execPath, [...options, path.resolve(script), file, ...args], {
    cwd: folder,
    timeout: 10 * 60 * 1000,
  })
  return JSON.parse(readFileSync(file, 'utf8'))
}

// The links go before the worktree, so deleting it can never reach the real folders.
function cleanUp() {
  for (const name of [...Object.keys(links), ...(renamed ? ['src-tauri'] : [])]) {
    const link = path.join(old, name)
    for (const remove of [unlinkSync, rmdirSync]) {
      try {
        remove(link)
      } catch {
        // Not made, or removed already.
      }
    }
    if (existsSync(link)) throw new Error(`${link} is still there; remove ${old} by hand`)
  }
  spawnSync('git', ['worktree', 'remove', '--force', old], { cwd: root })
  spawnSync('git', ['worktree', 'prune'], { cwd: root })
}

// Versions before R-685 keep the program in rust/; a link gives it today's name.
let renamed = false
let code = 1
try {
  mkdirSync(target, { recursive: true })
  run('git', ['worktree', 'add', '--quiet', '--detach', old, ref], { cwd: root })
  if (!existsSync(path.join(old, 'src-tauri'))) {
    symlinkSync(path.join(old, 'rust'), path.join(old, 'src-tauri'), 'junction')
    renamed = true
  }
  for (const [name, real] of Object.entries(links)) {
    symlinkSync(real, path.join(old, name), 'junction')
  }
  const before = answers(old, 'old')
  const now = answers(root, 'new')
  const questions = [...new Set([...Object.keys(before), ...Object.keys(now)])]
  const different = questions.filter(
    (question) => !isDeepStrictEqual(before[question], now[question])
  )
  const short = (answer) => (JSON.stringify(answer) ?? '(no answer)').slice(0, 300)
  for (const question of different.slice(0, SHOWN)) {
    console.log(`${question}\n  old: ${short(before[question])}\n  new: ${short(now[question])}`)
  }
  console.log(
    `${questions.length} answers compared, ${different.length} different` +
      (different.length > SHOWN ? ` (${SHOWN} shown; all in .test-output/answers-*.json)` : '')
  )
  code = different.length ? 1 : 0
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
} finally {
  cleanUp()
}
process.exit(code)
