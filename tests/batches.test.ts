import assert from 'node:assert/strict'
import test from 'node:test'

import { joinBatches, readBatches } from '../src/ui/common/batches'

type Batch = { names: string[]; nextCursor?: string }

// A backend that answers when it is told to.
function setup(batches: Record<string, Batch | Error>, readsOn?: () => boolean) {
  const seen: string[] = []
  const waiting: (() => void)[] = []
  const reader = readBatches<Batch>({
    ask: (cursor) =>
      new Promise((resolve, reject) => {
        seen.push(`ask ${cursor ?? 'first'}`)
        const answer = batches[cursor ?? 'first']!
        waiting.push(() => (answer instanceof Error ? reject(answer) : resolve(answer)))
      }),
    take: (batch, isFirst) => seen.push(`${isFirst ? 'first' : 'more'} ${batch.names.join(',')}`),
    loading: (isLoading) => seen.push(isLoading ? 'loading' : 'idle'),
    fail: (reason) => seen.push(`fail ${reason}`),
    expired: () => seen.push('expired'),
    readsOn,
  })
  const answer = async () => {
    waiting.shift()!()
    await new Promise((resolve) => setImmediate(resolve))
    return seen.splice(0)
  }
  return { reader, answer, seen }
}

const three = {
  first: { names: ['a'], nextCursor: '1' },
  '1': { names: ['b'], nextCursor: '2' },
  '2': { names: ['c'] },
}

test('R-805: batches come one at a time, or all once all are wanted', async () => {
  const { reader, answer, seen } = setup(three)
  reader.start()
  reader.more()
  assert.deepEqual(await answer(), ['loading', 'ask first', 'first a', 'idle'])
  reader.more()
  reader.more()
  assert.deepEqual(seen.splice(0), ['loading', 'ask 1'])
  reader.all()
  assert.deepEqual(await answer(), ['more b', 'ask 2'])
  assert.deepEqual(await answer(), ['more c', 'idle'])
  reader.more()
  reader.all()
  assert.deepEqual(seen, [])
})

test('R-805: what is asked for before the first batch is not lost, and nothing comes after stopping', async () => {
  const { reader, answer, seen } = setup(three)
  reader.start()
  reader.all()
  assert.deepEqual(await answer(), ['loading', 'ask first', 'first a', 'ask 1'])
  reader.stop()
  assert.deepEqual(await answer(), [])
  reader.more()
  assert.deepEqual(seen, [])
})

test('R-805: an expired list is read again; any other failure is shown and may be tried again', async () => {
  const expired = setup({ ...three, '1': new Error('資料夾內容已過期') })
  expired.reader.start()
  await expired.answer()
  expired.reader.more()
  assert.deepEqual(await expired.answer(), ['loading', 'ask 1', 'expired', 'idle'])
  expired.reader.more()
  assert.deepEqual(expired.seen, [])

  const failing = setup({ ...three, '1': new Error('disk') })
  failing.reader.start()
  await failing.answer()
  failing.reader.more()
  assert.deepEqual(await failing.answer(), ['loading', 'ask 1', 'fail Error: disk', 'idle'])
  failing.reader.more()
  assert.deepEqual(failing.seen, ['loading', 'ask 1'])
})

test('R-813: reading goes on by itself while it is behind the list shown, then waits again', async () => {
  let isBehind = true
  const { reader, answer } = setup(three, () => isBehind)
  reader.start()
  assert.deepEqual(await answer(), ['loading', 'ask first', 'first a', 'ask 1'])
  isBehind = false
  assert.deepEqual(await answer(), ['more b', 'idle'])
})

type Listed = {
  entries: { id: string; size: number }[]
  notices: string[]
  nextCursor?: string
}

const listed = (ids: string, nextCursor?: string, size = 1): Listed => ({
  entries: [...ids].map((id) => ({ id, size })),
  notices: [],
  ...(nextCursor ? { nextCursor } : {}),
})
const idsOf = (list?: Listed) => list?.entries.map((entry) => entry.id).join('')
const join = (shown?: Listed) =>
  joinBatches<Listed['entries'][number], Listed>(shown, (entry) => entry.id)

test('R-813: a first reading shows every batch as it comes', () => {
  const reading = join()
  assert.equal(reading.isBehind(), false)
  assert.equal(idsOf(reading.add(listed('ab', '1'))), 'ab')
  const all = reading.add(listed('cd'))
  assert.equal(idsOf(all), 'abcd')
  assert.equal(all?.nextCursor, undefined)
})

test('R-813: read again, the shown list stays until as much was read, and is the same one when nothing changed', () => {
  const shown = listed('abcd', 'old')
  const reading = join(shown)
  assert.equal(reading.isBehind(), true)
  assert.equal(reading.add(listed('ab', '1')), undefined)
  assert.equal(reading.isBehind(), true)
  const again = reading.add(listed('cd', '2'))
  assert.equal(again?.entries, shown.entries, 'nothing is drawn again')
  assert.equal(again?.nextCursor, '2', 'and it goes on from the new reading')
  assert.equal(reading.isBehind(), false)
  assert.equal(idsOf(reading.add(listed('ef'))), 'abcdef')
})

test('R-813: added, removed, changed and moved files are right once it was read again', () => {
  const shown = listed('abcd')
  // Fewer files than before: the end of the reading is enough.
  const fewer = join(shown)
  assert.equal(fewer.add(listed('a', '1')), undefined)
  assert.equal(idsOf(fewer.add(listed('c'))), 'ac')
  assert.equal(idsOf(join(shown).add(listed(''))), '', 'an emptied folder is empty')
  // One more, the others in another order.
  const other = join(shown).add(listed('dxcba'))!
  assert.equal(idsOf(other), 'dxcba')
  assert.equal(other.entries[0], shown.entries[3], 'what did not change keeps its object')
  // The same name with other content.
  const edited = join(shown).add(listed('abcd', undefined, 2))!
  assert.deepEqual(
    edited.entries.map((entry) => entry.size),
    [2, 2, 2, 2]
  )
})
