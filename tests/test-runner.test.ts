import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

// @ts-expect-error - a plain .mjs tooling module without type declarations
import { byLength, limitFor, runTest } from '../scripts/test-process.mjs'
// @ts-expect-error - a plain .mjs tooling module without type declarations
import { stillLeft } from '../scripts/ui-passed.mjs'
import { readDamaged } from './support/damage'
import { testFolder } from './support/workspace'

// A test file of its own, inside tests/ because only places in src/ and tests/ are reported.
async function stuckFile(t: { after: (fn: () => Promise<void>) => void }, body: string) {
  const folder = await fs.mkdtemp(path.resolve('tests', 'stuck-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const file = path.join(folder, 'stuck.ts')
  await fs.writeFile(file, body)
  return path.relative('.', file)
}

const reporters = [
  '--test-reporter=spec',
  '--test-reporter-destination=stdout',
  '--test-reporter=./scripts/test-events.mjs',
  '--test-reporter-destination=stderr',
]

test('R-650: a test that waits for ever is stopped and says which test and which line', async (t) => {
  const file = await stuckFile(
    t,
    `import { test } from 'node:test'
test('ends', () => {})
test('waits', async () => {
  for (;;) {
    await new Promise((done) => setTimeout(done, 20))
  }
})
`
  )
  const run = await runTest({ args: [...reporters, file], limit: 3 })
  assert.equal(run.status, null)
  assert.match(run.stuck!, /Test: waits \(line 3\)/)
  assert.match(run.stuck!, /stuck\.ts:5/)
})

test('R-650: a loop that never lets go is stopped too, and a good test is left alone', async (t) => {
  const loop = await stuckFile(t, 'for (;;);\n')
  assert.match((await runTest({ args: [loop], limit: 2 })).stuck!, /busy in a loop/)
  const good = await stuckFile(t, "console.log('done')\n")
  const run = await runTest({ args: [good], limit: 20 })
  assert.deepEqual([run.status, run.stuck, run.output.trim()], [0, undefined, 'done'])
})

test('R-650: the limit follows how long a file usually takes', () => {
  const bounds = { least: 30, unknown: 60 }
  assert.equal(limitFor('new', bounds, {}), 60)
  assert.equal(limitFor('quick', bounds, { quick: [1, 2] }), 30)
  assert.equal(limitFor('slow', bounds, { slow: [10, 25, 12] }), 75)
})

test('R-804: the longest test starts first, a new one before all', () => {
  const known = { 'length of short': [3], 'length of long': [90], short: [40] }
  assert.deepEqual(byLength(['short', 'long', 'new'], known), ['new', 'long', 'short'])
})

test('R-652: a state counts as passed only when every test that failed on it has passed', () => {
  const result = (name: string, ok: boolean) => ({ name, ok })
  const left = stillLeft(undefined, true, [
    result('a', false),
    result('b', false),
    result('c', true),
  ])
  assert.deepEqual(left, ['a', 'b'])
  assert.deepEqual(stillLeft(left, false, [result('a', true)]), ['b'], 'b was not run again')
  assert.deepEqual(stillLeft(['b'], false, [result('b', false)]), ['b'])
  assert.deepEqual(stillLeft(['b'], false, [result('b', true)]), [])
  assert.equal(stillLeft(undefined, false, [result('a', true)]), undefined, 'nothing is open')
})

test('R-653: a reader that hangs on a damaged file is reported, and a long test that goes on is not stuck', async (t) => {
  const root = await testFolder(t, 'damage')
  const good = path.join(root, 'good.bin')
  await fs.writeFile(good, 'good')
  await assert.rejects(
    readDamaged([good], root, { copies: 1, seconds: 1 }, () => new Promise(() => {})),
    /copy 0 \(seed 1\) is not read within 1 s/
  )
  const slow = await stuckFile(
    t,
    `for (let n = 0; n < 5; n++) {
  await new Promise((done) => setTimeout(done, 1000))
  process.send!({ progress: true })
}
`
  )
  assert.equal((await runTest({ args: [slow], limit: 4 })).stuck, undefined)
})
