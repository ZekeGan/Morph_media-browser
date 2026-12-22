import { type Dispatch, type SetStateAction, useEffect } from 'react'

import type { MediaEntry, NovelBook } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'
import { canPrefetchNovel } from '../../shared/novel'

import { describeError } from '../notices/errors'

// R-624: the first headings of Markdown files already read for the contents, by row and file.
export const markdownHeadings = new Map<string, string>()

// R-625: bounded in-memory prefetch cache for adjacent chapter files (prev/current/next) so switching files renders
// immediately on the first frame without waiting on IPC, and clears completely once the novel reader closes.
export type BookRef = { id: string; name: string; size?: number; modified?: number }

const PREFETCH_MAX_TOTAL_BYTES = 4 * 1024 * 1024

const PREFETCH_DELAY_MS = 150

export const prefetchedBooks = new Map<string, { book: NovelBook; bytes: number }>()

const prefetchInFlight = new Map<string, Promise<NovelBook | undefined>>()

let mountedReaders = 0

let prefetchClearTimer: ReturnType<typeof setTimeout> | undefined

export function bookCacheKey(
  rowId: string,
  entry: { id: string; modified?: number; size?: number }
) {
  return `${rowId}/${entry.id}:${entry.modified ?? ''}:${entry.size ?? ''}`
}

function estimateBookBytes(novel: NovelBook) {
  let chars = 0
  for (const ch of novel.chapters) chars += (ch.text?.length ?? 0) + (ch.html?.length ?? 0)
  return chars * 2
}

function prunePrefetch(keepKeys: Set<string>, currentKey: string) {
  for (const key of prefetchedBooks.keys()) {
    if (!keepKeys.has(key)) prefetchedBooks.delete(key)
  }
  let total = 0
  for (const item of prefetchedBooks.values()) total += item.bytes
  if (total <= PREFETCH_MAX_TOTAL_BYTES) return
  for (const [key, item] of prefetchedBooks) {
    if (key === currentKey) continue
    prefetchedBooks.delete(key)
    total -= item.bytes
    if (total <= PREFETCH_MAX_TOTAL_BYTES) break
  }
}

function loadNovelBook(rowId: string, entry: BookRef, remember: boolean) {
  const key = bookCacheKey(rowId, entry)
  const hit = prefetchedBooks.get(key)
  if (hit) return Promise.resolve(hit.book)
  const pending = prefetchInFlight.get(key)
  if (pending) return pending
  const request = window.explorer
    .request({ action: 'novel', rowId, fileId: entry.id })
    .then((result) => {
      const novel = result.novel
      if (novel) {
        if (novel.markdown && novel.chapters.length === 1) {
          markdownHeadings.set(rowId + '/' + entry.id, novel.chapters[0].title ?? '')
        }
        if (remember && canPrefetchNovel(entry)) {
          const bytes = estimateBookBytes(novel)
          if (bytes <= PREFETCH_MAX_TOTAL_BYTES) {
            prefetchedBooks.set(key, { book: novel, bytes })
          }
        }
      }
      return novel
    })
    .finally(() => {
      if (prefetchInFlight.get(key) === request) prefetchInFlight.delete(key)
    })
  prefetchInFlight.set(key, request)
  return request
}

// Loads the open book, then the ones beside it; everything goes once no reader is left.
export function useNovelBook({
  currentKey,
  setBook,
  row,
  file,
  setChapter,
  setError,
  book,
  books,
  next,
}: {
  currentKey: string
  setBook: Dispatch<SetStateAction<NovelBook | undefined>>
  row: FolderRow
  file: MediaEntry
  setChapter: Dispatch<SetStateAction<number>>
  setError: Dispatch<SetStateAction<string>>
  book: NovelBook | undefined
  books:
    { id: string; name: string; size?: number; modified?: number; open: () => void }[] | undefined
  next:
    { id?: string; name: string; size?: number; modified?: number; open: () => void } | undefined
}) {
  // R-625: release all prefetched chapters shortly after the last NovelReader unmounts (survives key-based book swaps).
  useEffect(() => {
    mountedReaders++
    if (prefetchClearTimer !== undefined) {
      clearTimeout(prefetchClearTimer)
      prefetchClearTimer = undefined
    }
    return () => {
      mountedReaders = Math.max(0, mountedReaders - 1)
      if (mountedReaders === 0) {
        prefetchClearTimer = setTimeout(() => {
          prefetchClearTimer = undefined
          if (mountedReaders === 0) {
            prefetchedBooks.clear()
            prefetchInFlight.clear()
          }
        }, 150)
      }
    }
  }, [])
  useEffect(() => {
    const cached = prefetchedBooks.get(currentKey)?.book
    if (cached) {
      setBook((prev) => prev ?? cached)
      return
    }
    let alive = true
    void loadNovelBook(row.rowId, file, true)
      .then((novel) => {
        if (!alive || !novel) return
        setBook(novel)
        setChapter((value) => Math.min(value, novel.chapters.length - 1))
      })
      .catch((reason) => alive && setError(describeError(reason).message))
    return () => {
      alive = false
    }
  }, [row.rowId, file.id, currentKey])
  // R-625: once the current chapter is loaded, prefetch the next and previous eligible chapter files in the background
  // and evict anything outside the 3-file window so switching chapters renders on the first frame without IPC delay.
  useEffect(() => {
    if (!book) return
    const adjacent: BookRef[] = []
    if (books && books.length > 1) {
      const idx = books.findIndex((entry) => entry.id === file.id)
      if (idx >= 0) {
        if (books[idx + 1]) adjacent.push(books[idx + 1])
        if (books[idx - 1]) adjacent.push(books[idx - 1])
      }
    } else if (next?.id && next.id !== file.id) {
      adjacent.push({ id: next.id, name: next.name, size: next.size, modified: next.modified })
    }
    const keepKeys = new Set([
      currentKey,
      ...adjacent.map((entry) => bookCacheKey(row.rowId, entry)),
    ])
    prunePrefetch(keepKeys, currentKey)
    const targets = adjacent.filter(
      (entry) => canPrefetchNovel(entry) && !prefetchedBooks.has(bookCacheKey(row.rowId, entry))
    )
    if (!targets.length) return
    let alive = true
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const target of targets) {
          if (!alive) return
          await loadNovelBook(row.rowId, target, true).catch(() => undefined)
          if (alive) prunePrefetch(keepKeys, currentKey)
        }
      })()
    }, PREFETCH_DELAY_MS)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [book, books, next?.id, row.rowId, file.id, currentKey])
  return {}
}
