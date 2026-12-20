import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { DATA_DIR } from '../src/shared/model'

import { readFolder } from './support/files'
import { metadata, setNetwork } from './support/network'
import { readRecord } from './support/records'
import { openExplorer, openLibrary, testFolder } from './support/workspace'

// R-422: the picture lists of VNDB, Steam and SteamGridDB are downloaded for the preview and imported by position.
// Every request is answered by a fixed reply; nothing touches the network.
const jpg = (size = 8, fill = 0) =>
  Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(size - 4, fill)])
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await testFolder(t, 'source-images')
  const media = path.join(root, 'media')
  await fs.mkdir(media)
  const lib = await openLibrary(root)
  const explorer = openExplorer(root, lib)
  return { media, lib, explorer }
}

const vndbReply = {
  id: 'v17',
  title: 'Ever17',
  screenshots: [1, 2, 3].map((n) => ({
    url: 'https://t.vndb.org/sf/9' + n + '/19' + n + '.jpg',
    sexual: 0,
    violence: 0,
  })),
}

// The pictures of a VNDB work or Steam app whose reply names these addresses; `fetched` gets what was asked for.
async function pictures(address: string, shots: string[], picture: (url: string) => Response) {
  const fetched: string[] = []
  const steam = address.includes('steam')
  const result = await metadata(address, (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.startsWith('https://api.vndb.org/')) {
      const screenshots = shots.map((url) => ({ url, sexual: 0, violence: 0 }))
      return json({ results: [{ ...vndbReply, screenshots }] })
    }
    if (url.includes('/api/appdetails')) {
      const screenshots = shots.map((path_full) => ({ path_full }))
      return json({ 9: { success: true, data: { steam_appid: 9, name: 'Game', screenshots } } })
    }
    fetched.push(url)
    return picture(url)
  }) as typeof fetch)
  assert.equal(result.preview.provider, steam ? 'steam' : 'vndb')
  return { images: result.images ?? [], fetched }
}

function vndbFetcher(asked: { url: string; init?: RequestInit }[]) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    asked.push({ url, init })
    if (url === 'https://api.vndb.org/kana/vn') return json({ results: [vndbReply] })
    if (url.startsWith('https://t.vndb.org/')) return new Response(jpg(16, url.length))
    return new Response('', { status: 404 })
  }) as typeof fetch
}

test('R-422: VNDB screenshots are downloaded from the picture host, without redirects, and numbered', async () => {
  const asked: { url: string; init?: RequestInit }[] = []
  const result = await metadata('https://vndb.org/v17', vndbFetcher(asked))
  assert.deepEqual(
    result.images?.map((i) => [i.role, i.n, i.mime]),
    [1, 2, 3].map((n) => ['screenshot', n, 'image/jpeg'])
  )
  const pictures = asked.filter((r) => r.url.startsWith('https://t.vndb.org/'))
  assert.equal(pictures.length, 3)
  assert.ok(pictures.every((r) => r.init?.redirect === 'error'))
})

test('R-422: only the source picture hosts, https, a picture type and the size cap are accepted', async () => {
  const shots = [
    'https://t.vndb.org/sf/1/1.jpg',
    'https://evil.test/sf/2/2.jpg',
    'http://t.vndb.org/sf/3/3.jpg',
    'https://t.vndb.org/sf/5/big.jpg',
    'https://t.vndb.org/sf/6/text.jpg',
    'https://t.vndb.org/sf/7/7.jpg',
  ]
  const { images, fetched } = await pictures('https://vndb.org/v17', shots, (url) =>
    url.endsWith('/big.jpg')
      ? new Response(jpg(16), { headers: { 'content-length': String(11 * 1024 * 1024) } })
      : new Response(url.endsWith('/text.jpg') ? 'not a picture' : jpg(16))
  )
  assert.deepEqual(
    images.map((i) => i.n),
    [1, 2],
    'the refused host and scheme, the oversized and the non-picture are left out'
  )
  assert.ok(fetched.every((url) => url.startsWith('https://t.vndb.org/')))
})

test('R-422: at most 12 screenshots, and only those in the folder of the app', async () => {
  const host = 'https://shared.fastly.steamstatic.com/steam/apps/'
  const many = Array.from({ length: 20 }, (_, n) => `${host}9/s${n}.jpg`)
  const { images, fetched } = await pictures(
    'https://store.steampowered.com/app/9/',
    [host + '10/other.jpg', ...many],
    () => new Response(jpg(16))
  )
  assert.equal(images.length, 12)
  assert.deepEqual(fetched, many.slice(0, 12))
})

test('R-422: the pictures of one preview are capped in total', async () => {
  const size = 9 * 1024 * 1024
  const urls = Array.from({ length: 10 }, (_, n) => `https://t.vndb.org/sf/${n}/${n}.jpg`)
  const { images } = await pictures('https://vndb.org/v17', urls, () => new Response(jpg(size)))
  assert.equal(images.length, 3, 'three of 9 MiB fit in 30 MiB')
})

test('R-422: importing stores only the checked pictures with their roles; forged positions are refused', async (t) => {
  const { media, lib, explorer } = await fixture(t)
  await lib.create(media, { name: 'P', depth: { mode: 'through', level: 1 } })
  await setNetwork(vndbFetcher([]))
  const candidate = await explorer.request({
    action: 'metadataPreview',
    source: 'https://vndb.org/v17',
  })
  const preview = candidate.preview!
  assert.equal(preview.images?.length, 3)
  assert.ok(preview.images!.every((i) => i.image.startsWith('data:image/jpeg;base64,')))
  assert.deepEqual(
    preview.images!.map((i) => i.n),
    [1, 2, 3]
  )
  const row = lib.snapshot().rows[0]
  const base = { action: 'metadataApply' as const, rowId: row.rowId, token: preview.token }
  const before = await readFolder(media)
  for (const images of [[3], [-1], [0, 0], [99]]) {
    await assert.rejects(
      explorer.request({
        ...base,
        revision: row.record!.revision,
        keys: [],
        image: false,
        images,
      }),
      /匯入圖片不合法/
    )
  }
  await assert.rejects(
    explorer.request({
      ...base,
      revision: row.record!.revision,
      keys: [],
      image: false,
      images: [1.5],
    }),
    /無效的操作/
  )
  assert.deepEqual((await readFolder(media)).assets, before.assets, 'nothing was written')
  await explorer.request({
    ...base,
    revision: row.record!.revision,
    keys: [],
    image: false,
    images: [2, 0],
  })
  const record = await readFolder(media)
  assert.deepEqual(
    record.assets.map((a) => [a.originalName, a.role]).sort(),
    [
      ['vndb-screenshot-1.jpg', 'screenshot'],
      ['vndb-screenshot-3.jpg', 'screenshot'],
    ],
    'only the checked ones, with their roles'
  )
  await readRecord(record)
  for (const asset of record.assets) {
    assert.ok(await fs.stat(path.join(media, DATA_DIR, asset.relativePath)))
  }
  assert.equal(
    (await fs.readdir(path.join(media, DATA_DIR, 'assets'))).length,
    2,
    'no other file was written'
  )
  // A second import of the same picture does not add it again.
  const next = lib.snapshot().rows[0]
  const again = await explorer.request({
    action: 'metadataPreview',
    source: 'https://vndb.org/v17',
  })
  await explorer.request({
    action: 'metadataApply',
    rowId: next.rowId,
    revision: next.record!.revision,
    token: again.preview!.token,
    keys: [],
    image: false,
    images: [0, 1],
  })
  assert.equal((await readFolder(media)).assets.length, 3)
})

test('R-422: a bad role in a stored asset is refused', async () => {
  await assert.rejects(
    readRecord({
      kind: 'media-viewer.folder',
      schemaVersion: 2,
      folderId: 'f',
      revision: 1,
      attributes: [],
      projectOverrides: {},
      assets: [
        {
          assetId: 'a',
          relativePath: 'assets/a.jpg',
          originalName: 'x.jpg',
          mediaType: 'image/jpeg',
          role: 'poster',
        },
      ],
    })
  )
})
