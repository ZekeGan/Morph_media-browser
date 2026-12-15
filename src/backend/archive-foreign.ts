import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { identifyImage, imageTypes } from '../shared/images'

import createLibarchive, { type LibarchiveModule } from './vendor/libarchive.mjs'
import { type ArchiveImage, archiveImage, type ArchiveIndex, archiveIndex } from './archive'
import { probeFile } from './media-files'

// R-407, R-620: comic archives that are RAR (CBR) or 7z (CB7). They are read by M:orph's own WebAssembly build of
// libarchive (scripts/libarchive-wasm, BSD licensed; RAR, RAR5 and 7-Zip only), in the main process: the archive is
// copied into its memory once, listed, and one picture at a time is decoded there and handed to the reader. Nothing is
// written to the media tree or to any real disk path, and nothing is executed. Zip files (also CBZ/CBR with a
// misleading name) keep using archive.ts.
const maxArchive = 512 * 1024 * 1024
const maxEntry = 64 * 1024 * 1024
const maxEntries = 20000
const maxTotal = 2 * 1024 * 1024 * 1024

// libarchive's status codes (archive.h).
const archiveEof = 1
const archiveWarn = -20

let engine: Promise<LibarchiveModule> | undefined
const started = () => (engine ??= createLibarchive({ print: () => {}, printErr: () => {} }))

// Archives listed and not disposed yet: their bytes stay in the WebAssembly memory, so turning a page copies nothing.
const loaded = new Map<string, { pointer: number; size: number }>()

// Same path rules as the ZIP reader: nothing absolute, no drive letters, no parent steps, no control characters.
const safeName = (name: string) =>
  !!name &&
  !name.startsWith('/') &&
  !name.startsWith('\\') &&
  !name.startsWith('-') &&
  !name.startsWith('@') &&
  !name.includes(':') &&
  !/[\x00-\x1f]/.test(name) &&
  !name
    .replace(/\\/g, '/')
    .split('/')
    .some((part) => part === '..' || part === '.')

function openReader(lib: LibarchiveModule, data: { pointer: number; size: number }) {
  const archive = lib._morph_open(data.pointer, data.size)
  if (!archive) throw new Error('無法讀取壓縮檔目錄')
  if (lib._morph_status() < archiveWarn) {
    lib._morph_close(archive)
    throw new Error('無法讀取壓縮檔目錄')
  }
  return archive
}

// Every entry in order; a damaged or cut archive throws instead of ending early.
function* entries(lib: LibarchiveModule, archive: number) {
  for (;;) {
    const entry = lib._morph_next(archive)
    if (!entry) {
      if (lib._morph_status() !== archiveEof) throw new Error('無法讀取壓縮檔目錄')
      return
    }
    yield entry
  }
}

export async function foreignIndex(file: string, format: 'rar' | '7z'): Promise<ArchiveIndex> {
  const stat = await fs.stat(file)
  if (stat.size > maxArchive) throw new Error('RAR／7z 壓縮檔超過大小上限（512 MiB）')
  const lib = await started()
  const bytes = await fs.readFile(file)
  if (bytes.length !== stat.size) throw new Error('壓縮檔已變更，請重新開啟')
  // The build caps the WebAssembly memory at 2 GB, so a pointer is positive; 0 means it is full.
  const data = { pointer: lib._malloc(bytes.length), size: bytes.length }
  if (data.pointer <= 0) throw new Error('RAR／7z 壓縮檔超過大小上限（512 MiB）')
  try {
    lib.HEAPU8.set(bytes, data.pointer)
    const archive = openReader(lib, data)
    const images: ArchiveImage[] = []
    try {
      const names = new Set<string>()
      let total = 0
      let count = 0
      for (const entry of entries(lib, archive)) {
        if (++count > maxEntries) throw new Error('壓縮檔目錄超出限制')
        if (count === 1) {
          const name = lib.UTF8ToString(lib._morph_format(archive))
          if (!(format === 'rar' ? /^RAR/ : /^7-Zip/).test(name)) throw new Error('壓縮檔格式不符')
        }
        const name = lib.UTF8ToString(lib._morph_entry_name(entry))
        if (!safeName(name)) throw new Error('壓縮檔包含不安全路徑')
        if (names.has(name)) throw new Error('壓縮檔包含重複路徑')
        names.add(name)
        // Folders and links are skipped; only regular files can be pages.
        if (lib._morph_entry_kind(entry) !== 1) continue
        // Every file counts toward the total, pages or not: in a solid archive the files before a page are decoded
        // to reach it, so a small file claiming a huge size would otherwise stall each page turn.
        const size = lib._morph_entry_size(entry)
        if (!Number.isInteger(size) || size < 0 || (total += size) > maxTotal) {
          throw new Error('壓縮圖片大小超出限制')
        }
        const mime = imageTypes[path.extname(name).slice(1).toLowerCase()]
        if (!mime) continue
        if (lib._morph_entry_encrypted(entry)) throw new Error('壓縮檔已加密，無法開啟')
        if (size <= 0 || size > maxEntry) throw new Error('壓縮圖片大小超出限制')
        images.push({
          name,
          rawName: Buffer.from(name),
          offset: 0,
          packed: 0,
          size,
          // libarchive checks each entry's CRC itself while decoding it.
          crc: -1,
          method: 0,
          flags: 0,
          mime,
        })
      }
    } finally {
      lib._morph_close(archive)
    }
    images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    const memory = randomUUID()
    loaded.set(memory, data)
    return {
      size: stat.size,
      modified: stat.mtimeMs,
      central: 0,
      images,
      format,
      memory,
    }
  } catch (error) {
    lib._free(data.pointer)
    throw error
  }
}

// Frees the in-memory copy of an archive that is no longer listed.
export async function foreignDispose(index: ArchiveIndex) {
  const data = index.memory && loaded.get(index.memory)
  if (!data) return
  loaded.delete(index.memory!)
  const lib = await started()
  lib._free(data.pointer)
}

export async function foreignImage(file: string, index: ArchiveIndex, entry: ArchiveImage) {
  const stat = await fs.stat(file)
  const data = index.memory && loaded.get(index.memory)
  if (!data || stat.size !== index.size || stat.mtimeMs !== index.modified) {
    throw new Error('壓縮檔已變更，請重新開啟')
  }
  const lib = await started()
  const archive = openReader(lib, data)
  // One byte more than declared, so an entry longer than its header says is noticed.
  const room = entry.size + 1
  const buffer = lib._malloc(room)
  try {
    if (buffer <= 0) throw new Error('壓縮圖片無法解壓')
    for (const current of entries(lib, archive)) {
      if (lib._morph_entry_kind(current) !== 1) continue
      if (lib.UTF8ToString(lib._morph_entry_name(current)) !== entry.name) continue
      // Read to the end of the entry: libarchive reports a CRC mismatch there.
      let read = 0
      for (;;) {
        const n = lib._morph_read(archive, buffer + read, room - read)
        if (n < 0) throw new Error('壓縮圖片無法解壓')
        if (n === 0 || (read += n) >= room) break
      }
      const bytes = Buffer.from(lib.HEAPU8.subarray(buffer, buffer + read))
      if (bytes.length !== entry.size || identifyImage(bytes)?.mime !== entry.mime) {
        throw new Error('壓縮圖片內容或校驗不符')
      }
      return bytes
    }
    throw new Error('壓縮圖片無法解壓')
  } finally {
    if (buffer > 0) lib._free(buffer)
    lib._morph_close(archive)
  }
}

// The reader's single entry points: the real content decides the format, not the extension.
export async function openArchive(file: string): Promise<ArchiveIndex> {
  const kind = await probeFile(file)
  if (kind === 'zip') return archiveIndex(file)
  if (kind === 'rar' || kind === '7z') return foreignIndex(file, kind)
  throw new Error('不是支援的漫畫壓縮檔（ZIP／CBZ、RAR／CBR、7z／CB7）')
}

export function readArchiveImage(file: string, index: ArchiveIndex, entry: ArchiveImage) {
  return index.memory ? foreignImage(file, index, entry) : archiveImage(file, index, entry)
}
