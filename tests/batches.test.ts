import assert from 'node:assert/strict'
import test from 'node:test'

import { readBatches } from '../src/ui/common/batches'

type Batch = { names: string[]; nextCursor?: string }

// A backend that answers when it is told to.
function setup(batches: Record<string, Batch | Error>) {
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
