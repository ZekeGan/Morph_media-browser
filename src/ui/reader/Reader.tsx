import { Button, FocusTrap, Group, Popover, Select, Slider, Tooltip } from '@mantine/core'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

import type { MediaEntry, ReadingPrefs } from '../../shared/explorer'
import { mediaIdentity } from '../../shared/media'
import { viewerImageUrl } from '../../shared/mediaUrl'
import {
  bookFinished,
  type ImageSize,
  isWidePage,
  readerArrowStep,
  readingGroups,
  spreadGeometry,
} from '../../shared/reader'

import { Icon, type IconName } from '../common/icons'
import { releaseImageNode, requestMemoryTrim, useActiveMedia } from '../common/memoryTrim'
import { consume, focusNextFrame, useCapturedKeys, useWheel } from '../common/readerInput'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import {
  clampWidth,
  lastWebtoonWidth,
  looksLikeWebtoon,
  rememberWebtoonWidth,
  Webtoon,
  WEBTOON_MAX,
  WEBTOON_MIN,
  type WebtoonHandle,
} from './Webtoon'

interface Frame {
  key: string
  token: number
  indices: number[]
  sizes: ImageSize[]
  loaded: Set<number>
  committed?: boolean
  // R-270: the side a page turn slides this frame in from; none for loads, mode changes and jumps from the queue.
  enter?: 'left' | 'right'
  // R-669: true when this frame uses original full-res URLs (after zooming >100%); upgrade swaps silently in place.
  hd?: boolean
  upgrade?: boolean
}

// R-378: whether a page turn slides or the new page just appears. A reading habit, so it is kept for this computer
// and every book rather than in each book's record.
const turnMotionKey = 'morph.readerTurnMotion'

function lastTurnMotion() {
  try {
    return localStorage.getItem(turnMotionKey) !== 'off'
  } catch {
    return true
  }
}

function rememberTurnMotion(value: boolean) {
  try {
    localStorage.setItem(turnMotionKey, value ? 'on' : 'off')
  } catch {}
}

interface CachedImage {
  image: HTMLImageElement
  promise: Promise<ImageSize>
  animated: boolean
  settled: boolean
  priority: 'high' | 'low'
}

// R-670: draws the instant thumbnail placeholder using the exact same spreadGeometry math and viewport origin as the
// active Frame so transitioning from low-res thumbnail to HD never shifts, clips, or distorts aspect ratio.
function LoadingThumb({
  entry,
  knownSize,
  fit,
  box,
  zoom,
}: {
  entry: MediaEntry
  knownSize?: ImageSize
  fit: 'height' | 'width'
  box: ImageSize
  zoom: number
}) {
  const ref = useRef<HTMLImageElement | null>(null)
  const wanted = useRef(entry.thumb ?? '')
  wanted.current = entry.thumb ?? ''
  const [measured, setMeasured] = useState<ImageSize | undefined>(knownSize)
  const record = useCallback((node: HTMLImageElement) => {
    if (node.naturalWidth > 0) {
      setMeasured((prev) =>
        prev && prev.width === node.naturalWidth && prev.height === node.naturalHeight
          ? prev
          : { width: node.naturalWidth, height: node.naturalHeight }
      )
    }
  }, [])
  const bind = useCallback(
    (node: HTMLImageElement | null) => {
      const previous = ref.current
      ref.current = node
      if (previous && previous !== node) releaseImageNode(previous)
      if (node) {
        if (wanted.current && !node.getAttribute('src')) node.src = wanted.current
        if (node.complete && node.naturalWidth > 0) record(node)
      }
    },
    [record]
  )
  const size = knownSize ?? measured
  const geo = size ? spreadGeometry([size], fit, box, zoom) : undefined
  const left = geo ? Math.max(0, (box.width - geo.width) / 2) : 0
  const top = geo ? Math.max(0, (box.height - geo.height) / 2) : 0
  return (
    <img
      ref={bind}
      className="reader-loading-thumb"
      src={entry.thumb}
      alt={entry.name}
      draggable={false}
      style={
        geo
          ? { left, top, width: geo.width, height: geo.height }
          : { left: 0, top: 0, width: 1, height: 1, opacity: 0 }
      }
      onLoad={(event) => record(event.currentTarget)}
    />
  )
}

// R-634: detaches decoded image bitmaps as soon as a reader frame or peek unmounts (StrictMode-safe re-attach).
function ReaderImg({
  src,
  alt,
  style,
  priority,
  onReady,
  onError,
}: {
  src: string
  alt: string
  style?: React.CSSProperties
  priority?: 'high' | 'low'
  onReady?: (node: HTMLImageElement) => void
  onError?: () => void
}) {
  const ref = useRef<HTMLImageElement | null>(null)
  const wanted = useRef(src)
  const readyRef = useRef(onReady)
  wanted.current = src
  readyRef.current = onReady
  const bind = useCallback((node: HTMLImageElement | null) => {
    const previous = ref.current
    ref.current = node
    if (previous && previous !== node) releaseImageNode(previous)
    if (node) {
      if (wanted.current && !node.getAttribute('src')) node.src = wanted.current
      if (node.complete && node.naturalWidth) readyRef.current?.(node)
    }
  }, [])
  return (
    <img
      ref={bind}
      src={src}
      alt={alt}
      decoding="async"
      fetchPriority={priority}
      draggable={false}
      style={style}
      onLoad={(event) => onReady?.(event.currentTarget)}
      onError={onError}
    />
  )
}

export function Reader({
  images,
  start,
  manga,
  prefs,
  close,
  save,
  embedded = false,
  selectedId,
  onActive,
  extraTools,
  openFolder,
  onImmersive,
  nextBook,
  startImmersive,
  resume = true,
}: {
  images: MediaEntry[]
  start: number
  manga: boolean
  prefs?: ReadingPrefs
  close: () => void
  save: (prefs: ReadingPrefs) => void
  embedded?: boolean
  selectedId?: string
  onActive?: (id: string) => void
  extraTools?: ReactNode
  openFolder?: () => void
  // Told when immersive reading starts or ends, so the media viewer can offer its queue on the right edge.
  onImmersive?: (value: boolean) => void
  // The folder after this one in the browse list; offered after the last page (R-255).
  nextBook?: { name: string; open: (keepImmersive: boolean, settings?: ReadingPrefs) => void }
  // The window is already in fullscreen from the previous book: start in immersive mode (R-275).
  startImmersive?: boolean
  // R-517: true only for "繼續閱讀" (continue reading), which opens at the saved page. A page the user picked, the
  // first one included, opens at that page and only offers the saved page.
  resume?: boolean
}) {
  useLocale()
  useActiveMedia()

  // R-253, R-517: "繼續閱讀" continues where the manga was left (the page the folder record keeps).
  // Decided once when the reader opens: the viewer's selection (and so start) follows the resumed page afterwards.
  const [resumeAt] = useState(() =>
    resume &&
    manga &&
    start <= 0 &&
    prefs?.page &&
    prefs.page > 0 &&
    // A book left with its last page on screen counts as finished and opens from the start (R-426).
    !bookFinished(prefs.page, images.length, prefs.spread)
      ? prefs.page
      : undefined
  )
  // R-322, R-517: opened at a picked page (any thumbnail, or the file page), the saved page of an unfinished book is
  // offered for 8 seconds instead of taken; not when it is the page picked.
  const [offerAt, setOfferAt] = useState(() =>
    resumeAt === undefined &&
    (!resume || start > 0) &&
    manga &&
    prefs?.page &&
    prefs.page > 0 &&
    prefs.page !== start &&
    !bookFinished(prefs.page, images.length, prefs.spread)
      ? prefs.page
      : undefined
  )
  const [page, setPage] = useState(resumeAt ?? Math.max(0, Math.min(start, images.length - 1)))
  const [ending, setEnding] = useState(false)
  const [fit, setFit] = useState<'height' | 'width'>(
    !manga && prefs?.fit === 'width' ? 'width' : 'height'
  )
  const [spread, setSpread] = useState(prefs?.spread ?? false)
  // R-406: image mode always reads left to right and never uses the folder's manga direction.
  const [rtl, setRtl] = useState(manga && (prefs?.rtl ?? true))
  const [first, setFirst] = useState(prefs?.firstSingle ?? false)
  // R-256: webtoon mode and its column width (this book's, else the last one used on this computer).
  const [webtoon, setWebtoon] = useState(manga && !!prefs?.webtoon)
  const [webtoonWidth, setWidthState] = useState(() => prefs?.webtoonWidth ?? lastWebtoonWidth())
  const [asked, setAsked] = useState(!!prefs?.webtoonAsked)
  const [suggest, setSuggest] = useState(false)
  const strip = useRef<WebtoonHandle>(null)
  const [storedTurnMotion, setTurnMotionState] = useState(lastTurnMotion)
  // R-406: image mode never slides; the stored setting is left alone.
  const turnMotion = manga && storedTurnMotion
  const toggleTurnMotion = () => {
    rememberTurnMotion(!storedTurnMotion)
    setTurnMotionState(!storedTurnMotion)
  }
  const setWebtoonWidth = useCallback((value: number) => {
    const next = clampWidth(value)
    setWidthState(next)
    rememberWebtoonWidth(next)
  }, [])
  const [toolbar, setToolbar] = useState(true)
  const [pageDropdown, setPageDropdown] = useState(false)
  const [immersive, setImmersive] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [box, setBox] = useState<ImageSize>({ width: 1, height: 1 })
  const [frames, setFrames] = useState<Frame[]>([])
  const [activeKey, setActiveKey] = useState('')
  const [pendingThumb, setPendingThumb] = useState<MediaEntry | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (error) setToolbar(true)
  }, [error])
  useEffect(() => {
    onImmersive?.(immersive)
  }, [immersive])
  // R-392: a click in the middle third shows or hides the toolbar; in immersive reading it holds the tool rail and
  // progress bar open (they otherwise only appear at the edges), like the novel reader's bars.
  const [bars, setBars] = useState(false)
  useEffect(() => setBars(false), [immersive])
  // R-520: the page list holds every page, so it opens scrolled to the current one (G opens it without Mantine's
  // own open event, which would otherwise do this).
  useEffect(() => {
    if (!pageDropdown) return
    const frame = requestAnimationFrame(() =>
      document
        .querySelector('.reader-page-options [data-checked]')
        ?.scrollIntoView({ block: 'center' })
    )
    return () => cancelAnimationFrame(frame)
  }, [pageDropdown])
  // R-558: center click only toggles HUD bars in immersive mode; non-immersive toolbar stays stably visible.
  const toggleChrome = () => {
    if (immersive) setBars((value) => !value)
  }
  const select = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<
    | {
        x: number
        y: number
        left: number
        top: number
        pan: boolean
        moved: boolean
        time: number
        // Started within the edge panels' strips: no page drag (R-264).
        edge: boolean
      }
    | undefined
  >(undefined)
  const heading = useRef<'left' | 'right' | undefined>(undefined)
  // R-392: the page being looked at moves with the pointer (a transform on its frame layer, no re-render). On release
  // a turn continues the slide from where the page was left (--drag-x), anything shorter eases back.
  const activeLayer = () =>
    viewport.current?.querySelector<HTMLElement>('.reader-frame-layer.is-active') ?? null
  // The pages beside the current one (already preloaded) sit just off each side and come into view with the drag,
  // so the next page is seen while it is pulled in. Without a page on that side the drag meets resistance.
  const peek = (side: 'left' | 'right') =>
    viewport.current?.querySelector<HTMLElement>('.reader-peek-' + side) ?? null
  // At most one window: the page beside stops once it is in place instead of going on past it.
  const dragOffset = (dx: number) => {
    const width = viewport.current?.clientWidth ?? Infinity
    return (dx < 0 ? peek('right') : peek('left'))
      ? Math.max(-width, Math.min(width, dx))
      : Math.round(dx * 0.3)
  }
  const placeDrag = (dx: number, transition: string) => {
    const layer = activeLayer()
    if (!layer) return
    // The pages beside sit right next to the page on screen (--peek-base on the surface: its width and a gap).
    for (const [node, from] of [
      [layer, ''],
      [peek('left'), 'var(--peek-left, 100%) * -1 + '],
      [peek('right'), 'var(--peek-right, 100%) + '],
    ] as const) {
      if (!node) continue
      node.style.transition = transition
      node.style.transform = dx ? `translateX(calc(${from}${dx}px))` : ''
      if (node !== layer) node.style.visibility = dx ? 'visible' : ''
    }
  }
  const followDrag = (dx: number) => placeDrag(dragOffset(dx), 'none')
  // A turn keeps everything where the pointer left it until the new page is shown; that page then slides on from
  // there (--drag-x on the surface, read by the slide keyframes) instead of jumping back first.
  const pendingDrag = useRef<number | undefined>(undefined)
  const releaseDrag = (turnedBy: number) => {
    const layer = activeLayer()
    if (!layer || !layer.style.transform) return
    if (turnedBy && (turnedBy < 0 ? peek('right') : peek('left'))) {
      pendingDrag.current = dragOffset(turnedBy)
      return
    }
    const animate = turnMotion && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    placeDrag(0, animate ? 'transform 150ms ease-out' : 'none')
    // The peeks stay visible while they slide back out, then hide.
    for (const side of ['left', 'right'] as const) {
      const node = peek(side)
      if (node) node.style.visibility = animate ? 'visible' : ''
    }
    if (animate) {
      window.setTimeout(() => {
        for (const side of ['left', 'right'] as const) {
          const node = peek(side)
          if (node) node.style.visibility = ''
        }
      }, 180)
    }
  }
  useLayoutEffect(() => {
    const dx = pendingDrag.current
    const surface = viewport.current?.querySelector<HTMLElement>('.reader-surface')
    if (dx === undefined || !surface) return
    pendingDrag.current = undefined
    for (const node of surface.querySelectorAll<HTMLElement>('.reader-frame-layer, .reader-peek')) {
      node.style.transition = ''
      node.style.transform = ''
      node.style.visibility = ''
    }
    surface.style.setProperty('--drag-x', dx + 'px')
    const timer = window.setTimeout(() => surface.style.removeProperty('--drag-x'), 400)
    return () => window.clearTimeout(timer)
  }, [activeKey])
  // The size of every picture loaded so far, by address (R-392 places the pages beside with it).
  const sizes = useRef(new Map<string, ImageSize>())
  const cache = useRef(new Map<string, CachedImage>())
  const sequence = useRef(0)
  const activeRef = useRef('')
  const protectedUrls = useRef(new Set<string>())
  const returnFocus = useRef(document.activeElement as HTMLElement)
  const ownsFullscreen = useRef(false)
  const handover = useRef(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    const changed = () => {
      if (ownsFullscreen.current && !document.fullscreenElement) {
        ownsFullscreen.current = false
        setImmersive(false)
        setToolbar(true)
      }
    }
    document.addEventListener('fullscreenchange', changed)
    return () => {
      mounted.current = false
      document.removeEventListener('fullscreenchange', changed)
      // Leave fullscreen only once the reader is really gone: React's development mode unmounts and remounts every
      // component once, and a reader that just took fullscreen over from the previous book must keep it (R-275).
      if (ownsFullscreen.current && !handover.current) {
        setTimeout(() => {
          if (mounted.current || !document.fullscreenElement) return
          ownsFullscreen.current = false
          void document.exitFullscreen().catch(() => {})
        }, 0)
      }
    }
  }, [])
  useEffect(() => {
    if (!startImmersive || !document.fullscreenElement) return
    ownsFullscreen.current = true
    setImmersive(true)
    setToolbar(false)
    focusStage()
  }, [])
  const focusStage = () => focusNextFrame(viewport)
  const leaveImmersive = async () => {
    if (ownsFullscreen.current && document.fullscreenElement) {
      try {
        await document.exitFullscreen()
      } catch (reason) {
        if (mounted.current) setError(tr('無法退出全螢幕：') + String(reason))
        return
      }
    }
    ownsFullscreen.current = false
    if (mounted.current) {
      setImmersive(false)
      setToolbar(true)
      focusStage()
    }
  }
  const toggleImmersive = async () => {
    if (immersive) {
      await leaveImmersive()
      return
    }
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen()
        if (!mounted.current) {
          await document.exitFullscreen()
          return
        }
        ownsFullscreen.current = true
      }
      if (mounted.current) {
        setPageDropdown(false)
        setImmersive(true)
        setToolbar(false)
        focusStage()
      }
    } catch (reason) {
      if (mounted.current) {
        setToolbar(true)
        setError(tr('無法進入全螢幕：') + String(reason))
      }
    }
  }
  // R-374: pages found to be wider than tall as they load (by url); in two-page mode each gets the screen to itself.
  const [wide, setWide] = useState<ReadonlySet<string>>(() => new Set())
  const groups = useMemo(
    () =>
      readingGroups(images.length, manga && spread && !webtoon, first, (index) =>
        wide.has(images[index].url)
      ),
    [images, manga, spread, first, webtoon, wide]
  )
  const groupIndex = Math.max(
    0,
    groups.findIndex((group) => group.includes(page))
  )
  const group = groups[groupIndex] ?? []
  const active = frames.find((frame) => frame.key === activeKey)
  const geometry = spreadGeometry(active?.sizes ?? [], fit, box, zoom)
  // R-392: the groups beside the one on screen (not the one being turned to), drawn at their own size right next to
  // it while a page is dragged. A group whose picture sizes are not known yet sits a whole window away.
  const peeks = (['left', 'right'] as const).flatMap((side) => {
    if (!manga || webtoon || !active) return []
    const shownAt = groups.findIndex((item) => item.includes(active.indices[0]))
    const forward = (side === 'right') !== rtl
    const indices = shownAt < 0 ? undefined : groups[shownAt + (forward ? 1 : -1)]
    if (!indices) return []
    const known = indices.map((index) => sizes.current.get(images[index]?.url))
    const size = known.every(Boolean)
      ? spreadGeometry(known as ImageSize[], fit, box, 1)
      : undefined
    return [
      {
        side,
        indices,
        size,
        // Every page has the whole window to itself, like a strip of slides: the one beside is exactly one window
        // away, so it waits in a fixed place and a drag simply moves the strip.
        offset: Math.round(box.width),
      },
    ]
  })
  const surface = {
    width: Math.max(box.width, geometry.width),
    height: Math.max(box.height, geometry.height),
  }
  useLayoutEffect(() => {
    if (viewport.current && !active?.upgrade) {
      viewport.current.scrollLeft = rtl ? Math.max(0, surface.width - box.width) : 0
      viewport.current.scrollTop = 0
    }
  }, [activeKey, rtl])
  const anchor = useRef<{ x: number; y: number; ratioX: number; ratioY: number } | undefined>(
    undefined
  )
  const latest = useRef({ zoom, geometry, surface, box, active })
  latest.current = { zoom, geometry, surface, box, active }
  activeRef.current = activeKey
  // R-634 / R-669: fitSrc delivers a viewport-sized copy for 100% viewing; zooming >100% upgrades atomically via a
  // hidden double-buffered Frame (`hd: true`) instead of mutating `src` on the visible <img>, eliminating flash at 100%.
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
  const viewWidth =
    box.width > 1 ? box.width : typeof window !== 'undefined' ? window.innerWidth : 1280
  const viewHeight =
    box.height > 1 ? box.height : typeof window !== 'undefined' ? window.innerHeight : 850
  const fitLimits = fit === 'height' ? { h: viewHeight * dpr } : { w: viewWidth * dpr }
  const fitSrc = (entry: MediaEntry) => viewerImageUrl(entry.url, entry.mime, fitLimits)
  const hdSrc = (entry: MediaEntry) => viewerImageUrl(entry.url, entry.mime)
  const frameSrc = (entry: MediaEntry, hd?: boolean) => (hd ? hdSrc(entry) : fitSrc(entry))
  const cacheLimit = spread ? 8 : 5
  protectedUrls.current = new Set([
    ...group.flatMap((index) => (images[index] ? [fitSrc(images[index])] : [])),
    ...(active?.indices ?? []).flatMap((index) =>
      images[index] ? [frameSrc(images[index], active?.hd)] : []
    ),
  ])
  const trim = () => {
    for (const [url, item] of cache.current) {
      if (cache.current.size <= cacheLimit) break
      if (!protectedUrls.current.has(url)) {
        cache.current.delete(url)
        releaseImageNode(item.image)
      }
    }
  }
  const load = (entry: MediaEntry, hd = false, priority: 'high' | 'low' = 'high') => {
    const src = frameSrc(entry, hd)
    const existing = cache.current.get(src)
    if (existing) {
      cache.current.delete(src)
      cache.current.set(src, existing)
      return existing.promise
    }
    const image = new Image()
    image.decoding = 'async'
    ;(image as HTMLImageElement & { fetchPriority?: string }).fetchPriority = priority
    const cached: CachedImage = {
      image,
      promise: Promise.resolve({ width: 0, height: 0 }),
      animated: entry.mime === 'image/gif',
      settled: false,
      priority,
    }
    const promise = new Promise<ImageSize>((resolve, reject) => {
      image.onload = () => {
        cached.settled = true
        void image
          .decode()
          .catch(() => {})
          .then(() =>
            image.naturalWidth > 0
              ? resolve({ width: image.naturalWidth, height: image.naturalHeight })
              : reject(new Error(tr('無法解碼 ') + entry.name))
          )
      }
      image.onerror = () => {
        cached.settled = true
        reject(new Error(tr('無法載入 ') + entry.name))
      }
    })
    cached.promise = promise
    void promise
      .then((size) => {
        sizes.current.set(entry.url, size)
        if (mounted.current && isWidePage(size)) {
          setWide((known) => (known.has(entry.url) ? known : new Set(known).add(entry.url)))
        }
      })
      .catch(() => {})
    cache.current.set(src, cached)
    image.src = src
    trim()
    return promise
  }
  const groupKey = group.map((index) => images[index]?.url).join('|')
  useEffect(() => {
    const token = ++sequence.current
    const enter = heading.current
    heading.current = undefined
    let cancelled = false
    setLoading(true)
    setError('')
    // The webtoon column loads its own pages.
    if (!group.length || webtoon) {
      setPendingThumb(undefined)
      setLoading(false)
      return
    }
    const hd = latest.current.zoom > 1.01
    const requestedSrcs = group.map((index) => frameSrc(images[index], hd))
    const allReady = requestedSrcs.every((src) => cache.current.get(src)?.settled)
    let pendingTimer: ReturnType<typeof setTimeout> | undefined
    if (allReady) {
      setPendingThumb(undefined)
    } else if (group.length === 1 && images[group[0]]?.thumb) {
      // R-670: when rapid page-turning outruns the preload buffer, show the target thumbnail after 120 ms so the page
      // visibly advances right away instead of freezing on the previous page while the HD image decodes.
      const target = images[group[0]]
      pendingTimer = setTimeout(() => {
        if (!cancelled && token === sequence.current) setPendingThumb(target)
      }, 120)
    }
    void Promise.all(group.map((index) => load(images[index], hd, 'high')))
      .then((sizes) => {
        if (pendingTimer) clearTimeout(pendingTimer)
        if (cancelled || token !== sequence.current) return
        const frame: Frame = {
          key: String(token),
          token,
          indices: [...group],
          sizes,
          loaded: new Set(),
          enter,
          hd,
        }
        setFrames((previous) => [
          ...previous.filter((item) => item.key === activeRef.current),
          frame,
        ])
      })
      .catch((reason) => {
        if (pendingTimer) clearTimeout(pendingTimer)
        if (!cancelled && token === sequence.current) {
          setPendingThumb(undefined)
          setLoading(false)
          setError(String(reason))
        }
      })
    return () => {
      cancelled = true
      if (pendingTimer) clearTimeout(pendingTimer)
      // R-670: abort abandoned in-flight page requests immediately on rapid next/prev so skipped pages never clog
      // Chromium's HTTP/1.1 sockets or Rust decoding behind the page the user actually landed on.
      for (const src of requestedSrcs) {
        const item = cache.current.get(src)
        if (item && !item.settled && !protectedUrls.current.has(src)) {
          cache.current.delete(src)
          releaseImageNode(item.image)
        }
      }
    }
  }, [groupKey, retry, webtoon])
  // R-669: when zooming past 100%, preload the full original offscreen and swap atomically via a double-buffered Frame
  // so crossing the 100% viewport-height threshold never blanks or flashes the image in either direction.
  const wantsHd = zoom > 1.01
  useEffect(() => {
    if (!wantsHd || webtoon || !active || active.hd) return
    const needsUpgrade = active.indices.some((index) => {
      const entry = images[index]
      return entry && fitSrc(entry) !== hdSrc(entry)
    })
    if (!needsUpgrade) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      const token = ++sequence.current
      const indices = [...active.indices]
      void Promise.all(indices.map((index) => load(images[index], true, 'high')))
        .then((sizes) => {
          if (cancelled || token !== sequence.current) return
          const frame: Frame = {
            key: String(token),
            token,
            indices,
            sizes,
            loaded: new Set(),
            hd: true,
            upgrade: true,
          }
          setFrames((previous) => [
            ...previous.filter((item) => item.key === activeRef.current),
            frame,
          ])
        })
        .catch(() => {})
    }, 80)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [wantsHd, activeKey, webtoon])
  useEffect(() => {
    if (!active) return
    const index = groups.findIndex((group) => group.includes(active.indices[0]))
    const neighbors = [groups[index + 1], groups[index + 2], groups[index - 1]]
    const wantedNeighbors = new Set(
      neighbors.flatMap((next) =>
        (next ?? []).flatMap((i) => (images[i] ? [fitSrc(images[i])] : []))
      )
    )
    // Abort stale in-flight low-priority preloads that are no longer adjacent after rapid page turns.
    for (const [url, item] of cache.current) {
      if (
        !item.settled &&
        item.priority === 'low' &&
        !wantedNeighbors.has(url) &&
        !protectedUrls.current.has(url)
      ) {
        cache.current.delete(url)
        releaseImageNode(item.image)
      }
    }
    for (const next of neighbors) {
      for (const i of next ?? []) {
        if (images[i]?.mime !== 'image/gif') void load(images[i], false, 'low').catch(() => {})
      }
    }
    for (const [url, item] of cache.current) {
      if (item.animated && !protectedUrls.current.has(url)) {
        cache.current.delete(url)
        releaseImageNode(item.image)
      }
    }
    trim()
  }, [activeKey, groups, images])
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    // Measure a stable viewport: panning uses scroll offsets without layout scrollbars.
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      const width = Math.max(1, bounds.width)
      const height = Math.max(1, bounds.height)
      setBox((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height }
      )
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [webtoon])
  useLayoutEffect(() => {
    if (!anchor.current || !viewport.current) return
    const point = anchor.current
    anchor.current = undefined
    viewport.current.scrollLeft =
      (surface.width - geometry.width) / 2 + point.ratioX * geometry.width - point.x
    viewport.current.scrollTop =
      (surface.height - geometry.height) / 2 + point.ratioY * geometry.height - point.y
  }, [zoom])
  useEffect(
    () => () => {
      sequence.current++
      for (const item of cache.current.values()) releaseImageNode(item.image)
      cache.current.clear()
      sizes.current.clear()
      requestMemoryTrim(450)
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
    },
    []
  )
  const changeZoom = (value: number, x?: number, y?: number) => {
    const element = viewport.current
    const state = latest.current
    if (!element || !state.active) return
    const next = Math.min(10, Math.max(manga ? 1 : 0.1, value))
    if (next === state.zoom) return
    const pointX = x ?? element.clientWidth / 2
    const pointY = y ?? element.clientHeight / 2
    // Several wheel events can be batched before React commits the next geometry.
    // Keep the first anchor in that batch rather than mixing old sizes with new zoom.
    anchor.current ??= {
      x: pointX,
      y: pointY,
      ratioX:
        (element.scrollLeft + pointX - (state.surface.width - state.geometry.width) / 2) /
        state.geometry.width,
      ratioY:
        (element.scrollTop + pointY - (state.surface.height - state.geometry.height) / 2) /
        state.geometry.height,
    }
    latest.current = { ...state, zoom: next }
    setZoom(next)
  }
  const setFitMode = (value: typeof fit) => {
    anchor.current = undefined
    setFit(value)
    setZoom(1)
    viewport.current?.scrollTo(0, 0)
  }
  const readingNow = (): ReadingPrefs => ({
    // R-426: the last page on screen (the right page of the last spread) is saved as the last page, which is finished.
    page: manga && group.includes(images.length - 1) ? images.length - 1 : page,
    ...(!manga ? { fit } : {}),
    spread,
    // R-406: image mode keeps the folder's manga direction untouched.
    ...(manga ? { rtl } : prefs?.rtl !== undefined ? { rtl: prefs.rtl } : {}),
    firstSingle: first,
    ...(webtoon ? { webtoon: true } : {}),
    ...(webtoon || prefs?.webtoonWidth ? { webtoonWidth } : {}),
    ...(asked ? { webtoonAsked: true } : {}),
  })
  // Leaving a manga any other way than exit (closing the viewer, another folder) keeps the reading place, but only
  // when it moved since opening: just looking, or a book still loading that could not resume, writes nothing.
  // R-517: a book left with its last page on screen is recorded as read to the end, even when opened right there.
  const savedOnExit = useRef(false)
  const opened = useRef<ReadingPrefs | undefined>(undefined)
  const leaving = useRef({
    readingNow,
    save,
    manga,
    last: images.length - 1,
    savedPage: prefs?.page,
  })
  opened.current ??= readingNow()
  leaving.current = { readingNow, save, manga, last: images.length - 1, savedPage: prefs?.page }
  useEffect(
    () => () => {
      if (savedOnExit.current || !leaving.current.manga) return
      const { readingNow, save, last, savedPage } = leaving.current
      const now = readingNow()
      const start = opened.current
      if (
        (Object.keys(now) as (keyof ReadingPrefs)[]).some((key) => now[key] !== start?.[key]) ||
        (last > 0 && now.page === last && savedPage !== last)
      ) {
        save(now)
      }
    },
    []
  )
  const exit = () => {
    if (ownsFullscreen.current && document.fullscreenElement) {
      ownsFullscreen.current = false
      void document.exitFullscreen().catch(() => {})
    }
    savedOnExit.current = true
    save(readingNow())
    close()
  }
  const goToGroup = (index: number) => {
    const target = groups[index]
    if (target) {
      setEnding(false)
      if (index !== groupIndex && turnMotion) {
        const forward = index > groupIndex
        heading.current = forward !== rtl ? 'right' : 'left'
      }
      setPage(target[0])
      if (webtoon) strip.current?.toPage(target[0])
      setPageDropdown(false)
      focusStage()
    }
  }
  // Past the last page: the first press says so (and names the next book), the second opens it.
  const pastEnd = () => {
    if (ending && nextBook) {
      setEnding(false)
      // Hand the fullscreen window over to the next book instead of leaving it.
      handover.current = immersive
      const { page: _page, ...settings } = readingNow()
      nextBook.open(immersive, settings)
      // If the switch never happens (for example a draft blocks it), leaving later exits fullscreen as usual.
      setTimeout(() => (handover.current = false), 5000)
    } else setEnding(true)
  }
  const step = (delta: number) => {
    if (manga && delta > 0 && groupIndex === groups.length - 1) return pastEnd()
    setEnding(false)
    goToGroup(groupIndex + delta)
  }
  const canForward = manga || groupIndex < groups.length - 1
  // R-372: Space, the Page keys and the up and down arrows read on: the rest of a page taller than the window first
  // (about nine tenths of a window at a time), then the next page.
  const readOn = (direction: 1 | -1) => {
    const element = viewport.current
    if (element) {
      const max = element.scrollHeight - element.clientHeight
      const at = element.scrollTop
      if (direction > 0 ? at < max - 1 : at > 1) {
        element.scrollTop = at + direction * element.clientHeight * 0.9
        return
      }
    }
    step(direction)
  }
  // R-373: the wheel moves a page larger than the window and turns the page once it has no further to go; with Ctrl
  // it zooms around the pointer. A turn waits a quarter second after the last turn or movement, so a spin that
  // reaches the edge does not run on through the book, and the wheel never opens the next book by itself.
  const wheeled = useRef({ turned: 0, moved: 0 })
  useWheel(viewport, (event, element) => {
    if (!latest.current.active) return
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
    const dx = event.deltaX * unit
    const dy = event.deltaY * unit
    if (event.ctrlKey) {
      const bounds = element.getBoundingClientRect()
      changeZoom(
        latest.current.zoom * Math.exp(-dy * 0.0015),
        event.clientX - bounds.left,
        event.clientY - bounds.top
      )
      return
    }
    const left = element.scrollLeft
    const top = element.scrollTop
    const now = performance.now()
    const state = wheeled.current
    element.scrollLeft = left + dx
    element.scrollTop = top + dy
    if (element.scrollLeft !== left || element.scrollTop !== top) {
      state.moved = now
      return
    }
    if (Math.abs(dy) < 4 || Math.abs(dy) <= Math.abs(dx)) return
    if (now - state.turned < 250 || now - state.moved < 250) return
    state.turned = now
    if (manga && dy > 0 && groupIndex === groups.length - 1) setEnding(true)
    else step(dy > 0 ? 1 : -1)
  })
  useEffect(() => {
    if (offerAt === undefined) return
    const timer = setTimeout(() => setOfferAt(undefined), 8000)
    return () => clearTimeout(timer)
  }, [offerAt])
  useCapturedKeys((event) => {
    if (event.isComposing) return
    if (event.key === 'F11') {
      consume(event)
      if (!event.repeat) void toggleImmersive()
      return
    }
    if (
      (event.target as HTMLElement)?.closest(
        'input:not([type="checkbox"]):not([type="radio"]),textarea,select,[role="combobox"],[role="listbox"],[contenteditable="true"]'
      )
    ) {
      if (event.key === 'Escape') {
        consume(event)
        setPageDropdown(false)
        focusStage()
      }
      return
    }
    // R-376: in immersive reading Tab on the page stays there. The tool rail shows for as long as one of its buttons
    // has keyboard focus, so a stray Tab used to bring it out and keep it out.
    if (
      event.key === 'Tab' &&
      immersive &&
      (event.target === document.body || (event.target as HTMLElement)?.matches('.reader-stage'))
    ) {
      consume(event)
      return
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return
    // Webtoon: arrows, space and Page keys scroll a window height; Home and End go to either end.
    if (webtoon) {
      const move = (
        {
          ArrowDown: 1,
          ArrowRight: 1,
          PageDown: 1,
          ' ': 1,
          ArrowUp: -1,
          ArrowLeft: -1,
          PageUp: -1,
        } as Record<string, 1 | -1>
      )[event.key]
      if (move || event.key === 'Home' || event.key === 'End') {
        consume(event)
        if (!move) strip.current?.edge(event.key === 'End')
        else if (strip.current?.screen(move)) setEnding(false)
        else if (move > 0) pastEnd()
        return
      }
    }
    const onward = webtoon
      ? undefined
      : (
          {
            ' ': event.shiftKey ? -1 : 1,
            PageDown: 1,
            ArrowDown: 1,
            PageUp: -1,
            ArrowUp: -1,
          } as Record<string, 1 | -1>
        )[event.key]
    if (onward) {
      consume(event)
      readOn(onward)
      return
    }
    const direction = webtoon ? 0 : readerArrowStep(event.key, rtl)
    const actions: Record<string, () => void> = {
      ...(!manga ? { w: () => setFitMode('width'), h: () => setFitMode('height') } : {}),
      d: () => {
        if (!manga) return
        if (webtoon) setWebtoon(false)
        else setSpread((value) => !value)
      },
      v: () => manga && setWebtoon((value) => !value),
      a: () => manga && !webtoon && toggleTurnMotion(),
      r: () => setFitMode(fit),
      g: () => {
        setToolbar(true)
        setPageDropdown(true)
        setTimeout(() => select.current?.focus(), 0)
      },
      t: () => {
        if (!event.repeat) void toggleImmersive()
      },
      Escape: () => {
        if (ending) setEnding(false)
        else if (immersive || ownsFullscreen.current) void leaveImmersive()
        else exit()
      },
      '+': () => (webtoon ? setWebtoonWidth(webtoonWidth + 5) : changeZoom(zoom * 1.25)),
      '=': () => (webtoon ? setWebtoonWidth(webtoonWidth + 5) : changeZoom(zoom * 1.25)),
      '-': () => (webtoon ? setWebtoonWidth(webtoonWidth - 5) : changeZoom(zoom / 1.25)),
    }
    const action = direction
      ? () => step(direction)
      : (actions[event.key] ?? actions[event.key.toLowerCase()])
    if (action) {
      consume(event)
      action()
    }
  })
  const frameReady = async (image: HTMLImageElement, frame: Frame, index: number) => {
    if (frame.loaded.has(index) || frame.token !== sequence.current) return
    try {
      await image.decode()
    } catch {
      if (!image.naturalWidth) return
    }
    if (frame.loaded.has(index) || frame.token !== sequence.current) return
    frame.loaded.add(index)
    if (frame.loaded.size !== frame.indices.length || frame.committed) return
    frame.committed = true
    requestAnimationFrame(() => {
      if (frame.token !== sequence.current) return
      setActiveKey(frame.key)
      setPendingThumb(undefined)
      setLoading(false)
      if (!frame.upgrade) viewport.current?.scrollTo(0, 0)
      // The new page fades in over the old one (R-260); the old layer goes once the fade is done.
      const settle = () =>
        setFrames((previous) =>
          previous.filter((item) => item.key === frame.key || item.token > frame.token)
        )
      // R-330 / R-670: without a slide transition, drop the old layer in the same commit as setActiveKey so a wider
      // previous image can never peek out behind a narrower new image for one frame.
      if (!frame.enter || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        settle()
      } else setTimeout(settle, 220)
    })
  }
  const openedWith = useRef(selectedId)
  useEffect(() => {
    // The viewer's selection still points at the clicked first page while resuming elsewhere.
    if (resumeAt !== undefined && selectedId === openedWith.current) return
    const index = images.findIndex((entry) => mediaIdentity(entry) === selectedId)
    if (index >= 0 && !groups[groupIndex]?.includes(index)) setPage(index)
  }, [selectedId])
  useEffect(() => {
    if (active && !webtoon) onActive?.(mediaIdentity(images[active.indices[0]]))
  }, [activeKey])
  useEffect(() => {
    if (webtoon && images[page]) onActive?.(mediaIdentity(images[page]))
  }, [webtoon, page])
  // R-256 / R-669: suggest webtoon mode once per book after the first page is shown, probing already-cached thumbnails
  // first so opening a manga never fires 3 competing full-image decodes on millisecond 0.
  const webtoonChecked = useRef(false)
  useEffect(() => {
    if (!manga || webtoon || asked || !active || webtoonChecked.current) return
    webtoonChecked.current = true
    let alive = true
    const probeSize = (entry: MediaEntry) => {
      const known = sizes.current.get(entry.url)
      if (known) return Promise.resolve(known)
      if (!entry.thumb) return load(entry).catch(() => undefined)
      return new Promise<ImageSize | undefined>((resolve) => {
        const img = new Image()
        img.onload = () => {
          const out =
            img.naturalWidth > 0
              ? { width: img.naturalWidth, height: img.naturalHeight }
              : undefined
          releaseImageNode(img)
          resolve(out)
        }
        img.onerror = () => {
          releaseImageNode(img)
          resolve(undefined)
        }
        img.src = entry.thumb!
      })
    }
    void Promise.all(images.slice(0, 3).map(probeSize)).then((probed) => {
      if (alive && looksLikeWebtoon(probed.filter((size): size is ImageSize => !!size))) {
        setSuggest(true)
      }
    })
    return () => {
      alive = false
    }
  }, [active, asked, images, manga, webtoon])
  const pageLabel = (indices: number[]) => indices.map((index) => index + 1).join('–')
  const icon = (kind: 'prev' | 'next' | 'minus' | 'plus' | 'reset' | 'focus' | 'settings') => (
    <Icon
      name={
        kind === 'prev'
          ? 'chevron-left'
          : kind === 'next'
            ? 'chevron-right'
            : kind === 'reset'
              ? 'refresh'
              : kind === 'settings'
                ? 'sliders'
                : kind
      }
    />
  )
  const iconTool = (
    label: string,
    key: string,
    kind: Parameters<typeof icon>[0],
    action: () => void,
    disabled = false
  ) => (
    <TipIconButton
      label={label + (key ? ' · ' + key : '')}
      tooltipProps={{ zIndex: 510 }}
      aria-label={label}
      size="lg"
      variant="subtle"
      color="gray"
      disabled={disabled}
      onClick={action}
    >
      {icon(kind)}
    </TipIconButton>
  )

  // One list of tools for the top toolbar and the immersive left rail (R-263): icons only, name and shortcut in the
  // tooltip, the mode in use marked as pressed.
  type ReaderTool = {
    label: string
    key: string
    icon: IconName
    action: () => void
    disabled?: boolean
    pressed?: boolean
  }

  // R-553: split high-frequency view modes (single/spread/webtoon) from lower-frequency reading settings.
  const primaryModeTools: ReaderTool[] = manga
    ? [
        {
          label: tr('單頁'),
          key: 'D',
          icon: 'page-single',
          pressed: !spread && !webtoon,
          action: () => {
            setWebtoon(false)
            setSpread(false)
          },
        },
        {
          label: tr('雙頁'),
          key: 'D',
          icon: 'page-spread',
          pressed: spread && !webtoon,
          action: () => {
            setWebtoon(false)
            setSpread(true)
          },
        },
        {
          label: tr('條漫'),
          key: 'V',
          icon: 'page-webtoon',
          pressed: webtoon,
          action: () => setWebtoon(true),
        },
      ]
    : [
        {
          label: tr('寬度適應'),
          key: 'W',
          icon: 'fit-width',
          pressed: fit === 'width',
          action: () => setFitMode('width'),
        },
        {
          label: tr('高度適應'),
          key: 'H',
          icon: 'fit-height',
          pressed: fit === 'height',
          action: () => setFitMode('height'),
        },
      ]
  const secondaryModeTools: ReaderTool[] =
    manga && !webtoon
      ? [
          {
            label: tr('首張獨立顯示'),
            key: '',
            icon: 'page-cover',
            pressed: first,
            disabled: !spread,
            action: () => setFirst((value) => !value),
          },
          {
            label: rtl ? tr('由右至左') : tr('由左至右'),
            key: '',
            icon: rtl ? 'read-rtl' : 'read-ltr',
            action: () => setRtl((value) => !value),
          },
          {
            label: tr('翻頁過渡'),
            key: 'A',
            icon: 'page-slide',
            pressed: turnMotion,
            action: toggleTurnMotion,
          },
        ]
      : []
  const modeTools: ReaderTool[] = [...primaryModeTools, ...secondaryModeTools]
  const zoomOut: ReaderTool = {
    label: tr('縮小'),
    key: '−',
    icon: 'minus',
    action: () => changeZoom(zoom / 1.25),
    disabled: zoom <= (manga ? 1 : 0.1),
  }
  const zoomIn: ReaderTool = {
    label: tr('放大'),
    key: '+',
    icon: 'plus',
    action: () => changeZoom(zoom * 1.25),
    disabled: zoom >= 10,
  }
  const zoomReset: ReaderTool = {
    label: tr('重設縮放'),
    key: 'R',
    icon: 'refresh',
    action: () => setFitMode(fit),
  }
  const immersiveTool: ReaderTool = {
    label: immersive ? tr('退出沉浸閱讀') : tr('沉浸閱讀'),
    key: 'F11 / T',
    icon: immersive ? 'focus-exit' : 'focus',
    action: () => void toggleImmersive(),
  }
  const toolButton = (tool: ReaderTool, position?: 'right') => (
    <TipIconButton
      key={tool.icon}
      label={tool.label + (tool.key ? ' · ' + tool.key : '')}
      tooltipProps={{ zIndex: 510, position: position }}
      aria-label={tool.label}
      aria-pressed={tool.pressed}
      size="lg"
      variant={tool.pressed ? 'light' : 'subtle'}
      color={tool.pressed ? undefined : 'gray'}
      disabled={tool.disabled}
      onClick={tool.action}
    >
      <Icon name={tool.icon} />
    </TipIconButton>
  )
  // Immersive edges (R-262, R-254): the bottom bar scrubs through pages and previews the page under the pointer.
  const track = useRef<HTMLDivElement>(null)
  const [scrub, setScrub] = useState<number>()
  const [hovered, setHovered] = useState<number>()
  // R-414: the bar follows the reading direction; a webtoon always reads downward, whatever the page setting says.
  const barRtl = rtl && !webtoon
  const last = Math.max(1, groups.length - 1)
  const place = (index: number) => {
    const ratio = index / last
    return (barRtl ? 1 - ratio : ratio) * (track.current?.clientWidth ?? 0)
  }
  const previewIndex = scrub ?? hovered
  const previewEntry =
    previewIndex === undefined ? undefined : images[groups[previewIndex]?.[0] ?? -1]
  const edges = immersive && (
    <>
      <nav className="reader-rail" aria-label={tr('閱讀工具')}>
        {modeTools.map((tool) => toolButton(tool, 'right'))}
        <span className="reader-rail-gap" />
        {!webtoon && [zoomOut, zoomIn, zoomReset].map((tool) => toolButton(tool, 'right'))}
        <span className="reader-rail-gap" />
        {toolButton(immersiveTool, 'right')}
      </nav>
      {manga && (
        <div className="reader-progress" role="group" aria-label={tr('閱讀進度')}>
          {!webtoon &&
            iconTool(
              rtl ? tr('下一頁') : tr('上一頁'),
              '←',
              'prev',
              () => step(rtl ? 1 : -1),
              rtl ? !canForward : groupIndex === 0
            )}
          <div
            ref={track}
            className="reader-progress-track"
            onMouseMove={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect()
              const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
              setHovered(Math.round((barRtl ? 1 - ratio : ratio) * last))
            }}
            onMouseLeave={() => setHovered(undefined)}
          >
            {/* Right to left: the bar runs the other way (first page at the right end, the read part filled from the
                right), so its position is the page counted from the end. */}
            <Slider
              aria-label={tr('閱讀進度')}
              min={0}
              max={last}
              step={1}
              label={null}
              inverted={barRtl}
              disabled={groups.length < 2}
              value={barRtl ? last - (scrub ?? groupIndex) : (scrub ?? groupIndex)}
              onChange={(value) => setScrub(barRtl ? last - value : value)}
              onChangeEnd={(value) => {
                setScrub(undefined)
                goToGroup(barRtl ? last - value : value)
              }}
            />
            {previewEntry && previewIndex !== undefined && (
              <div className="reader-progress-preview" style={{ left: place(previewIndex) }}>
                <img src={previewEntry.thumb ?? previewEntry.url} alt="" draggable={false} />
                <span>{pageLabel(groups[previewIndex])}</span>
              </div>
            )}
          </div>
          {!webtoon &&
            iconTool(
              rtl ? tr('上一頁') : tr('下一頁'),
              '→',
              'next',
              () => step(rtl ? -1 : 1),
              rtl ? groupIndex === 0 : !canForward
            )}
          <span className="reader-progress-pages">
            {tr('第 {0} / {1} 頁', pageLabel(groups[scrub ?? groupIndex] ?? []), images.length)}
          </span>
        </div>
      )}
    </>
  )
  // R-269: in immersive reading the pointer hides after two seconds at rest, except over the tool rail or progress
  // bar; any movement brings it back.
  const [idle, setIdle] = useState(false)
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const rest = () => {
    clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => setIdle(true), 2000)
  }
  const wake = (event: React.PointerEvent) => {
    if (!immersive) return
    setIdle(false)
    clearTimeout(idleTimer.current)
    if (!(event.target as HTMLElement).closest('.reader-rail,.reader-progress')) rest()
  }
  useEffect(() => {
    setIdle(false)
    if (immersive) rest()
    else clearTimeout(idleTimer.current)
    return () => clearTimeout(idleTimer.current)
  }, [immersive])
  const view = (
    <FocusTrap active={!embedded}>
      <div
        className={
          'reader' +
          (embedded ? '' : ' overlay-frame') +
          (embedded ? ' reader-embedded' : '') +
          (manga ? ' manga-reader' : '') +
          (toolbar ? '' : ' reader-focused') +
          (immersive && bars ? ' reader-bars' : '') +
          (idle ? ' cursor-idle' : '')
        }
        role="dialog"
        aria-modal="true"
        aria-label={manga ? tr('漫畫閱讀器') : tr('圖片檢視')}
        onPointerMove={wake}
      >
        {toolbar && (
          <TipIconButton
            label={tr('退出 · ESC')}
            tooltipProps={{ zIndex: 510 }}
            className="reader-close"
            variant="subtle"
            color="gray"
            size="lg"
            aria-label={tr('退出閱讀器')}
            onClick={exit}
          >
            <Icon name="close" />
          </TipIconButton>
        )}
        {toolbar && (
          <div className="reader-toolbar">
            <Group className="reader-tool-group" gap={3} wrap="nowrap">
              {!webtoon &&
                iconTool(
                  rtl ? tr('下一頁') : tr('上一頁'),
                  '←',
                  'prev',
                  () => step(rtl ? 1 : -1),
                  rtl ? !canForward : groupIndex === 0
                )}
              {manga ? (
                <>
                  <Tooltip zIndex={510} label={tr('跳至頁碼 · G')}>
                    <div className="reader-page-select">
                      <Select
                        ref={select}
                        size="xs"
                        aria-label={tr('頁碼')}
                        comboboxProps={{ zIndex: 510 }}
                        classNames={{ dropdown: 'reader-page-options' }}
                        searchable
                        allowDeselect={false}
                        dropdownOpened={pageDropdown}
                        onDropdownOpen={() => setPageDropdown(true)}
                        onDropdownClose={() => setPageDropdown(false)}
                        rightSectionPointerEvents="none"
                        value={String(groupIndex)}
                        data={groups.map((indices, index) => ({
                          value: String(index),
                          label: pageLabel(indices),
                        }))}
                        onChange={(value) => value !== null && goToGroup(Number(value))}
                        onOptionSubmit={() => {
                          setPageDropdown(false)
                          focusStage()
                        }}
                        w={85}
                      />
                    </div>
                  </Tooltip>
                  <span className="reader-page-total">/ {images.length}</span>
                </>
              ) : (
                <span className="reader-page-total">
                  {pageLabel(group)} / {images.length}
                </span>
              )}
              {!webtoon &&
                iconTool(
                  rtl ? tr('上一頁') : tr('下一頁'),
                  '→',
                  'next',
                  () => step(rtl ? -1 : 1),
                  rtl ? groupIndex === 0 : !canForward
                )}
            </Group>
            <Group className="reader-tool-group" gap={3} wrap="nowrap">
              {primaryModeTools.map((tool) => toolButton(tool))}
            </Group>
            <Group className="reader-tool-group reader-zoom-tools" gap={3} wrap="nowrap">
              {webtoon ? (
                // The column width replaces fitting and zoom in webtoon mode (Ctrl + wheel changes it too).
                <Tooltip zIndex={510} label={tr('條漫寬度 · Ctrl＋滾輪')}>
                  <div className="reader-webtoon-width">
                    <Slider
                      aria-label={tr('條漫寬度')}
                      min={WEBTOON_MIN}
                      max={WEBTOON_MAX}
                      step={5}
                      label={null}
                      value={webtoonWidth}
                      onChange={setWebtoonWidth}
                    />
                    <span className="reader-zoom-value">{webtoonWidth}%</span>
                  </div>
                </Tooltip>
              ) : (
                <>
                  {toolButton(zoomOut)}
                  <span
                    className="reader-zoom-value"
                    title={manga ? tr('100%＝貼合可視區高度；可繼續放大查看細節') : undefined}
                  >
                    {Math.round(zoom * 100)}%
                  </span>
                  {toolButton(zoomIn)}
                  {toolButton(zoomReset)}
                </>
              )}
              {toolButton(immersiveTool)}
              {extraTools}
              {secondaryModeTools.length > 0 && (
                <Popover position="bottom-end" withArrow shadow="md" zIndex={510} width={220}>
                  <Popover.Target>
                    <TipIconButton
                      label={tr('閱讀設定')}
                      tooltipProps={{ zIndex: 510 }}
                      size="lg"
                      variant="subtle"
                      color="gray"
                    >
                      <Icon name="settings" />
                    </TipIconButton>
                  </Popover.Target>
                  <Popover.Dropdown className="reader-settings-popover">
                    <div className="reader-settings-list">
                      {secondaryModeTools.map((tool) => (
                        <Button
                          key={tool.icon}
                          size="xs"
                          fullWidth
                          justify="space-between"
                          variant={tool.pressed ? 'light' : 'subtle'}
                          color={tool.pressed ? undefined : 'gray'}
                          aria-pressed={tool.pressed}
                          disabled={tool.disabled}
                          leftSection={<Icon name={tool.icon} size={15} />}
                          rightSection={
                            tool.key ? (
                              <span className="reader-setting-key">{tool.key}</span>
                            ) : undefined
                          }
                          onClick={tool.action}
                        >
                          {tool.label}
                        </Button>
                      ))}
                    </div>
                  </Popover.Dropdown>
                </Popover>
              )}
            </Group>
          </div>
        )}
        {webtoon ? (
          <Webtoon
            ref={strip}
            images={images}
            start={page}
            width={webtoonWidth}
            onPage={setPage}
            onWidth={setWebtoonWidth}
            onEnd={setEnding}
          />
        ) : (
          <div
            ref={viewport}
            className={
              'reader-viewport reader-stage' +
              (geometry.width > box.width || geometry.height > box.height ? ' can-pan' : '')
            }
            tabIndex={0}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              const element = event.currentTarget
              const bounds = element.getBoundingClientRect()
              const pan = geometry.width > box.width || geometry.height > box.height
              if (pan) event.preventDefault()
              drag.current = {
                x: event.clientX,
                y: event.clientY,
                left: element.scrollLeft,
                top: element.scrollTop,
                pan,
                moved: false,
                time: performance.now(),
                edge:
                  event.clientX - bounds.left < 24 ||
                  bounds.right - event.clientX < 24 ||
                  bounds.bottom - event.clientY < 24,
              }
              element.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              const start = drag.current
              if (!start) return
              if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
                start.moved = true
              }
              if (start.pan && start.moved) {
                event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
                event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
              }
              // R-392: a page that fits follows the pointer sideways while it is dragged. With the page-turn
              // transition off (or the system asking for less motion) it stays still: the swipe still turns the page
              // on release, and the new page simply appears, as it does for keys and clicks.
              if (
                manga &&
                !start.pan &&
                start.moved &&
                !start.edge &&
                turnMotion &&
                !window.matchMedia('(prefers-reduced-motion: reduce)').matches
              ) {
                followDrag(
                  Math.abs(event.clientX - start.x) > Math.abs(event.clientY - start.y)
                    ? event.clientX - start.x
                    : 0
                )
              }
            }}
            onPointerUp={(event) => {
              const start = drag.current
              drag.current = undefined
              // R-264: a sideways drag on a page that fits turns it, like a swipe. Short drags stay clicks, a zoomed
              // page keeps panning, and drags starting at the left, right or bottom edge belong to the edge panels.
              if (manga && start && !start.pan && start.moved) {
                const bounds = event.currentTarget.getBoundingClientRect()
                const dx = event.clientX - start.x
                const dy = event.clientY - start.y
                const fast = Math.abs(dx) > 40 && performance.now() - start.time < 250
                if (
                  !start.edge &&
                  Math.abs(dx) > Math.abs(dy) &&
                  (Math.abs(dx) > bounds.width * 0.15 || fast)
                ) {
                  releaseDrag(dx)
                  step(readerArrowStep(dx < 0 ? 'ArrowRight' : 'ArrowLeft', rtl))
                } else releaseDrag(0)
                return
              }
              // R-392 / R-558 / R-559: middle third toggles immersive HUD; left/right thirds turn pages in both manga and image viewer.
              if (
                start &&
                !start.moved &&
                Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 5
              ) {
                const bounds = event.currentTarget.getBoundingClientRect()
                const third = (event.clientX - bounds.left) / bounds.width
                if (third >= 1 / 3 && third <= 2 / 3) toggleChrome()
                else {
                  step(
                    readerArrowStep(third < 0.5 ? 'ArrowLeft' : 'ArrowRight', manga ? rtl : false)
                  )
                }
              }
            }}
            onPointerCancel={() => {
              drag.current = undefined
              releaseDrag(0)
            }}
          >
            <div
              className="reader-surface"
              style={
                {
                  width: surface.width,
                  height: surface.height,
                  '--peek-left': (peeks.find((p) => p.side === 'left')?.offset ?? box.width) + 'px',
                  '--peek-right':
                    (peeks.find((p) => p.side === 'right')?.offset ?? box.width) + 'px',
                } as React.CSSProperties
              }
            >
              {frames.map((frame) => {
                const size = spreadGeometry(frame.sizes, fit, box, zoom)
                const isActive = frame.key === activeKey
                const isPrevious = !!active && frame.token < active.token
                return (
                  <div
                    key={frame.key}
                    className={
                      'reader-frame-layer ' +
                      (isActive ? 'is-active' : isPrevious ? 'is-previous' : 'is-pending') +
                      (isActive && frame.enter ? ' enter-' + frame.enter : '') +
                      (isPrevious && active?.enter
                        ? ' leave-' + (active.enter === 'right' ? 'left' : 'right')
                        : '')
                    }
                    aria-hidden={!isActive}
                    data-pages={pageLabel(frame.indices)}
                    style={{ zIndex: isActive ? 2 : isPrevious ? 1 : 3 }}
                  >
                    <div
                      className={'reader-spread' + (rtl ? ' rtl' : '')}
                      style={{
                        left: Math.max(0, (surface.width - size.width) / 2),
                        top: Math.max(0, (surface.height - size.height) / 2),
                        width: size.width,
                        height: size.height,
                      }}
                    >
                      {frame.indices.map((index, position) => (
                        <ReaderImg
                          key={mediaIdentity(images[index])}
                          src={frameSrc(images[index], frame.hd)}
                          alt={images[index].name}
                          priority="high"
                          style={{ width: size.widths[position], height: size.height }}
                          onReady={(node) => void frameReady(node, frame, index)}
                          onError={() => {
                            if (frame.token === sequence.current) {
                              setPendingThumb(undefined)
                              setLoading(false)
                              setError(tr('無法載入 ') + images[index].name)
                            }
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )
              })}
              {peeks.map(({ side, indices, size }) => (
                <div
                  key={side + indices.join('-')}
                  className={'reader-peek reader-peek-' + side}
                  aria-hidden="true"
                >
                  <div
                    className={'reader-peek-spread' + (rtl ? ' rtl' : '') + (size ? ' sized' : '')}
                  >
                    {indices.map((index, position) => (
                      <ReaderImg
                        key={mediaIdentity(images[index])}
                        src={fitSrc(images[index])}
                        alt=""
                        priority="low"
                        style={
                          size ? { width: size.widths[position], height: size.height } : undefined
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
              {(!active || pendingThumb) && (
                <div
                  className="reader-loading"
                  style={{
                    left: viewport.current?.scrollLeft ?? 0,
                    top: viewport.current?.scrollTop ?? 0,
                    width: box.width,
                    height: box.height,
                    ...(pendingThumb ? { zIndex: 3, background: 'var(--viewer-bg)' } : {}),
                  }}
                >
                  {(() => {
                    const thumbEntry =
                      pendingThumb ?? (group.length === 1 ? images[page] : undefined)
                    if (thumbEntry?.thumb) {
                      return (
                        <LoadingThumb
                          key={mediaIdentity(thumbEntry)}
                          entry={thumbEntry}
                          knownSize={sizes.current.get(thumbEntry.url)}
                          fit={fit}
                          box={box}
                          zoom={zoom}
                        />
                      )
                    }
                    return images.length ? tr('載入圖片…') : tr('沒有圖片')
                  })()}
                </div>
              )}
            </div>
          </div>
        )}
        {edges}
        {suggest && (
          <div className="reader-notice" role="status">
            <span>{tr('這本看起來是條漫')}</span>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => {
                setSuggest(false)
                setAsked(true)
                setWebtoon(true)
              }}
            >
              {tr('切換到條漫')}
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => {
                setSuggest(false)
                setAsked(true)
                focusStage()
              }}
            >
              {tr('不用')}
            </Button>
          </div>
        )}
        {offerAt !== undefined && (
          <div className="reader-notice" role="status">
            <span>{tr('上次讀到第 {0} 頁', String(offerAt + 1))}</span>
            <Button
              size="compact-xs"
              variant="light"
              onClick={() => {
                setOfferAt(undefined)
                const index = groups.findIndex((group) => group.includes(offerAt))
                goToGroup(index >= 0 ? index : 0)
                focusStage()
              }}
            >
              {tr('跳到第 {0} 頁', String(offerAt + 1))}
            </Button>
          </div>
        )}
        {ending && (
          <div className="reader-notice reader-end" role="status">
            <strong>{tr('已是最後一頁')}</strong>
            {nextBook && (
              <span>
                {tr('下一本：{0}', nextBook.name)} · {tr('再按一次下一頁開啟')}
              </span>
            )}
            {webtoon && nextBook && (
              <Button size="compact-xs" variant="light" onClick={pastEnd}>
                {tr('前往下一本')}
              </Button>
            )}
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => {
                setEnding(false)
                focusStage()
              }}
            >
              {tr('留在這裡')}
            </Button>
          </div>
        )}
        {toolbar && (
          <div className="reader-info" aria-live="polite">
            <strong>
              {webtoon
                ? tr('第 {0} / {1} 頁', String(page + 1), images.length)
                : active
                  ? tr('第 {0} / {1} 頁', pageLabel(active.indices), images.length)
                  : ''}
            </strong>
            <span
              className="reader-image-info"
              title={active?.indices
                .map(
                  (index, position) =>
                    images[index].name +
                    ' · ' +
                    active.sizes[position].width +
                    ' × ' +
                    active.sizes[position].height +
                    ' · ' +
                    images[index].mime
                )
                .join(' ｜ ')}
            >
              {webtoon ? (
                images[page]?.name
              ) : error ? (
                <span role="alert">
                  {error}
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    onClick={() => {
                      for (const index of group) {
                        for (const url of [fitSrc(images[index]), hdSrc(images[index])]) {
                          const item = cache.current.get(url)
                          if (item) {
                            cache.current.delete(url)
                            releaseImageNode(item.image)
                          }
                        }
                      }
                      setRetry((value) => value + 1)
                    }}
                  >
                    {tr('重試')}
                  </Button>
                </span>
              ) : loading ? (
                tr('載入第 {0} 頁…', pageLabel(group))
              ) : (
                active?.indices
                  .map(
                    (index, position) =>
                      images[index].name +
                      ' · ' +
                      active.sizes[position].width +
                      ' × ' +
                      active.sizes[position].height +
                      ' · ' +
                      images[index].mime +
                      ' · ' +
                      (images[index].size / 1024).toFixed(1) +
                      ' KB'
                  )
                  .join(' ｜ ')
              )}
            </span>
            {openFolder && (
              <TipIconButton
                label={tr('開啟所在資料夾')}
                size="sm"
                variant="subtle"
                onClick={openFolder}
              >
                <Icon name="folder" size={14} />
              </TipIconButton>
            )}
            <span>
              {webtoon
                ? tr('Ctrl＋滾輪調整寬度 · V 切換條漫 · ESC 返回')
                : tr('滾輪翻頁 · Ctrl＋滾輪縮放 · F11 沉浸閱讀 · ESC 返回')}
            </span>
          </div>
        )}
      </div>
    </FocusTrap>
  )
  return embedded ? view : createPortal(view, document.body)
}
