import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defaultSearchSources, searchableSources, sourceForUrl } from '../src/shared/sources'

import { tinyPng } from './support/archive-fixture'
import { isExplorerRequest } from './support/ipc'
import { metadata, searchSources } from './support/network'

// R-418: search by folder name across five sources, and Wikidata items. Every request is answered by a fixed reply.
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const uuid = '5454ba7e-ea2a-3b36-a1fa-0d0dae13f03e'

function searchFetcher(
  seen: { url: string; body: any; headers?: Headers }[],
  fail: string[] = [],
  bangumiNsfw = false
) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const host = new URL(url).hostname
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    seen.push({ url, body, headers: new Headers(init?.headers) })
    assert.equal(init?.redirect, 'error')
    assert.match(String(new Headers(init?.headers).get('User-Agent')), /^Morph\//)
    if (fail.includes(host)) return json({}, 500)
    if (host === 'api.vndb.org') {
      return json({
        results: [
          {
            id: 'v17',
            title: 'Ever17',
            released: '2002-08-29',
            titles: [{ lang: 'ja', title: 'エバー17' }],
          },
          { id: 'x17', title: 'Bad id' },
        ],
      })
    }
    if (host === 'musicbrainz.org') {
      return json({
        'release-groups': [
          {
            id: uuid,
            title: 'Portal',
            'first-release-date': '2008-01-01',
            'artist-credit': [{ name: 'Alexander Tucker' }],
          },
          { id: 'not-a-uuid', title: 'Broken' },
        ],
      })
    }
    if (host === 'graphql.anilist.co') {
      return json({
        data: {
          Page: {
            media: [
              {
                id: 5,
                type: 'ANIME',
                title: { romaji: 'Romaji', native: '日本語' },
                startDate: { year: 2010 },
              },
              { id: 7, type: 'MANGA', isAdult: true, title: { romaji: 'Adult' } },
              { id: 6, type: 'OTHER', title: { romaji: 'Skipped' } },
            ],
          },
        },
      })
    }
    if (host === 'api.bgm.tv') {
      return json({
        data: [
          { id: 9, name: '原名', name_cn: '中文名', date: '2011-04-18' },
          ...(bangumiNsfw ? [{ id: 10, name: 'R18', nsfw: true }] : []),
        ],
      })
    }
    if (host === 'www.dlsite.com') {
      return json([
        { workno: 'RJ01000001', site_id: 'maniax', work_name: 'Other', age_category: 1 },
        {
          workno: 'RJ01000002',
          site_id: 'aix',
          work_name: 'Ever17 Adult',
          maker_name: 'Circle',
          regist_date: '2024-05-01 00:00:00',
          age_category: 3,
        },
        { workno: 'RJ01000003', site_id: 'evil', work_name: 'Bad shop', age_category: 3 },
        { workno: 'xx1', site_id: 'maniax', work_name: 'Bad id' },
      ])
    }
    if (host === 'nhentai.net') {
      return json({
        result: [
          { id: 177013, english_title: 'English', japanese_title: '日本語', num_pages: 29 },
          { id: 0, english_title: 'Zero' },
        ],
      })
    }
    if (host === 'api.dmm.com') {
      return json({
        result: {
          status: 200,
          items: [
            { content_id: 'd_000001', title: 'FANZA work', date: '2020-01-02 10:00:00' },
            { content_id: 'bad id!', title: 'Bad' },
          ],
        },
      })
    }
    if (host === 'store.steampowered.com') {
      return json({
        items: [
          { id: 620, name: 'Portal 2' },
          { id: 0, name: 'Zero' },
        ],
      })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch
}

const originalSources = [
  'vndb',
  'musicbrainz',
  'anilist',
  'bangumi',
  'steam',
  'tmdb',
  'dlsite',
  'fanza',
  'nhentai',
] as const

test('R-418: a name search merges the five sources, in the preferred languages, with addresses built from checked IDs', async () => {
  const seen: { url: string; body: any }[] = []
  const result = await searchSources('  Ever17  ', searchFetcher(seen), ['ja', 'zh-TW'], {
    sources: originalSources,
  })
  assert.deepEqual(result.failedSources, [])
  assert.deepEqual(
    result.candidates.map((c) => [c.provider, c.title, c.detail, c.url]),
    [
      ['vndb', 'エバー17', '2002', 'https://vndb.org/v17'],
      [
        'musicbrainz',
        'Portal',
        '2008 · Alexander Tucker',
        'https://musicbrainz.org/release-group/' + uuid,
      ],
      ['anilist', '日本語', '2010', 'https://anilist.co/anime/5/'],
      ['anilist', 'Adult', undefined, 'https://anilist.co/manga/7/'],
      ['bangumi', '中文名', '2011', 'https://bgm.tv/subject/9'],
      ['steam', 'Portal 2', undefined, 'https://store.steampowered.com/app/620/'],
      [
        'dlsite',
        'Ever17 Adult',
        '2024 · Circle',
        'https://www.dlsite.com/ai/work/=/product_id/RJ01000002.html',
      ],
      [
        'dlsite',
        'Other',
        undefined,
        'https://www.dlsite.com/maniax/work/=/product_id/RJ01000001.html',
      ],
      ['nhentai', '日本語', '29 p', 'https://nhentai.net/g/177013/'],
    ]
  )
  assert.equal(seen.length, 7, 'one request per source; keyed sources without a key are not asked')
  // Found by site: a MusicBrainz search waits its turn (R-461), so the order sent is not fixed.
  const sent = (host: string) => seen.find((s) => new URL(s.url).hostname === host)!
  assert.deepEqual(sent('api.vndb.org').body.filters, ['search', '=', 'Ever17'])
  assert.match(sent('store.steampowered.com').url, /storesearch\/\?term=Ever17&l=japanese&cc=JP$/)
  for (const candidate of result.candidates) {
    assert.equal(
      sourceForUrl(candidate.url),
      candidate.provider,
      'picking runs the ordinary preview'
    )
  }
})

test('R-418: one failing source is reported and the rest still answer; the query and result counts are capped', async () => {
  const seen: { url: string; body: any }[] = []
  const result = await searchSources(
    'x'.repeat(500),
    searchFetcher(seen, ['musicbrainz.org']),
    [],
    {
      sources: originalSources,
    }
  )
  assert.deepEqual(result.failedSources, ['musicbrainz'])
  assert.deepEqual(
    result.candidates.map((c) => c.provider),
    ['vndb', 'anilist', 'anilist', 'bangumi', 'steam', 'dlsite', 'dlsite', 'nhentai']
  )
  const vndb = seen.find((one) => one.url.startsWith('https://api.vndb.org/'))!
  assert.equal(vndb.body.filters[2].length, 200)
  const many = (async (input: RequestInfo | URL) =>
    new URL(String(input)).hostname === 'store.steampowered.com'
      ? json({ items: Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: 'Game ' + i })) })
      : json({}, 500)) as typeof fetch
  const capped = await searchSources('game', many)
  assert.equal(capped.candidates.length, 10)
  assert.equal(capped.failedSources.length, 16)
  await assert.rejects(searchSources('   ', many))
})

const adultOf = (list: { adult?: boolean; url: string }[]) =>
  list.filter((c) => c.adult).map((c) => c.url)

test('C-143: AniList, Bangumi, DLsite, nhentai and FANZA candidates are marked adult; Bangumi NSFW needs a token', async () => {
  const plain: { url: string; body: any; headers?: Headers }[] = []
  const without = await searchSources('Ever17', searchFetcher(plain, [], true), ['ja'], {
    sources: originalSources,
  })
  const anilist = plain.find((r) => r.url.includes('anilist'))!
  assert.doesNotMatch(anilist.body.query, /isAdult:false/)
  assert.match(anilist.body.query, /isAdult/)
  const bangumiAsk = plain.find((r) => r.url.includes('bgm.tv'))!
  assert.deepEqual(bangumiAsk.body.filter, { nsfw: false })
  assert.equal(bangumiAsk.headers?.get('Authorization'), null)
  assert.deepEqual(adultOf(without.candidates), [
    'https://anilist.co/manga/7/',
    'https://bgm.tv/subject/10',
    'https://www.dlsite.com/ai/work/=/product_id/RJ01000002.html',
    'https://nhentai.net/g/177013/',
  ])
  assert.equal(
    plain.some((r) => r.url.includes('api.dmm.com')),
    false,
    'FANZA is only asked with a key'
  )

  const seen: { url: string; body: any; headers?: Headers }[] = []
  const keyed = await searchSources('Ever17', searchFetcher(seen, [], true), ['ja'], {
    sources: originalSources,
    keyFor: async (site): Promise<Record<string, string> | undefined> =>
      site === 'bangumi'
        ? { token: 'bgm-token' }
        : site === 'fanza'
          ? { apiId: 'id 1', affiliateId: 'aff-990' }
          : undefined,
  })
  const withToken = seen.find((r) => r.url.includes('bgm.tv'))!
  assert.deepEqual(withToken.body, { keyword: 'Ever17' })
  assert.equal(withToken.headers?.get('Authorization'), 'Bearer bgm-token')
  const fanza = seen.find((r) => r.url.includes('api.dmm.com'))!
  assert.match(fanza.url, /&keyword=Ever17&api_id=id%201&affiliate_id=aff-990$/)
  assert.ok(
    adultOf(keyed.candidates).includes('https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=d_000001/')
  )
  assert.equal(keyed.candidates.filter((c) => c.provider === 'fanza').length, 1)
  assert.deepEqual(keyed.failedSources, [])
  for (const candidate of keyed.candidates) {
    assert.equal(sourceForUrl(candidate.url), candidate.provider)
  }
})

test('C-143: every search request stays on its own fixed host', async () => {
  const hosts = new Map<string, Set<string>>()
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    hosts.set(url.hostname, new Set())
    return json({})
  }) as typeof fetch
  await searchSources('x', fetcher, [], {
    keyFor: async () => ({ token: 't', apiId: 'a', affiliateId: 'b', apiKey: 'k' }),
  })
  assert.deepEqual(
    [...hosts.keys()].sort(),
    [
      'api.bgm.tv',
      'api.deezer.com',
      'api.dmm.com',
      'api.mangadex.org',
      'api.mangaupdates.com',
      'api.syosetu.com',
      'api.themoviedb.org',
      'api.vndb.org',
      'commons.wikimedia.org',
      'graphql.anilist.co',
      'itunes.apple.com',
      'kitsu.io',
      'musicbrainz.org',
      'nhentai.net',
      'openlibrary.org',
      'store.steampowered.com',
      'www.dlsite.com',
      'www.googleapis.com',
      'www.steamgriddb.com',
      'www.wikidata.org',
    ].sort()
  )
})

test('R-418: the search request is checked like the other requests', async () => {
  assert.equal(await isExplorerRequest({ action: 'metadataSearch', query: 'Ever17' }), true)
  assert.equal(await isExplorerRequest({ action: 'metadataSearch', query: 7 }), false)
  assert.equal(await isExplorerRequest({ action: 'metadataSearch' }), false)
})

const entity = {
  entities: {
    Q1299: {
      id: 'Q1299',
      labels: { en: { value: 'The Beatles' }, 'zh-hant': { value: '披頭四' } },
      descriptions: { en: { value: 'English band' }, 'zh-hant': { value: '英國樂團' } },
      claims: {
        P434: [{ mainsnak: { datavalue: { value: 'b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d' } } }],
        P3180: [{ mainsnak: { datavalue: { value: 'not an id' } } }],
        P1733: [{ mainsnak: { datavalue: { value: '2392500' } } }],
        P856: [{ mainsnak: { datavalue: { value: 'https://thebeatles.com' } } }],
        P18: [{ mainsnak: { datavalue: { value: 'Beatles Trenter 1963.jpg' } } }],
      },
    },
  },
}

test('R-418: a Wikidata item gives label and description in the preferred language, its picture and checked IDs', async () => {
  const seen: string[] = []
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input)
    seen.push(url)
    if (url === 'https://www.wikidata.org/wiki/Special:EntityData/Q1299.json') return json(entity)
    if (url.startsWith('https://commons.wikimedia.org/w/api.php?')) {
      assert.match(url, /titles=File%3ABeatles\+Trenter\+1963\.jpg/)
      return json({
        query: {
          pages: [{ imageinfo: [{ thumburl: 'https://upload.wikimedia.org/x/400px-B.png' }] }],
        },
      })
    }
    if (url === 'https://upload.wikimedia.org/x/400px-B.png') return new Response(tinyPng)
    return new Response('', { status: 404 })
  }) as typeof fetch
  assert.equal(sourceForUrl('https://www.wikidata.org/wiki/Q1299'), 'wikidata')
  const result = await metadata('https://www.wikidata.org/wiki/Q1299', fetcher, 'wikidata', {
    languages: ['zh-TW'],
  })
  const value = (key: string) => result.preview.values.find((v) => v.key === key)?.value
  assert.equal(result.preview.title, '披頭四')
  assert.equal(result.preview.source, 'https://www.wikidata.org/wiki/Q1299')
  assert.equal(value('DESCRIPTION'), '英國樂團')
  assert.equal(value('MUSICBRAINZ_ARTIST_ID'), 'b10bbbfc-cf9e-42e0-be17-e2c3e1d2600d')
  assert.equal(value('STEAM_APP_ID'), '2392500')
  assert.equal(value('VNDB_ID'), undefined, 'an ID of the wrong shape is dropped')
  assert.equal(value('OFFICIAL_URL'), 'https://thebeatles.com/')
  assert.ok(result.cover, 'the P18 picture comes through Commons and upload.wikimedia.org')
  const english = await metadata('https://www.wikidata.org/wiki/Q1299', fetcher, 'wikidata')
  assert.equal(english.preview.title, 'The Beatles')
  await assert.rejects(metadata('https://www.wikidata.org/wiki/Property:P1', fetcher))
  await assert.rejects(
    metadata('https://www.wikidata.org/wiki/Q9', (async () =>
      json({ entities: {} })) as typeof fetch)
  )
})

test('R-424: only the chosen sources are asked; an empty choice is rejected; a key-less TMDB or FANZA is still skipped', async () => {
  const hosts = (seen: { url: string }[]) => seen.map((r) => new URL(r.url).hostname).sort()
  const seen: { url: string; body: any }[] = []
  const some = await searchSources('Ever17', searchFetcher(seen), ['ja'], {
    sources: ['vndb', 'steam'],
  })
  assert.deepEqual(hosts(seen), ['api.vndb.org', 'store.steampowered.com'])
  assert.deepEqual([...new Set(some.candidates.map((c) => c.provider))].sort(), ['steam', 'vndb'])
  const keyless: { url: string; body: any }[] = []
  await searchSources('Ever17', searchFetcher(keyless), ['ja'], {
    sources: ['vndb', 'tmdb', 'fanza'],
    keyFor: async () => undefined,
  })
  assert.deepEqual(hosts(keyless), ['api.vndb.org'])
  const keyed: { url: string; body: any }[] = []
  await searchSources('Ever17', searchFetcher(keyed), ['ja'], {
    sources: ['tmdb', 'fanza'],
    keyFor: async () => ({ token: 't', apiId: 'a', affiliateId: 'b' }),
  })
  assert.deepEqual(hosts(keyed), ['api.dmm.com', 'api.themoviedb.org'])
  const none: { url: string; body: any }[] = []
  await assert.rejects(searchSources('Ever17', searchFetcher(none), ['ja'], { sources: [] }))
  assert.equal(none.length, 0)
})

test('R-424: the search request accepts only known source ids', async () => {
  const base = { action: 'metadataSearch', query: 'Ever17' }
  assert.equal(
    await isExplorerRequest({ ...base, sources: ['vndb', 'dlsite', 'mangadex', 'steamgriddb'] }),
    true
  )
  assert.equal(await isExplorerRequest({ ...base, sources: [...searchableSources] }), true)
  assert.equal(await isExplorerRequest({ ...base, sources: [] }), true)
  assert.equal(await isExplorerRequest({ ...base, sources: ['vndb', 'nope'] }), false)
  for (const excluded of [
    'eh',
    'exh',
    'pixiv',
    'hitomi',
    'booth',
    'kakuyomu',
    'itch',
    'danbooru',
  ]) {
    assert.equal(await isExplorerRequest({ ...base, sources: [excluded] }), false, excluded)
  }
  assert.equal(await isExplorerRequest({ ...base, sources: 'vndb' }), false)
  assert.equal(
    await isExplorerRequest({
      ...base,
      sources: new Array(searchableSources.length + 1).fill('vndb'),
    }),
    false
  )
})

test('R-424, R-617: the default ticks stay compact (2-4 primary sources) per folder kind', () => {
  assert.deepEqual(defaultSearchSources('game'), ['vndb', 'steam', 'dlsite'])
  assert.deepEqual(defaultSearchSources('video'), ['tmdb', 'anilist'])
  assert.deepEqual(defaultSearchSources('music'), ['musicbrainz', 'itunes', 'deezer'])
  assert.deepEqual(defaultSearchSources('book'), ['anilist', 'bangumi', 'nhentai', 'dlsite'])
  assert.deepEqual(defaultSearchSources('general'), ['vndb', 'musicbrainz', 'anilist', 'bangumi'])
})

const r617Sources = [
  'mangadex',
  'kitsu',
  'mangaupdates',
  'googlebooks',
  'openlibrary',
  'narou',
  'itunes',
  'deezer',
  'steamgriddb',
  'wikidata',
  'commons',
] as const

test('R-617: all 11 new public-API sources return checked candidates with matching preview URLs', async () => {
  const seen: { url: string; body: any; headers: Headers }[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const parsed = new URL(url)
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const headers = new Headers(init?.headers)
    seen.push({ url, body, headers })
    assert.equal(init?.redirect, 'error')
    if (parsed.hostname === 'api.mangadex.org') {
      return json({
        data: [
          {
            id: uuid.toUpperCase(),
            attributes: {
              title: { en: 'Berserk' },
              altTitles: [{ ja: 'ベルセルク' }],
              year: 1989,
              contentRating: 'suggestive',
            },
          },
          {
            id: '11111111-2222-3333-4444-555555555555',
            attributes: { title: { en: 'Mature Manga' }, contentRating: 'pornographic' },
          },
          { id: 'bad-id', attributes: { title: { en: 'Drop' } } },
        ],
      })
    }
    if (parsed.hostname === 'kitsu.io') {
      assert.equal(headers.get('Accept'), 'application/vnd.api+json')
      if (parsed.pathname.endsWith('/anime')) {
        return json({
          data: [
            {
              id: '1',
              attributes: {
                slug: 'cowboy-bebop',
                canonicalTitle: 'Cowboy Bebop',
                titles: { ja_jp: 'カウボーイビバップ', en: 'Cowboy Bebop' },
                startDate: '1998-04-03',
                subtype: 'TV',
                nsfw: false,
              },
            },
            { id: 'bad', attributes: { slug: '../evil', canonicalTitle: 'Drop' } },
          ],
        })
      }
      return json({
        data: [
          {
            id: '42',
            attributes: {
              slug: '86',
              canonicalTitle: 'R18 Manga',
              titles: {},
              startDate: '2015-01-01',
              subtype: 'manga',
              nsfw: true,
            },
          },
        ],
      })
    }
    if (parsed.hostname === 'api.mangaupdates.com') {
      return json({
        results: [
          {
            record: {
              series_id: 51239621230,
              title: 'Berserk &amp; Co',
              year: '1989',
              type: 'Manga',
              genres: [{ genre: 'Action' }],
            },
          },
          {
            series_id: 88,
            record: { title: 'Adult Series', type: 'Doujinshi', genres: [{ genre: 'Hentai' }] },
          },
          { record: { series_id: 0, title: 'Zero' } },
        ],
      })
    }
    if (parsed.hostname === 'www.googleapis.com') {
      return json({
        items: [
          {
            id: 'zyTCAlFPjgYC',
            volumeInfo: {
              title: 'The Google Story',
              authors: ['David A. Vise'],
              publishedDate: '2005-11-15',
              maturityRating: 'NOT_MATURE',
            },
          },
          {
            id: 'abcDEF123',
            volumeInfo: { title: 'Mature Book', maturityRating: 'MATURE' },
          },
          { id: 'bad/id!', volumeInfo: { title: 'Drop' } },
        ],
      })
    }
    if (parsed.hostname === 'openlibrary.org') {
      return json({
        docs: [
          {
            key: '/works/OL45804W',
            title: 'Fantastic Mr. Fox',
            author_name: ['Roald Dahl'],
            first_publish_year: 1970,
          },
          { key: '/authors/OL1A', title: 'Drop author' },
        ],
      })
    }
    if (parsed.hostname === 'api.syosetu.com') {
      if (parsed.pathname.includes('novel18api')) {
        return json([
          { allcount: 1 },
          {
            ncode: 'N1234AB',
            title: 'R18 Novel',
            writer: 'Author18',
            general_firstup: '2021-02-03 00:00:00',
          },
        ])
      }
      return json([
        { allcount: 1 },
        {
          ncode: 'N9669BK',
          title: '無職転生',
          writer: '理不尽な孫の手',
          general_firstup: '2012-11-22 17:00:00',
        },
        { ncode: 'bad', title: 'Drop' },
      ])
    }
    if (parsed.hostname === 'itunes.apple.com') {
      return json({
        results: [
          {
            wrapperType: 'collection',
            collectionId: 697194953,
            collectionName: 'Discovery',
            artistName: 'Daft Punk',
            releaseDate: '2001-03-07T08:00:00Z',
          },
          { wrapperType: 'track', collectionId: 999, collectionName: 'Skip Track' },
        ],
      })
    }
    if (parsed.hostname === 'api.deezer.com') {
      return json({
        data: [
          { id: 302127, title: 'Discovery', artist: { name: 'Daft Punk' } },
          { id: 0, title: 'Zero' },
        ],
      })
    }
    if (parsed.hostname === 'www.steamgriddb.com') {
      assert.equal(headers.get('Authorization'), 'Bearer sgdb-key')
      return json({
        success: true,
        data: [
          { id: 1254, name: 'Portal 2', release_date: 1303171200 },
          { id: -5, name: 'Drop' },
        ],
      })
    }
    if (parsed.hostname === 'www.wikidata.org') {
      return json({
        search: [
          { id: 'Q42', label: 'ダグラス・アダムズ', description: 'イギリスのSF作家' },
          { id: 'P31', label: 'Drop property' },
        ],
      })
    }
    if (parsed.hostname === 'commons.wikimedia.org') {
      return json({
        query: {
          search: [
            { pageid: 12345, title: 'File:Example.jpg' },
            { pageid: 0, title: 'File:Drop.jpg' },
          ],
        },
      })
    }
    return new Response('', { status: 404 })
  }) as typeof fetch

  const result = await searchSources('Berserk', fetcher, ['ja', 'en'], {
    sources: r617Sources,
    keyFor: async (site) =>
      site === 'steamgriddb'
        ? { apiKey: 'sgdb-key' }
        : site === 'googlebooks'
          ? { apiKey: 'gb-key' }
          : undefined,
  })
  assert.deepEqual(result.failedSources, [])
  assert.deepEqual(
    result.candidates.map((c) => [c.provider, c.title, c.detail, c.url, !!c.adult]),
    [
      ['mangadex', 'ベルセルク', '1989', 'https://mangadex.org/title/' + uuid, false],
      [
        'mangadex',
        'Mature Manga',
        undefined,
        'https://mangadex.org/title/11111111-2222-3333-4444-555555555555',
        true,
      ],
      ['kitsu', 'カウボーイビバップ', '1998 · TV', 'https://kitsu.app/anime/cowboy-bebop', false],
      ['kitsu', 'R18 Manga', '2015 · manga', 'https://kitsu.app/manga/42', true],
      [
        'mangaupdates',
        'Berserk & Co',
        '1989 · Manga',
        'https://www.mangaupdates.com/series/njeqwry',
        false,
      ],
      ['mangaupdates', 'Adult Series', 'Doujinshi', 'https://www.mangaupdates.com/series/2g', true],
      [
        'googlebooks',
        'The Google Story',
        '2005 · David A. Vise',
        'https://books.google.com/books?id=zyTCAlFPjgYC',
        false,
      ],
      [
        'googlebooks',
        'Mature Book',
        undefined,
        'https://books.google.com/books?id=abcDEF123',
        true,
      ],
      [
        'openlibrary',
        'Fantastic Mr. Fox',
        '1970 · Roald Dahl',
        'https://openlibrary.org/works/OL45804W',
        false,
      ],
      ['narou', '無職転生', '2012 · 理不尽な孫の手', 'https://ncode.syosetu.com/n9669bk/', false],
      ['narou', 'R18 Novel', '2021 · Author18', 'https://novel18.syosetu.com/n1234ab/', true],
      [
        'itunes',
        'Discovery',
        '2001 · Daft Punk',
        'https://music.apple.com/jp/album/697194953',
        false,
      ],
      ['deezer', 'Discovery', 'Daft Punk', 'https://www.deezer.com/album/302127', false],
      ['steamgriddb', 'Portal 2', '2011', 'https://www.steamgriddb.com/game/1254', false],
      [
        'wikidata',
        'ダグラス・アダムズ',
        'イギリスのSF作家',
        'https://www.wikidata.org/wiki/Q42',
        false,
      ],
      ['commons', 'Example.jpg', undefined, 'https://commons.wikimedia.org/?curid=12345', false],
    ]
  )
  for (const candidate of result.candidates) {
    assert.equal(sourceForUrl(candidate.url), candidate.provider, candidate.url)
  }
  const sent = (host: string) => seen.find((s) => new URL(s.url).hostname === host)!
  assert.match(sent('www.googleapis.com').url, /&key=gb-key$/)
  assert.match(sent('itunes.apple.com').url, /&country=jp&lang=ja_jp$/)
  assert.match(sent('www.wikidata.org').url, /&language=ja&uselang=ja&search=Berserk$/)
})

test('R-617: SteamGridDB skips without key and encodes dot segments; Google Books works keyless; Deezer quota is busy; dual-endpoint sources tolerate partial failure', async () => {
  const seen: string[] = []
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input)
    seen.push(url)
    const parsed = new URL(url)
    if (parsed.hostname === 'www.googleapis.com') {
      return json({ items: [{ id: 'zyTCAlFPjgYC', volumeInfo: { title: 'Keyless Book' } }] })
    }
    if (parsed.hostname === 'api.deezer.com') {
      return json({ error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } })
    }
    if (parsed.hostname === 'api.syosetu.com') {
      return parsed.pathname.includes('novel18api')
        ? json({}, 500)
        : json([{ allcount: 1 }, { ncode: 'N9669BK', title: 'General Only' }])
    }
    if (parsed.hostname === 'www.steamgriddb.com') {
      return json({ success: true, data: [] })
    }
    return json({})
  }) as typeof fetch

  const keyless = await searchSources('..', fetcher, [], {
    sources: ['steamgriddb', 'googlebooks', 'deezer', 'narou'],
    keyFor: async () => undefined,
  })
  assert.equal(
    seen.some((u) => u.includes('steamgriddb')),
    false,
    'SteamGridDB is skipped without key'
  )
  assert.doesNotMatch(
    seen.find((u) => u.includes('googleapis'))!,
    /key=/,
    'Google Books works without key'
  )
  assert.deepEqual(keyless.failedSources, ['deezer'])
  assert.equal(keyless.failedReasons.deezer, 'busy')
  assert.deepEqual(
    keyless.candidates.map((c) => [c.provider, c.title]),
    [
      ['googlebooks', 'Keyless Book'],
      ['narou', 'General Only'],
    ]
  )

  seen.length = 0
  for (const bad of ['..', '../../games/id/1', '..\\secret']) {
    const dot = await searchSources(bad, fetcher, [], {
      sources: ['steamgriddb'],
      keyFor: async () => ({ apiKey: 'k' }),
    })
    assert.deepEqual(dot.candidates, [])
    assert.deepEqual(dot.failedSources, [])
  }
  assert.equal(seen.length, 0, 'dot-segment queries are skipped instead of traversing the API path')

  await searchSources('Fate/stay night', fetcher, [], {
    sources: ['steamgriddb'],
    keyFor: async () => ({ apiKey: 'k' }),
  })
  assert.equal(
    seen[0],
    'https://www.steamgriddb.com/api/v2/search/autocomplete/Fate%2Fstay%20night'
  )
})
