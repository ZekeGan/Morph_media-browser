// R-628: the Node side of the Tauri host. It starts the app through electron/backend.ts, as electron/main.ts
// does, and serves on 127.0.0.1 what Electron serves over IPC and media://:
//   POST /ipc/<channel>          the backend's channels (library:request, explorer:request, ...), and window:close
//   GET  /events?t=<token>       events for the page (server-sent events)
//   POST /page-reply             the page's answer to a page operation
//   GET  /m/<token>/<media path> what media://<media path> serves (images, Range streams, covers)
// Every request must carry the per-launch token and the exact Host 127.0.0.1:<port>; only the Tauri page's origin
// may read the answers. The host (tauri/app) starts this with MORPH_TOKEN and reads the port from stdout.
import { execFileSync } from 'node:child_process'
import { createReadStream, openSync, closeSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'

import { imageTypes } from '../../shared/images'
import { setMediaUrlBase } from '../../shared/mediaUrl'
import { type Backend, type Channel, type NativeHost, startBackend } from '../../electron/backend'
import { THUMB_EDGE } from '../../electron/media-files'
import { resolveUserDataDir } from '../../electron/userdata'

import { connectPage, emit, hostOperation, listenToHost, pageOperation, pageReply } from './host'
import { chromiumCipher } from './safe-storage'
import sharp from 'sharp'

const token = process.env.MORPH_TOKEN ?? ''
if (!/^[0-9a-f]{32}$/.test(token)) throw new Error('MORPH_TOKEN is required')
const testData = process.env.MEDIA_VIEWER_TEST_DATA
// Tauri 2 on Windows serves the page from http://tauri.localhost; `pnpm tauri:dev` from Vite.
const origins = new Set(['http://tauri.localhost'])
if (process.env.MORPH_DEV_URL) origins.add(new URL(process.env.MORPH_DEV_URL).origin)

listenToHost(() => process.exit(0))

// Same place as the Electron version: %APPDATA%\morph (R-587), or the UI tests' folder.
let userData: string
if (testData) {
  userData = path.resolve(testData)
} else {
  const resolved = resolveUserDataDir(process.env.APPDATA ?? '')
  if (resolved.conflict)
    console.warn('Both morph and legacy media-viewer userData folders exist; using morph.')
  userData = resolved.dir
}

// The Electron version holds <userData>\lockfile open while it runs; both on the same data would overwrite each other.
function electronRunning() {
  try {
    closeSync(openSync(path.join(userData, 'lockfile'), 'r+'))
    return false
  } catch (error) {
    return ['EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')
  }
}
if (electronRunning()) {
  console.log('MORPH_SIDECAR_ERROR electron')
  process.exit(1)
}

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
  send: emit,
}

const backend: Backend = await startBackend(userData, host, { testData: !!testData })
const channels: Record<string, (...args: unknown[]) => Promise<unknown>> = {
  ...(backend.channels as Record<Channel, (...args: unknown[]) => Promise<unknown>>),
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
  const origin = req.headers.origin
  if (origin && origins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-morph-token, range')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
    res.setHeader('Vary', 'Origin')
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

let port = 0
const mediaPrefix = `/m/${token}/`

const server = http.createServer(async (req, res) => {
  try {
    // DNS rebinding: a web page that renames itself to 127.0.0.1 still sends its own name as Host.
    if (req.headers.host !== `127.0.0.1:${port}`) {
      res.statusCode = 421
      return res.end()
    }
    allowOrigin(req, res)
    if (req.method === 'OPTIONS') return res.end()
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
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
    const given = req.headers['x-morph-token'] ?? url.searchParams.get('t')
    if (given !== token) {
      res.statusCode = 403
      return res.end()
    }
    if (url.pathname === '/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      const write = (event: string, data: unknown) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      connectPage(write)
      res.on('close', () => connectPage(undefined))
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
})

server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  port = typeof address === 'object' && address ? address.port : 0
  // R-627: addresses the backend hands out point at this server.
  setMediaUrlBase(`http://127.0.0.1:${port}${mediaPrefix}`)
  // The Tauri host reads this line to learn the port.
  console.log(`MORPH_SIDECAR_PORT ${port}`)
})

process.on('exit', () => backend.close())
