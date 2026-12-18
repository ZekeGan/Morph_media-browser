import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { type ContentResult, type MediaEntry } from '../shared/explorer'
import { imageTypes } from '../shared/images'
import { type MediaSort } from '../shared/media'
import { mediaUrl } from '../shared/mediaUrl'

import { coreOperation } from './core'
import type { Explorer } from './explorer'
import { legacyMetaDir, resolveMetaDir, safePath } from './files'
import { mediaTypes as types, THUMB_EDGE, thumbVersion } from './media-files'

// A listed file as Rust gives it: where it is, besides what the window is told.
export type ListedEntry = Omit<MediaEntry, 'url' | 'thumb'> & { file: string; portable?: true }

// Gives listed files their addresses and makes them servable. A subtitle of the record is named by Rust as below the
// data folder; it is checked again when it is opened (file below).
export function served<T extends ListedEntry>(ex: Explorer, rowId: string, listed: T) {
  const { file, portable, ...entry } = listed
  ex.files.set(`${rowId}/${entry.id}`, {
    rowId,
    name: entry.name,
    file: portable ? path.normalize(file) : file,
    mime: entry.mime,
    ...(portable ? { portable } : {}),
  })
  return {
    ...entry,
    url: mediaUrl(`file/${rowId}/${entry.id}`),
    ...(['image', 'video'].includes(entry.kind)
      ? {
          thumb: mediaUrl(
            `thumb/${rowId}/${entry.id}?v=${thumbVersion({ size: entry.size, mtimeMs: entry.modified })}`
          ),
        }
      : {}),
  }
}

// R-646: what a folder holds directly, in batches, is listed, sorted and paged by Rust (rust/core/src/content.rs).
export async function content(
  ex: Explorer,
  rowId: string,
  limit?: number,
  cursor?: string,
  // R-492: the order the list will show, so every batch comes in that order. Only read on the first request; the
  // later batches follow the order chosen then.
  sort?: MediaSort
): Promise<ContentResult> {
  const store = await ex.library.opened()
  const result = await coreOperation<Omit<ContentResult, 'entries'> & { entries: ListedEntry[] }>(
    'folderContent',
    { store, rowId, limit, cursor, sort }
  )
  return { ...result, entries: result.entries.map((entry) => served(ex, rowId, entry)) }
}

export async function file(ex: Explorer, rowId: string, id: string) {
  const row = await ex.library.readableRow(rowId)
  const entry = ex.files.get(`${rowId}/${id}`)
  if (!entry || entry.rowId !== rowId) throw new Error('媒體不存在或需重新載入')
  let resolvedFile = entry.file
  if (entry.portable) {
    const meta = await resolveMetaDir(row.path)
    const legacy = legacyMetaDir(row.path)
    const matched = row.record?.details?.subtitles?.find(
      (s) =>
        path.join(meta, s.relativePath) === entry.file ||
        path.join(legacy, s.relativePath) === entry.file
    )
    if (!matched) throw new Error('字幕不屬於此記錄')
    resolvedFile = path.join(meta, matched.relativePath)
    await safePath(row.path, resolvedFile)
  } else {
    await safePath(row.path, resolvedFile)
    if (path.dirname(resolvedFile) !== row.path) {
      throw new Error('媒體超出直接內容範圍')
    }
  }
  const stat = await fs.stat(resolvedFile)
  if (!stat.isFile()) throw new Error('不是檔案')
  return { ...entry, file: resolvedFile, stat, row }
}

// The files directly inside a folder, in reading order: not hidden, not links (Rust, R-646).
export const folderFiles = (row: { path: string }) =>
  coreOperation<string[]>('folderFiles', { path: path.resolve(row.path) })

// Makes a file inside the folder servable and returns its id (the same id the folder listing gives it).
export async function serveFile(
  ex: Explorer,
  row: { path: string },
  rowId: string,
  name: string,
  mime: string
) {
  const file = path.join(row.path, name)
  const id = createHash('sha256').update(name).digest('hex')
  await safePath(row.path, file)
  ex.files.set(`${rowId}/${id}`, { rowId, name, file, mime })
  return id
}

export const imageMime = (name: string) => imageTypes[path.extname(name).slice(1).toLowerCase()]
// R-499: `?full=1` asks for the original picture (the right panel draws it large); without it, the thumbnail.
const wantsFull = (request: globalThis.Request) =>
  new URL(request.url).searchParams.get('full') === '1'

export async function nthImage(
  ex: Explorer,
  rowId: string,
  index: number,
  request: globalThis.Request
): Promise<globalThis.Response> {
  if (!Number.isInteger(index) || index < 1 || index > 999) {
    return new globalThis.Response(null, { status: 404 })
  }
  const row = await ex.library.readableRow(rowId)
  const name = (await folderFiles(row)).filter(imageMime)[index - 1]
  if (!name) return new globalThis.Response(null, { status: 404 })
  return ex.stream(
    rowId,
    await serveFile(ex, row, rowId, name, imageMime(name)),
    request,
    !wantsFull(request)
  )
}

// R-437: the one rule for a folder's cover, whatever its kind, shared by the card and the right panel: the picture
// chosen as cover, else the first picture of the record that is not a source extra, else (when the folder holds audio)
// the first track's embedded cover, else the one image named cover, folder, front or artist, else the first image file.
export async function folderCover(
  ex: Explorer,
  rowId: string,
  request: globalThis.Request
): Promise<globalThis.Response> {
  const row = await ex.library.readableRow(rowId)
  const assets = row.record?.assets ?? []
  const chosen =
    assets.find((a) => a.assetId === row.record?.details?.bannerAssetId) ??
    assets.find((a) => !a.role)
  if (chosen) {
    try {
      const { file, mediaType } = await ex.library.asset(rowId, chosen.assetId)
      return new globalThis.Response(new Uint8Array(await fs.readFile(file)), {
        headers: { 'Content-Type': mediaType, 'X-Content-Type-Options': 'nosniff' },
      })
    } catch {
      // A picture whose file is gone: the next rule decides.
    }
  }
  const names = await folderFiles(row)
  const track = names.find((name) => types[path.extname(name).toLowerCase()]?.[0] === 'audio')
  // A track gone since the listing: the next rule decides.
  const stat = track && (await fs.stat(path.join(row.path, track)).catch(() => undefined))
  if (track && stat) {
    const id = await serveFile(ex, row, rowId, track, types[path.extname(track).toLowerCase()][1])
    // R-455: the embedded cover as a small picture, kept with the other thumbnails, so a page of album cards does
    // not hold every full-size cover. Made from the track as it is now (its size and time are in the name).
    const cache = path.join(ex.root, 'thumbnails')
    const small = path.join(
      cache,
      createHash('sha256')
        .update(
          `${path.join(row.path, track)}/${stat.size}/${stat.mtimeMs}/audio-cover/${THUMB_EDGE}`
        )
        .digest('hex') + '.jpg'
    )
    await safePath(ex.root, small)
    const jpeg = (bytes: Uint8Array) =>
      new globalThis.Response(new Uint8Array(bytes), {
        headers: { 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff' },
      })
    const full = wantsFull(request)
    const cached = full ? undefined : await fs.readFile(small).catch(() => undefined)
    if (cached?.length) return jpeg(cached)
    const response = await ex.audioCover(rowId, id, request.signal)
    if (response.status === 200 && full) return response
    if (response.status === 200) {
      try {
        await fs.mkdir(cache, { recursive: true })
        return jpeg(
          await ex.thumbnail(
            small,
            path.join(row.path, track),
            'image/jpeg',
            0,
            request.signal,
            mediaUrl(`audio-cover/${rowId}/${id}`)
          )
        )
      } catch {
        // A cover the thumbnail maker cannot read is served as it is.
        return response
      }
    }
  }
  const images = names.filter(imageMime)
  const named = images.filter((name) => /^(cover|folder|front|artist)\.[^.]+$/i.test(name))
  const name = named.length === 1 ? named[0] : images[0]
  if (!name) return new globalThis.Response(null, { status: 404 })
  const id = await serveFile(ex, row, rowId, name, imageMime(name))
  if (wantsFull(request)) return ex.stream(rowId, id, request)
  const small = await ex.stream(rowId, id, request, true)
  // A picture the thumbnail maker cannot read is served as it is.
  return small.ok ? small : ex.stream(rowId, id, request)
}
