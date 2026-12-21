import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceForUrl } from '../src/shared/sources'

import { metadata } from './support/network'

const missing = 'VNDB 沒有這個商店網址的作品'
const asked: unknown[] = []
const releases: unknown[] = []
const fakeVndb = (found: boolean) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    assert.match(
      url,
      /^https:\/\/api\.vndb\.org\/kana\/(vn|release)$/,
      'only the VNDB API is asked'
    )
    const body = JSON.parse(String(init?.body))
    // R-418: the work's releases are asked once for their game engine (by the work's id, never a link).
    if (url.endsWith('/release') && body.filters[0] === 'vn') {
      releases.push(body.filters)
      return new Response(JSON.stringify({ results: [{ engine: 'KID Engine' }] }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
    asked.push(body.filters)
    return new Response(
      JSON.stringify({
        results: found
          ? [{ id: 'v97', title: 'Saya no Uta', alttitle: '沙耶の唄', released: '2003-12-26' }]
          : [],
      }),
      { headers: { 'Content-Type': 'application/json' } }
    )
  }) as typeof fetch

test('R-293, R-672: the store pages of games (including DMM/FANZA) are looked up at VNDB', () => {
  for (const url of [
    'https://www.getchu.com/soft.phtml?id=36221',
    'https://erogamescape.dyndns.org/~ap2/ero/toukei_kaiseki/game.php?game=3193',
    'https://www.melonbooks.co.jp/detail/detail.php?product_id=50460',
    'https://ec.toranoana.shop/tora/ec/item/040030123456/',
    'https://dlsoft.dmm.co.jp/detail/sai_0071/',
    'https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=d_123456/',
  ]) {
    assert.equal(sourceForUrl(url), 'vndb', url)
  }
})

test('R-293: a store address is previewed from VNDB, and FANZA without a key goes there too', async () => {
  asked.length = 0
  const getchu = await metadata('https://www.getchu.com/soft.phtml?id=36221', fakeVndb(true))
  assert.equal(getchu.preview.provider, 'vndb')
  assert.equal(getchu.preview.source, 'https://vndb.org/v97')
  assert.deepEqual(asked.at(-1), ['release', '=', ['extlink', '=', ['getchu', 36221]]])
  assert.deepEqual(releases.at(-1), ['vn', '=', ['id', '=', 'v97']])
  assert.equal(getchu.preview.values.find((v) => v.key === 'ENGINE')?.value, 'KID Engine')
  const dmm = await metadata(
    'https://dlsoft.dmm.co.jp/detail/sai_0071/',
    fakeVndb(true),
    undefined,
    { keyFor: async () => undefined }
  )
  assert.equal(dmm.preview.provider, 'vndb')
  assert.deepEqual(asked.at(-1), [
    'release',
    '=',
    ['extlink', '=', ['dmm', 'dlsoft.dmm.co.jp/detail/sai_0071/']],
  ])
  await assert.rejects(
    metadata('https://www.melonbooks.co.jp/detail/detail.php?product_id=1', fakeVndb(false)),
    (error) => String(error).includes(missing)
  )
  // A store host with a VNDB-like path is not read as a VNDB ID.
  await assert.rejects(metadata('https://www.getchu.com/v97', fakeVndb(true)), (error) =>
    String(error).includes(missing)
  )
  // A plain VNDB address still asks by ID.
  await metadata('https://vndb.org/v97', fakeVndb(true))
  assert.deepEqual(asked.at(-1), ['id', '=', 'v97'])
})
