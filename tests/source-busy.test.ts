import assert from 'node:assert/strict'
import { test } from 'node:test'

import { metadata, searchSources, setWaits } from './support/network'
import { SourceError } from './support/rust-core'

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

test('R-461, R-671: still busy after 3 retries (4 attempts), it says so instead of "cannot connect"', async () => {
  assert.deepEqual(await ask(steam, () => reply(429)), { calls: 4, kind: 'busy', title: undefined })
  // Succeeds on the 3rd attempt after two 503 responses.
  assert.deepEqual(
    await ask(
      steam,
      () => reply(503),
      () => reply(429),
      ok
    ),
    {
      calls: 3,
      kind: undefined,
      title: 'Portal 2',
    }
  )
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
})

test('R-831: an overloaded MusicBrainz is asked again and again, not only 3 times more', async () => {
  let calls = 0
  let free = 10
  const busy = (async () => {
    calls++
    if (calls < free) return reply(503, { 'Retry-After': '0.001' })
    return new Response(JSON.stringify({ 'release-groups': [] }))
  }) as typeof fetch
  const found = await searchSources('Album', busy, [], { sources: ['musicbrainz'] })
  assert.equal(calls, 10)
  assert.deepEqual(found.failedSources, [])

  free = Infinity
  calls = 0
  const result = await searchSources('Another album', busy, [], { sources: ['musicbrainz'] })
  assert.equal(calls, 15, 'and it ends')
  assert.deepEqual(result.failedSources, ['musicbrainz'])
  assert.match(result.failedReasons.musicbrainz ?? '', /^busy/)
})

test('R-671: long rate-limit headers trigger per-host cooldown, and repeated search/preview hits cache', async () => {
  let calls = 0
  const limited = (async () => {
    calls++
    return reply(429, { 'X-RateLimit-Retry-After': '30' })
  }) as typeof fetch
  await assert.rejects(
    metadata(steam, limited),
    (err: unknown) =>
      err instanceof SourceError &&
      err.kind === 'busy' &&
      typeof err.retryAfterSec === 'number' &&
      err.retryAfterSec > 0 &&
      err.retryAfterSec <= 30
  )
  assert.equal(calls, 1, 'long rate-limit header fails fast without sleeping')
  // Passing the same fetcher preserves cooldown across calls: 0 extra network requests.
  await assert.rejects(
    metadata(steam, limited),
    (err: unknown) =>
      err instanceof SourceError && err.kind === 'busy' && typeof err.retryAfterSec === 'number'
  )
  assert.equal(calls, 1, 'host in cooldown fails immediately without hitting network')

  // Search and preview caching (passing the same fetcher keeps cache warm).
  let hits = 0
  const cachedFetch = (async (input: RequestInfo | URL) => {
    hits++
    const url = String(input)
    if (url.includes('storesearch')) {
      return new Response(JSON.stringify({ items: [{ id: 620, name: 'Portal 2' }] }))
    }
    return ok()
  }) as typeof fetch
  const s1 = await searchSources('Portal', cachedFetch, [], { sources: ['steam'] })
  const s2 = await searchSources('Portal', cachedFetch, [], { sources: ['steam'] })
  assert.equal(s1.candidates.length, 1)
  assert.equal(s2.candidates.length, 1)
  assert.equal(hits, 1, 'second identical search hits memory cache')

  const p1 = await metadata(steam, cachedFetch)
  const p2 = await metadata(steam, cachedFetch)
  assert.equal(p1.preview.title, 'Portal 2')
  assert.equal(p2.preview.title, 'Portal 2')
  assert.equal(hits, 2, 'second identical preview hits memory cache')
})
