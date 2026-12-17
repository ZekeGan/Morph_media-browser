import assert from 'node:assert/strict'
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

import { coreOperation } from '../src/backend/core'
import { Library } from '../src/backend/library'

// R-628: the Node sidecar of the Tauri version, run alone; this test plays the Rust host on its stdin and stdout. File work
// (a scan needs it) goes to the real code; what needs a window is refused.
const token = 'a'.repeat(32)
const mediaToken = 'b'.repeat(32)
const page = { origin: 'http://tauri.localhost', 'content-type': 'application/json' }

interface Sidecar {
  child: ChildProcessWithoutNullStreams
  ports: number[]
  error: string
}

function sidecar(data: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/backend/sidecar/sidecar.ts'], {
    env: {
      ...process.env,
      MORPH_TOKEN: token,
      MORPH_MEDIA_TOKEN: mediaToken,
      MEDIA_VIEWER_TEST_DATA: data,
    },
  })
  child.stderr.resume()
  const lines = createInterface(child.stdout)
  lines.on('line', (line) => {
    if (!line.startsWith('MORPH_HOST ')) return
    const { id, op, args } = JSON.parse(line.slice(11))
    const answer = (message: object) => {
      if (child.stdin.writable) child.stdin.write(JSON.stringify({ id, ...message }) + '\n')
    }
    coreOperation(op, args).then(
      (value) => answer({ ok: true, value }),
      (error: Error) => answer({ ok: false, error: error.message })
    )
  })
  return { child, lines }
}

// The real host ends with its sidecar; here the indexes it opened are still held by this test's own.
async function cleanUp(root: string, data: string) {
  await coreOperation('searchClose', { index: path.join(data, 'search.sqlite') })
  await coreOperation('factsClose', { index: path.join(data, 'media-facts.sqlite') })
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

async function start(data: string): Promise<Sidecar> {
  const { child, lines } = sidecar(data)
  return new Promise((resolve, reject) => {
    lines.on('line', (line) => {
      if (line.startsWith('MORPH_SIDECAR_PORTS ')) {
        resolve({ child, ports: line.split(' ').slice(1).map(Number), error: '' })
      }
      if (line.startsWith('MORPH_SIDECAR_ERROR ')) {
        resolve({ child, ports: [], error: line.slice(20) })
      }
    })
    child.once('exit', (code) => reject(new Error('sidecar ended: ' + code)))
  })
}

function ask(port: number, url: string, headers: Record<string, string>, body?: unknown) {
  return new Promise<{ status: number; text: string; allow?: string }>((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, path: url, method: body ? 'POST' : 'GET', headers },
      async (response) => {
        let text = ''
        for await (const chunk of response) text += chunk
        resolve({
          status: response.statusCode!,
          text,
          allow: response.headers['access-control-allow-origin'],
        })
      }
    )
    request.on('error', reject)
    request.end(body ? JSON.stringify(body) : undefined)
  })
}

test('R-628: the sidecar answers only its own page, holds the data, and ends with its host', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'morph-sidecar-'))
  const data = path.join(root, 'local')
  t.after(() => cleanUp(root, data))
  const media = path.join(root, 'Library')
  await fs.mkdir(path.join(media, 'Work'), { recursive: true })
  const library = new Library(data, undefined, false)
  await library.init()
  await library.create(media, {
    name: 'Sidecar',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })

  const { child, ports } = await start(data)
  t.after(() => child.kill())
  const [mediaPort, channels] = ports
  const ipc = (headers: Record<string, string>) =>
    ask(channels, '/ipc/library%3Arequest', headers, [{ action: 'snapshot' }])

  const reply = await ipc({ ...page, 'x-morph-token': token })
  assert.equal(reply.status, 200)
  const rowId = JSON.parse(reply.text).result.snapshot.rows.find(
    (row: { name: string }) => row.name === 'Work'
  ).rowId

  // Channels: no token, the media token, another origin, no origin, another host name.
  assert.equal((await ipc(page)).status, 403)
  assert.equal((await ipc({ ...page, 'x-morph-token': mediaToken })).status, 403)
  const elsewhere = { ...page, origin: 'http://evil.example', 'x-morph-token': token }
  assert.equal((await ipc(elsewhere)).status, 403)
  assert.equal((await ipc({ 'x-morph-token': token })).status, 403)
  assert.equal(
    (await ipc({ ...page, 'x-morph-token': token, host: 'evil.example:' + channels })).status,
    421
  )
  assert.equal((await ask(channels, '/events?t=' + mediaToken, page)).status, 403)
  // Media: the other token, and no permission for another origin to read it.
  assert.equal((await ask(mediaPort, `/m/${token}/cover/x`, page)).status, 403)
  const foreign = await ask(mediaPort, `/m/${mediaToken}/cover/x`, {
    origin: 'http://evil.example',
  })
  assert.equal(foreign.allow, undefined)

  // A dropped file: the page gives an id, the host the path (here with U+2028, which readline would split at).
  const subtitle = path.join(root, 'a b.srt')
  await fs.writeFile(subtitle, '1\n00:00:00,000 --> 00:00:01,000\nhello\n')
  const drop = (file: string) =>
    ask(channels, '/ipc/explorer%3AsubtitleDrop', { ...page, 'x-morph-token': token }, [
      rowId,
      file,
    ])
  child.stdin.write(JSON.stringify({ drop: 'drop-1', path: subtitle }) + '\n')
  assert.match((await drop('drop-1')).text, /hello/)
  const named = JSON.parse((await drop(subtitle)).text)
  assert.equal(named.ok, false)

  // A second copy on the same data does not start.
  const second = await start(data)
  assert.equal(second.error, 'in-use')

  // The host goes away during a scan: the sidecar ends by itself and lets go of the data.
  void ask(channels, '/ipc/library%3Arequest', { ...page, 'x-morph-token': token }, [
    { action: 'scan' },
  ]).catch(() => {})
  const ended = once(child, 'exit')
  child.stdin.end()
  assert.equal((await ended)[0], 0)
  const third = await start(data)
  t.after(() => third.child.kill())
  assert.equal(third.error, '')
  const closed = once(third.child, 'exit')
  third.child.stdin.end()
  await closed
})

test('R-633: closed during its first scan, the sidecar ends soon and lets go of the data', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'morph-sidecar-'))
  const data = path.join(root, 'local')
  t.after(() => cleanUp(root, data))
  const media = path.join(root, 'Library')
  await fs.mkdir(media)
  const library = new Library(data, undefined, false)
  await library.init()
  await library.create(media, {
    name: 'Closing',
    scanAll: true,
    depth: { mode: 'through', level: 2 },
  })
  // Without records yet: the scan has to write one into each.
  for (let i = 0; i < 1500; i++) await fs.mkdir(path.join(media, 'Work ' + i))
  const written = async () => {
    const found = await fs.stat(path.join(media, 'Work 0', '.morph', 'folder.json')).catch(() => 0)
    return found !== 0
  }
  const { child } = sidecar(data)
  t.after(() => child.kill())
  const deadline = Date.now() + 30_000
  while (!(await written())) {
    assert.ok(Date.now() < deadline, 'the scan wrote no record')
    await new Promise((done) => setTimeout(done, 10))
  }
  const closed = Date.now()
  child.stdin.end()
  await once(child, 'exit')
  assert.ok(Date.now() - closed < 10_000, 'it took ' + (Date.now() - closed) + ' ms')
  await assert.rejects(fs.stat(path.join(media, 'Work 999', '.morph')))
})
