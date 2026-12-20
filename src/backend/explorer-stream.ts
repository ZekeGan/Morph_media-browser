import os from 'node:os'

import type { AudioTags } from '../shared/album'
import { mediaUrl } from '../shared/mediaUrl'

import { readArchiveEntry } from './archive'
import { coreOperation } from './core'
import type { Explorer } from './explorer'
import { THUMB_EDGE, thumbVersion } from './media-files'

export async function audioCover(
  ex: Explorer,
  rowId: string,
  id: string,
  signal?: AbortSignal
): Promise<globalThis.Response> {
  const task = ex.audioCoverTail.then(() =>
    signal?.aborted ? new Response(null, { status: 499 }) : ex.readAudioCover(rowId, id)
  )
  ex.audioCoverTail = task.catch(() => {})
  return task
}

// R-390: tags and length of audio files for the album page, read by Rust (R-646: rust/core/src/audio.rs) after the
// same guarded file lookup as the cover; the length is only what the header gives, so no file is read whole. Reads
// share the cover queue, one at a time. A file that cannot be read gives an empty entry instead of failing the others.
export async function audioTags(ex: Explorer, rowId: string, fileIds: string[]) {
  const result: Record<string, AudioTags> = Object.create(null)
  for (const id of [...new Set(fileIds)]) {
    const task = ex.audioCoverTail.then(async (): Promise<AudioTags> => {
      try {
        const entry = await ex.file(rowId, id)
        if (!entry.mime.startsWith('audio/')) return {}
        return await coreOperation<AudioTags>('audioTags', { path: entry.file })
      } catch {
        return {}
      }
    })
    ex.audioCoverTail = task.catch(() => {})
    result[id] = await task
  }
  return result
}

export async function readAudioCover(
  ex: Explorer,
  rowId: string,
  id: string
): Promise<globalThis.Response> {
  try {
    const entry = await ex.file(rowId, id)
    if (!entry.mime.startsWith('audio/')) return new Response(null, { status: 415 })
    // The front cover or else the first picture, by its content; Rust gives the status when there is none to show.
    const cover = await coreOperation<
      { value: { mime: string }; bytes: Buffer } | { status: number }
    >('audioCover', { path: entry.file })
    if ('status' in cover) return new Response(null, { status: cover.status })
    return new Response(new Uint8Array(cover.bytes), {
      headers: {
        'Content-Type': cover.value.mime,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return new Response(null, { status: 422 })
  }
}

// What a kept thumbnail is named by: the file, its size and time, and what it is made at (the size generation, so
// thumbnails made at an older size are not reused). Rust keeps them (R-646: rust/core/src/thumb_cache.rs).
export interface ThumbKey {
  file: string
  size: number
  modified: number
  madeAt: string
}

export const thumbKey = (entry: {
  file: string
  mime: string
  stat: { size: number; mtimeMs: number }
}): ThumbKey => ({
  file: entry.file,
  size: entry.stat.size,
  modified: entry.stat.mtimeMs,
  madeAt: entry.mime.startsWith('video/') ? '480' : String(THUMB_EDGE),
})

// The kept thumbnail's name, and its bytes when there is one (reading it counts as using it); `peek` only asks
// whether it is kept.
export async function keptThumbnail(
  ex: Explorer,
  key: ThumbKey,
  peek = false
): Promise<{ name: string; bytes?: Buffer; kept?: boolean }> {
  const answer = await coreOperation<
    { value: { name: string }; bytes: Buffer } | { name: string; kept?: boolean }
  >('thumbRead', { root: ex.root, ...key, peek })
  return 'bytes' in answer ? { name: answer.value.name, bytes: answer.bytes } : answer
}

export async function stream(
  ex: Explorer,
  rowId: string,
  id: string,
  request: globalThis.Request,
  thumbnail = false
): Promise<globalThis.Response> {
  try {
    const entry = await ex.file(rowId, id)
    if (thumbnail) {
      if (!/^(image|video)\//.test(entry.mime)) {
        return new globalThis.Response(null, { status: 415 })
      }
      const bytes = await ex.thumbnail(
        thumbKey(entry),
        entry.file,
        entry.mime,
        entry.stat.size,
        request.signal,
        mediaUrl(`file/${rowId}/${id}`)
      )
      if (
        ++ex.thumbnailReads % 32 === 1 &&
        !ex.thumbnailTrim &&
        Date.now() - ex.thumbnailTrimAt > 60000
      ) {
        ex.thumbnailTrimAt = Date.now()
        ex.thumbnailTrim = ex
          .trimThumbnails()
          .catch(() => {})
          .finally(() => {
            ex.thumbnailTrim = undefined
          })
      }
      const version = new URL(request.url).searchParams.get('v') === thumbVersion(entry.stat)
      return new globalThis.Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'image/jpeg',
          'Cache-Control': version ? 'private, max-age=86400, immutable' : 'no-cache',
        },
      })
    }
    if (!/^(image|video|audio)\//.test(entry.mime) && entry.mime !== 'application/pdf') {
      return new globalThis.Response(null, { status: 415 })
    }
    // R-646: Rust reads the range asked for and gives the bytes a part at a time, as the page takes them.
    const range = request.headers.get('range')
    const { size, identity, status, start, end } = await coreOperation<{
      size: number
      identity: string
      status: number
      start: number
      end: number
    }>('fileRange', { path: entry.file, ...(range === null ? {} : { range }) })
    if (status === 416) {
      return new globalThis.Response(null, {
        status,
        headers: { 'Content-Range': `bytes */${size}` },
      })
    }
    const headers: Record<string, string> = {
      'Content-Type': entry.mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    }
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    headers['Content-Length'] = String(Math.max(0, end - start + 1))
    if (request.method === 'HEAD' || !size) {
      return new globalThis.Response(null, { status, headers })
    }
    return new globalThis.Response(fileBytes(entry.file, identity, start, end, request.signal), {
      status,
      headers,
    })
  } catch {
    return new globalThis.Response(null, { status: 404 })
  }
}

// Two parts are read ahead while the page takes the one before; a file that got shorter ends early, and another file
// put in its place (another identity) ends the stream with an error.
export const STREAM_PART = 1024 * 1024

function fileBytes(
  file: string,
  identity: string,
  start: number,
  end: number,
  signal: AbortSignal
) {
  let at = start
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const length = Math.min(STREAM_PART, end + 1 - at)
        if (length <= 0 || signal.aborted) return controller.close()
        const bytes = await coreOperation<Buffer>('fileRead', {
          path: file,
          identity,
          start: at,
          length,
        })
        if (!bytes.length) return controller.close()
        at += bytes.length
        controller.enqueue(new Uint8Array(bytes))
      },
    },
    { highWaterMark: 2 }
  )
}

export async function archiveStream(
  ex: Explorer,
  rowId: string,
  fileId: string,
  token: string,
  number: string
): Promise<globalThis.Response> {
  try {
    const cached = ex.archives.get(token)
    if (!cached) {
      // R-661: archives opened by Rust explorer_request live in morph_core until R-662 moves streaming to Rust.
      const store = await ex.library.opened()
      const { value, bytes } = await coreOperation<{ value: { mime: string }; bytes: Buffer }>(
        'archiveRead',
        { store, rowId, fileId, token, number }
      )
      return new globalThis.Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': value.mime,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }
    const file = await ex.file(rowId, fileId)
    const index = cached?.index
    if (
      ![
        'application/zip',
        'application/epub+zip',
        'application/vnd.comicbook-rar',
        'application/x-7z-compressed',
      ].includes(file.mime) ||
      !index ||
      cached?.file !== file.file ||
      !/^\d{1,5}$/.test(number)
    ) {
      throw new Error('找不到壓縮檔裡的這一頁')
    }
    const entry = index.images[Number(number)]
    if (!entry) throw new Error('壓縮頁面不存在')
    const bytes = await readArchiveEntry(file.file, index, entry)
    return new globalThis.Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': entry.mime,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return new globalThis.Response(null, { status: 404 })
  }
}

// R-441: thumbnails were made one at a time, so a gallery opened cold showed them one by one. A few are made at once
// (half the processors, 2 to 4). A request the window has given up on (scrolled away, the gallery closed) is skipped
// when its turn comes.
// R-519: the window asks for a screen of pictures at once, top to bottom. Requests that arrive close together are
// one burst; the newest burst goes first (while scrolling, that is what is on the screen), and inside a burst small
// files go first, then the order the window asked, so pictures appear from the top instead of from the bottom.
export const THUMBNAIL_WORKERS = Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2)))
export const THUMBNAIL_BURST_MS = 50
export const THUMBNAIL_SMALL_BYTES = 512 * 1024
export type ThumbnailJob = { run: () => void; burst: number; small: boolean }

export function queueThumbnail(
  ex: Explorer,
  make: () => Promise<Buffer>,
  size = Infinity
): Promise<Buffer> {
  const now = performance.now()
  if (now - ex.thumbnailBurst.at > THUMBNAIL_BURST_MS) ex.thumbnailBurst.id++
  ex.thumbnailBurst.at = now
  const burst = ex.thumbnailBurst.id
  return new Promise<Buffer>((resolve, reject) => {
    ex.thumbnailQueue.push({
      burst,
      small: size <= THUMBNAIL_SMALL_BYTES,
      run: () => {
        ex.thumbnailActive++
        make()
          .then(resolve, reject)
          .finally(() => {
            ex.thumbnailActive--
            pumpThumbnails(ex)
          })
      },
    })
    pumpThumbnails(ex)
  })
}

function pumpThumbnails(ex: Explorer) {
  while (ex.thumbnailActive < THUMBNAIL_WORKERS && ex.thumbnailQueue.length) {
    const queue = ex.thumbnailQueue
    let pick = 0
    for (let i = 1; i < queue.length; i++) {
      const a = queue[i]
      const b = queue[pick]
      if (a.burst > b.burst || (a.burst === b.burst && a.small && !b.small)) pick = i
    }
    queue.splice(pick, 1)[0].run()
  }
}

export async function thumbnail(
  ex: Explorer,
  key: ThumbKey,
  source: string,
  mime: string,
  size: number,
  signal: AbortSignal,
  url: string
) {
  // Warm thumbnails never wait behind unrelated cold image decoding. R-502: a thumbnail in use counts as new, so
  // trimming drops the ones not seen for longest.
  const kept = await keptThumbnail(ex, key)
  if (kept.bytes) return kept.bytes
  if (signal.aborted) throw new Error('縮圖已取消')
  const pending = ex.thumbnailJobs.get(kept.name)
  if (pending) {
    pending.signals.push(signal)
    return pending.promise
  }
  const signals = [signal]
  const job = queueThumbnail(
    ex,
    async () => {
      if (signals.every((signal) => signal.aborted)) throw new Error('縮圖已取消')
      const made = await keptThumbnail(ex, key)
      if (made.bytes) return made.bytes
      if (mime.startsWith('image/') && size > 100 * 1024 * 1024) {
        throw new Error('圖片過大，請直接檢視原圖')
      }
      const bytes = await ex.desktop.thumbnail(source, mime, url)
      // Rust keeps it only when it is a whole JPEG, and says so otherwise (縮圖解碼失敗).
      await coreOperation('thumbWrite', {
        root: ex.root,
        name: kept.name,
        bytes: bytes.toString('base64'),
      })
      return bytes
    },
    size
  )
  ex.thumbnailJobs.set(kept.name, { promise: job, signals })
  try {
    return await job
  } finally {
    ex.thumbnailJobs.delete(kept.name)
  }
}

// R-502: how much the thumbnail cache keeps, least recently used dropped first. A 640 px thumbnail is about 63 KB,
// so the size limit holds about 16,000 of them (3,000 before was always full and kept remaking thumbnails).
export const THUMB_CACHE_FILES = 20000
export const THUMB_CACHE_BYTES = 1024 * 1024 * 1024

export async function trimThumbnails(ex: Explorer) {
  await coreOperation('thumbTrim', {
    root: ex.root,
    files: THUMB_CACHE_FILES,
    bytes: THUMB_CACHE_BYTES,
  })
}
