import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { AudioTags } from '../shared/album'
import { mediaUrl } from '../shared/mediaUrl'

import { readArchiveEntry } from './archive'
import { coreOperation } from './core'
import type { Explorer } from './explorer'
import { exists, safePath } from './files'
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

// Where a file's thumbnail is kept: named by the file, its size and time, and the thumbnail size generation (so
// thumbnails made at an older size are not reused). The folder is made if missing.
export async function thumbCachePath(
  ex: Explorer,
  entry: { file: string; mime: string; stat: { size: number; mtimeMs: number } }
) {
  const cache = path.join(ex.root, 'thumbnails')
  await fs.mkdir(cache, { recursive: true })
  const file = path.join(
    cache,
    createHash('sha256')
      .update(
        `${entry.file}/${entry.stat.size}/${entry.stat.mtimeMs}` +
          (entry.mime.startsWith('video/') ? '/480' : '/' + THUMB_EDGE)
      )
      .digest('hex') + '.jpg'
  )
  await safePath(ex.root, file)
  return file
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
      const file = await thumbCachePath(ex, entry)
      const bytes = await ex.thumbnail(
        file,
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
    const file = await ex.file(rowId, fileId)
    const cached = ex.archives.get(token)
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
  cache: string,
  source: string,
  mime: string,
  size: number,
  signal: AbortSignal,
  url: string
) {
  const jpeg = (b: Buffer) =>
    b.length > 4 && b[0] === 255 && b[1] === 216 && b.at(-2) === 255 && b.at(-1) === 217
  // Warm thumbnails never wait behind unrelated cold image decoding.
  try {
    const bytes = await fs.readFile(cache)
    if (jpeg(bytes)) {
      // R-502: a thumbnail in use counts as new, so trimming drops the ones not seen for longest.
      const now = new Date()
      void fs.utimes(cache, now, now).catch(() => {})
      return bytes
    }
  } catch {}
  if (signal.aborted) throw new Error('縮圖已取消')
  const pending = ex.thumbnailJobs.get(cache)
  if (pending) {
    pending.signals.push(signal)
    return pending.promise
  }
  const signals = [signal]
  const job = queueThumbnail(
    ex,
    async () => {
      if (signals.every((signal) => signal.aborted)) throw new Error('縮圖已取消')
      try {
        const cached = await fs.readFile(cache)
        if (jpeg(cached)) return cached
      } catch {}
      if (mime.startsWith('image/') && size > 100 * 1024 * 1024) {
        throw new Error('圖片過大，請直接檢視原圖')
      }
      const bytes = await ex.desktop.thumbnail(source, mime, url)
      if (!jpeg(bytes)) throw new Error('縮圖解碼失敗')
      const temp = cache + '.' + randomUUID() + '.tmp'
      try {
        await fs.writeFile(temp, bytes, { flag: 'wx' })
        await fs.rename(temp, cache)
      } finally {
        await fs.unlink(temp).catch(() => {})
      }
      return bytes
    },
    size
  )
  ex.thumbnailJobs.set(cache, { promise: job, signals })
  try {
    return await job
  } finally {
    ex.thumbnailJobs.delete(cache)
  }
}

// R-502: how much the thumbnail cache keeps, least recently used dropped first. A 640 px thumbnail is about 63 KB,
// so the size limit holds about 16,000 of them (3,000 before was always full and kept remaking thumbnails).
export const THUMB_CACHE_FILES = 20000
export const THUMB_CACHE_BYTES = 1024 * 1024 * 1024

export async function trimThumbnails(ex: Explorer) {
  const cache = path.join(ex.root, 'thumbnails')
  await safePath(ex.root, cache)
  if (!(await exists(cache))) return
  const files: { file: string; size: number; time: number }[] = []
  for (const entry of await fs.readdir(cache, { withFileTypes: true })) {
    if (entry.isFile() && !entry.isSymbolicLink() && /^[0-9a-f]{64}\.jpg$/.test(entry.name)) {
      const file = path.join(cache, entry.name)
      const stat = await fs.stat(file)
      files.push({ file, size: stat.size, time: stat.mtimeMs })
    }
  }
  let size = files.reduce((sum, f) => sum + f.size, 0)
  let count = files.length
  for (const f of files.sort((a, b) => a.time - b.time)) {
    if (count <= THUMB_CACHE_FILES && size <= THUMB_CACHE_BYTES) break
    await safePath(cache, f.file)
    await fs.unlink(f.file)
    size -= f.size
    count--
  }
}
