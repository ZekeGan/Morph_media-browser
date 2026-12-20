import {
  ActionIcon,
  Button,
  DirectionProvider,
  FocusTrap,
  Menu,
  Popover,
  SegmentedControl,
  Slider,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type {
  ExplorerRequest,
  ExplorerResponse,
  MediaEntry,
  NovelBook,
  NovelProgress,
} from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'
import { bookPercent, canPrefetchNovel } from '../../shared/novel'

import { Icon, type IconName } from '../common/icons'
import { consume, focusNextFrame, useCapturedKeys, useWheel } from '../common/readerInput'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { describeError } from '../notices/errors'
import { MarkdownChapter } from './MarkdownChapter'
import { chapterText, HtmlChapter, TextChapter } from './NovelContent'

import './novel.css'

// R-282: the novel reader. Reading settings are this computer's (they suit the screen and the reader, not the book);
// the place in each book is kept in the folder record with the other reading records.
type Settings = {
  vertical: boolean
  paged: boolean
  font: 'serif' | 'sans'
  size: number
  lineHeight: number
  margin: number
  chars: number
  theme: 'paper' | 'light' | 'dark'
}

const defaults: Settings = {
  vertical: false,
  paged: true,
  font: 'serif',
  size: 18,
  lineHeight: 1.8,
  margin: 6,
  chars: 0,
  theme: 'paper',
}
const settingsKey = 'morph.novel.settings'

function loadSettings(): Settings {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(settingsKey) ?? '{}') }
  } catch {
    return defaults
  }
}

type Run = (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>

// R-624: the first headings of Markdown files already read for the contents, by row and file.
const markdownHeadings = new Map<string, string>()
// R-624: another book opens in a new reader (R-345); the side panel left open goes with it, as it stays open when
// the chapter changes. Taken by the reader of that file only, once.
let carriedPanel: { name: string; panel: 'toc' | 'marks' | 'search' } | undefined
// R-625: keep the last measured scroller size across chapter-file swaps so a prefetched book never lays out into a
// 1×1 px CSS multi-column grid on its first render before ResizeObserver measures the viewport.
let lastScrollerBox = { width: 1, height: 1 }

// R-625: bounded in-memory prefetch cache for adjacent chapter files (prev/current/next) so switching files renders
// immediately on the first frame without waiting on IPC, and clears completely once the novel reader closes.
type BookRef = { id: string; name: string; size?: number; modified?: number }

const PREFETCH_MAX_TOTAL_BYTES = 4 * 1024 * 1024
const PREFETCH_DELAY_MS = 150
const prefetchedBooks = new Map<string, { book: NovelBook; bytes: number }>()
const prefetchInFlight = new Map<string, Promise<NovelBook | undefined>>()
let mountedReaders = 0
let prefetchClearTimer: ReturnType<typeof setTimeout> | undefined

function bookCacheKey(rowId: string, entry: { id: string; modified?: number; size?: number }) {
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

export function NovelReader({
  row,
  file,
  run,
  close,
  next,
  books,
  embedded = false,
}: {
  row: FolderRow
  file: MediaEntry
  run?: Run
  close: () => void
  // The next text book in the folder, offered after the last page.
  next?: { id?: string; name: string; size?: number; modified?: number; open: () => void }
  // R-624: the folder's text books in shelf order, this one among them; the contents list shows them around this
  // book's chapters.
  books?: { id: string; name: string; size?: number; modified?: number; open: () => void }[]
  embedded?: boolean
}) {
  useLocale()
  const currentKey = bookCacheKey(row.rowId, file)
  const [book, setBook] = useState<NovelBook | undefined>(
    () => prefetchedBooks.get(currentKey)?.book
  )
  const [error, setError] = useState('')
  const [settings, setSettingsState] = useState(loadSettings)
  const saved = row.record?.details?.novels?.[file.name]
  const [chapter, setChapter] = useState(() => {
    const initial = prefetchedBooks.get(currentKey)?.book
    const wanted = saved?.chapter ?? 0
    return initial ? Math.min(wanted, Math.max(0, initial.chapters.length - 1)) : wanted
  })
  // R-427, R-442: the chapters scroll mode lays out, apart from the current one (progress, contents): crossing
  // into a neighbour only changes the current chapter, and the laid-out range changes in fillWindow and trim.
  const [span, setSpan] = useState(() => ({
    from: (saved?.chapter ?? 0) - 1,
    to: (saved?.chapter ?? 0) + 1,
  }))
  const [position, setPosition] = useState(saved?.position ?? 0)
  const [bookmarks, setBookmarks] = useState(saved?.bookmarks ?? [])
  const [panel, setPanel] = useState<'toc' | 'marks' | 'search' | undefined>(() => {
    const carried = carriedPanel?.name === file.name ? carriedPanel.panel : undefined
    carriedPanel = undefined
    return carried
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  // R-399: a Markdown file is shown typeset until switched to its plain text.
  const [plainText, setPlainText] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] =
    useState<{ chapter: number; at: number; before: string; match: string; after: string }[]>()
  // The next book (R-345) opens in a new reader while the window is still in fullscreen: it stays immersive.
  const [immersive, setImmersive] = useState(() => !!document.fullscreenElement)
  // R-351: in immersive reading the toolbar and the progress bar come and go together.
  const [bars, setBars] = useState(false)
  const [ending, setEnding] = useState(false)
  const [box, setBox] = useState(() => lastScrollerBox)
  const scroller = useRef<HTMLDivElement>(null)
  const restore = useRef<number | 'end'>(saved?.position ?? 0)
  const findAfterRender = useRef<{ text: string; nth: number } | undefined>(undefined)
  // Scroll mode: how far into the newly current chapter the view was when scrolling crossed into it.
  const anchor = useRef<number | undefined>(undefined)
  // R-355: how far a glide still had to go when the chapters around the view changed.
  const glideRest = useRef<number | undefined>(undefined)
  // R-442: the current chapter changed because scrolling crossed into it, or chapters after the view came or went;
  // the view is already where it should be.
  const followed = useRef(false)
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const setSettings = (change: Partial<Settings>) =>
    setSettingsState((previous) => {
      const next = { ...previous, ...change }
      try {
        localStorage.setItem(settingsKey, JSON.stringify(next))
      } catch {}
      restore.current = position
      return next
    })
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
  // R-624: the loading lines show only when the book takes longer than a moment, so a quick load does not flash.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (book) return
    const timer = window.setTimeout(() => setSlow(true), 300)
    return () => window.clearTimeout(timer)
  }, [book])
  // The file's own heading, for the bar when this file opens again (R-623, R-624).
  useEffect(() => {
    if (book?.markdown && book.chapters.length === 1) {
      markdownHeadings.set(row.rowId + '/' + file.id, book.chapters[0].title ?? '')
    }
  }, [book, row.rowId, file.id])
  // R-624: a Markdown book is one chapter per file, so the contents names the other files by their first heading
  // (R-623) as a TXT book names its chapters. Read one at a time while the contents is open, and kept for the next
  // reader; a file without a heading keeps its file name.
  const [headings, setHeadings] = useState<Record<string, string>>({})
  useEffect(() => {
    if (panel !== 'toc' || !books || books.length < 2) return
    let alive = true
    void (async () => {
      for (const other of books) {
        const key = row.rowId + '/' + other.id
        if (!alive) return
        if (!/\.md$/i.test(other.name) || other.id === file.id) continue
        if (!markdownHeadings.has(key)) {
          const result = await window.explorer
            .request({ action: 'novel', rowId: row.rowId, fileId: other.id, summary: true })
            .catch(() => undefined)
          markdownHeadings.set(key, result?.novel?.chapters[0]?.title ?? '')
        }
        if (alive) setHeadings((value) => ({ ...value, [other.id]: markdownHeadings.get(key)! }))
      }
    })()
    return () => {
      alive = false
    }
  }, [panel, books, row.rowId, file.id])
  const lengths = useMemo(
    () => book?.chapters.map((c) => (c.text ?? c.html ?? '').length) ?? [],
    [book]
  )
  const current = book?.chapters[chapter]
  // A jump (contents, a bookmark, a clamped saved chapter) can land outside the laid-out range: start again around it.
  const laid =
    chapter >= span.from && chapter <= span.to ? span : { from: chapter - 1, to: chapter + 1 }
  // --- Geometry: paged mode lays the chapter out in columns one window wide (or tall, in vertical text). ---
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = () => {
      const width = element.clientWidth
      const height = element.clientHeight
      if (width > 1 && height > 1) lastScrollerBox = { width, height }
      setBox((previous) => {
        if (previous.width === width && previous.height === height) return previous
        // R-351: a new size (fullscreen for immersive reading, a resized window) keeps the place in the chapter.
        if (restore.current === 0) restore.current = latest.current.position
        return { width, height }
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [!!book])
  const { vertical, paged } = settings
  const extent = () => {
    const element = scroller.current!
    return paged
      ? vertical
        ? {
            at: element.scrollTop,
            max: element.scrollHeight - element.clientHeight,
            page: element.clientHeight,
          }
        : {
            at: element.scrollLeft,
            max: element.scrollWidth - element.clientWidth,
            page: element.clientWidth,
          }
      : vertical
        ? {
            at: Math.abs(element.scrollLeft),
            max: element.scrollWidth - element.clientWidth,
            page: element.clientWidth * 0.9,
          }
        : {
            at: element.scrollTop,
            max: element.scrollHeight - element.clientHeight,
            page: element.clientHeight * 0.9,
          }
  }
  const sectionBox = (index: number) => {
    const element = scroller.current
    const section = element?.querySelector<HTMLElement>(`[data-chapter="${index}"]`)
    if (!element || !section) return undefined
    const frame = element.getBoundingClientRect()
    const rect = section.getBoundingClientRect()
    return vertical
      ? { start: frame.right - rect.right + Math.abs(element.scrollLeft), size: rect.width }
      : { start: rect.top - frame.top + element.scrollTop, size: rect.height }
  }
  const viewSize = () =>
    scroller.current ? (vertical ? scroller.current.clientWidth : scroller.current.clientHeight) : 1
  const scrollTo = (value: number) => {
    const element = scroller.current!
    if (paged && vertical) element.scrollTop = value
    else if (paged) element.scrollLeft = value
    else if (vertical) element.scrollLeft = -value
    else element.scrollTop = value
  }
  // R-355: in scroll mode the wheel and the page keys glide to where they send the reader instead of jumping there.
  // Positions are along the reading direction (as extent().at); repeated wheel turns add to the target.
  const glide = useRef<{ target: number; frame: number; last: number } | undefined>(undefined)
  const stopGlide = () => {
    if (glide.current) cancelAnimationFrame(glide.current.frame)
    glide.current = undefined
  }
  const glideBy = (delta: number) => {
    if (!scroller.current) return
    const { at, max } = extent()
    const target = Math.min(max, Math.max(0, (glide.current?.target ?? at) + delta))
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stopGlide()
      scrollTo(target)
      return
    }
    if (glide.current) {
      glide.current.target = target
      return
    }
    const step = () => {
      const state = glide.current
      if (!state || !scroller.current) return
      const now = extent().at
      const gap = state.target - now
      // Done, or the page would not move any further (an edge, or the text changed under it).
      if (Math.abs(gap) < 1 || now === state.last) {
        if (Math.abs(gap) < 1) scrollTo(state.target)
        glide.current = undefined
        return
      }
      state.last = now
      scrollTo(Math.round(now + Math.sign(gap) * Math.max(1, Math.abs(gap) * 0.2)))
      state.frame = requestAnimationFrame(step)
    }
    glide.current = { target, frame: requestAnimationFrame(step), last: NaN }
  }
  useEffect(() => stopGlide, [])
  // Put the reader back at the saved place (or the start / end of a chapter) once the chapter is laid out.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || !current) return
    // R-442: nothing before the view changed (only which chapter counts as current, or the chapters after it): leave
    // the view (and a glide) be.
    if (followed.current) {
      followed.current = false
      track()
      return
    }
    const target = restore.current
    restore.current = 0
    const box = paged ? undefined : sectionBox(chapter)
    if (box) {
      const span = Math.max(0, box.size - viewSize())
      const crossed = anchor.current !== undefined
      const into = anchor.current ?? (target === 'end' ? span : span * target)
      const rest = glideRest.current
      anchor.current = glideRest.current = undefined
      scrollTo(box.start + into)
      // A glide that crossed into another chapter goes on for what it had left. The text around it was swapped, and
      // the browser may already have cut the scroll position to the new length, so the old position is no measure.
      if (glide.current && crossed && rest !== undefined) glide.current.target = extent().at + rest
      else stopGlide()
    } else {
      stopGlide()
      const { max, page } = extent()
      let value = target === 'end' ? max : Math.round(max * target)
      if (paged && page > 0) value = Math.min(max, Math.round(value / page) * page)
      scrollTo(value)
    }
    track()
    if (findAfterRender.current) {
      const { text, nth } = findAfterRender.current
      findAfterRender.current = undefined
      showMatch(text, nth)
    }
  }, [
    chapter,
    current,
    vertical,
    paged,
    box,
    span,
    settings.size,
    settings.lineHeight,
    settings.margin,
    settings.chars,
    settings.font,
  ])
  // R-427: chapters shorter than the window left nothing to scroll (the laid-out neighbours ended above the bottom), so
  // the wheel did nothing and the reading never crossed into the next chapter. Chapters are added on each side until
  // there is about a window of text beyond the view.
  const relay = (from: number, to: number) => {
    if (from === laid.from && to === laid.to) return
    // R-442: chapters added or taken away after the view do not move it, so the view is left alone. Putting it back
    // where it was when scrolling asked for the change undid the glide's step taken in between, and the glide, seeing
    // the page not move, stopped until the next wheel notch: a lag at every chapter added while reading on.
    if (from === laid.from) {
      followed.current = true
      setSpan({ from, to })
      return
    }
    const own = sectionBox(chapter)
    if (!own) return
    // The view stays where it was in the current chapter while the text around it changes.
    const { at } = extent()
    anchor.current = at - own.start
    glideRest.current = glide.current ? glide.current.target - at : undefined
    setSpan({ from, to })
  }
  const fillWindow = () => {
    if (!book || paged) return
    const { at, max } = extent()
    const view = viewSize()
    let { from, to } = laid
    if (to < book.chapters.length - 1 && max - at < view * 1.5) to++
    if (from > 0 && at < view * 1.5) from--
    relay(from, to)
  }
  // R-442: taking chapters away while scrolling moved the text under the reader at every chapter crossed. Chapters
  // far from the view (about 3 windows) go only once scrolling has stopped.
  const trim = () => {
    if (!book || paged || glide.current || !scroller.current) return
    const { at, max } = extent()
    const view = viewSize()
    const size = (index: number) => sectionBox(index)?.size ?? 0
    let { from, to } = laid
    let above = at
    let below = max - at
    // One neighbour stays on each side, as before.
    while (from < chapter - 1 && above - size(from) >= view * 3) above -= size(from++)
    while (to > chapter + 1 && below - size(to) >= view * 3) below -= size(to--)
    relay(from, to)
  }
  const latestTrim = useRef(trim)
  latestTrim.current = trim
  useEffect(() => () => clearTimeout(idleTimer.current), [])
  const track = () => {
    if (!scroller.current) return
    const { at, max } = extent()
    if (paged) return setPosition(max > 0 ? Math.min(1, Math.max(0, at / max)) : 0)
    clearTimeout(idleTimer.current)
    if (savePending.current) scheduleSave()
    idleTimer.current = setTimeout(() => latestTrim.current(), 400)
    const view = viewSize()
    const line = at + view * 0.1
    const shown = Array.from({ length: laid.to - laid.from + 1 }, (_, k) => laid.from + k).find(
      (index) => {
        const box = index !== chapter && sectionBox(index)
        return box && line >= box.start && line < box.start + box.size
      }
    )
    if (shown !== undefined) {
      followed.current = true
      setEnding(false)
      setChapter(shown)
      return
    }
    const box = sectionBox(chapter)
    if (!box) return
    fillWindow()
    const span = box.size - view
    setPosition(
      span > 0 ? Math.min(1, Math.max(0, (at - box.start) / span)) : at >= box.start ? 1 : 0
    )
  }
  // --- Saving the place: on chapter change, every half minute while reading, and when leaving. ---
  const latest = useRef({ chapter, position, bookmarks, lengths })
  latest.current = { chapter, position, bookmarks, lengths }
  const lastSaved = useRef(
    JSON.stringify({ c: saved?.chapter, p: saved?.position, b: saved?.bookmarks ?? [] })
  )
  const target = useRef({ run, row })
  target.current = { run, row }
  // One stable function: it reads the latest place and is only marked saved once the write went through (a busy
  // window drops it, and the next chance tries again).
  const save = useCallback(() => {
    const { run, row } = target.current
    if (!run || !row.record || row.readonly || row.stopped) return
    const { chapter, position, bookmarks, lengths } = latest.current
    const stamp = JSON.stringify({
      c: chapter,
      p: Math.round(position * 1000) / 1000,
      b: bookmarks,
    })
    if (stamp === lastSaved.current || !lengths.length) return
    const progress: NovelProgress = {
      chapter,
      position: Math.round(position * 1000) / 1000,
      percent: Math.round(bookPercent(lengths, chapter, position) * 1000) / 1000,
      updated: new Date().toISOString(),
      ...(bookmarks.length ? { bookmarks } : {}),
    }
    void run({ action: 'novelProgress', rowId: row.rowId, fileId: file.id, progress }).then(
      (result) => {
        if (result) lastSaved.current = stamp
      }
    )
  }, [file.id])
  useEffect(() => {
    const timer = setInterval(save, 30000)
    // Minimized, the page may be put to sleep (R-633).
    const stop = window.desktop.onWindowState((state) => {
      if (!state.visible) save()
    })
    return () => {
      clearInterval(timer)
      stop()
      save()
    }
  }, [save])
  // R-448: a chapter crossed while scrolling is saved once scrolling has stopped for a moment, not at every crossing
  // (the save redraws the app); scrolling on puts it off again. The half-minute save and the save on leaving still run.
  const saveLater = useRef<ReturnType<typeof setTimeout>>(undefined)
  const savePending = useRef(false)
  const scheduleSave = () => {
    clearTimeout(saveLater.current)
    saveLater.current = setTimeout(() => {
      savePending.current = false
      save()
    }, 1500)
  }
  useEffect(() => {
    savePending.current = true
    scheduleSave()
  }, [chapter])
  useEffect(() => () => clearTimeout(saveLater.current), [])
  // --- Moving ---
  const goChapter = (index: number, at: number | 'end' = 0) => {
    if (!book || index < 0 || index >= book.chapters.length) return
    setEnding(false)
    restore.current = at
    setChapter(index)
    if (index !== chapter) setSpan({ from: index - 1, to: index + 1 })
    if (index === chapter && !paged) {
      const box = sectionBox(index)
      if (box) {
        const span = Math.max(0, box.size - viewSize())
        scrollTo(box.start + (at === 'end' ? span : span * at))
      }
      track()
      return
    }
    if (index === chapter) {
      // Same chapter (a bookmark or search result in it): only the place changes.
      const { max, page } = extent()
      let value = at === 'end' ? max : Math.round(max * at)
      if (paged && page > 0) value = Math.round(value / page) * page
      scrollTo(value)
      track()
    }
  }
  const turn = (direction: 1 | -1) => {
    if (!book || !scroller.current) return
    const { at, max, page } = extent()
    if (direction > 0 && at >= max - 2) {
      if (chapter < book.chapters.length - 1) goChapter(chapter + 1, 0)
      else if (ending && next) openBook(next)
      else setEnding(true)
      return
    }
    if (direction < 0 && at <= 2) {
      if (chapter > 0) goChapter(chapter - 1, 'end')
      return
    }
    setEnding(false)
    if (!paged) glideBy(direction * page)
    else scrollTo(Math.min(max, Math.max(0, at + direction * page)))
    track()
  }
  const exit = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    save()
    close()
  }
  const toggleImmersive = async () => {
    try {
      if (immersive) {
        if (document.fullscreenElement) await document.exitFullscreen()
        setImmersive(false)
      } else {
        await document.documentElement.requestFullscreen()
        setImmersive(true)
        setPanel(undefined)
      }
    } catch (reason) {
      setError(String(reason))
    }
    focusNextFrame(scroller)
  }
  useEffect(() => {
    const changed = () => !document.fullscreenElement && setImmersive(false)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  useCapturedKeys((event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && !event.altKey) {
      consume(event)
      setPanel('search')
      return
    }
    // R-377: in immersive reading Tab on the text stays there. The bars show for as long as one of their buttons has
    // keyboard focus, so a stray Tab used to bring them out and keep them out. Inside an open panel Tab works as usual.
    if (
      event.key === 'Tab' &&
      immersive &&
      (event.target === document.body || event.target === scroller.current)
    ) {
      consume(event)
      return
    }
    if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
    if ((event.target as HTMLElement)?.closest('input,textarea,select,[role="combobox"]')) {
      if (event.key === 'Escape') {
        event.preventDefault()
        // Esc in the settings closes them first, then the side panel.
        if (settingsOpen) setSettingsOpen(false)
        else setPanel(undefined)
        scroller.current?.focus({ preventScroll: true })
      }
      return
    }
    const forward = ['PageDown', 'ArrowDown', vertical ? 'ArrowLeft' : 'ArrowRight']
    const back = ['PageUp', 'ArrowUp', vertical ? 'ArrowRight' : 'ArrowLeft']
    let handled = true
    if (event.key === ' ') turn(event.shiftKey ? -1 : 1)
    else if (forward.includes(event.key)) turn(1)
    else if (back.includes(event.key)) turn(-1)
    else if (event.key === 'Home') goChapter(0)
    else if (event.key === 'End') book && goChapter(book.chapters.length - 1, 'end')
    else if (event.key === 'F11' || event.key.toLowerCase() === 't') void toggleImmersive()
    else if (event.key === 'Escape') {
      if (settingsOpen) setSettingsOpen(false)
      else if (ending) setEnding(false)
      else if (panel) setPanel(undefined)
      else if (immersive) void toggleImmersive()
      else exit()
    } else handled = false
    if (handled) consume(event)
  })
  // In paged mode the wheel turns pages; in scroll mode it scrolls (sideways in vertical text).
  // The lock lasts as long as this render's listener, as it did before R-371.
  let lock = 0
  useWheel(scroller, (event, element) => {
    if (event.ctrlKey) return
    if (paged) {
      event.preventDefault()
      if (performance.now() - lock < 250 || Math.abs(event.deltaY) < 4) return
      lock = performance.now()
      turn(event.deltaY > 0 ? 1 : -1)
    } else if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      // A touchpad sends many small steps that already move smoothly; a mouse wheel's notches glide (R-355).
      const notch = event.deltaMode !== 0 || Math.abs(event.deltaY) >= 40
      if (!notch) {
        if (vertical) {
          event.preventDefault()
          stopGlide()
          element.scrollLeft -= event.deltaY
        }
        return
      }
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? viewSize() : 1
      glideBy(event.deltaY * unit)
    }
  })
  // --- Search: every chapter's text, then the n-th match highlighted after its chapter is shown. ---
  const texts = useMemo(() => book?.chapters.map(chapterText) ?? [], [book])
  const search = () => {
    const needle = query.trim().toLowerCase()
    if (!needle) return setHits(undefined)
    const found: { chapter: number; at: number; before: string; match: string; after: string }[] =
      []
    texts.forEach((text, index) => {
      const lower = text.toLowerCase()
      let at = lower.indexOf(needle)
      let nth = 0
      while (at >= 0 && found.length < 500) {
        found.push({
          chapter: index,
          at: nth++,
          // R-323: the snippet keeps the match apart so the list can mark it.
          before: text.slice(Math.max(0, at - 20), at).replace(/\s+/g, ' '),
          match: text.slice(at, at + needle.length),
          after: text.slice(at + needle.length, at + needle.length + 30).replace(/\s+/g, ' '),
        })
        at = lower.indexOf(needle, at + needle.length)
      }
    })
    setHits(found)
  }
  const showMatch = (text: string, nth: number) => {
    const root = scroller.current?.querySelector(`[data-chapter="${chapter}"]`)
    if (!root) return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest('rt,rp') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    })
    const needle = text.toLowerCase()
    let seen = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node.textContent ?? '').toLowerCase()
      let at = value.indexOf(needle)
      while (at >= 0) {
        if (seen++ === nth) {
          const range = document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + needle.length)
          const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
          const Highlight = (window as unknown as { Highlight?: new (range: Range) => unknown })
            .Highlight
          if (highlights && Highlight) highlights.set('novel-search', new Highlight(range))
          const rect = range.getBoundingClientRect()
          const element = scroller.current!
          const frame = element.getBoundingClientRect()
          const { page, max } = extent()
          const offset = paged
            ? vertical
              ? element.scrollTop + rect.top - frame.top
              : element.scrollLeft + rect.left - frame.left
            : vertical
              ? Math.abs(element.scrollLeft) + (frame.right - rect.right) - frame.width / 3
              : element.scrollTop + rect.top - frame.top - frame.height / 3
          scrollTo(Math.min(max, Math.max(0, paged ? Math.floor(offset / page) * page : offset)))
          track()
          return
        }
        at = value.indexOf(needle, at + needle.length)
      }
    }
  }
  const openHit = (hit: { chapter: number; at: number }) => {
    const text = query.trim()
    if (hit.chapter === chapter) showMatch(text, hit.at)
    else {
      findAfterRender.current = { text, nth: hit.at }
      goChapter(hit.chapter)
    }
  }
  // --- Layout ---
  // R-350: the margin sets the ends of a line (left and right, or top and bottom for vertical text); across the lines
  // the page keeps a small edge of its own.
  const pad = Math.round(((vertical ? box.height : box.width) * settings.margin) / 100)
  const edge = Math.round(
    Math.min(32, Math.max(16, ((vertical ? box.width : box.height) * 3) / 100))
  )
  const charLimit = settings.chars ? settings.chars * settings.size : 0
  const inlineSpace = (vertical ? box.height : box.width) - 2 * pad
  const inlinePad = charLimit && inlineSpace > charLimit ? pad + (inlineSpace - charLimit) / 2 : pad
  const contentStyle: React.CSSProperties = {
    fontSize: settings.size,
    lineHeight: settings.lineHeight,
    ...(paged && box.width > 1 && box.height > 1
      ? vertical
        ? {
            width: box.width,
            height: box.height,
            padding: `${inlinePad}px ${edge}px`,
            columnWidth: Math.max(120, box.height - 2 * inlinePad),
            columnGap: 2 * inlinePad,
            columnFill: 'auto',
          }
        : {
            width: box.width,
            height: box.height,
            padding: `${edge}px ${inlinePad}px`,
            columnWidth: Math.max(120, box.width - 2 * inlinePad),
            columnGap: 2 * inlinePad,
            columnFill: 'auto',
          }
      : vertical
        ? { height: '100%', padding: `${inlinePad}px ${edge}px` }
        : { padding: `${edge}px ${inlinePad}px` }),
  }
  // R-624: before the book has loaded, the file name and a heading the contents already read stand in, so the bar
  // does not change when another file opens.
  const title = book?.title || file.name.replace(/\.(txt|epub|md)$/i, '')
  // R-624: the contents lists the folder's other books too.
  const shelf = !!books && books.length > 1
  const chapterLabel = (index: number) =>
    book?.chapters[index]?.title || tr('第 {0} 部分', index + 1)
  const percent = Math.round(bookPercent(lengths, chapter, position) * 100)
  // R-336: the bottom slider works on the whole book (per mille); a point on it maps back to a chapter and place.
  const total = lengths.reduce((sum, value) => sum + value, 0) || 1
  const starts = lengths.reduce<number[]>(
    (list, value, index) => [...list, index ? list[index - 1] + lengths[index - 1] : 0],
    []
  )
  const placeAt = (permille: number) => {
    const at = (permille / 1000) * total
    let index = starts.findIndex((start, i) => at >= start && at < start + lengths[i])
    if (index < 0) index = Math.max(0, lengths.length - 1)
    return { chapter: index, position: lengths[index] ? (at - starts[index]) / lengths[index] : 0 }
  }
  const [dragging, setDragging] = useState<number>()
  const narrow = useMediaQuery('(max-width: 900px)')
  // The panel floats over the page on a narrow window and in immersive reading (R-335, R-351).
  const floating = narrow || immersive
  // R-624: another book of the folder keeps the side panel as it is, except where choosing closes it (narrow or
  // immersive reading).
  const openBook = (target: { name: string; open: () => void }) => {
    carriedPanel = panel && !floating ? { name: target.name, panel } : undefined
    target.open()
  }
  // R-351: the bars show while the mouse is at the top or bottom edge or over them, or after a click in the middle of
  // the page; they leave about 2 seconds after the mouse moves away, on a second click, or when the panel closes.
  const hideBars = useRef<ReturnType<typeof setTimeout>>(undefined)
  const showBars = (value: boolean) => {
    clearTimeout(hideBars.current)
    hideBars.current = undefined
    setBars(value)
  }
  useEffect(() => {
    if (panel || settingsOpen) return
    showBars(false)
    // Focus goes back to the page, so a toolbar button that opened the panel does not keep the bars out.
    if (immersive) scroller.current?.focus({ preventScroll: true })
  }, [panel, settingsOpen])
  useEffect(() => () => clearTimeout(hideBars.current), [])
  const barsShown = immersive && (bars || !!panel || settingsOpen)
  // R-353: in immersive reading the bars float over the page, so the side panel sits between them.
  const toolbar = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLDivElement>(null)
  const [barSpace, setBarSpace] = useState({ top: 0, bottom: 0 })
  useLayoutEffect(() => {
    if (!immersive) return
    const measure = () =>
      setBarSpace({
        top: toolbar.current?.offsetHeight ?? 0,
        bottom: progress.current?.offsetHeight ?? 0,
      })
    const observer = new ResizeObserver(measure)
    for (const bar of [toolbar.current, progress.current]) if (bar) observer.observe(bar)
    measure()
    return () => observer.disconnect()
  }, [immersive])
  const followMouse = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!immersive) return
    const frame = event.currentTarget.getBoundingClientRect()
    const edge = 56
    const atEdge =
      event.clientY < frame.top + edge ||
      event.clientY > frame.bottom - edge ||
      !!(event.target as HTMLElement).closest('.novel-toolbar,.novel-progress')
    if (atEdge) showBars(true)
    else if (bars && hideBars.current === undefined) {
      hideBars.current = setTimeout(() => {
        hideBars.current = undefined
        setBars(false)
      }, 2000)
    }
  }
  const left = (() => {
    if (!paged || !scroller.current) return undefined
    const { at, max, page } = extent()
    return page > 0 ? Math.max(0, Math.round((max - at) / page)) : undefined
  })()
  // The list scrolls to the chapter being read when the contents open.
  const panelList = useRef<HTMLElement>(null)
  useEffect(() => {
    const list = panelList.current
    const item = panel === 'toc' ? list?.querySelector('[aria-current="true"]') : undefined
    // R-346: moving the list itself keeps the tabs above it in place (scrollIntoView also scrolled the panel).
    if (list && item) {
      const box = list.getBoundingClientRect()
      const at = item.getBoundingClientRect()
      list.scrollTop += at.top - box.top - (list.clientHeight - at.height) / 2
    }
  }, [panel, book])
  const addBookmark = () => {
    setBookmarks((list) => [
      ...list,
      {
        chapter,
        position: Math.round(position * 1000) / 1000,
        label: `${chapterLabel(chapter)} · ${percent}%`.slice(0, 200),
      },
    ])
    setPanel('marks')
  }
  const nextName = next?.name.replace(/\.(txt|epub|md)$/i, '')
  const tool = (label: string, icon: IconName, action: () => void, pressed?: boolean, key = '') => (
    <TipIconButton
      label={label + (key ? ' · ' + key : '')}
      tooltipProps={{ zIndex: 510 }}
      aria-label={label}
      aria-pressed={pressed}
      size="lg"
      variant={pressed ? 'light' : 'subtle'}
      color={pressed ? undefined : 'gray'}
      onClick={action}
    >
      <Icon name={icon} />
    </TipIconButton>
  )
  const view = (
    <FocusTrap active={!embedded}>
      <div
        className={
          'novel-reader reader' +
          (embedded ? ' reader-embedded' : ' overlay-frame') +
          (immersive ? ' novel-immersive' : '') +
          (barsShown ? ' bars-shown' : '')
        }
        onMouseMove={followMouse}
        role="dialog"
        aria-modal="true"
        aria-label={tr('小說閱讀器')}
      >
        {/* R-336: title on the left; search, bookmark, the Aa settings, immersive and close on the right. In immersive
            reading the bar hides and comes back when the mouse reaches the top edge. */}
        <div className="reader-toolbar novel-toolbar" ref={toolbar}>
          {tool(tr('目錄、書籤與搜尋'), 'list', () => setPanel(panel ? undefined : 'toc'), !!panel)}
          <span className="novel-heading" title={title}>
            <strong>{title}</strong>
            <small>
              {current
                ? chapterLabel(chapter)
                : (markdownHeadings.get(row.rowId + '/' + file.id) ?? '')}
            </small>
          </span>
          <span className="novel-tool-gap" />
          {narrow ? (
            <Menu position="bottom-end" withinPortal={false}>
              <Menu.Target>
                <ActionIcon aria-label={tr('更多')} size="lg" variant="subtle" color="gray">
                  <Icon name="more" />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  leftSection={<Icon name="search" size={16} />}
                  onClick={() => setPanel('search')}
                >
                  {tr('搜尋全文')}
                </Menu.Item>
                <Menu.Item leftSection={<Icon name="bookmark" size={16} />} onClick={addBookmark}>
                  {tr('加入書籤')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          ) : (
            <>
              {tool(
                tr('搜尋全文'),
                'search',
                () => setPanel(panel === 'search' ? undefined : 'search'),
                panel === 'search',
                'Ctrl+F'
              )}
              {tool(tr('加入書籤'), 'bookmark', addBookmark)}
            </>
          )}
          <Popover
            position="bottom-end"
            withinPortal={false}
            shadow="md"
            width={300}
            opened={settingsOpen}
            onChange={setSettingsOpen}
            transitionProps={{ transition: 'fade' }}
          >
            <Popover.Target>
              <ActionIcon
                aria-label={tr('閱讀設定')}
                size="lg"
                variant={settingsOpen ? 'light' : 'subtle'}
                color="gray"
                onClick={() => setSettingsOpen((open) => !open)}
              >
                <Icon name="typography" />
              </ActionIcon>
            </Popover.Target>
            <Popover.Dropdown>
              <Stack gap="sm" className="novel-settings">
                <div className="novel-setting-row">
                  <Text size="xs">{tr('排版')}</Text>
                  <SegmentedControl
                    size="xs"
                    aria-label={tr('排版')}
                    value={vertical ? 'vertical' : 'horizontal'}
                    onChange={(value) => setSettings({ vertical: value === 'vertical' })}
                    data={[
                      { value: 'horizontal', label: tr('橫排') },
                      { value: 'vertical', label: tr('直排') },
                    ]}
                  />
                </div>
                <div className="novel-setting-row">
                  <Text size="xs">{tr('翻頁')}</Text>
                  <SegmentedControl
                    size="xs"
                    aria-label={tr('翻頁')}
                    value={paged ? 'paged' : 'scrolled'}
                    onChange={(value) => setSettings({ paged: value === 'paged' })}
                    data={[
                      { value: 'paged', label: tr('分頁') },
                      { value: 'scrolled', label: tr('捲動') },
                    ]}
                  />
                </div>
                <div className="novel-setting-row">
                  <Text size="xs">{tr('字型')}</Text>
                  <SegmentedControl
                    size="xs"
                    aria-label={tr('字型')}
                    value={settings.font}
                    onChange={(value) => setSettings({ font: value as Settings['font'] })}
                    data={[
                      { value: 'serif', label: tr('明體') },
                      { value: 'sans', label: tr('黑體') },
                    ]}
                  />
                </div>
                <Text size="xs">{tr('字級 {0}', settings.size)}</Text>
                <Slider
                  aria-label={tr('字級')}
                  min={12}
                  max={36}
                  value={settings.size}
                  onChange={(size) => setSettings({ size })}
                />
                <Text size="xs">{tr('行距 {0}', settings.lineHeight.toFixed(1))}</Text>
                <Slider
                  aria-label={tr('行距')}
                  min={1.2}
                  max={2.6}
                  step={0.1}
                  label={null}
                  value={settings.lineHeight}
                  onChange={(lineHeight) => setSettings({ lineHeight })}
                />
                <Text size="xs">{tr('邊界 {0}%', settings.margin)}</Text>
                <Slider
                  aria-label={tr('邊界')}
                  min={0}
                  max={20}
                  value={settings.margin}
                  onChange={(margin) => setSettings({ margin })}
                />
                <Text size="xs">
                  {settings.chars ? tr('每行 {0} 字', settings.chars) : tr('每行字數：自動')}
                </Text>
                <Slider
                  aria-label={tr('每行字數')}
                  min={0}
                  max={60}
                  step={5}
                  label={null}
                  value={settings.chars}
                  onChange={(chars) => setSettings({ chars })}
                />
                <div className="novel-setting-row">
                  <Text size="xs">{tr('背景')}</Text>
                  <div className="novel-swatches" role="radiogroup" aria-label={tr('背景')}>
                    {(
                      [
                        ['paper', tr('米色')],
                        ['light', tr('白色')],
                        ['dark', tr('深色')],
                      ] as const
                    ).map(([value, label]) => (
                      <Tooltip key={value} zIndex={510} label={label}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={settings.theme === value}
                          aria-label={label}
                          className={'novel-swatch novel-theme-' + value}
                          onClick={() => setSettings({ theme: value })}
                        />
                      </Tooltip>
                    ))}
                  </div>
                </div>
                {book?.format === 'txt' && (
                  <Text size="xs" c="dimmed">
                    {tr('編碼：{0}', book.encoding.toUpperCase())}
                  </Text>
                )}
              </Stack>
            </Popover.Dropdown>
          </Popover>
          {book?.markdown &&
            tool(tr('Markdown 排版'), 'eye', () => setPlainText((value) => !value), !plainText)}
          {tool(tr('沉浸閱讀'), 'focus', () => void toggleImmersive(), immersive, 'F11 / T')}
          {tool(tr('退出 · ESC'), 'close', exit)}
        </div>
        <div className="novel-body">
          {panel && floating && (
            <button
              type="button"
              className="novel-panel-backdrop"
              aria-label={tr('關閉目錄')}
              onClick={() => setPanel(undefined)}
            />
          )}
          {panel && (
            <aside
              className={'novel-panel' + (floating ? ' floating' : '')}
              style={immersive ? barSpace : undefined}
              aria-label={tr('目錄、書籤與搜尋')}
            >
              <SegmentedControl
                size="xs"
                fullWidth
                value={panel}
                onChange={(value) => setPanel(value as typeof panel)}
                data={[
                  { value: 'toc', label: tr('目錄') },
                  { value: 'marks', label: tr('書籤') },
                  { value: 'search', label: tr('搜尋') },
                ]}
              />
              {panel === 'toc' && (
                <nav className="novel-list" aria-label={tr('目錄')} ref={panelList}>
                  {(shelf ? books! : [undefined]).map((other) =>
                    other && other.id !== file.id ? (
                      <button
                        key={other.id}
                        type="button"
                        className="novel-book"
                        onClick={() => openBook(other)}
                      >
                        {headings[other.id] || other.name.replace(/\.(txt|epub|md)$/i, '')}
                      </button>
                    ) : (
                      <Fragment key={file.id}>
                        {/* R-624: this book's own name above its chapters, unless it is a single chapter
                          (a Markdown book's file), which stands in the list as that chapter. */}
                        {/* R-624: until this book loads, its entry keeps its place in the list under the name
                          already known, so the entries after it do not move up and back. */}
                        {shelf && !book && (
                          <button type="button" aria-current="true">
                            {markdownHeadings.get(row.rowId + '/' + file.id) ||
                              file.name.replace(/\.(txt|epub|md)$/i, '')}
                          </button>
                        )}
                        {shelf && (book?.chapters.length ?? 0) > 1 && (
                          <div className="novel-book is-current">{title}</div>
                        )}
                        {book?.chapters.map((_, index) => (
                          <button
                            key={index}
                            type="button"
                            className={
                              shelf && book.chapters.length > 1 ? 'novel-chapter' : undefined
                            }
                            aria-current={index === chapter ? 'true' : undefined}
                            onClick={() => {
                              goChapter(index)
                              if (floating) setPanel(undefined)
                            }}
                          >
                            {shelf && book.chapters.length === 1 && !book.chapters[0].title
                              ? file.name.replace(/\.(txt|epub|md)$/i, '')
                              : chapterLabel(index)}
                          </button>
                        ))}
                      </Fragment>
                    )
                  )}
                </nav>
              )}
              {panel === 'marks' && (
                <div className="novel-list">
                  {!bookmarks.length && (
                    <Text size="sm" c="dimmed">
                      {tr('還沒有書籤')}
                    </Text>
                  )}
                  {bookmarks.map((mark, index) => (
                    <div key={index} className="novel-mark">
                      <button type="button" onClick={() => goChapter(mark.chapter, mark.position)}>
                        {mark.label}
                      </button>
                      <ActionIcon
                        size="sm"
                        variant="subtle"
                        color="gray"
                        aria-label={tr('刪除書籤 {0}', mark.label)}
                        onClick={() => setBookmarks((list) => list.filter((_, i) => i !== index))}
                      >
                        <Icon name="close" size={14} />
                      </ActionIcon>
                    </div>
                  ))}
                </div>
              )}
              {panel === 'search' && (
                <div className="novel-list">
                  <TextInput
                    size="xs"
                    data-autofocus
                    autoFocus
                    aria-label={tr('搜尋全文')}
                    placeholder={tr('搜尋全文')}
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    onKeyDown={(event) => event.key === 'Enter' && search()}
                    rightSection={
                      <ActionIcon
                        size="sm"
                        variant="subtle"
                        aria-label={tr('搜尋')}
                        onClick={search}
                      >
                        <Icon name="search" size={14} />
                      </ActionIcon>
                    }
                  />
                  {hits && (
                    <Text size="xs" c="dimmed">
                      {tr('找到 {0} 處', hits.length)}
                    </Text>
                  )}
                  {hits?.map((hit, index) => (
                    <button key={index} type="button" onClick={() => openHit(hit)}>
                      <small>{chapterLabel(hit.chapter)}</small>
                      <span>
                        {hit.before}
                        <mark className="novel-hit">{hit.match}</mark>
                        {hit.after}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </aside>
          )}
          <div
            ref={scroller}
            tabIndex={0}
            className={
              'novel-page reader-stage novel-theme-' +
              settings.theme +
              (vertical ? ' vertical' : ' horizontal') +
              (paged ? ' paged' : ' scrolled')
            }
            onScroll={track}
            onClick={(event) => {
              if ((event.target as HTMLElement).closest('a,button')) return
              const bounds = event.currentTarget.getBoundingClientRect()
              const middle =
                event.clientX > bounds.left + bounds.width / 3 &&
                event.clientX < bounds.right - bounds.width / 3
              // R-351: in immersive reading a click in the middle third (anywhere in scroll mode, but not the end of a
              // text selection) shows or hides the bars.
              if (immersive && (middle || !paged)) {
                if (!getSelection()?.toString()) showBars(!bars)
                return
              }
              if (!paged) return
              const left = event.clientX < bounds.left + bounds.width / 2
              // Vertical text reads right to left: the left half is the next page.
              turn(left === vertical ? 1 : -1)
            }}
          >
            {error ? (
              <p role="alert" className="novel-message">
                {error}
              </p>
            ) : !book || !current ? (
              // R-624: nothing for a quick load, lines standing in for the text once it takes longer.
              slow && (
                <div className="novel-skeleton" role="status" aria-label={tr('載入內容…')}>
                  {[92, 100, 96, 100, 88, 100, 97, 64].map((width, index) => (
                    <span key={index} style={{ width: width + '%' }} />
                  ))}
                </div>
              )
            ) : (
              <div className={'novel-content novel-font-' + settings.font} style={contentStyle}>
                {(paged
                  ? [chapter]
                  : Array.from({ length: laid.to - laid.from + 1 }, (_, k) => laid.from + k)
                )
                  .filter((index) => index >= 0 && index < book.chapters.length)
                  .map((index) => {
                    const part = book.chapters[index]
                    return (
                      <section
                        key={index}
                        data-chapter={index}
                        className="novel-section"
                        lang={/[぀-ヿ]/.test(texts[index]?.slice(0, 2000) ?? '') ? 'ja' : undefined}
                      >
                        {part.html !== undefined ? (
                          <HtmlChapter
                            html={part.html}
                            path={part.path ?? ''}
                            images={book.images ?? {}}
                            vertical={vertical}
                          />
                        ) : book.markdown && !plainText ? (
                          <MarkdownChapter text={part.text ?? ''} />
                        ) : (
                          <TextChapter
                            title={part.title}
                            text={part.text ?? ''}
                            vertical={vertical}
                          />
                        )}
                        {!paged && index < book.chapters.length - 1 && (
                          <div className="novel-chapter-divider" role="separator">
                            {tr('{0} 完', chapterLabel(index))}
                          </div>
                        )}
                      </section>
                    )
                  })}
                {/* R-342: in paged mode a chapter ends with a page of its own; turning it goes on. On the last chapter the
                    page says the book is done and offers the next book. In scroll mode a line marks the end. */}
                {paged ? (
                  <div
                    className="novel-end-page"
                    style={{
                      blockSize: Math.max(1, (vertical ? box.width : box.height) - 2 * edge),
                      // R-428: the last column has no padding after it, so the scroll range ended a padding short of
                      // a whole page and the end page stood off centre. Extending the page by that padding
                      // (and keeping the card in the column) lets the view stop exactly on it.
                      marginInlineEnd: -inlinePad,
                      paddingInlineEnd: inlinePad,
                    }}
                  >
                    {chapter < book.chapters.length - 1 ? (
                      <button
                        type="button"
                        className="novel-end-card"
                        onClick={() => goChapter(chapter + 1)}
                      >
                        <strong>{tr('{0} 完', chapterLabel(chapter))}</strong>
                        <span>{tr('下一章：{0}', chapterLabel(chapter + 1))}</span>
                        <small>
                          {tr(
                            '還有 {0} 章 · 全書 {1}%',
                            book.chapters.length - chapter - 1,
                            Math.round(bookPercent(lengths, chapter + 1, 0) * 100)
                          )}
                        </small>
                        <small className="novel-end-hint">{tr('翻頁繼續')}</small>
                      </button>
                    ) : (
                      <div className="novel-end-card">
                        <strong>{tr('全書完')}</strong>
                        {next && (
                          <>
                            <span>{tr('下一本：{0}', nextName ?? '')}</span>
                            <Button variant="outline" onClick={() => openBook(next)}>
                              {tr('開啟下一本')}
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  laid.to >= book.chapters.length - 1 && (
                    <div className="novel-chapter-end" role="separator">
                      {next ? (
                        <Button variant="outline" onClick={() => openBook(next)}>
                          {tr('下一本：{0}', nextName ?? '')}
                        </Button>
                      ) : (
                        <span>{tr('全書完')}</span>
                      )}
                    </div>
                  )
                )}
              </div>
            )}
          </div>
        </div>
        {ending && (
          <div className="reader-notice reader-end" role="status">
            <strong>{tr('已讀完')}</strong>
            {next && (
              <span>
                {tr('下一本：{0}', next.name.replace(/\.(txt|epub|md)$/i, ''))} ·{' '}
                {tr('再按一次下一頁開啟')}
              </span>
            )}
            <Button size="compact-xs" variant="subtle" onClick={() => setEnding(false)}>
              {tr('留在這裡')}
            </Button>
          </div>
        )}
        <div className={'novel-progress' + (vertical ? ' rtl' : '')} ref={progress}>
          {tool(tr('上一章'), vertical ? 'chevron-right' : 'chevron-left', () =>
            goChapter(chapter - 1)
          )}
          {/* Vertical text reads right to left, so the slider runs that way too. */}
          <DirectionProvider
            key={String(vertical)}
            initialDirection={vertical ? 'rtl' : 'ltr'}
            detectDirection={false}
          >
            <div className="novel-progress-slider" dir={vertical ? 'rtl' : 'ltr'}>
              <Slider
                aria-label={tr('全書進度')}
                min={0}
                max={1000}
                value={dragging ?? Math.round(bookPercent(lengths, chapter, position) * 1000)}
                label={(value) => {
                  const place = placeAt(value)
                  return chapterLabel(place.chapter) + ' · ' + Math.round(value / 10) + '%'
                }}
                marks={
                  lengths.length > 1 && lengths.length <= 200
                    ? starts
                        .slice(1)
                        .map((start) => ({ value: Math.round((start / total) * 1000) }))
                    : undefined
                }
                onChange={setDragging}
                onChangeEnd={(value) => {
                  setDragging(undefined)
                  const place = placeAt(value)
                  goChapter(place.chapter, place.position)
                }}
              />
            </div>
          </DirectionProvider>
          {tool(tr('下一章'), vertical ? 'chevron-left' : 'chevron-right', () =>
            goChapter(chapter + 1)
          )}
          <div className="reader-info novel-info" aria-live="polite">
            <strong>
              {book
                ? narrow
                  ? `${chapter + 1}/${book.chapters.length} · ${percent}%`
                  : tr('第 {0} / {1} 章 · {2}%', chapter + 1, book.chapters.length, percent)
                : ''}
            </strong>
            {!narrow && paged && left !== undefined && <span>{tr('本章剩 {0} 頁', left)}</span>}
          </div>
        </div>
      </div>
    </FocusTrap>
  )
  return embedded ? view : createPortal(view, document.body)
}
