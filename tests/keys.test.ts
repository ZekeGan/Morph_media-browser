import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { KEY_MAYBE_NSFW, KEY_MISSING, KEY_REJECTED, keySites } from '../src/shared/keys'

import { metadata, setNetwork } from './support/network'
import { KeyStore } from './support/rust-core'
import { openExplorer, openLibrary, testFolder } from './support/workspace'

// Chromium's side of the format, written here a second time: a key protected by .NET's own DPAPI call in "Local State", and
// values encrypted by Node. Rust must read what the Electron version saved, and write what it could read.
function chromium(key: Buffer) {
  const script = `Add-Type -AssemblyName System.Security
    $key = [Convert]::FromBase64String('${key.toString('base64')}')
    [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($key, $null, 'CurrentUser'))`
  const hidden = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  })
  return {
    encryptedKey: Buffer.concat([Buffer.from('DPAPI'), Buffer.from(hidden, 'base64')]).toString(
      'base64'
    ),
    encrypt(text: string) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, nonce)
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      const all = [Buffer.from('v10'), nonce, body, cipher.getAuthTag()]
      return Buffer.concat(all).toString('base64')
    },
    decrypt(value: string) {
      const data = Buffer.from(value, 'base64')
      assert.equal(data.subarray(0, 3).toString(), 'v10')
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(3, 15))
      decipher.setAuthTag(data.subarray(-16))
      return Buffer.concat([decipher.update(data.subarray(15, -16)), decipher.final()]).toString()
    },
  }
}

type Reply = string | object | { status: number; body?: unknown }

const fake = (replies: Record<string, Reply>, seen: { url: string; init?: RequestInit }[] = []) =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    seen.push({ url, init })
    const reply = replies[decodeURI(url)] ?? replies[url]
    if (reply === undefined) return new Response('', { status: 404 })
    if (typeof reply === 'object' && 'status' in reply) {
      return new Response(JSON.stringify(reply.body ?? {}), {
        status: (reply as { status: number }).status,
      })
    }
    return new Response(typeof reply === 'string' ? reply : JSON.stringify(reply))
  }) as typeof fetch
const keysOf = (values: Record<string, Record<string, string>>) => ({
  keyFor: async (site: string) => values[site],
})

test('keys are stored encrypted on this computer and the window only learns whether they are set', async (t) => {
  const root = await testFolder(t, 'keys')
  const store = new KeyStore(root)
  const file = path.join(root, 'site-keys.json')
  await store.set('tmdb', { token: '  secret-token  ' })
  await store.set('steamgriddb', { apiKey: 'k' })
  assert.deepEqual(await store.status(), { tmdb: { set: true }, steamgriddb: { set: true } })
  assert.equal((await fs.readFile(file, 'utf8')).includes('secret-token'), false)
  assert.deepEqual(await new KeyStore(root).get('tmdb'), { token: 'secret-token' })
  await store.mark('tmdb', 'ok')
  assert.deepEqual((await store.status()).tmdb, { set: true, test: 'ok' })
  await assert.rejects(store.set('tmdb', { token: '' }), /未填/)
  await assert.rejects(store.set('tmdb', { token: 'a\nb' }), /格式/)
  await assert.rejects(store.set('nope', { token: 'x' }), /沒有這個網站/)
  await store.clear('tmdb')
  assert.equal(await store.get('tmdb'), undefined)
  // A key saved for a site that is no longer offered is ignored and dropped at the next save.
  const stored = JSON.parse(await fs.readFile(file, 'utf8'))
  stored.sites.anidb = stored.sites.steamgriddb
  await fs.writeFile(file, JSON.stringify(stored))
  const reopened = new KeyStore(root)
  assert.deepEqual(Object.keys(await reopened.status()), ['steamgriddb'])
  await reopened.mark('steamgriddb', 'ok')
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).sites.anidb, undefined)
  // Every key site has fields, steps and a test page the sources know.
  for (const site of keySites) {
    assert.ok(site.fields.length && site.steps && site.sample, site.id)
    assert.ok(
      (await import('../src/shared/sources')).sourceForUrl(site.sample) === site.id,
      site.id
    )
  }
})

test('R-644: keys of a newer version are not saved over, and half a character stops nothing', async (t) => {
  const root = await testFolder(t, 'keys-newer')
  const store = new KeyStore(root)
  await store.set('tmdb', { token: 'cut \ud83d' })
  assert.deepEqual(await store.get('tmdb'), { token: 'cut \ufffd' })
  const file = path.join(root, 'site-keys.json')
  const newer = JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), schemaVersion: 2 })
  await fs.writeFile(file, newer)
  assert.deepEqual(await store.status(), {})
  await assert.rejects(store.set('bangumi', { token: 'x' }), /較新版本/)
  await assert.rejects(store.clear('tmdb'), /較新版本/)
  assert.equal(await fs.readFile(file, 'utf8'), newer)
})

test('R-644: Rust knows the fields of every key site', async (t) => {
  const store = new KeyStore(await testFolder(t, 'keys-fields'))
  for (const site of keySites) {
    const given = Object.fromEntries(site.fields.map((field) => [field.id, `value of ${field.id}`]))
    await store.set(site.id, { ...given, unknown: 'left out' })
    assert.deepEqual(await store.get(site.id), given)
    for (const field of site.fields) {
      const without = store.set(site.id, { ...given, [field.id]: ' ' })
      if (field.optional) await without
      else await assert.rejects(without, /未填/, `${site.id} ${field.id}`)
    }
  }
})

test('R-628: keys saved by the Electron version stay readable, and what is saved here is in its format', async (t) => {
  const root = await testFolder(t, 'keys-chromium')
  const state = path.join(root, 'Local State')
  const file = path.join(root, 'site-keys.json')
  const electron = chromium(randomBytes(32))
  const os_crypt = { audit_enabled: true, encrypted_key: electron.encryptedKey }
  await fs.writeFile(state, JSON.stringify({ browser: { kept: 1.5 }, os_crypt }))
  const before = await fs.readFile(state)
  const saved = {
    schemaVersion: 1,
    sites: { tmdb: { values: { token: electron.encrypt('金鑰 key') }, test: 'ok' } },
  }
  await fs.writeFile(file, JSON.stringify(saved, null, 2))
  const store = new KeyStore(root)
  assert.deepEqual(await store.status(), { tmdb: { set: true, test: 'ok' } })
  assert.deepEqual(await store.get('tmdb'), { token: '金鑰 key' })
  await store.set('danbooru', { login: 'ä', apiKey: 'b-990' })
  const now = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.deepEqual(now.sites.tmdb, saved.sites.tmdb)
  assert.equal(electron.decrypt(now.sites.danbooru.values.login), 'ä')
  assert.deepEqual(await fs.readFile(state), before, 'the key that is there is used')

  // A changed value counts as not set, and no error tells its text.
  const bytes = Buffer.from(saved.sites.tmdb.values.token, 'base64')
  bytes[bytes.length - 1] ^= 1
  now.sites.tmdb.values.token = bytes.toString('base64')
  // R-672: a removed site's legacy entry (fanza) is ignored and dropped on next save.
  now.sites.fanza = { values: { apiId: electron.encrypt('old') } }
  await fs.writeFile(file, JSON.stringify(now))
  assert.equal(await store.get('tmdb'), undefined)
  assert.deepEqual(Object.keys(await store.status()), ['danbooru'])
  await store.set('danbooru', { login: 'ä', apiKey: 'b-991' })
  const cleaned = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(cleaned.sites.fanza, undefined, 'removed site key is dropped on next save')
})

test('R-628: the first key of a new computer is added to Local State, whose rest stays', async (t) => {
  const root = await testFolder(t, 'keys-first')
  const state = path.join(root, 'Local State')
  await fs.writeFile(state, '{"browser":{"kept":[1.5,"x"]},"os_crypt":{"audit_enabled":true}}')
  const store = new KeyStore(root)
  assert.deepEqual(await store.status(), {})
  await store.set('tmdb', { token: 't' })
  const now = JSON.parse(await fs.readFile(state, 'utf8'))
  assert.deepEqual(now.browser, { kept: [1.5, 'x'] })
  assert.equal(now.os_crypt.audit_enabled, true)
  assert.deepEqual(await new KeyStore(root).get('tmdb'), { token: 't' })
})

test('R-644: without a usable Local State keys count as unavailable and both files stay as they are', async (t) => {
  const root = await testFolder(t, 'keys-damaged')
  const state = path.join(root, 'Local State')
  const file = path.join(root, 'site-keys.json')
  const store = new KeyStore(root)
  await store.set('tmdb', { token: 'secret-token' })
  const saved = await fs.readFile(file)
  const key = Buffer.concat([Buffer.from('DPAPI'), randomBytes(200)]).toString('base64')
  for (const damaged of [
    '{broken',
    '',
    '[]',
    JSON.stringify({ os_crypt: { encrypted_key: key } }),
  ]) {
    await fs.writeFile(state, damaged)
    assert.deepEqual(await store.status(), {})
    assert.equal(await store.get('tmdb'), undefined)
    await assert.rejects(store.set('tmdb', { token: 'another-secret' }), (error: Error) => {
      assert.match(error.message, /無法加密/)
      return !error.message.includes('secret')
    })
    assert.equal(await fs.readFile(state, 'utf8'), damaged)
    assert.deepEqual(await fs.readFile(file), saved)
  }
})

test('keyed sources: missing keys stop before any request, keys travel the way each site wants them', async () => {
  const never = (async () => {
    throw new Error('MUST NOT FETCH')
  }) as typeof fetch
  await assert.rejects(
    metadata('https://www.themoviedb.org/movie/603', never, undefined, keysOf({})),
    (e) => String(e).includes(KEY_MISSING)
  )
  // TMDB: a Read Access Token is a bearer header; an API key goes in the query.
  const seen: { url: string; init?: RequestInit }[] = []
  const movie = { id: 603, title: 'The Matrix', poster_path: '/p.jpg' }
  await metadata(
    'https://www.themoviedb.org/movie/603-the-matrix',
    fake({ 'https://api.themoviedb.org/3/movie/603?language=en-US': movie }, seen),
    undefined,
    keysOf({ tmdb: { token: 'eyJabc' } })
  )
  assert.equal(new Headers(seen[0].init?.headers).get('Authorization'), 'Bearer eyJabc')
  const viaKey = await metadata(
    'https://www.themoviedb.org/movie/603',
    fake({ 'https://api.themoviedb.org/3/movie/603?language=en-US&api_key=k1': movie }),
    undefined,
    keysOf({ tmdb: { token: 'k1' } })
  )
  assert.equal(viaKey.preview.title, 'The Matrix')
  // A refused key says so.
  await assert.rejects(
    metadata(
      'https://www.themoviedb.org/movie/603',
      fake({
        'https://api.themoviedb.org/3/movie/603?language=en-US&api_key=bad': { status: 401 },
      }),
      undefined,
      keysOf({ tmdb: { token: 'bad' } })
    ),
    (e) => String(e).includes(KEY_REJECTED)
  )
  // R-321: removed keyed sites (here AniDB, whose API was plain HTTP) are ordinary web pages now, fetched like any
  // other page over HTTPS; no source may use plain HTTP.
  const { sourceForUrl } = await import('../src/shared/sources')
  for (const url of [
    'https://anidb.net/anime/1',
    'https://www.imdb.com/title/tt0133093/',
    'https://myanimelist.net/anime/1',
    'https://www.igdb.com/games/portal-2',
    'https://video.dmm.co.jp/av/content/?id=abc',
  ]) {
    assert.equal(sourceForUrl(url), 'web', url)
  }
  // R-672: DMM/FANZA game pages route directly to VNDB without any API key.
  assert.equal(sourceForUrl('https://www.dmm.co.jp/dc/doujin/-/detail/=/cid=d_123456/'), 'vndb')
  assert.equal(sourceForUrl('https://dlsoft.dmm.co.jp/detail/sai_0071/'), 'vndb')
})

test('optional keys: Bangumi without a token explains a 404, with one it sends it', async () => {
  await assert.rejects(metadata('https://bgm.tv/subject/1', fake({}), undefined, keysOf({})), (e) =>
    String(e).includes(KEY_MAYBE_NSFW)
  )
  const seen: { url: string; init?: RequestInit }[] = []
  await metadata(
    'https://bgm.tv/subject/1',
    fake({ 'https://api.bgm.tv/v0/subjects/1': { id: 1, name: 'N' } }, seen),
    undefined,
    keysOf({ bangumi: { token: 'bt' } })
  )
  assert.equal(new Headers(seen[0].init?.headers).get('Authorization'), 'Bearer bt')
})

test('the key test passes when the site accepts the key and fails when it refuses it', async (t) => {
  const root = await testFolder(t, 'keys-test')
  const library = await openLibrary(root)
  const keyStore = new KeyStore(path.join(root, 'local'))
  const explorer = openExplorer(root, library, {
    keyStore,
  })
  await explorer.request({ action: 'setKey', site: 'tmdb', values: { token: 'good' } })
  await setNetwork((async (input: RequestInfo | URL) =>
    String(input).includes('key=good')
      ? new Response('{"detail":"Not found."}', { status: 404 })
      : new Response('{}', { status: 401 })) as typeof fetch)
  assert.deepEqual((await explorer.request({ action: 'testKey', site: 'tmdb' })).keys?.tmdb, {
    set: true,
    test: 'ok',
  })
  await explorer.request({ action: 'setKey', site: 'tmdb', values: { token: 'bad' } })
  assert.deepEqual((await explorer.request({ action: 'testKey', site: 'tmdb' })).keys?.tmdb, {
    set: true,
    test: 'failed',
  })
  // Status never carries the key itself.
  assert.equal(
    JSON.stringify(await explorer.request({ action: 'keyStatus' })).includes('bad'),
    false
  )
  // R-671: testKey must bypass PREVIEW_CACHE so a revoked key is not falsely reported ok.
  let revoked = false
  await explorer.request({ action: 'setKey', site: 'tmdb', values: { token: 'live' } })
  await setNetwork((async () =>
    revoked
      ? new Response('{}', { status: 401 })
      : new Response(JSON.stringify({ id: 603, title: 'The Matrix' }))) as typeof fetch)
  assert.equal((await explorer.request({ action: 'testKey', site: 'tmdb' })).keys?.tmdb?.test, 'ok')
  revoked = true
  assert.equal(
    (await explorer.request({ action: 'testKey', site: 'tmdb' })).keys?.tmdb?.test,
    'failed'
  )
})

test('R-672: legacy workspace settings containing retired fanza in searchSources still load cleanly', async (t) => {
  const { defaultWorkspace } = await import('../src/shared/workspace')
  const { WorkspaceStore } = await import('./support/settings')
  const root = await testFolder(t, 'keys-legacy-settings')
  await fs.writeFile(
    path.join(root, 'workspace-ui.json'),
    JSON.stringify({
      ...defaultWorkspace(),
      searchSources: { game: ['vndb', 'fanza'], book: ['fanza'] },
    })
  )
  const settings = new WorkspaceStore(root)
  await settings.init()
  const state = await settings.read([])
  assert.equal(state.error, undefined)
  assert.deepEqual(state.prefs.searchSources, { game: ['vndb'] })
})
