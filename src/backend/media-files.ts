import path from 'node:path'

import type { MediaEntry } from '../shared/explorer'

import { coreOperation } from './core'

// Record and attribute ids are short ASCII words.
export const key = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{1,100}$/.test(v)
// R-498: a picture thumbnail's longer side. Part of the thumbnail cache key and of the thumbnail URL's version, so
// changing it makes every thumbnail again instead of reusing the smaller ones (disk and browser cache).
export const THUMB_EDGE = 640

export const thumbVersion = (stat: { size: number; mtimeMs: number }) =>
  `${stat.size}-${stat.mtimeMs}-${THUMB_EDGE}`

// File types the folder listing knows by extension: kind shown in the UI and the MIME type served.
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
  // R-407: RAR and 7z comic archives, read by libarchive (rust/core/src/foreign.rs).
  '.cbr': ['archive', 'application/vnd.comicbook-rar'],
  '.cb7': ['archive', 'application/x-7z-compressed'],
  // R-282: text books for the novel reader.
  '.txt': ['text', 'text/plain; charset=utf-8'],
  '.epub': ['text', 'application/epub+zip'],
  // R-399: Markdown opens in the same reader, shown typeset (no HTML, no pictures) with a switch back to plain text.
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
  // R-412
  '.ass': ['subtitle', 'text/plain'],
  '.ssa': ['subtitle', 'text/plain'],
}

// A file's real type from its first bytes (R-646: read by Rust, rust/core/src/probe.rs); players report only
// "cannot decode", which hides disguised files.
export const probeFile = (file: string) =>
  coreOperation<'zip' | 'rar' | '7z' | 'gzip' | 'html' | 'empty' | 'media' | 'unknown'>(
    'probeFile',
    {
      path: path.resolve(file),
    }
  )
