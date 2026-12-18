// Comic archives (ZIP / CBZ, RAR / CBR, 7z / CB7) and EPUB files, read by Rust (R-640: rust/core/src/zip.rs and
// foreign.rs). The list of an archive is kept here; a page is asked for by its entry in that list.
import { coreOperation } from './core'

export interface ArchiveImage {
  name: string
  size: number
  mime: string
}

export interface ArchiveIndex {
  modified: number
  images: ArchiveImage[]
  // The text files of an EPUB (chapters, package and table of contents; R-282).
  texts?: ArchiveImage[]
  format?: 'rar' | '7z'
  // R-407: a RAR or 7z archive stays in the memory of the process reading it, under this name, until disposed.
  memory?: string
}

// Page order: the way people read numbered files.
export const pageOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

function sorted(index: ArchiveIndex): ArchiveIndex {
  index.images.sort((a, b) => pageOrder(a.name, b.name))
  return index
}

// The content decides the format, not the extension.
export const openArchive = async (file: string) =>
  sorted(await coreOperation<ArchiveIndex>('archiveOpen', { path: file }))

export const epubIndex = async (file: string) =>
  sorted(await coreOperation<ArchiveIndex>('zipIndex', { path: file, texts: true }))

// Everything but the lists, which the host does not need back.
function brief(index: ArchiveIndex) {
  const { images: _images, texts: _texts, ...rest } = index
  return rest
}

export const readArchiveEntry = (file: string, index: ArchiveIndex, entry: ArchiveImage) =>
  coreOperation<Buffer>(index.memory ? 'archiveEntry' : 'zipEntry', {
    path: file,
    index: brief(index),
    entry,
  })

// Gives back the memory of an archive that is no longer listed.
export async function disposeArchive(index: ArchiveIndex) {
  if (index.memory) await coreOperation('archiveClose', { memory: index.memory })
}
