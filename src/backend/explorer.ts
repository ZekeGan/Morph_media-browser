// Main-process media, search-index, thumbnail, and metadata coordinator. Holds scoped caches and
// delegates listing, streaming, source import, overview, and request routing to sibling modules.
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import {
  type ContentResult,
  type ExplorerRequest,
  type ExplorerResponse,
  type MetadataPreview,
  type OverviewResult,
} from '../shared/explorer'
import type { MediaSort } from '../shared/media'
import type { MetadataSourceId } from '../shared/sources'

import { type ArchiveIndex, disposeArchive } from './archive'
import type * as embeddedFns from './embedded-subtitles'
import * as contentFns from './explorer-content'
import { dispatchRequest } from './explorer-dispatch'
import * as overviewFns from './explorer-overview'
import * as sourceFns from './explorer-source'
import type { ThumbnailJob } from './explorer-stream'
import * as streamFns from './explorer-stream'
import type { KeyStore } from './keys'
import type { Library } from './library'
import { MediaFacts } from './media-facts'
import { probeFile } from './media-files'
import type { EmbeddedTrack } from './mkv-subtitles'
import { SearchIndex } from './search-index'
import { warmThumbnails } from './thumbnail-warm'

export { probeFile }

// R-412: ASS and SSA scripts are read as text like SRT and VTT.
export const SUBTITLE_EXTENSIONS = ['.srt', '.vtt', '.ass', '.ssa']

export interface DesktopOperations {
  external?(url: string): Promise<void>
  choose(
    kind: 'exe' | 'game' | 'folder' | 'file' | 'subtitle',
    initialPath?: string
  ): Promise<string | undefined>
  open(file: string): Promise<void>
  reveal?(file: string): void
  // onExit is told when a started program ends (R-308 play time); it is not called when the program cannot be followed.
  launch(
    file: string,
    args: string[],
    onExit?: (started: number, ended: number) => void
  ): Promise<void>
  // R-307: whether some application handles this URL scheme (e.g. 'steam').
  protocolReady?(scheme: string): boolean
  // R-309: Locale Emulator's LEProc.exe from the app settings, and setting it.
  localeEmulator?(): string | undefined
  setLocaleEmulator?(file: string | undefined): Promise<void>
  // R-320: the program that plays .swf games, from the app settings, and setting it.
  flashPlayer?(): string | undefined
  setFlashPlayer?(file: string | undefined): Promise<void>
  // R-431: the program videos open in from the player's external-player button, and setting it.
  videoPlayer?(): string | undefined
  setVideoPlayer?(file: string | undefined): Promise<void>
  // R-381: the languages external sources are read in, first choice first (app settings).
  sourceLanguages?(): string[]
  // R-412: how far reading a video's subtitle tracks has come.
  subtitleProgress?(progress: { rowId: string; fileId: string; fraction: number }): void
  // R-285: the encrypted website keys (main only).
  keyStore?: KeyStore
  // R-308: a session of a game started from M:orph ended.
  played?(folderId: string, started: number, ended: number): void
  thumbnail(file: string, mime?: string, url?: string): Promise<Buffer>
}

interface CachedArchive {
  file: string
  index: ArchiveIndex
}

interface ScopedFileEntry {
  rowId: string
  name: string
  file: string
  mime: string
  portable?: boolean
}

interface ExternalSubtitleEntry {
  rowId: string
  file: string
}

interface ThumbnailJobState {
  promise: Promise<Buffer>
  signals: AbortSignal[]
}

export class Explorer {
  readonly index: SearchIndex
  readonly facts: MediaFacts

  // Scoped media, archive, subtitle & external-preview caches (accessed by sibling explorer-*.ts modules)
  archives = new Map<string, CachedArchive>()
  files = new Map<string, ScopedFileEntry>()
  externals = new Map<string, ExternalSubtitleEntry>()
  // R-412: subtitle tracks read from videos (a few kept in memory, the rest in the local cache) and the reads running.
  embeddedSubtitles = new Map<string, EmbeddedTrack[]>()
  embeddedJobs = new Map<string, embeddedFns.EmbeddedJob>()

  // Thumbnail queue, warm-up & audio-cover serialization
  thumbnailReads = 0
  audioCoverTail: Promise<unknown> = Promise.resolve()
  thumbnailJobs = new Map<string, ThumbnailJobState>()
  // R-441 / R-519: thumbnails waiting to be made (the newest burst first, top to bottom inside it) and how many are
  // being made now.
  thumbnailQueue: ThumbnailJob[] = []
  thumbnailActive = 0
  thumbnailBurst = { id: 0, at: -Infinity }
  thumbnailTrim?: Promise<void>
  thumbnailTrimAt = 0
  // R-505: the background thumbnail work running now, stopped by the next request.
  warming?: AbortController
  // Folders whose first pictures were all warmed in this session (not listed again on a restart).
  warmed = new Set<string>()

  private closed = false

  constructor(
    readonly library: Library,
    readonly root: string,
    readonly desktop: DesktopOperations
  ) {
    this.index = new SearchIndex(path.join(root, 'search.sqlite'))
    this.keepIndexed()
    this.facts = new MediaFacts(path.join(root, 'media-facts.sqlite'))
  }

  // At most four opened archives are kept; the oldest goes first, and a RAR/7z one gives its in-memory copy back.
  // Only one RAR/7z copy (up to 512 MiB) is kept at a time, so several never add up.
  remember(token: string, value: CachedArchive) {
    if (value.index.memory) {
      for (const [key, kept] of [...this.archives]) {
        if (kept.index.memory) {
          void disposeArchive(kept.index)
          this.archives.delete(key)
        }
      }
    }
    while (this.archives.size >= 4) {
      const oldest = this.archives.keys().next().value!
      void disposeArchive(this.archives.get(oldest)!.index)
      this.archives.delete(oldest)
    }
    this.archives.set(token, value)
  }

  // Both local indexes, on quit and when a test is done (Windows will not delete an open file).
  async close() {
    if (this.closed) return
    this.closed = true
    this.warming?.abort()
    await Promise.all([this.index.close(), this.facts.close()])
  }

  // Beside the answer, which does not wait for it: every search brings the index up to date first, and says so when
  // that fails.
  keepIndexed() {
    void this.index.sync(this.library).catch(() => {})
  }

  async content(
    rowId: string,
    limit?: number,
    cursor?: string,
    sort?: MediaSort
  ): Promise<ContentResult> {
    return contentFns.content(this, rowId, limit, cursor, sort)
  }

  async file(rowId: string, id: string) {
    return contentFns.file(this, rowId, id)
  }

  async nthImage(
    rowId: string,
    index: number,
    request: globalThis.Request
  ): Promise<globalThis.Response> {
    return contentFns.nthImage(this, rowId, index, request)
  }

  async folderCover(rowId: string, request: globalThis.Request): Promise<globalThis.Response> {
    return contentFns.folderCover(this, rowId, request)
  }

  async audioCover(rowId: string, id: string, signal?: AbortSignal): Promise<globalThis.Response> {
    return streamFns.audioCover(this, rowId, id, signal)
  }

  async readAudioCover(rowId: string, id: string): Promise<globalThis.Response> {
    return streamFns.readAudioCover(this, rowId, id)
  }

  async stream(
    rowId: string,
    id: string,
    request: globalThis.Request,
    thumbnail = false
  ): Promise<globalThis.Response> {
    return streamFns.stream(this, rowId, id, request, thumbnail)
  }

  async archiveStream(
    rowId: string,
    fileId: string,
    token: string,
    number: string
  ): Promise<globalThis.Response> {
    return streamFns.archiveStream(this, rowId, fileId, token, number)
  }

  async thumbnail(
    key: streamFns.ThumbKey,
    source: string,
    mime: string,
    size: number,
    signal: AbortSignal,
    url: string
  ) {
    return streamFns.thumbnail(this, key, source, mime, size, signal, url)
  }

  async trimThumbnails() {
    return streamFns.trimThumbnails(this)
  }

  warmThumbnails(rowIds: string[]) {
    warmThumbnails(this, rowIds)
  }

  async droppedSubtitle(rowId: string, filePath: string) {
    return this.chooseSubtitle(rowId, filePath)
  }

  async chooseSubtitle(rowId: string, filePath?: string): Promise<ExplorerResponse> {
    await this.library.checkedRow(rowId)
    const file = filePath ?? (await this.desktop.choose('subtitle'))
    if (!file) return { cancelled: true }
    if (!path.isAbsolute(file) || !SUBTITLE_EXTENSIONS.includes(path.extname(file).toLowerCase())) {
      throw new Error('僅支援 SRT／VTT／ASS／SSA')
    }
    const real = await fs.realpath(file)
    const stat = await fs.stat(real)
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw new Error('字幕需為 5MB 以內的文字檔')
    const bytes = await fs.readFile(real)
    const token = 'ext-' + createHash('sha256').update(bytes).digest('hex')
    this.externals.set(`${rowId}/${token}`, { rowId, file: real })
    return {
      subtitle: {
        token,
        name: path.basename(real),
        text: new TextDecoder('utf-8').decode(bytes),
        portable: false,
      },
    }
  }

  async request(req: ExplorerRequest): Promise<ExplorerResponse> {
    return dispatchRequest(this, req)
  }

  async overview(
    request: Extract<ExplorerRequest, { action: 'overview' }>
  ): Promise<OverviewResult> {
    return overviewFns.overview(this, request)
  }

  after(snapshot: ReturnType<Library['snapshot']>): ExplorerResponse {
    this.keepIndexed()
    return { snapshot }
  }

  async metadataPreview(
    source: string,
    provider?: MetadataSourceId,
    version?: { release?: string | null; trackCount?: number }
  ): Promise<MetadataPreview> {
    return sourceFns.metadataPreview(this, source, provider, version)
  }

  async imageUrlPreview(url: string) {
    return sourceFns.imageUrlPreview(url)
  }

  async applyImageUrl(req: Extract<ExplorerRequest, { action: 'imageUrlApply' }>) {
    return sourceFns.applyImageUrl(this, req)
  }

  async applyMetadata(req: Extract<ExplorerRequest, { action: 'metadataApply' }>) {
    return sourceFns.applyMetadata(this, req)
  }
}
