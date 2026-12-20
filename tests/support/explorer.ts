// R-664: Rust-backed Explorer test client calling morph-core.exe directly (`explorerDispatch`, `fileRange`,
// `fileRead`, `servedFile`, `audioTags`, `audioCover`, `thumbRead`, `thumbWrite`, `pictureThumbnail`, `probeFile`).
import os from 'node:os'
import path from 'node:path'

import type { AudioTags } from '../../src/shared/album'
import type {
  ExplorerRequest,
  ExplorerResponse,
  MediaEntry,
  SubtitleProgress,
} from '../../src/shared/explorer'
import type { LocaleId } from '../../src/shared/locales'
import type { MediaSort } from '../../src/shared/media'
import { mediaUrl } from '../../src/shared/mediaUrl'

import { coreOperation } from './core'
import type { Library } from './library'
import { type KeyStore, SearchIndex } from './rust-core'

export const THUMB_EDGE = 640
export const STREAM_PART = 1024 * 1024
export const THUMBNAIL_WORKERS = Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2)))

export const imageTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
}

export const mediaTypes: Record<string, [MediaEntry['kind'], string]> = {
  '.mp3': ['audio', 'audio/mpeg'],
  '.m4a': ['audio', 'audio/mp4'],
  '.aac': ['audio', 'audio/aac'],
  '.wav': ['audio', 'audio/wav'],
  '.flac': ['audio', 'audio/flac'],
  '.ogg': ['audio', 'audio/ogg'],
  '.opus': ['audio', 'audio/ogg'],
  '.weba': ['audio', 'audio/webm'],
  '.pdf': ['pdf', 'application/pdf'],
  '.zip': ['archive', 'application/zip'],
  '.cbz': ['archive', 'application/zip'],
  '.cbr': ['archive', 'application/vnd.comicbook-rar'],
  '.cb7': ['archive', 'application/x-7z-compressed'],
  '.txt': ['text', 'text/plain; charset=utf-8'],
  '.epub': ['text', 'application/epub+zip'],
  '.md': ['text', 'text/markdown; charset=utf-8'],
  '.png': ['image', 'image/png'],
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.gif': ['image', 'image/gif'],
  '.webp': ['image', 'image/webp'],
  '.mp4': ['video', 'video/mp4'],
  '.webm': ['video', 'video/webm'],
  '.mkv': ['video', 'video/x-matroska'],
  '.avi': ['video', 'video/x-msvideo'],
  '.mov': ['video', 'video/quicktime'],
  '.srt': ['subtitle', 'text/plain'],
  '.vtt': ['subtitle', 'text/vtt'],
  '.ass': ['subtitle', 'text/plain'],
  '.ssa': ['subtitle', 'text/plain'],
}

export const probeFile = (file: string) =>
  coreOperation<'zip' | 'rar' | '7z' | 'gzip' | 'html' | 'empty' | 'media' | 'unknown'>(
    'probeFile',
    { path: path.resolve(file) }
  )

export interface DesktopOperations {
  choose: (
    kind: 'folder' | 'file' | 'game' | 'exe' | 'subtitle',
    initialPath?: string
  ) => Promise<string | undefined>
  open: (file: string) => Promise<void>
  reveal?: (file: string) => void
  external?: (url: string) => Promise<void>
  launch: (
    file: string,
    args: string[],
    onExit?: (started: number, ended: number) => void
  ) => Promise<void>
  protocolReady?: (scheme: string) => boolean
  localeEmulator?: () => string | undefined
  setLocaleEmulator?: (file: string | undefined) => Promise<void>
  flashPlayer?: () => string | undefined
  setFlashPlayer?: (file: string | undefined) => Promise<void>
  videoPlayer?: () => string | undefined
  setVideoPlayer?: (file: string | undefined) => Promise<void>
  sourceLanguages?: () => LocaleId[]
  subtitleProgress?: (progress: SubtitleProgress) => void
  keyStore?: KeyStore
  played?: (folderId: string, started: number, ended: number) => void
  thumbnail: (file: string, mime?: string, url?: string) => Promise<Buffer>
  fileResponse?: (file: string, request: Request) => Promise<Response>
}

interface DispatchReply {
  response: ExplorerResponse
  opened: string[]
  revealed: string[]
  externals: string[]
  launched: { file: string; args: string[]; played?: string | null }[]
  progress?: SubtitleProgress[]
}

const thumbVersion = (stat: { size: number; mtimeMs: number }) =>
  `${stat.size}-${stat.mtimeMs}-${THUMB_EDGE}`

export class Explorer {
  readonly index: SearchIndex
  private settingsStore?: Promise<string>
  private lastPrograms: Record<string, string | undefined> = {}
  private lastSourceLanguages?: string

  readonly embeddedSubtitles = {
    clear: () => {
      void this.library
        .opened()
        .then((libraryStore) =>
          coreOperation('explorerDispatch', { libraryStore, clearEmbedded: true })
        )
        .catch(() => {})
    },
  }

  constructor(
    readonly library: Library,
    readonly root: string,
    readonly desktop: DesktopOperations
  ) {
    this.index = new SearchIndex(path.join(root, 'search.sqlite'))
  }

  private async settings(): Promise<string> {
    this.settingsStore ??= coreOperation<{ store: string }>('settingsOpen', {
      path: path.resolve(this.root),
      languages: ['zh-TW'],
    }).then((r) => r.store)
    return this.settingsStore
  }

  private async syncDesktopSettings(settingsStore: string) {
    const programs: [
      'localeEmulator' | 'flashPlayer' | 'videoPlayer',
      (() => string | undefined)?,
    ][] = [
      ['localeEmulator', this.desktop.localeEmulator],
      ['flashPlayer', this.desktop.flashPlayer],
      ['videoPlayer', this.desktop.videoPlayer],
    ]
    for (const [name, getter] of programs) {
      if (!getter) continue
      const current = getter()
      if (this.lastPrograms[name] !== current) {
        this.lastPrograms[name] = current
        await coreOperation('settings', {
          store: settingsStore,
          do: 'program',
          name,
          file: current ?? null,
        })
      }
    }
    if (this.desktop.sourceLanguages) {
      const langs = this.desktop.sourceLanguages()
      const key = JSON.stringify(langs)
      if (this.lastSourceLanguages !== key) {
        this.lastSourceLanguages = key
        await coreOperation('settings', {
          store: settingsStore,
          do: 'update',
          ids: [],
          command: JSON.stringify({ action: 'sourceLanguages', languages: langs }),
        })
      }
    }
  }

  private async pickForAction(request: ExplorerRequest): Promise<(string | null)[]> {
    switch (request.action) {
      case 'bindTarget': {
        if (request.url !== undefined || request.shortcut !== undefined) return []
        const row = this.library.snapshot().rows.find((r) => r.rowId === request.rowId)
        const project = this.library
          .snapshot()
          .projects.find((p) => p.projectId === row?.projectId)?.project
        const tpl = project?.actionTemplates?.find((t) => t.id === request.templateId)
        if (tpl?.kind === 'url' || tpl?.kind === 'shortcut') return []
        if (tpl?.kind === 'file-app') {
          const app = await this.desktop.choose('exe', row?.path)
          if (!app) return [null]
          const file = await this.desktop.choose('file', row?.path)
          return [app, file ?? null]
        }
        const kind = tpl?.kind === 'folder' ? 'folder' : tpl?.kind === 'file' ? 'file' : 'game'
        return [(await this.desktop.choose(kind, row?.path)) ?? null]
      }
      case 'chooseSaveFolder': {
        if (request.clear) return []
        const row = this.library.snapshot().rows.find((r) => r.rowId === request.rowId)
        return [(await this.desktop.choose('folder', row?.path)) ?? null]
      }
      case 'chooseSubtitle': {
        const row = this.library.snapshot().rows.find((r) => r.rowId === request.rowId)
        return [(await this.desktop.choose('subtitle', row?.path)) ?? null]
      }
      case 'chooseLocaleEmulator':
      case 'chooseFlashPlayer':
      case 'chooseVideoPlayer':
        return request.clear ? [] : [(await this.desktop.choose('exe')) ?? null]
      default:
        return []
    }
  }

  private async applyHostEffects(request: ExplorerRequest | null, reply: DispatchReply) {
    for (const p of reply.progress ?? []) this.desktop.subtitleProgress?.(p)
    for (const file of reply.opened) await this.desktop.open(file)
    for (const file of reply.revealed) this.desktop.reveal?.(file)
    for (const url of reply.externals) await this.desktop.external?.(url)
    for (const item of reply.launched) {
      const onExit = item.played
        ? (started: number, ended: number) => this.desktop.played?.(item.played!, started, ended)
        : undefined
      await this.desktop.launch(item.file, item.args, onExit)
    }
    if (request && !reply.response.cancelled) {
      if (request.action === 'chooseLocaleEmulator') {
        const val = request.clear ? undefined : reply.response.localeEmulator
        this.lastPrograms.localeEmulator = val
        await this.desktop.setLocaleEmulator?.(val)
      } else if (request.action === 'chooseFlashPlayer') {
        const val = request.clear ? undefined : reply.response.flashPlayer
        this.lastPrograms.flashPlayer = val
        await this.desktop.setFlashPlayer?.(val)
      } else if (request.action === 'chooseVideoPlayer') {
        const val = request.clear ? undefined : reply.response.videoPlayer
        this.lastPrograms.videoPlayer = val
        await this.desktop.setVideoPlayer?.(val)
      }
    }
  }

  async request(request: ExplorerRequest): Promise<ExplorerResponse> {
    const libraryStore = await this.library.opened()
    const settingsStore = await this.settings()
    await this.syncDesktopSettings(settingsStore)
    const choices = await this.pickForAction(request)
    const reply = await coreOperation<DispatchReply>('explorerDispatch', {
      libraryStore,
      settingsStore,
      request,
      host: {
        mediaBase: mediaUrl(''),
        choices,
        steamReady: this.desktop.protocolReady ? this.desktop.protocolReady('steam') : false,
      },
    })
    await this.applyHostEffects(request, reply)
    if (reply.response.snapshot) {
      // Keep the JS Library test client snapshot in sync after Rust-side mutations.
      await this.library.sync()
    }
    return reply.response
  }

  async droppedSubtitle(rowId: string, file: string): Promise<ExplorerResponse> {
    const libraryStore = await this.library.opened()
    const settingsStore = await this.settings()
    const reply = await coreOperation<DispatchReply>('explorerDispatch', {
      libraryStore,
      settingsStore,
      rowId,
      dropFile: file,
      host: { mediaBase: mediaUrl('') },
    })
    await this.applyHostEffects(null, reply)
    return reply.response
  }

  async content(
    rowId: string,
    limit?: number,
    cursor?: string,
    sort?: MediaSort
  ): Promise<NonNullable<ExplorerResponse['content']>> {
    const reply = await this.request({
      action: 'content',
      rowId,
      ...(cursor !== undefined ? { cursor } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(sort !== undefined ? { sort } : {}),
    })
    return reply.content!
  }

  async folderCover(rowId: string, request: Request): Promise<Response> {
    const store = await this.library.opened()
    const row = this.library.snapshot().rows.find((r) => r.rowId === rowId)
    if (!row) return new Response(null, { status: 404 })
    const full = new URL(request.url).searchParams.get('full') === '1'
    const names = await coreOperation<string[]>('folderFiles', { path: row.path }).catch(() => [])
    const images = names.filter((n) => {
      const ext = path.extname(n).toLowerCase()
      return mediaTypes[ext]?.[0] === 'image'
    })
    const named = images.filter((n) =>
      /^(cover|folder|front|artist)$/i.test(path.basename(n, path.extname(n)))
    )
    const chosen = named.length === 1 ? named[0] : images[0]
    if (!chosen) return new Response(null, { status: 404 })
    const mime = mediaTypes[path.extname(chosen).toLowerCase()]![1]
    const id = await coreOperation<string>('serveFile', { store, rowId, name: chosen, mime })
    return this.stream(rowId, id, request, !full)
  }

  async nthImage(rowId: string, index: number, request: Request): Promise<Response> {
    if (!Number.isInteger(index) || index < 1 || index > 999) {
      return new Response(null, { status: 404 })
    }
    const store = await this.library.opened()
    const row = this.library.snapshot().rows.find((r) => r.rowId === rowId)
    if (!row) return new Response(null, { status: 404 })
    const names = await coreOperation<string[]>('folderFiles', { path: row.path }).catch(() => [])
    const images = names.filter((n) => {
      const ext = path.extname(n).toLowerCase()
      return mediaTypes[ext]?.[0] === 'image'
    })
    const chosen = images[index - 1]
    if (!chosen) return new Response(null, { status: 404 })
    const mime = mediaTypes[path.extname(chosen).toLowerCase()]![1]
    const id = await coreOperation<string>('serveFile', { store, rowId, name: chosen, mime })
    const full = new URL(request.url).searchParams.get('full') === '1'
    return this.stream(rowId, id, request, !full)
  }

  async file(rowId: string, fileId: string) {
    const store = await this.library.opened()
    return coreOperation<{
      file: string
      mime: string
      stat: { size: number; mtimeMs: number }
    }>('servedFile', { store, rowId, fileId })
  }

  async stream(rowId: string, fileId: string, request: Request, thumb = false): Promise<Response> {
    let entry: { file: string; mime: string; stat: { size: number; mtimeMs: number } }
    try {
      entry = await this.file(rowId, fileId)
    } catch {
      return new Response(null, { status: 404 })
    }
    if (thumb) {
      if (!entry.mime.startsWith('image/') && !entry.mime.startsWith('video/')) {
        return new Response(null, { status: 415 })
      }
      const madeAt = entry.mime.startsWith('video/') ? '480' : String(THUMB_EDGE)
      const kept = await coreOperation<
        { name: string } | { value: { name: string }; bytes: Buffer }
      >('thumbRead', {
        root: path.resolve(this.root),
        file: entry.file,
        size: entry.stat.size,
        modified: entry.stat.mtimeMs,
        madeAt,
      })
      const thumbName = 'value' in kept ? kept.value.name : kept.name
      let bytes = 'bytes' in kept ? kept.bytes : undefined
      if (!bytes) {
        try {
          bytes = await this.desktop.thumbnail(
            entry.file,
            entry.mime,
            mediaUrl(`file/${rowId}/${fileId}`)
          )
        } catch {
          return new Response(null, { status: 404 })
        }
        await coreOperation('thumbWrite', {
          root: path.resolve(this.root),
          name: thumbName,
          bytes: bytes.toString('base64'),
        }).catch(() => {})
      }
      const url = new URL(request.url)
      const cache =
        url.searchParams.get('v') === thumbVersion(entry.stat)
          ? 'private, max-age=86400, immutable'
          : 'no-cache'
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'image/jpeg',
          'Cache-Control': cache,
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    if (
      !entry.mime.startsWith('image/') &&
      !entry.mime.startsWith('video/') &&
      !entry.mime.startsWith('audio/') &&
      entry.mime !== 'application/pdf'
    ) {
      return new Response(null, { status: 415 })
    }
    let info: { status: number; size: number; start?: number; end?: number; identity: string }
    try {
      info = await coreOperation('fileRange', {
        path: entry.file,
        range: request.headers.get('range') ?? undefined,
      })
    } catch {
      return new Response(null, { status: 404 })
    }
    if (info.status === 416) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${info.size}` },
      })
    }
    const start = info.start ?? 0
    const end = info.end ?? -1
    const length = info.size === 0 || end < start ? 0 : end - start + 1
    const headers: Record<string, string> = {
      'Content-Type': entry.mime,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Content-Length': String(length),
    }
    if (info.status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
    if (request.method === 'HEAD' || length === 0) {
      return new Response(null, { status: info.status, headers })
    }
    let at = start
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (at > end) return controller.close()
        const chunkLen = Math.min(STREAM_PART, end - at + 1)
        const chunk = await coreOperation<Buffer>('fileRead', {
          path: entry.file,
          start: at,
          length: chunkLen,
          identity: info.identity,
        })
        if (!chunk.length) return controller.close()
        controller.enqueue(new Uint8Array(chunk))
        at += chunk.length
      },
    })
    return new Response(body, { status: info.status, headers })
  }

  async archiveStream(rowId: string, fileId: string, token: string, number: string) {
    try {
      const store = await this.library.opened()
      const res = await coreOperation<{ value: { mime: string }; bytes: Buffer }>('archiveRead', {
        store,
        rowId,
        fileId,
        token,
        number,
      })
      return new Response(new Uint8Array(res.bytes), {
        status: 200,
        headers: {
          'Content-Type': res.value.mime,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    } catch {
      return new Response(null, { status: 404 })
    }
  }

  async close() {
    const libraryStore = await this.library.opened().catch(() => '')
    if (libraryStore) {
      await coreOperation('explorerDispatch', { libraryStore, close: true }).catch(() => {})
    }
    await this.index.close().catch(() => {})
    await coreOperation('factsClose', { index: path.join(this.root, 'media-facts.sqlite') }).catch(
      () => {}
    )
  }
}

// --- Audio helpers for tests/audio-tags.test.ts ---

interface AudioHostLike {
  file(
    rowId: string,
    id: string
  ): Promise<{ file: string; mime?: string; stat: { size: number; mtimeMs: number } }>
}

export async function audioTags(
  ex: AudioHostLike,
  rowId: string,
  fileIds: string[]
): Promise<Record<string, AudioTags>> {
  const out: Record<string, AudioTags> = {}
  for (const id of fileIds) {
    try {
      const entry = await ex.file(rowId, id)
      if (!entry.mime?.startsWith('audio/')) {
        out[id] = {}
        continue
      }
      out[id] = await coreOperation<AudioTags>('audioTags', { path: entry.file })
    } catch {
      out[id] = {}
    }
  }
  return out
}

export async function readAudioCover(
  ex: AudioHostLike,
  rowId: string,
  fileId: string
): Promise<{ mime: string; bytes: Buffer } | { status: number }> {
  let entry: { file: string; mime?: string }
  try {
    entry = await ex.file(rowId, fileId)
  } catch {
    return { status: 422 }
  }
  if (!entry.mime?.startsWith('audio/')) return { status: 415 }
  const reply = await coreOperation<
    { value: { mime: string }; bytes: Buffer } | { status: number }
  >('audioCover', { path: entry.file })
  if ('value' in reply) return { mime: reply.value.mime, bytes: reply.bytes }
  return reply
}

export async function audioCover(
  ex: AudioHostLike,
  rowId: string,
  fileId: string,
  signal?: AbortSignal
): Promise<Response> {
  if (signal?.aborted) return new Response(null, { status: 499 })
  const found = await readAudioCover(ex, rowId, fileId)
  if ('status' in found) return new Response(null, { status: found.status })
  return new Response(new Uint8Array(found.bytes), {
    status: 200,
    headers: {
      'Content-Type': found.mime,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
