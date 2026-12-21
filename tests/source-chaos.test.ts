// R-679: universal source chaos & contract suite. Automatically covers every registered searchable source (19) and
// preview source (27) against malformed payloads, adversarial inputs, malicious redirects, hostile rate-limit headers,
// oversized responses, concurrent paced bursts, and keyed/language cache isolation.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  type MetadataSourceId,
  metadataSources,
  searchableSources,
  sourceForUrl,
} from '../src/shared/sources'

import { metadata, searchSources, setNetwork, setWaits } from './support/network'
import { SourceError } from './support/rust-core'

const allKeys = async () => ({
  token: 'test-token',
  apiKey: 'test-key',
  login: 'test-user',
})

const previewSamples: Record<MetadataSourceId, string> = {
  eh: 'https://e-hentai.org/g/618395/0439fa3666/',
  exh: 'https://exhentai.org/g/618395/0439fa3666/',
  hitomi: 'https://hitomi.la/reader/1867432.html',
  nhentai: 'https://nhentai.net/g/177013/',
  bangumi: 'https://bgm.tv/subject/253',
  anilist: 'https://anilist.co/anime/1/',
  dlsite: 'https://www.dlsite.com/maniax/work/=/product_id/RJ01017217.html',
  steam: 'https://store.steampowered.com/app/620/',
  vndb: 'https://vndb.org/v17',
  itch: 'https://maddymakesgamesinc.itch.io/celesteclassic',
  musicbrainz: 'https://musicbrainz.org/release-group/11111111-2222-3333-4444-000000000001',
  openlibrary: 'https://openlibrary.org/works/OL45804W',
  pixiv: 'https://www.pixiv.net/artworks/20',
  commons: 'https://commons.wikimedia.org/wiki/File:Example.jpg',
  wikidata: 'https://www.wikidata.org/wiki/Q42',
  mangadex: 'https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92',
  kitsu: 'https://kitsu.app/anime/cowboy-bebop',
  mangaupdates: 'https://www.mangaupdates.com/series/njeqwry/berserk',
  narou: 'https://ncode.syosetu.com/n9669bk/',
  itunes: 'https://music.apple.com/jp/album/discovery/697194953',
  deezer: 'https://www.deezer.com/album/302127',
  danbooru: 'https://danbooru.donmai.us/posts/1',
  googlebooks: 'https://books.google.com/books?id=zyTCAlFPjgYC',
  booth: 'https://booth.pm/ja/items/8011749',
  kakuyomu: 'https://kakuyomu.jp/works/2912051603596422650',
  tmdb: 'https://www.themoviedb.org/movie/603',
  steamgriddb: 'https://www.steamgriddb.com/game/1254',
  web: 'https://example.com/article',
}

test('R-679: every registered metadataSource has a valid chaos sample matching sourceForUrl', () => {
  for (const src of metadataSources) {
    const sample = previewSamples[src.id]
    assert.ok(sample, `missing sample URL for ${src.id}`)
    assert.equal(sourceForUrl(sample), src.id, `sample URL routes to ${src.id}`)
  }
})

test('R-679: all 19 search sources survive malformed payloads, hostile headers, and adversarial queries', async () => {
  const malformedPayloads = [
    '',
    'not-json-at-all',
    '{"truncated":',
    'null',
    '[]',
    '{}',
    JSON.stringify({
      data: 42,
      results: 'wrong-type',
      items: [null, 123, { id: -999, title: 12345 }],
      docs: [{ key: '../../../etc/passwd', title: 'X'.repeat(5000) }],
      result: [{ id: 'not-a-number', english_title: '<script>alert(1)</script>' }],
      search: [{ id: 'Q0', label: 'bad' }],
      query: { search: [{ pageid: -1, title: 'File:bad' }] },
      'release-groups': [{ id: 'not-a-uuid', title: 'bad' }],
    }),
  ]

  for (const body of malformedPayloads) {
    const res = await searchSources(
      'Test',
      (async () => new Response(body, { status: 200 })) as typeof fetch,
      ['zh-TW', 'ja'],
      { sources: [...searchableSources], keyFor: allKeys }
    )
    for (const c of res.candidates) {
      assert.equal(sourceForUrl(c.url), c.provider, `candidate URL matches provider ${c.provider}`)
      assert.ok(c.title.length <= 200, 'candidate title is clamped')
    }
  }

  // Adversarial queries: traversal, null bytes, control chars, XSS, ultra-long multibyte strings.
  for (const weird of [
    '../etc/passwd',
    'a/../../secret',
    '..\\windows\\system32',
    'hello\0world\r\n<script>alert(1)</script>',
    '日本語🎵' + 'あ'.repeat(400),
  ]) {
    const res = await searchSources(
      weird,
      (async () => new Response('{}', { status: 200 })) as typeof fetch,
      ['ja'],
      { sources: [...searchableSources], keyFor: allKeys }
    )
    assert.ok(Array.isArray(res.candidates))
  }

  // Hostile rate-limit headers must never hang, panic, or loop forever.
  for (const headers of [
    { 'Retry-After': '999999' },
    { 'Retry-After': 'NaN' },
    { 'Retry-After': '-5' },
    { 'X-RateLimit-Retry-After': 'Infinity' },
    { 'X-RateLimit-Reset': '0' },
    { 'X-RateLimit-Reset': '999999999999' },
  ] as Record<string, string>[]) {
    const started = Date.now()
    const res = await searchSources(
      'RateLimit',
      (async () => new Response('', { status: 429, headers })) as typeof fetch,
      ['en'],
      { sources: ['steam', 'musicbrainz', 'anilist'], keyFor: allKeys }
    )
    assert.ok(Date.now() - started < 3_000, 'hostile rate-limit header never hangs')
    assert.deepEqual(res.failedSources.sort(), ['anilist', 'musicbrainz', 'steam'])
    for (const id of res.failedSources) {
      assert.equal(res.failedReasons[id], 'busy')
    }
  }

  // Malicious redirects to loopback / cloud metadata IPs must never be followed.
  const redirected = await searchSources(
    'Redirect',
    (async () =>
      new Response('', {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      })) as typeof fetch,
    ['en'],
    { sources: [...searchableSources], keyFor: allKeys }
  )
  assert.equal(redirected.candidates.length, 0)
  assert.equal(redirected.failedSources.length, searchableSources.length)
})

test('R-679: all 27 preview sources survive malformed replies, SSRF redirects, oversized bodies, and long cooldowns', async () => {
  const providers = metadataSources.map((s) => s.id)

  // Malformed JSON / HTML never crashes Rust core.
  for (const id of providers) {
    const url = previewSamples[id]
    await assert.rejects(
      metadata(
        url,
        (async () => new Response('not-valid-data', { status: 200 })) as typeof fetch,
        id,
        {
          keyFor: allKeys,
        }
      ),
      (err: unknown) => err instanceof Error,
      `${id} rejects malformed payload cleanly`
    )
  }

  // Malicious SSRF redirects to 127.0.0.1 are refused across all sources.
  for (const id of providers) {
    const url = previewSamples[id]
    await assert.rejects(
      metadata(
        url,
        (async () =>
          new Response('', {
            status: 302,
            headers: { Location: 'http://127.0.0.1:8080/internal' },
          })) as typeof fetch,
        id,
        { keyFor: allKeys }
      ),
      (err: unknown) => err instanceof Error,
      `${id} refuses loopback redirect`
    )
  }

  // Oversized Content-Length (> 2 MiB) is cut off without reading.
  for (const id of ['steam', 'vndb', 'musicbrainz', 'tmdb', 'web'] as MetadataSourceId[]) {
    await assert.rejects(
      metadata(
        previewSamples[id],
        (async () =>
          new Response('', {
            status: 200,
            headers: { 'Content-Length': String(50 * 1024 * 1024) },
          })) as typeof fetch,
        id,
        { keyFor: allKeys }
      ),
      /過大/,
      `${id} cuts off oversized response`
    )
  }

  // Long Retry-After fails fast and exposes capped cooldown seconds.
  const started = Date.now()
  await assert.rejects(
    metadata(
      previewSamples.musicbrainz,
      (async () =>
        new Response('', { status: 503, headers: { 'Retry-After': '120' } })) as typeof fetch,
      'musicbrainz'
    ),
    (err: unknown) =>
      err instanceof SourceError &&
      err.kind === 'busy' &&
      typeof err.retryAfterSec === 'number' &&
      err.retryAfterSec >= 1 &&
      err.retryAfterSec <= 60
  )
  assert.ok(Date.now() - started < 2_000, 'long Retry-After fails fast')
})

test('R-679: concurrent paced bursts serialize cleanly and caches isolate keys and languages', async (t) => {
  await setWaits({ pace: 20 })
  t.after(() => setWaits())

  // 6 concurrent MusicBrainz searches for distinct queries must serialize without deadlock or timeout.
  let active = 0
  let maxActive = 0
  const burstFetcher = (async () => {
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise((r) => setTimeout(r, 15))
    active--
    return new Response(JSON.stringify({ 'release-groups': [] }))
  }) as typeof fetch
  await setNetwork(burstFetcher)
  const replies = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      searchSources(`BurstQuery-${i}`, burstFetcher, ['en'], { sources: ['musicbrainz'] })
    )
  )
  assert.equal(replies.length, 6)
  assert.equal(
    maxActive,
    1,
    'per-host Condvar pacer allows at most 1 in-flight MusicBrainz request'
  )

  // Keyed vs keyless cache isolation (Bangumi NSFW token vs keyless must never share cache).
  let bgmCalls = 0
  const bgmFetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bgmCalls++
    const authed = !!new Headers(init?.headers).get('Authorization')
    return new Response(
      JSON.stringify({
        data: [
          {
            id: authed ? 20 : 10,
            name: authed ? 'NSFW Item' : 'SFW Item',
            nsfw: authed,
          },
        ],
      })
    )
  }) as typeof fetch
  const sfw = await searchSources('Isolate', bgmFetcher, ['ja'], { sources: ['bangumi'] })
  const nsfw = await searchSources('Isolate', bgmFetcher, ['ja'], {
    sources: ['bangumi'],
    keyFor: async (site) => (site === 'bangumi' ? { token: 'secret-tok' } : undefined),
  })
  assert.equal(bgmCalls, 2, 'keyed request does not reuse keyless cache')
  assert.equal(sfw.candidates[0].title, 'SFW Item')
  assert.equal(nsfw.candidates[0].title, 'NSFW Item')

  // Language isolation: ja vs en queries must not collide in cache.
  let steamCalls = 0
  const langFetcher = (async (input: RequestInfo | URL) => {
    steamCalls++
    const isJa = String(input).includes('l=japanese')
    return new Response(
      JSON.stringify({ items: [{ id: 620, name: isJa ? 'ポータル2' : 'Portal 2' }] })
    )
  }) as typeof fetch
  const ja = await searchSources('Portal', langFetcher, ['ja'], { sources: ['steam'] })
  const en = await searchSources('Portal', langFetcher, ['en'], { sources: ['steam'] })
  assert.equal(steamCalls, 2, 'different preferred languages do not share search cache')
  assert.equal(ja.candidates[0].title, 'ポータル2')
  assert.equal(en.candidates[0].title, 'Portal 2')
})
