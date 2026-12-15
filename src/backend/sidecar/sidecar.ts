// R-628: the Node side of the Tauri host. It starts the app through src/backend/backend.ts, as src/electron/main.ts
// does, and serves on 127.0.0.1 what Electron serves over IPC and media://:
//   POST /ipc/<channel>          the backend's channels (library:request, explorer:request, ...), and window:close
//   GET  /events?t=<token>       events for the page (server-sent events)
//   POST /page-reply             the page's answer to a page operation
//   GET  /m/<media token>/<media path> what media://<media path> serves (images, Range streams, covers)
// Every request needs the exact Host 127.0.0.1:<port> and a per-launch token. Media addresses have a token of their
// own: a file shown in a frame can read its own address, and that must not open the channels. Everything but media
// also needs the Tauri page's Origin. The host (rust) passes both tokens and reads the port from stdout.
import { execFileSync } from 'node:child_process'
import { constants, createReadStream, existsSync, mkdirSync, openSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import sharp from 'sharp'

import { imageTypes } from '../../shared/images'
import { setMediaUrlBase } from '../../shared/mediaUrl'

import { type Backend, type Channel, type NativeHost, startBackend } from '../backend'
import { THUMB_EDGE } from '../media-files'
import { resolveUserDataDir } from '../userdata'
import {
  connectPage,
  disconnectPage,
  droppedFile,
  emit,
  hostOperation,
  listenToHost,
  pageOperation,
  pageReply,
  testHost,
} from './host'
import { chromiumCipher } from './safe-storage'

const token = process.env.MORPH_TOKEN ?? ''
const mediaToken = process.env.MORPH_MEDIA_TOKEN ?? ''
if (![token, mediaToken].every((value) => /^[0-9a-f]{32}$/.test(value))) {
  throw new Error('MORPH_TOKEN and MORPH_MEDIA_TOKEN are required')
}
// Games and players started from here inherit the environment.
delete process.env.MORPH_TOKEN
delete process.env.MORPH_MEDIA_TOKEN
const testData = process.env.MEDIA_VIEWER_TEST_DATA
// Tauri 2 on Windows serves the page from http://tauri.localhost; `pnpm tauri:dev` from Vite.
const origins = new Set(['http://tauri.localhost'])
if (process.env.MORPH_DEV_URL) origins.add(new URL(process.env.MORPH_DEV_URL).origin)

process.on('unhandledRejection', (error) => console.error(error))
// The host may be gone while work is still being finished below.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})

// The host is gone (closed, or ended by force): take no more requests, stop a scan, let writes under way finish.
let running: Backend | undefined
let stopping = false
const starting = new AbortController()
listenToHost(async () => {
  stopping = true
  starting.abort()
  const deadline = Date.now() + 60_000
  running?.closeRequest()
  while ((!running || running.busy()) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50))
  }
  process.exit(0)
})

// Same place as the Electron version: %APPDATA%\morph (R-587), or the UI tests' folder.
let userData: string
if (testData) {
  userData = path.resolve(testData)
} else {
  const resolved = resolveUserDataDir(process.env.APPDATA ?? '')
  if (resolved.conflict) {
    console.warn('Both morph and legacy media-viewer userData folders exist; using morph.')
  }
  userData = resolved.dir
}

// Two copies on the same data would overwrite each other. The Electron version holds <userData>\lockfile open,
// unshared, while it runs, and does not start when it cannot; holding it the same way here works in both directions
// and against a second sidecar. A copy that is just finishing its writes gets a moment to end.
const EXCLUSIVE = 0x10000000 // libuv's UV_FS_O_EXLOCK

async function lockUserData() {
  mkdirSync(userData, { recursive: true })
  for (let attempt = 0; ; attempt++) {
    try {
      openSync(path.join(userData, 'lockfile'), constants.O_RDWR | constants.O_CREAT | EXCLUSIVE)
      return
    } catch (error) {
      const inUse = ['EBUSY', 'EPERM', 'EACCES'].includes(
        (error as NodeJS.ErrnoException).code ?? ''
      )
      if (inUse && attempt < 15) {
        await new Promise((done) => setTimeout(done, 200))
        continue
      }
      console.error(error)
      console.log('MORPH_SIDECAR_ERROR ' + (inUse ? 'in-use' : 'start'))
      process.exit(1)
    }
  }
}

await lockUserData()

const protocols = new Map<string, { ready: boolean; checked: number }>()
const languages = (process.env.MORPH_LANGUAGES ?? '').split(',').filter(Boolean)

const host: NativeHost = {
  version: () => process.env.MORPH_VERSION ?? '0.0.0',
  languages: () =>
    languages.length ? languages : [Intl.DateTimeFormat().resolvedOptions().locale],
  chooseFolder: async (options) =>
    (await hostOperation<string | null>('chooseFolder', options)) ?? undefined,
  chooseFile: async (options) =>
    (await hostOperation<string | null>('chooseFile', options)) ?? undefined,
  writeClipboard: (text) => void hostOperation('clipboard', { text }).catch(console.error),
  openPath: (file) => hostOperation<string>('openPath', { path: file }),
  reveal: (file) => void hostOperation('reveal', { path: file }).catch(console.error),
  openExternal: (url) => hostOperation('openUrl', { url }),
  // R-307: some application handles <scheme>:// when the scheme is registered as a URL protocol.
  protocolReady(scheme) {
    if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme)) return false
    const known = protocols.get(scheme)
    if (known && Date.now() - known.checked < 10_000) return known.ready
    let ready = false
    try {
      execFileSync('reg', ['query', `HKCR\\${scheme}`, '/v', 'URL Protocol'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      })
      ready = true
    } catch {}
    protocols.set(scheme, { ready, checked: Date.now() })
    return ready
  },
  cipher: await chromiumCipher(userData, async (data, protect) =>
    Buffer.from(
      await hostOperation<string>(protect ? 'protect' : 'unprotect', {
        data: data.toString('base64'),
      }),
      'base64'
    )
  ),
  async videoThumbnail(file) {
    const { width, height, bgra } = await hostOperation<{
      width: number
      height: number
      bgra: string
    }>('videoThumbnail', { path: file })
    const pixels = Buffer.from(bgra, 'base64')
    for (let i = 0; i < pixels.length; i += 4) {
      const blue = pixels[i]
      pixels[i] = pixels[i + 2]
      pixels[i + 2] = blue
    }
    return sharp(pixels, { raw: { width, height, channels: 4 } })
      .removeAlpha()
      .jpeg({ quality: 85 })
      .toBuffer()
  },
  async decodeImage(url) {
    return Buffer.from(
      await pageOperation<string>('decodeImage', { url, edge: THUMB_EDGE }),
      'base64'
    )
  },
  async fileResponse(file, request) {
    const size = (await stat(file)).size
    const body = Readable.toWeb(createReadStream(file)) as ReadableStream
    request.signal.addEventListener('abort', () => void body.cancel().catch(() => {}))
    return new Response(body, {
      headers: {
        'Content-Length': String(size),
        'Content-Type':
          imageTypes[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream',
      },
    })
  },
  hiddenAttributes: {
    list: (directory) => hostOperation('hiddenNames', { path: directory }),
    hide: (directories) => hostOperation('hideFolders', { paths: directories }),
  },
  send(event, data) {
    // A window minimized after the close was asked for may be asleep, and its page has to close it.
    if (event !== 'window:closeWhenIdle') return emit(event, data)
    void hostOperation('wake')
      .catch(() => {})
      .then(() => emit(event, data))
  },
}
// Closed before anything was started.
if (stopping) process.exit(0)

const backend: Backend = await startBackend(userData, host, {
  testData: !!testData,
  signal: starting.signal,
})
running = backend
const channels: Record<string, (...args: unknown[]) => Promise<unknown>> = {
  ...(backend.channels as Record<Channel, (...args: unknown[]) => Promise<unknown>>),
  // R-628: the page only knows the id of a dropped file; its path comes from the host.
  'explorer:subtitleDrop': async (rowId, dropId) => {
    const file = await droppedFile(String(dropId))
    if (!file) throw new Error('需由檔案總管拖入實際字幕檔')
    return backend.channels['explorer:subtitleDrop'](rowId, file)
  },
  ...(testData
    ? { 'test:host': async (answers) => testHost(answers as Record<string, unknown> | null) }
    : {}),
  // The window asks before it closes; true lets it close. unsaved: the page has changes not saved (beforeunload).
  'window:close': async (unsaved) => {
    const decision = backend.closeRequest()
    if (decision === 'wait') return false
    if (decision === 'busy') {
      await hostOperation('notice', {
        message: backend.text('操作仍在進行'),
        detail: backend.text('請等候目前的操作完成，再關閉程式。'),
        button: backend.text('繼續等待'),
      })
      return false
    }
    if (unsaved !== true) return true
    return hostOperation<boolean>('confirm', {
      question: true,
      message: backend.text('要放棄尚未保存的變更嗎？'),
      detail: backend.text('返回可繼續編輯；放棄後會關閉或重新載入畫面。'),
      accept: backend.text('放棄變更'),
      cancel: backend.text('返回編輯'),
    })
  },
}

function allowOrigin(req: http.IncomingMessage, res: http.ServerResponse) {
  // Always, or a picture first shown by an <img> (no Origin) would be reused from the cache for a fetch and refused.
  res.setHeader('Vary', 'Origin')
  const origin = req.headers.origin
  if (origin && origins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-morph-token, range')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
  }
}

async function send(res: http.ServerResponse, response: Response) {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'access-control-allow-origin') res.setHeader(key, value)
  })
  if (!response.body) return res.end()
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
  res.on('close', () => body.destroy())
  body.on('error', () => res.destroy())
  body.pipe(res)
}

const MAX_BODY = 16 * 1024 * 1024

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new Error('request too large')
    chunks.push(chunk as Buffer)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
}

function json(res: http.ServerResponse, value: unknown) {
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

// Chromium opens at most six connections to one port. Media, channels, and what must always get through (events,
// cancelling, closing, pictures the page decodes for a waiting thumbnail) each have a port, so none can block another.
const ports: number[] = []
const mediaPrefix = `/m/${mediaToken}/`

async function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  try {
    // DNS rebinding: a web page that renames itself to 127.0.0.1 still sends its own name as Host.
    if (req.headers.host !== `127.0.0.1:${req.socket.localPort}`) {
      res.statusCode = 421
      return res.end()
    }
    allowOrigin(req, res)
    if (req.method === 'OPTIONS') return res.end()
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname.startsWith(mediaPrefix)) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405
        return res.end()
      }
      const abort = new AbortController()
      res.on('close', () => abort.abort())
      const headers = new Headers()
      if (req.headers.range) headers.set('range', req.headers.range)
      const request = new Request(`http://media${url.pathname}${url.search}`, {
        headers,
        signal: abort.signal,
      })
      const [hostname, ...parts] = url.pathname
        .slice(mediaPrefix.length)
        .split('/')
        .filter(Boolean)
        .map(decodeURIComponent)
      let response: Response
      try {
        response = await backend.media(hostname ?? '', parts, request)
      } catch {
        response = new Response(null, { status: 404 })
      }
      return await send(res, response)
    }
    // EventSource cannot send a header.
    const given =
      url.pathname === '/events' ? url.searchParams.get('t') : req.headers['x-morph-token']
    if (given !== token || !origins.has(req.headers.origin ?? '')) {
      res.statusCode = 403
      return res.end()
    }
    if (url.pathname === '/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      const write = (event: string, data: unknown) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      connectPage(write)
      res.on('close', () => disconnectPage(write))
      return
    }
    if (url.pathname === '/page-reply' && req.method === 'POST') {
      const { id, value, error } = (await readJson(req)) as {
        id: string
        value: unknown
        error?: string
      }
      pageReply(String(id), value, error ? String(error) : undefined)
      return res.end()
    }
    const channel = url.pathname.startsWith('/ipc/')
      ? channels[decodeURIComponent(url.pathname.slice(5))]
      : undefined
    if (!channel || req.method !== 'POST') {
      res.statusCode = 404
      return res.end()
    }
    if (stopping) {
      res.statusCode = 503
      return res.end()
    }
    const args = await readJson(req)
    try {
      json(res, { ok: true, result: (await channel(...(Array.isArray(args) ? args : []))) ?? null })
    } catch (error) {
      json(res, { ok: false, error: String((error as Error)?.message ?? error) })
    }
  } catch (error) {
    console.error(error)
    if (!res.headersSent) res.statusCode = 500
    res.end()
  }
}

for (let i = 0; i < 3; i++) {
  const server = http.createServer((req, res) => void answer(req, res))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  ports.push((server.address() as AddressInfo).port)
}
// R-627: addresses the backend hands out point at this server.
setMediaUrlBase(`http://127.0.0.1:${ports[0]}${mediaPrefix}`)
process.on('exit', () => backend.close())
// UI tests keep the start screen on view by putting this file there.
while (testData && !stopping && existsSync(path.join(userData, 'hold-start'))) {
  await new Promise((done) => setTimeout(done, 50))
}
// The Tauri host reads this line: the ports for media, channels and control.
console.log(`MORPH_SIDECAR_PORTS ${ports.join(' ')}`)
