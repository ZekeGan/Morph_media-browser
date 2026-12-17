import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SourceError } from '../src/backend/sources'
import { metadata, searchSources, setWaits } from './support/network'

// R-461: a site that refuses too many requests (429, or 503 as MusicBrainz answers it) is asked once more after the
// wait it gives; a reply that does not come in time is "slow". Both used to read as "cannot connect". The waits are
// short here (./support/network.ts); that a wait outlasting the time limit is still "busy" is tested in Rust (net.rs).
const steam = 'https://store.steampowered.com/app/620/'
const game = { 620: { success: true, data: { steam_appid: 620, name: 'Portal 2' } } }
const ok = () => new Response(JSON.stringify(game))
const reply = (status: number, headers: Record<string, string> = {}) =>
  new Response('', { status, headers })

// Asks for a page whose website gives these answers one after the other (the last one for ever).
async function ask(address: string, ...answers: (() => Response)[]) {
  let calls = 0
  const fetcher = (async () => answers[Math.min(calls++, answers.length - 1)]()) as typeof fetch
  const result = await metadata(address, fetcher).catch((error: unknown) => error)
  const kind = result instanceof SourceError ? result.kind : undefined
  return { calls, kind, title: kind ? undefined : (result as { preview: any }).preview.title }
}

const dropped = () => {
  throw new TypeError('fetch failed')
}

test('R-461: a busy site is asked once more and its answer used', async () => {
  const { calls, title } = await ask(steam, () => reply(503, { 'Retry-After': '0' }), ok)
  assert.equal(calls, 2)
  assert.equal(title, 'Portal 2')
})

test('R-461: still busy after the second try, it says so instead of "cannot connect"', async () => {
  assert.deepEqual(await ask(steam, () => reply(429)), { calls: 2, kind: 'busy', title: undefined })
  // Other errors are not asked again.
  assert.deepEqual(await ask(steam, () => reply(500)), {
    calls: 1,
    kind: 'offline',
    title: undefined,
  })
})

test('R-461: running out of time is "slow", a refused connection "offline"', async () => {
  const late = () => {
    throw new DOMException('late', 'TimeoutError')
  }
  assert.equal((await ask(steam, late)).kind, 'slow')
  assert.equal((await ask(steam, dropped)).kind, 'offline')
})

test('R-461: a MusicBrainz name search and a preview request wait their turn, one a second', async (t) => {
  await setWaits({ pace: 150 })
  t.after(() => setWaits())
  const times: number[] = []
  const id = '9aed24f5-4293-4c5b-a7c9-1027c8d9d608'
  const fetcher = (async (input: RequestInfo | URL) => {
    times.push(Date.now())
    assert.equal(new URL(String(input)).hostname, 'musicbrainz.org')
    return new Response(JSON.stringify({ id, name: 'Artist', 'release-groups': [] }))
  }) as typeof fetch
  // A preview's request and a search sent at the same moment.
  await Promise.all([
    metadata('https://musicbrainz.org/artist/' + id, fetcher),
    searchSources('Album', fetcher, [], { sources: ['musicbrainz'] }),
  ])
  assert.equal(times.length, 2)
  assert.ok(times[1] - times[0] >= 140, 'the second waited for the first: ' + (times[1] - times[0]))
})

test('R-570: GET retries once on dropped connection or 502/504; POST does not retry', async () => {
  assert.deepEqual(await ask(steam, dropped, ok), { calls: 2, kind: undefined, title: 'Portal 2' })
  assert.equal((await ask(steam, () => reply(502), ok)).calls, 2)
  assert.deepEqual(await ask('https://vndb.org/v97', dropped), {
    calls: 1,
    kind: 'offline',
    title: undefined,
  })

  let calls = 0
  const busy = (async () => {
    calls++
    return reply(503)
  }) as typeof fetch
  const result = await searchSources('Album', busy, [], { sources: ['musicbrainz'] })
  assert.equal(calls, 2)
  assert.deepEqual(result.failedSources, ['musicbrainz'])
  assert.equal(result.failedReasons.musicbrainz, 'busy')
})
