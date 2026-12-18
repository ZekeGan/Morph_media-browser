import type { NovelBook } from '../shared/explorer'

import { pageOrder } from './archive'
import { coreOperation } from './core'

// R-282, R-646: text books for the novel reader, read by Rust (rust/core/src/novel.rs). An EPUB's pictures are served
// through the read-only archive stream by their number in page order, so their addresses are made here.
type Read = Omit<NovelBook, 'cover' | 'images'> & { cover?: string; images?: string[] }

export async function readNovel(
  file: string,
  imageUrl: (index: number) => string
): Promise<NovelBook> {
  const { cover, images: names, ...book } = await coreOperation<Read>('novelRead', { path: file })
  if (!names) return book
  // Built without a prototype so names like __proto__ stay ordinary keys, then a plain object again for IPC.
  const images: Record<string, string> = Object.create(null)
  ;[...names].sort(pageOrder).forEach((name, number) => {
    images[name] = imageUrl(number)
  })
  const coverUrl = cover ? images[cover] : undefined
  return { ...book, ...(coverUrl ? { cover: coverUrl } : {}), images: { ...images } }
}
