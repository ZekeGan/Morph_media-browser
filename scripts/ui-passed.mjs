// Which state of the sources passed the UI tests, so that `--changed` tests what changed since then and not the whole
// branch again (R-652). Kept on this computer only: as git refs, which are never pushed,
//   refs/morph/ui-passed   every test passed, or passed for everything that changed since such a state
//   refs/morph/ui-tested   the last such run, when tests failed in it
//   refs/morph/ui-all      every test was run and passed
// and the tests that still have to pass for ui-tested to count as passed.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const leftFile = path.resolve('node_modules/.cache/morph/ui-left.json')
const run = (...args) => spawnSync('git', args, { encoding: 'utf8' })
const lines = (...args) =>
  run(...args)
    .stdout.split('\n')
    .filter(Boolean)
const exists = (ref) => run('rev-parse', '--verify', '--quiet', ref).status === 0
const set = (name, commit) => run('update-ref', 'refs/morph/' + name, commit)

// The sources as they are now, with changes not committed yet. A new file that git does not know is not in it and
// counts as changed the next time as well. Undefined when git cannot tell (another git holds the index): then nothing
// is recorded, rather than a state that was not the one tested.
export function snapshot() {
  const made = run('stash', 'create')
  if (made.status === 0) return made.stdout.trim() || lines('rev-parse', 'HEAD')[0]
  console.log('This run will not be recorded as passed: ' + made.stderr.trim().split('\n')[0])
  return undefined
}

export function changedSince() {
  const base = ['refs/morph/ui-passed', 'origin/main'].find(exists) ?? 'HEAD'
  const since = exists('refs/morph/ui-all')
    ? lines('rev-list', '--count', 'HEAD', '--not', 'refs/morph/ui-all')[0] + ' commits ago'
    : 'not recorded yet'
  console.log(`Compared with ${base}; all UI tests passed: ${since}.`)
  return [
    ...new Set([
      ...lines('diff', '--name-only', base),
      ...lines('ls-files', '--others', '--exclude-standard'),
    ]),
  ]
}

// The tests still to pass after a run. left: those before it, or undefined when nothing is open. whole: the run was
// meant for a state (every test, or those of what changed), not a few tests by name.
export function stillLeft(left, whole, results) {
  const failed = results.filter((test) => !test.ok).map((test) => test.name)
  if (whole) return failed
  const passed = new Set(results.filter((test) => test.ok).map((test) => test.name))
  return left?.filter((name) => !passed.has(name))
}

function readLeft() {
  try {
    return JSON.parse(readFileSync(leftFile, 'utf8'))
  } catch {
    // Nothing is open.
    return undefined
  }
}

// kind: 'all', 'changed', or undefined for tests chosen by name.
export function settle(kind, commit, results) {
  if (!commit) return
  const before = readLeft()
  const left = stillLeft(before, !!kind, results)
  if (!left) return
  // What was repaired since that run counts as changed the next time.
  if (kind) set('ui-tested', commit)
  if (!left.length) set('ui-passed', 'refs/morph/ui-tested')
  if (!left.length && kind === 'all') set('ui-all', commit)
  mkdirSync(path.dirname(leftFile), { recursive: true })
  writeFileSync(leftFile, JSON.stringify(left.length ? left : null))
}
