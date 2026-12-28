import { Button, FocusTrap, Menu } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type {
  ExplorerRequest,
  ExplorerResponse,
  MediaEntry,
  NovelBook,
  NovelProgress,
} from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'
import { bookPercent } from '../../shared/novel'

import { Icon, type IconName } from '../common/icons'
import { consume, focusNextFrame, useCapturedKeys, useWheel } from '../common/readerInput'
import { type ShortcutId, shortcutIn, useChangedKeys, withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { bookCacheKey, markdownHeadings, prefetchedBooks, useNovelBook } from './novelBooks'
import { chapterText } from './NovelContent'
import { NovelPages } from './NovelPages'
import { NovelPanel } from './NovelPanel'
import { NovelProgressBar } from './NovelProgressBar'
import { NovelSettings } from './NovelSettings'
import { loadSettings, type Settings, settingsKey } from './readingSettings'
import { useNovelSearch } from './useNovelSearch'

import './novel.css'

type Run = (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>

// R-624: another book opens in a new reader (R-345); the side panel left open goes with it, as it stays open when
// the chapter changes. Taken by the reader of that file only, once.
let carriedPanel: { name: string; panel: 'toc' | 'marks' | 'search' } | undefined
// R-625: keep the last measured scroller size across chapter-file swaps so a prefetched book never lays out into a
// 1×1 px CSS multi-column grid on its first render before ResizeObserver measures the viewport.
let lastScrollerBox = { width: 1, height: 1 }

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
  useChangedKeys()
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
  // R-766: `panel` changes at once; the list stays on screen as `shownTab` until it has slid out. The text gives up
  // its place (`docked`) once before the list slides in, and takes it back once after the list is gone.
  const [lingering, setLingering] = useState(panel)
  if (panel && lingering !== panel) setLingering(panel)
  const shownTab = panel ?? lingering
  const [docked, setDocked] = useState(!!panel)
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
  useNovelBook({ currentKey, setBook, row, file, setChapter, setError, book, books, next })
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
    // R-766: measured again as soon as the side list docks, so the text is laid out for its new width in one go.
  }, [!!book, docked])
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
  // R-766: the text at the start of the view, held while the side list takes or gives back its place: lines and pages
  // fall elsewhere in the new width, so the share of the chapter read is no exact measure.
  const held = useRef<{ range: Range; lead: number } | undefined>(undefined)
  const holding = useRef<'start' | 'text' | undefined>(undefined)
  // How far from the start of the view a piece of text begins, along the reading direction.
  const leadOf = (range: Range) => {
    const frame = scroller.current!.getBoundingClientRect()
    const rect = range.getBoundingClientRect()
    if (paged) return vertical ? rect.top - frame.top : rect.left - frame.left
    return vertical ? frame.right - rect.right : rect.top - frame.top
  }
  const holdPlace = () => {
    const element = scroller.current
    // A window being resized has already moved the text; the box effect below puts it back.
    if (!element || !current || element.clientWidth !== box.width) return
    // The very start stays the start, whatever space is before the text.
    holding.current = extent().at <= 1 ? 'start' : 'text'
    if (holding.current === 'start') return
    // Unless the reader moved on, the same text is held again, so opening and closing ends where it began.
    if (held.current && !held.current.range.collapsed) {
      const lead = leadOf(held.current.range)
      if (paged ? lead >= -1 && lead < extent().page : Math.abs(lead - held.current.lead) < 2) {
        return
      }
    }
    held.current = undefined
    const frame = element.getBoundingClientRect()
    for (let step = 1; step < viewSize() / 2; step += 8) {
      const place = vertical
        ? document.caretPositionFromPoint?.(frame.right - step, frame.top + inlinePad + 1)
        : document.caretPositionFromPoint?.(frame.left + inlinePad + 1, frame.top + step)
      const node = place?.offsetNode
      if (!(node instanceof Text) || !node.length || !element.contains(node)) continue
      const range = document.createRange()
      const at = Math.min(place!.offset, node.length - 1)
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      const lead = leadOf(range)
      if (!range.getClientRects().length || lead < -100 || lead > extent().page) continue
      held.current = { range, lead }
      return
    }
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
    const hold = holding.current
    holding.current = undefined
    const text = held.current?.range.collapsed ? undefined : held.current
    if (hold === 'start' || (hold && text)) {
      stopGlide()
      restore.current = 0
      followed.current = false
      anchor.current = glideRest.current = undefined
      const { at, max, page } = extent()
      const to = text ? at + leadOf(text.range) : 0
      if (hold === 'start') scrollTo(0)
      // A pixel more, so that rounding does not land on the page before.
      else if (paged) scrollTo(Math.min(max, Math.floor((to + 1) / page) * page))
      else scrollTo(to - (text?.lead ?? 0))
      track()
      return
    }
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
      held.current = undefined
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
    const shortcut = event.isComposing ? undefined : shortcutIn(event, 'novel')
    if (shortcut === 'read.search') {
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
    if (event.isComposing) return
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
    if (shortcut === 'read.immersive' || shortcut === 'read.bookmark') {
      consume(event)
      if (event.repeat) return
      if (shortcut === 'read.immersive') void toggleImmersive()
      else addBookmark()
      return
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return
    const forward = ['PageDown', 'ArrowDown', vertical ? 'ArrowLeft' : 'ArrowRight']
    const back = ['PageUp', 'ArrowUp', vertical ? 'ArrowRight' : 'ArrowLeft']
    let handled = true
    if (event.key === ' ') turn(event.shiftKey ? -1 : 1)
    else if (forward.includes(event.key)) turn(1)
    else if (back.includes(event.key)) turn(-1)
    else if (event.key === 'Home') goChapter(0)
    else if (event.key === 'End') book && goChapter(book.chapters.length - 1, 'end')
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
  const { showMatch, search } = useNovelSearch({
    query,
    setHits,
    texts,
    scroller,
    chapter,
    extent,
    paged,
    vertical,
    scrollTo,
    track,
  })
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
  const hasPlace = !!shownTab && !floating
  useLayoutEffect(() => {
    if (hasPlace === docked) return
    holdPlace()
    setDocked(hasPlace)
  }, [hasPlace])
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
  const tool = (
    label: string,
    icon: IconName,
    action: () => void,
    pressed?: boolean,
    key?: ShortcutId
  ) => (
    <TipIconButton
      label={key ? withKey(label, key) : label}
      tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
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
                <TipIconButton
                  label={tr('更多')}
                  tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
                  size="lg"
                  variant="subtle"
                  color="gray"
                >
                  <Icon name="more" />
                </TipIconButton>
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
                'read.search'
              )}
              {tool(tr('加入書籤'), 'bookmark', addBookmark, undefined, 'read.bookmark')}
            </>
          )}
          <NovelSettings
            settingsOpen={settingsOpen}
            setSettingsOpen={setSettingsOpen}
            vertical={vertical}
            setSettings={setSettings}
            paged={paged}
            settings={settings}
            book={book}
          />
          {book?.markdown &&
            tool(tr('Markdown 排版'), 'eye', () => setPlainText((value) => !value), !plainText)}
          {/* R-756: name and icon say what pressing does, as in the manga reader. */}
          {tool(
            immersive ? tr('退出沉浸閱讀') : tr('沉浸閱讀'),
            immersive ? 'focus-exit' : 'focus',
            () => void toggleImmersive(),
            undefined,
            'read.immersive'
          )}
          {tool(tr('退出 · ESC'), 'close', exit)}
        </div>
        <div className={'novel-body' + (docked ? ' docked' : '')}>
          {panel && floating && (
            <button
              type="button"
              className="novel-panel-backdrop"
              aria-label={tr('關閉目錄')}
              onClick={() => setPanel(undefined)}
            />
          )}
          {shownTab && (
            <NovelPanel
              tab={shownTab}
              open={!!panel}
              docked={docked}
              onClosed={() => setLingering(undefined)}
              floating={floating}
              immersive={immersive}
              barSpace={barSpace}
              setPanel={setPanel}
              panelList={panelList}
              shelf={shelf}
              books={books}
              file={file}
              openBook={openBook}
              headings={headings}
              book={book}
              row={row}
              title={title}
              chapter={chapter}
              goChapter={goChapter}
              chapterLabel={chapterLabel}
              bookmarks={bookmarks}
              setBookmarks={setBookmarks}
              query={query}
              setQuery={setQuery}
              search={search}
              hits={hits}
              openHit={openHit}
            />
          )}
          <NovelPages
            scroller={scroller}
            settings={settings}
            vertical={vertical}
            paged={paged}
            track={track}
            immersive={immersive}
            showBars={showBars}
            bars={bars}
            turn={turn}
            error={error}
            book={book}
            current={current}
            slow={slow}
            contentStyle={contentStyle}
            chapter={chapter}
            laid={laid}
            texts={texts}
            plainText={plainText}
            chapterLabel={chapterLabel}
            box={box}
            edge={edge}
            inlinePad={inlinePad}
            goChapter={goChapter}
            lengths={lengths}
            next={next}
            nextName={nextName}
            openBook={openBook}
          />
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
        <NovelProgressBar
          vertical={vertical}
          progress={progress}
          tool={tool}
          goChapter={goChapter}
          chapter={chapter}
          dragging={dragging}
          lengths={lengths}
          position={position}
          placeAt={placeAt}
          chapterLabel={chapterLabel}
          starts={starts}
          total={total}
          setDragging={setDragging}
          book={book}
          narrow={narrow}
          percent={percent}
          paged={paged}
          left={left}
        />
      </div>
    </FocusTrap>
  )
  return embedded ? view : createPortal(view, document.body)
}
