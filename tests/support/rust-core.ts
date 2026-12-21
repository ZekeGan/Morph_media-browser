// R-660: pure-Rust test clients (archive, game-detection, keys, media-facts, mkv-subtitles, novel, search-index,
// sources) calling morph-core.exe directly through tests/support/core.ts.
import { randomUUID } from 'node:crypto'
import path from 'node:path'

import type {
  FolderFacts,
  MetadataCandidate,
  MetadataPreview,
  NovelBook,
  SearchResult,
} from '../../src/shared/explorer'
import {
  KEY_MAYBE_NSFW,
  KEY_MISSING,
  KEY_REJECTED,
  keySite,
  type KeyStatus,
} from '../../src/shared/keys'
import type { Snapshot } from '../../src/shared/model'
import type { StableQuery } from '../../src/shared/query'
import { type MetadataSourceId, sourceForUrl } from '../../src/shared/sources'
import type { Cue } from '../../src/shared/subtitles'
import type { VobsubHeader } from '../../src/shared/vobsub'

import { version } from '../../package.json'
import { coreOperation } from './core'
import type { Library } from './library'

// --- Archive (src-tauri/core/src/zip.rs & foreign.rs) ---

export interface ArchiveImage {
  name: string
  size: number
  mime: string
}

export interface ArchiveIndex {
  modified: number
  images: ArchiveImage[]
  texts?: ArchiveImage[]
  format?: 'rar' | '7z'
  memory?: string
}

export const pageOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

function sortedArchive(index: ArchiveIndex): ArchiveIndex {
  index.images.sort((a, b) => pageOrder(a.name, b.name))
  return index
}

export const openArchive = async (file: string) =>
  sortedArchive(await coreOperation<ArchiveIndex>('archiveOpen', { path: file }))

export const epubIndex = async (file: string) =>
  sortedArchive(await coreOperation<ArchiveIndex>('zipIndex', { path: file, texts: true }))

function briefArchive(index: ArchiveIndex) {
  const { images: _images, texts: _texts, ...rest } = index
  return rest
}

export const readArchiveEntry = (file: string, index: ArchiveIndex, entry: ArchiveImage) =>
  coreOperation<Buffer>(index.memory ? 'archiveEntry' : 'zipEntry', {
    path: file,
    index: briefArchive(index),
    entry,
  })

export async function disposeArchive(index: ArchiveIndex) {
  if (index.memory) await coreOperation('archiveClose', { memory: index.memory })
}

// --- Game Detection (src-tauri/core/src/game.rs) ---

export class GameProbeLimit extends Error {
  constructor() {
    super('檔案太多，判斷不完；請確認主資料夾')
  }
}

export interface GameDetection {
  engines: string[]
  evidence: string[]
  tool?: boolean
}

export async function detectGame(dir: string, options: { sources?: boolean } = {}) {
  const { found, limit } = await coreOperation<{ found?: GameDetection | null; limit?: boolean }>(
    'detectGame',
    { path: path.resolve(dir), ...options }
  )
  if (limit) throw new GameProbeLimit()
  return found ?? undefined
}

// --- Website Keys (src-tauri/core/src/keys.rs) ---

export class KeyStore {
  constructor(private root: string) {}

  private ask<T>(action: string, args: object = {}) {
    return coreOperation<T>('keys', { path: path.resolve(this.root), do: action, ...args })
  }

  status() {
    return this.ask<Record<string, KeyStatus>>('status')
  }

  async get(site: string) {
    return (await this.ask<Record<string, string> | null>('get', { site })) ?? undefined
  }

  async set(site: string, values: Record<string, string>) {
    await this.ask('set', { site, values })
  }

  async clear(site: string) {
    await this.ask('clear', { site })
  }

  async mark(site: string, test: 'ok' | 'failed') {
    await this.ask('mark', { site, test })
  }
}

// --- Media Facts (src-tauri/core/src/facts.rs) ---

export class MediaFacts {
  private opened: Promise<unknown>

  constructor(
    private file: string,
    pause = 0
  ) {
    this.opened = coreOperation('factsOpen', { index: file, pause })
    this.opened.catch(() => {})
  }

  async read(folder: string): Promise<FolderFacts> {
    await this.opened
    return coreOperation('facts', { index: this.file, path: folder })
  }

  async close() {
    await this.opened.catch(() => {})
    await coreOperation('factsClose', { index: this.file }).catch(() => {})
  }
}

// --- Novel (src-tauri/core/src/novel.rs) ---

type RawNovel = Omit<NovelBook, 'cover' | 'images'> & { cover?: string; images?: string[] }

export async function readNovel(
  file: string,
  imageUrl: (index: number) => string
): Promise<NovelBook> {
  const {
    cover,
    images: names,
    ...book
  } = await coreOperation<RawNovel>('novelRead', {
    path: file,
  })
  if (!names) return book
  const images: Record<string, string> = Object.create(null)
  ;[...names].sort(pageOrder).forEach((name, number) => {
    images[name] = imageUrl(number)
  })
  const coverUrl = cover ? images[cover] : undefined
  return { ...book, ...(coverUrl ? { cover: coverUrl } : {}), images: { ...images } }
}

// --- MKV Subtitles (src-tauri/core/src/mkv.rs) ---

export type EmbeddedFormat = 'srt' | 'ass' | 'ssa' | 'vtt'

export interface EmbeddedTrack {
  number: number
  language?: string
  name?: string
  default?: boolean
  forced?: boolean
  graphic: boolean
  format?: EmbeddedFormat
  cues: Cue[]
  truncated?: boolean
  picture?: PictureInfo
  pictures?: PictureCue[]
}

export interface PictureInfo extends VobsubHeader {
  zlib: boolean
  strip?: string
}

export interface PictureCue {
  start: number
  end: number
  at: number
  size: number
}

export interface ReadMkvOptions {
  onProgress?: (fraction: number) => void
  ms?: number
  limits?: Partial<Record<'cuesPerTrack' | 'textTotal' | 'tracksElement' | 'blockPayload', number>>
  onTracks?: (tracks: EmbeddedTrack[]) => void
  focus?: () => number
  signal?: AbortSignal
}

export const CANCELLED = '已取消讀取內嵌字幕'
export const TIMED_OUT = '讀取內嵌字幕逾時'
const FOCUS_EVERY = 100

interface ReadEvent {
  tracks?: EmbeddedTrack[]
  reset?: boolean
  fraction?: number
  cues?: ([number, number, number, string] | [number, number, number, number, number])[]
  truncated?: number[]
}

export async function readMkvSubtitles(
  file: string,
  options: ReadMkvOptions = {}
): Promise<EmbeddedTrack[]> {
  if (options.signal?.aborted) throw new Error(CANCELLED)
  const job = randomUUID()
  let live: EmbeddedTrack[] = []
  let turn = 0
  let focus: number | undefined
  let percent = -1
  const tell = (message: object) =>
    void coreOperation('mkvControl', { job, ...message }).catch(() => {})
  const follow = () => {
    const now = options.focus?.() ?? 0
    if (now === focus) return
    focus = now
    tell({ turn: ++turn, focus })
  }
  const stop = () => tell({ stop: true })
  const onEvent = (event: ReadEvent) => {
    if (event.tracks) {
      live = event.tracks
      options.onTracks?.(live)
    }
    if (event.reset) {
      for (const track of live) {
        track.cues.length = 0
        if (track.pictures) track.pictures.length = 0
        track.truncated = undefined
      }
    }
    for (const [track, start, end, third, size] of event.cues ?? []) {
      if (typeof third === 'string') live[track].cues.push({ start, end, text: third })
      else live[track].pictures?.push({ start, end, at: third, size: size! })
    }
    for (const track of event.truncated ?? []) live[track].truncated = true
    const now = Math.floor((event.fraction ?? 0) * 100)
    if (event.fraction !== undefined && now !== percent) {
      percent = now
      options.onProgress?.(event.fraction)
    }
  }
  focus = options.focus?.() ?? 0
  options.signal?.addEventListener('abort', stop, { once: true })
  const timer = setInterval(follow, FOCUS_EVERY)
  try {
    return await coreOperation<EmbeddedTrack[]>(
      'mkvSubtitles',
      { path: file, job, focus, ms: options.ms, limits: options.limits },
      onEvent as (event: never) => void
    )
  } finally {
    clearInterval(timer)
    options.signal?.removeEventListener('abort', stop)
  }
}

export async function readPicturePackets(
  file: string,
  picture: PictureInfo,
  cues: PictureCue[]
): Promise<(Buffer | undefined)[]> {
  const { zlib, strip } = picture
  const packets = await coreOperation<(string | null)[]>('mkvPictures', {
    path: file,
    zlib,
    strip,
    cues: cues.map(({ at, size }) => ({ at, size })),
  })
  return packets.map((packet) => (packet === null ? undefined : Buffer.from(packet, 'base64')))
}

// --- Search Index (src-tauri/core/src/search.rs) ---

export class SearchIndex {
  private tail: Promise<unknown>

  constructor(readonly file: string) {
    this.tail = this.ask('searchOpen')
    this.tail.catch(() => {})
  }

  private ask<T>(op: string, args: object = {}) {
    return coreOperation<T>(op, { index: this.file, ...args })
  }

  private later<T>(job: () => Promise<T>): Promise<T> {
    const task = this.tail.then(job, job)
    this.tail = task.catch(() => {})
    return task
  }

  close(): Promise<void> {
    return this.later(() => this.ask<void>('searchClose')).catch(() => {})
  }

  sync(source: Library | Snapshot, force = false): Promise<void> {
    return this.later(async () =>
      this.ask('searchSync', {
        force,
        ...('opened' in source
          ? { store: await source.opened() }
          : { snapshot: JSON.stringify(source) }),
      })
    )
  }

  search(
    query: string,
    projectId?: string,
    offset = 0,
    limit = 100,
    saved?: StableQuery
  ): Promise<SearchResult> {
    return this.later(() => this.ask('search', { query, projectId, offset, limit, saved }))
  }
}

// --- Website Sources (src-tauri/core/src/sources) ---

const agent = `Morph/${version} (https://github.com/ZekeGan/Morph_media-browser)`

export type SourceErrorKind = 'offline' | 'busy' | 'slow' | 'notFound' | 'restricted' | 'format'

const sourceErrorText: Record<SourceErrorKind, string> = {
  offline: '無法連線到來源網站；網站可能暫時無法使用或已更換網址',
  busy: '來源網站暫時拒絕過多的請求；請稍等一下再試',
  slow: '來源網站回應太慢，已逾時；請稍後再試',
  notFound: '來源找不到這個作品；請確認網址或 ID 是否正確',
  restricted: '來源需要金鑰、登入或成人內容權限才能取得這個作品',
  format: '來源資料格式已變更，無法解析；未執行遠端程式',
}
const keyErrorText: Record<string, string> = {
  keyMissing: KEY_MISSING,
  keyRejected: KEY_REJECTED,
  keyMaybeNsfw: KEY_MAYBE_NSFW,
}

export class SourceError extends Error {
  constructor(
    readonly kind: SourceErrorKind,
    readonly retryAfterSec?: number
  ) {
    super(sourceErrorText[kind])
  }
}

async function askSource<T>(op: string, args: object): Promise<T> {
  try {
    return await coreOperation<T>(op, { ...args, agent })
  } catch (error) {
    const matched = /^source:(\w+)(?::(\d+))?$/.exec((error as Error).message)
    const kind = matched?.[1]
    const secs = matched?.[2] ? Number(matched[2]) : undefined
    if (kind && Object.hasOwn(sourceErrorText, kind)) {
      throw new SourceError(kind as SourceErrorKind, secs)
    }
    if (kind && Object.hasOwn(keyErrorText, kind)) throw new Error(keyErrorText[kind])
    throw error
  }
}

export interface Picture {
  bytes: Buffer
  mime: string
  ext: string
}

export interface SourceImage extends Picture {
  role: 'screenshot' | 'hero' | 'logo' | 'icon'
  n?: number
}

type Named = { mime: string; ext: string; size: number }
type SourceAnswer = {
  value: {
    token?: string
    preview: Omit<MetadataPreview, 'token'>
    cover?: Named
    albumCover?: Named
    images?: (Named & Pick<SourceImage, 'role' | 'n'>)[]
  }
  bytes: Buffer
}

type KeyFor = (site: string) => Promise<Record<string, string> | undefined>

const dataUrl = (picture: Picture) =>
  `data:${picture.mime};base64,${picture.bytes.toString('base64')}`

export async function metadata(
  address: string,
  expected?: MetadataSourceId,
  options: {
    keyFor?: KeyFor
    languages?: string[]
    release?: string | null
    trackCount?: number
    hold?: boolean
  } = {}
) {
  if (typeof address !== 'string' || address.length > 2048) throw new Error('來源網址不合法')
  const source = address.trim()
  const provider = sourceForUrl(source)
  if (!provider || (expected && provider !== expected)) {
    throw new Error('來源網址與選定來源不符或未支援')
  }
  const { value, bytes } = await askSource<SourceAnswer>(
    options.hold ? 'sourceHold' : 'sourcePreview',
    {
      source,
      provider,
      keys: (keySite(provider) && (await options.keyFor?.(provider))) || {},
      languages: options.languages ?? [],
      release: options.release,
      trackCount: options.trackCount,
    }
  )
  let at = 0
  const take = ({ size, ...named }: Named) => ({
    ...named,
    bytes: Buffer.from(bytes.subarray(at, (at += size))),
  })
  const { preview } = value
  const cover = value.cover && take(value.cover)
  const albumCover = value.albumCover && take(value.albumCover)
  const images = value.images?.map(take) as SourceImage[] | undefined
  if (cover) preview.image = dataUrl(cover)
  if (albumCover) preview.albumImage = dataUrl(albumCover)
  return { preview, cover, albumCover, images, token: value.token }
}

export async function searchSources(
  query: unknown,
  languages: string[] = [],
  options: { keyFor?: KeyFor; sources?: readonly MetadataSourceId[] } = {}
): Promise<{
  candidates: MetadataCandidate[]
  failedSources: MetadataSourceId[]
  failedReasons: Partial<Record<MetadataSourceId, SourceErrorKind>>
}> {
  const keys: Record<string, Record<string, string>> = {}
  for (const site of ['tmdb', 'bangumi', 'steamgriddb', 'googlebooks']) {
    keys[site] = (await options.keyFor?.(site).catch(() => undefined)) ?? {}
  }
  return askSource('sourceSearch', { query, languages, sources: options.sources, keys })
}

export interface RemoteImage extends Picture {
  name: string
}

export async function fetchImageUrl(
  url: string,
  hold = false
): Promise<RemoteImage & { token?: string }> {
  const { value, bytes } = await askSource<{
    value: Omit<RemoteImage, 'bytes'> & { token?: string }
    bytes: Buffer
  }>(hold ? 'pictureHold' : 'webPicture', { url })
  return { ...value, bytes }
}
