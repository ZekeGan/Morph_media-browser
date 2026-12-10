// R-626 spike: the existing main-process code (electron/) run under plain Node, for a Tauri window.
// It serves what electron/main.ts serves over IPC and media://, as HTTP on 127.0.0.1:
//   POST /ipc/<channel>        the five invoke channels (JSON body = arguments, JSON reply)
//   GET  /events               server-sent events: library:progress, explorer:subtitleProgress, host
//   POST /host-reply           result of a host operation (see host.ts)
//   GET  /m/<token>/<media>    what media://<media> serves (images, Range streams, covers)
// Every request carries the per-launch token (header x-morph-token, or in the /m/ path for <img>/<video>).
// Spike only: no window-close bookkeeping, no video thumbnails (nativeImage), no key store (safeStorage).
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import { Readable } from 'node:stream'

import type { LocaleId } from '../../shared/locales'
import { setMediaUrlBase } from '../../shared/mediaUrl'
import { nativeText } from '../../shared/native-messages'
import { type DesktopOperations, Explorer } from '../../electron/explorer'
import { isExplorerRequest, isLibraryRequest, isWorkspaceCommand, ref } from '../../electron/ipc-requests'
import { Library } from '../../electron/library'
import { libraryDispatcher } from '../../electron/library-dispatch'
import { searchSources } from '../../electron/sources/search'
import { decodeThumbnail, SHARP_TYPES } from '../../electron/thumbnail-decode'
import { WorkspaceStore } from '../../electron/workspace'

import { connectHost, emit, hostOperation, hostReply } from './host'

const token = process.env.MORPH_SPIKE_TOKEN ?? ''
const userData = process.env.MORPH_SPIKE_DATA ?? ''
// Tauri 2 on Windows serves the page from http://tauri.localhost; `pnpm dev` from Vite.
const origins = new Set(['http://tauri.localhost', 'https://tauri.localhost', 'http://localhost:5173'])
if (!token || !userData) throw new Error('MORPH_SPIKE_TOKEN and MORPH_SPIKE_DATA are required')

let nativeLocale: LocaleId = 'zh-TW'
const nt = (source: Parameters<typeof nativeText>[0]) => nativeText(source, nativeLocale)

const library = new Library(userData, (progress) => emit('library:progress', progress))
let startupError = ''
try {
  await library.init()
} catch (error) {
  startupError = String(error)
  console.error(error)
}
const workspace = new WorkspaceStore(userData, [Intl.DateTimeFormat().resolvedOptions().locale])
await workspace.init()
const projectIds = () => library.snapshot().projects.map((link) => link.projectId)
nativeLocale = (await workspace.read(projectIds())).prefs.locale ?? 'zh-TW'
const dispatch = libraryDispatcher({ library, workspace, window: () => ({}), text: nt })

const desktop: DesktopOperations = {
  external: (url) => hostOperation('openUrl', { url }),
  choose: async (kind, initialPath) =>
    (await hostOperation<string | null>('choose', {
      directory: kind === 'folder',
      defaultPath: initialPath,
    })) ?? undefined,
  open: async (file) => {
    const error = await hostOperation<string>('openPath', { path: file })
    if (error) throw new Error(error)
  },
  reveal: (file) => void hostOperation('reveal', { path: file }),
  launch: () => Promise.reject(new Error('試點版不啟動外部程式')),
  sourceLanguages: () => workspace.sourceLanguages(),
  subtitleProgress: (progress) => emit('explorer:subtitleProgress', progress),
  thumbnail: async (file, mime) => {
    if (mime && SHARP_TYPES.has(mime)) return decodeThumbnail(file)
    throw new Error('試點版沒有這種縮圖')
  },
}
const explorer = new Explorer(library, userData, desktop)

const channels: Record<string, (...args: unknown[]) => Promise<unknown>> = {
  async library(request) {
    if (!isLibraryRequest(request)) throw new Error('無效的操作')
    if (request.action === 'cancelScan') {
      library.cancelScan()
      return { snapshot: library.snapshot() }
    }
    if (request.action === 'snapshot' && startupError) {
      return { snapshot: library.snapshot(), notice: { level: 'error', message: startupError } }
    }
    return library.run(() => dispatch(request))
  },
  async explorer(request) {
    if (!isExplorerRequest(request)) throw new Error('無效的操作')
    if (request.action === 'metadataSearch') {
      return searchSources(request.query, fetch, workspace.sourceLanguages(), {
        sources: request.sources,
      })
    }
    return library.run(() => explorer.request(request))
  },
  async subtitleDrop(rowId, file) {
    if (!ref(rowId) || !ref(file)) throw new Error('無效的操作')
    return library.run(() => explorer.droppedSubtitle(rowId, file))
  },
  async workspaceRead() {
    return workspace.read(projectIds())
  },
  async workspaceUpdate(command) {
    if (!isWorkspaceCommand(command)) throw new Error('無效的操作')
    const state = await workspace.update(command, projectIds())
    nativeLocale = state.prefs.locale ?? 'zh-TW'
    return state
  },
}

async function media(request: Request, mediaPath: string): Promise<Response> {
  const [host, ...parts] = mediaPath.split('/').filter(Boolean).map(decodeURIComponent)
  if (host === 'audio-cover' && parts.length === 2) {
    return explorer.audioCover(parts[0], parts[1], request.signal)
  }
  if ((host === 'file' || host === 'thumb') && parts.length === 2) {
    return explorer.stream(parts[0], parts[1], request, host === 'thumb')
  }
  if (host === 'cover' && parts.length === 1) return explorer.folderCover(parts[0], request)
  if (host === 'nth' && parts.length === 2) {
    return explorer.nthImage(parts[0], Number(parts[1]), request)
  }
  if (host === 'archive' && parts.length === 4) {
    return explorer.archiveStream(parts[0], parts[1], parts[2], parts[3])
  }
  if (host === 'asset' && parts.length === 2) {
    const asset = await library.asset(parts[0], parts[1])
    const size = (await stat(asset.file)).size
    const body = Readable.toWeb(createReadStream(asset.file)) as ReadableStream
    return new Response(body, { headers: { 'Content-Length': String(size) } })
  }
  return new Response(null, { status: 403 })
}

function cors(req: http.IncomingMessage, res: http.ServerResponse) {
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
  body.pipe(res)
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
}

const server = http.createServer(async (req, res) => {
  cors(req, res)
  if (req.method === 'OPTIONS') return res.end()
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  try {
    if (url.pathname.startsWith(`/m/${token}/`)) {
      const abort = new AbortController()
      res.on('close', () => abort.abort())
      const headers = new Headers()
      if (req.headers.range) headers.set('range', req.headers.range)
      const request = new Request(`http://media/${url.pathname}${url.search}`, {
        headers,
        signal: abort.signal,
      })
      return await send(res, await media(request, url.pathname.slice(`/m/${token}/`.length)))
    }
    const given = req.headers['x-morph-token'] ?? url.searchParams.get('t')
    if (given !== token) {
      res.statusCode = 403
      return res.end()
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      connectHost((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
      res.on('close', () => connectHost(undefined))
      return
    }
    if (url.pathname === '/host-reply' && req.method === 'POST') {
      const { id, value } = (await readJson(req)) as { id: string; value: unknown }
      hostReply(id, value)
      return res.end()
    }
    const channel = url.pathname.startsWith('/ipc/') && channels[url.pathname.slice(5)]
    if (channel && req.method === 'POST') {
      const args = (await readJson(req)) as unknown[]
      try {
        const result = await channel(...(Array.isArray(args) ? args : []))
        res.setHeader('content-type', 'application/json')
        return res.end(JSON.stringify({ ok: true, result: result ?? null }))
      } catch (error) {
        res.setHeader('content-type', 'application/json')
        return res.end(JSON.stringify({ ok: false, error: String((error as Error)?.message ?? error) }))
      }
    }
    res.statusCode = 404
    res.end()
  } catch (error) {
    console.error(error)
    if (!res.headersSent) res.statusCode = 500
    res.end()
  }
})

server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  // R-627: addresses the main-process code hands out point at this server.
  setMediaUrlBase(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/m/${token}/`)
  // The Tauri host reads this line to learn the port.
  console.log(`MORPH_SIDECAR_PORT ${typeof address === 'object' && address ? address.port : 0}`)
})

process.stdin.on('end', () => {
  // The host closed our stdin: it has exited, so do we.
  explorer.close()
  process.exit(0)
})
process.stdin.resume()
