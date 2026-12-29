import { Button, FocusTrap, Slider } from '@mantine/core'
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
  type ShownPages,
  spreadGeometry,
} from '../../shared/reader'

import { Icon } from '../common/icons'
import { releaseImageNode, requestMemoryTrim, useActiveMedia } from '../common/memoryTrim'
import { EASE, MOTION } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'
import { consume, focusNextFrame, useCapturedKeys, useWheel } from '../common/readerInput'
import { keyName, type ShortcutId, shortcutIn, useChangedKeys } from '../common/shortcuts'
import { useThumbMotion } from '../common/thumbMotion'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { useGlide } from './ReaderGlide'
import type { CachedImage, Frame } from './ReaderImages'
import { ReaderInfo } from './ReaderInfo'
import { ReaderNotice } from './ReaderNotice'
import { ReaderStage } from './ReaderStage'
import { type ReaderTool, ReaderToolbar } from './ReaderToolbar'
import { lastTurnMotion, rememberTurnMotion } from './turnMotion'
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
  onShownPages,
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
  // R-747: told which pages are shown together and from which side, for the queue beside the page.
  onShownPages?: (value: ShownPages) => void
  // The folder after this one in the browse list; offered after the last page (R-255).
  nextBook?: { name: string; open: (keepImmersive: boolean, settings?: ReadingPrefs) => void }
  // The window is already in fullscreen from the previous book: start in immersive mode (R-275).
  startImmersive?: boolean
  // R-517: true only for "繼續閱讀" (continue reading), which opens at the saved page. A page the user picked, the
  // first one included, opens at that page and only offers the saved page.
  resume?: boolean
}) {
  useLocale()
  useChangedKeys()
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
  const root = useRef<HTMLDivElement>(null)
  useThumbMotion(root, images[page] && mediaIdentity(images[page]))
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
  // R-742: immersive reading has no toolbar to read the size from, so a change of it is shown for a moment.
  const [zoomShown, setZoomShown] = useState(false)
  const sizePercent = webtoon ? webtoonWidth : Math.round(zoom * 100)
  const sizeSeen = useRef({ webtoon, sizePercent })
  useEffect(() => {
    const seen = sizeSeen.current
    sizeSeen.current = { webtoon, sizePercent }
    // Another reading mode has a size of its own; that is not a change made by the reader.
    if (seen.webtoon !== webtoon) return setZoomShown(false)
    if (seen.sizePercent === sizePercent) return
    setZoomShown(true)
    const timer = setTimeout(() => setZoomShown(false), 1000)
    return () => clearTimeout(timer)
  }, [webtoon, sizePercent])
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
  // R-743: in immersive reading the right button shows or hides the tool rail, the progress bar and the queue.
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
  // R-743: how to bring the panels out, said for a moment when immersive reading starts.
  const [hint, setHint] = useState(false)
  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => setHint(false), 3000)
    return () => clearTimeout(timer)
  }, [hint])
  // Outside immersive reading the toolbar is always there.
  const toggleChrome = () => {
    if (!immersive) return
    setHint(false)
    setBars((value) => !value)
  }
  const select = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const glide = useGlide(viewport)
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
  // R-738: the page being turned to was reached by reading back, so it is shown from its end.
  const fromEnd = useRef(false)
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
        setHint(true)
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
  const paired = manga && spread && !webtoon
  useEffect(
    () => onShownPages?.({ groups: paired ? groups : undefined, rtl }),
    [groups, paired, rtl]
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
  // R-740: the only place that scrolls to a new page, in the same commit that shows it. Scrolling any earlier paints
  // the page being left at its top for one frame.
  useLayoutEffect(() => {
    if (viewport.current && !active?.upgrade) {
      glide.reset()
      viewport.current.scrollLeft = rtl ? Math.max(0, surface.width - box.width) : 0
      viewport.current.scrollTop = active?.fromEnd ? viewport.current.scrollHeight : 0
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
  // R-745: while zoomed in the pages being turned to are loaded from their originals, so those must not be let go
  // either: a picture dropped while it loads counts as one that failed, which brings the toolbar out.
  protectedUrls.current = new Set([
    ...group.flatMap((index) =>
      images[index] ? [fitSrc(images[index]), hdSrc(images[index])] : []
    ),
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
    let arrived = false
    if (allReady) {
      setPendingThumb(undefined)
    } else if (group.length === 1 && images[group[0]]?.thumb) {
      // R-670: when rapid page-turning outruns the preload buffer, show the target thumbnail after 120 ms so the page
      // visibly advances right away instead of freezing on the previous page while the HD image decodes.
      const target = images[group[0]]
      // R-740: only once the thumbnail can be drawn; until then the previous page stays instead of a blank screen.
      pendingTimer = setTimeout(() => {
        const thumb = new Image()
        thumb.src = target.thumb!
        void thumb
          .decode()
          .then(() => {
            if (!cancelled && !arrived && token === sequence.current) setPendingThumb(target)
          })
          .catch(() => {})
      }, 120)
    }
    void Promise.all(group.map((index) => load(images[index], hd, 'high')))
      .then((sizes) => {
        arrived = true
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
          fromEnd: fromEnd.current,
        }
        setFrames((previous) => [
          ...previous.filter((item) => item.key === activeRef.current),
          frame,
        ])
      })
      .catch((reason) => {
        arrived = true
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
    // R-740: while zoomed in the next page is shown from its original, so that is what gets loaded ahead.
    const sharp = (next: number[] | undefined) =>
      wantsHd && !!active.hd && next === groups[index + 1]
    const wantedNeighbors = new Set(
      neighbors.flatMap((next) =>
        (next ?? []).flatMap((i) => (images[i] ? [frameSrc(images[i], sharp(next))] : []))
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
        if (images[i]?.mime !== 'image/gif') {
          void load(images[i], sharp(next), 'low').catch(() => {})
        }
      }
    }
    for (const [url, item] of cache.current) {
      if (item.animated && !protectedUrls.current.has(url)) {
        cache.current.delete(url)
        releaseImageNode(item.image)
      }
    }
    trim()
  }, [activeKey, groups, images, wantsHd])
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
  // R-794: buttons, keys and reset travel from the size on screen to the new one. The page is laid out once at the new
  // size; only its transform moves, so the point in the middle of the window stays there all the way.
  const zoomRun = useRef<Animation>(undefined)
  const zoomFrom = useRef<DOMRect>(undefined)
  const activeSpread = () =>
    viewport.current?.querySelector<HTMLElement>('.reader-frame-layer.is-active .reader-spread')
  // Taken while the old size is on screen, a travel on its way included: another press goes on from there.
  const zoomFromHere = (travel: boolean) => {
    zoomFrom.current =
      travel && !isReducedMotion() ? activeSpread()?.getBoundingClientRect() : undefined
  }
  const zoomTiming = { duration: MOTION, easing: EASE }
  useLayoutEffect(() => {
    const from = zoomFrom.current
    zoomFrom.current = undefined
    zoomRun.current?.cancel()
    const spread = activeSpread()
    if (!from || !spread) return
    const to = spread.getBoundingClientRect()
    const moved = `translate(${from.left - to.left}px, ${from.top - to.top}px)`
    const scaled = `scale(${from.width / to.width}, ${from.height / to.height})`
    zoomRun.current = spread.animate(
      [
        { transformOrigin: '0 0', transform: `${moved} ${scaled}` },
        { transformOrigin: '0 0', transform: 'none' },
      ],
      zoomTiming
    )
  }, [zoom])
  // The sharp copy (R-669) may take over while the page is still travelling: it carries on from the same moment.
  useLayoutEffect(() => {
    const run = zoomRun.current
    if (!active?.upgrade || run?.playState !== 'running') return
    const spread = activeSpread()
    if (!spread) return
    const next = spread.animate((run.effect as KeyframeEffect).getKeyframes(), zoomTiming)
    next.currentTime = run.currentTime
    zoomRun.current = next
  }, [activeKey])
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
  const changeZoom = (value: number, x?: number, y?: number, travel = false) => {
    const element = viewport.current
    const state = latest.current
    if (!element || !state.active) return
    const next = Math.min(10, Math.max(manga ? 1 : 0.1, value))
    if (next === state.zoom) return
    glide.reset()
    zoomFromHere(travel)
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
  // A webtoon has a column width in place of the zoom.
  const zoomBy = (more: boolean) =>
    webtoon
      ? travelWidth(webtoonWidth + (more ? 5 : -5))
      : changeZoom(more ? zoom * 1.25 : zoom / 1.25, undefined, undefined, true)
  const travelWidth = (value: number) => {
    if (clampWidth(value) !== webtoonWidth) strip.current?.travel()
    setWebtoonWidth(value)
  }
  const resetZoom = () => {
    if (webtoon) return travelWidth(WEBTOON_MAX)
    // Before setFitMode scrolls back to the start, with the old size still on screen.
    if (zoom !== 1) zoomFromHere(true)
    setFitMode(fit)
  }
  const setFitMode = (value: typeof fit) => {
    anchor.current = undefined
    glide.reset()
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
  const goToGroup = (index: number, showEnd = false) => {
    const target = groups[index]
    if (target) {
      setEnding(false)
      fromEnd.current = showEnd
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
  const step = (delta: number, showEnd = false) => {
    if (manga && delta > 0 && groupIndex === groups.length - 1) return pastEnd()
    setEnding(false)
    goToGroup(groupIndex + delta, showEnd)
  }
  const canForward = manga || groupIndex < groups.length - 1
  // R-372, R-744: Space and the Page keys read on: they slide a page taller than the window a little at a time, and
  // turn it with a press of their own once it has rested at its end. Reading back enters the page before at its end.
  const readOn = (direction: 1 | -1, held: boolean) => {
    if (glide.move(direction, held) || held || !glide.rested()) return
    step(direction, direction < 0)
  }
  // R-742: the wheel zooms around the pointer and does nothing else, with or without Ctrl (a pinch on a touchpad
  // arrives as Ctrl + wheel). It stops at 100%, so rolling back always ends at the whole page.
  useWheel(viewport, (event, element) => {
    if (!latest.current.active) return
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
    const bounds = element.getBoundingClientRect()
    const from = latest.current.zoom
    changeZoom(
      Math.max(Math.min(1, from), from * Math.exp(-event.deltaY * unit * 0.0015)),
      event.clientX - bounds.left,
      event.clientY - bounds.top
    )
  })
  useEffect(() => {
    if (offerAt === undefined) return
    const timer = setTimeout(() => setOfferAt(undefined), 8000)
    return () => clearTimeout(timer)
  }, [offerAt])
  useCapturedKeys((event) => {
    if (event.isComposing) return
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
    const shortcut = shortcutIn(event, 'reader')
    const chosen = (
      {
        'read.fitWidth': manga ? undefined : () => setFitMode('width'),
        'read.fitHeight': manga ? undefined : () => setFitMode('height'),
        'read.spread': () => {
          if (!manga) return
          if (webtoon) setWebtoon(false)
          else setSpread((value) => !value)
        },
        'read.webtoon': () => manga && setWebtoon((value) => !value),
        'read.zoomReset': resetZoom,
        'read.page': () => {
          setToolbar(true)
          setPageDropdown(true)
          setTimeout(() => select.current?.focus(), 0)
        },
        'read.immersive': () => {
          if (!event.repeat) void toggleImmersive()
        },
        'read.zoomIn': () => zoomBy(true),
        'read.zoomOut': () => zoomBy(false),
      } as Partial<Record<ShortcutId, () => unknown>>
    )[shortcut!]
    if (chosen) {
      consume(event)
      chosen()
      return
    }
    if (event.ctrlKey || event.altKey || event.metaKey) return
    // Webtoon: arrows, space and Page keys slide most of a window (R-746); Home and End go to either end.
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
        // The column itself says when its end is reached or left (onEnd).
        else if (!strip.current?.screen(move, event.repeat) && move > 0) pastEnd()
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
      // R-744: the arrows only move the page.
      if (event.key.startsWith('Arrow')) glide.move(onward, event.repeat)
      else readOn(onward, event.repeat)
      return
    }
    const direction = webtoon ? 0 : readerArrowStep(event.key, rtl)
    if (direction) {
      consume(event)
      step(direction)
    } else if (event.key === 'Escape') {
      consume(event)
      if (ending) setEnding(false)
      else if (immersive || ownsFullscreen.current) void leaveImmersive()
      else exit()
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
  // R-721: the page this reader last reported as shown. It comes back as `selectedId` a moment later, when the person
  // may have turned on already, and must not turn the page then; a choice in the queue does.
  const reported = useRef<string>(undefined)
  const report = (entry: MediaEntry) => {
    reported.current = mediaIdentity(entry)
    onActive?.(reported.current)
  }
  useEffect(() => {
    if (selectedId === reported.current) return
    reported.current = undefined
    // The viewer's selection still points at the clicked first page while resuming elsewhere.
    if (resumeAt !== undefined && selectedId === openedWith.current) return
    const index = images.findIndex((entry) => mediaIdentity(entry) === selectedId)
    if (index >= 0 && !groups[groupIndex]?.includes(index)) setPage(index)
  }, [selectedId])
  useEffect(() => {
    if (active && !webtoon) report(images[active.indices[0]])
  }, [activeKey])
  useEffect(() => {
    if (webtoon && images[page]) report(images[page])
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
        img.onload = img.onerror = () => {
          // Letting the picture go counts as an error too: without this it would be let go again and again, for ever.
          img.onload = img.onerror = null
          const size = { width: img.naturalWidth, height: img.naturalHeight }
          releaseImageNode(img)
          resolve(size.width > 0 ? size : undefined)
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
  const iconTool = (
    label: string,
    key: string,
    kind: 'prev' | 'next',
    action: () => void,
    disabled = false
  ) => (
    <TipIconButton
      label={label + (key ? ' · ' + key : '')}
      tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
      aria-label={label}
      size="lg"
      variant="subtle"
      color="gray"
      disabled={disabled}
      onClick={action}
    >
      <Icon name={kind === 'prev' ? 'chevron-left' : 'chevron-right'} />
    </TipIconButton>
  )

  // One list of tools for the top toolbar and the immersive left rail (R-263): icons only, name and shortcut in the
  // tooltip, the mode in use marked as pressed.

  // R-553: split high-frequency view modes (single/spread/webtoon) from lower-frequency reading settings.
  const primaryModeTools: ReaderTool[] = manga
    ? [
        {
          label: tr('單頁'),
          key: keyName('read.spread'),
          icon: 'page-single',
          pressed: !spread && !webtoon,
          action: () => {
            setWebtoon(false)
            setSpread(false)
          },
        },
        {
          label: tr('雙頁'),
          key: keyName('read.spread'),
          icon: 'page-spread',
          pressed: spread && !webtoon,
          action: () => {
            setWebtoon(false)
            setSpread(true)
          },
        },
        {
          label: tr('條漫'),
          key: keyName('read.webtoon'),
          icon: 'page-webtoon',
          pressed: webtoon,
          action: () => setWebtoon(true),
        },
      ]
    : [
        {
          label: tr('寬度適應'),
          key: keyName('read.fitWidth'),
          icon: 'fit-width',
          pressed: fit === 'width',
          action: () => setFitMode('width'),
        },
        {
          label: tr('高度適應'),
          key: keyName('read.fitHeight'),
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
            key: '',
            icon: 'page-slide',
            pressed: turnMotion,
            action: toggleTurnMotion,
          },
        ]
      : []
  const modeTools: ReaderTool[] = [...primaryModeTools, ...secondaryModeTools]
  const zoomOut: ReaderTool = {
    label: tr('縮小'),
    key: keyName('read.zoomOut'),
    icon: 'minus',
    action: () => zoomBy(false),
    disabled: webtoon ? webtoonWidth <= WEBTOON_MIN : zoom <= (manga ? 1 : 0.1),
  }
  const zoomIn: ReaderTool = {
    label: tr('放大'),
    key: keyName('read.zoomIn'),
    icon: 'plus',
    action: () => zoomBy(true),
    disabled: webtoon ? webtoonWidth >= WEBTOON_MAX : zoom >= 10,
  }
  const zoomReset: ReaderTool = {
    label: tr('重設縮放'),
    key: keyName('read.zoomReset'),
    icon: 'zoom-reset',
    action: resetZoom,
  }
  const immersiveTool: ReaderTool = {
    label: immersive ? tr('退出沉浸閱讀') : tr('沉浸閱讀'),
    key: keyName('read.immersive'),
    icon: immersive ? 'focus-exit' : 'focus',
    action: () => void toggleImmersive(),
  }
  const toolButton = (tool: ReaderTool, position?: 'right') => (
    <TipIconButton
      key={tool.icon}
      label={tool.label + (tool.key ? ' · ' + tool.key : '')}
      tooltipProps={{ zIndex: 'var(--layer-reader-menu)', position: position }}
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
        {[zoomOut, zoomIn, zoomReset].map((tool) => toolButton(tool, 'right'))}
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
    <FocusTrap active={!embedded} innerRef={root}>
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
        onContextMenu={(event) => {
          if (!immersive || !(event.target as HTMLElement).closest('.reader-stage')) return
          event.preventDefault()
          // A long press of a finger asks for a menu too; the panels answer to a tap in the middle there.
          if ((event.nativeEvent as PointerEvent).pointerType !== 'touch') toggleChrome()
        }}
      >
        {toolbar && (
          <TipIconButton
            label={tr('退出 · ESC')}
            tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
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
        <ReaderToolbar
          toolbar={toolbar}
          webtoon={webtoon}
          iconTool={iconTool}
          rtl={rtl}
          step={step}
          canForward={canForward}
          groupIndex={groupIndex}
          manga={manga}
          select={select}
          pageDropdown={pageDropdown}
          setPageDropdown={setPageDropdown}
          groups={groups}
          pageLabel={pageLabel}
          goToGroup={goToGroup}
          focusStage={focusStage}
          images={images}
          group={group}
          primaryModeTools={primaryModeTools}
          toolButton={toolButton}
          webtoonWidth={webtoonWidth}
          setWebtoonWidth={setWebtoonWidth}
          zoomOut={zoomOut}
          zoom={zoom}
          zoomIn={zoomIn}
          zoomReset={zoomReset}
          immersiveTool={immersiveTool}
          extraTools={extraTools}
          secondaryModeTools={secondaryModeTools}
        />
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
          <ReaderStage
            viewport={viewport}
            geometry={geometry}
            box={box}
            drag={drag}
            manga={manga}
            turnMotion={turnMotion}
            followDrag={followDrag}
            releaseDrag={releaseDrag}
            step={step}
            stopGlide={glide.stop}
            rtl={rtl}
            toggleChrome={toggleChrome}
            surface={surface}
            peeks={peeks}
            frames={frames}
            fit={fit}
            zoom={zoom}
            activeKey={activeKey}
            active={active}
            pageLabel={pageLabel}
            images={images}
            frameSrc={frameSrc}
            frameReady={frameReady}
            sequence={sequence}
            setPendingThumb={setPendingThumb}
            setLoading={setLoading}
            setError={setError}
            fitSrc={fitSrc}
            pendingThumb={pendingThumb}
            pendingFromEnd={fromEnd}
            group={group}
            page={page}
            sizes={sizes}
          />
        )}
        {edges}
        {immersive && zoomShown && <div className="reader-zoom-note">{sizePercent}%</div>}
        <ReaderNotice
          open={immersive && hint && !suggest && offerAt === undefined && !ending}
          className="reader-hint"
        >
          {() => <span>{tr('按滑鼠右鍵可以顯示工具列')}</span>}
        </ReaderNotice>
        <ReaderNotice open={suggest}>
          {() => (
            <>
              <span>{tr('這本看起來是條漫')}</span>
              <Button
                size="compact-xs"
                variant="default"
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
            </>
          )}
        </ReaderNotice>
        <ReaderNotice open={offerAt !== undefined}>
          {() => (
            <>
              <span>{tr('上次讀到第 {0} 頁', String(offerAt! + 1))}</span>
              <Button
                size="compact-xs"
                variant="default"
                onClick={() => {
                  setOfferAt(undefined)
                  const index = groups.findIndex((group) => group.includes(offerAt!))
                  goToGroup(index >= 0 ? index : 0)
                  focusStage()
                }}
              >
                {tr('跳到第 {0} 頁', String(offerAt! + 1))}
              </Button>
            </>
          )}
        </ReaderNotice>
        <ReaderNotice open={ending} className="reader-end">
          {() => (
            <>
              <strong>{tr('已是最後一頁')}</strong>
              {nextBook && (
                <span>
                  {tr('下一本：{0}', nextBook.name)} · {tr('再按一次下一頁開啟')}
                </span>
              )}
              {webtoon && nextBook && (
                <Button size="compact-xs" variant="default" onClick={pastEnd}>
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
            </>
          )}
        </ReaderNotice>
        <ReaderInfo
          toolbar={toolbar}
          webtoon={webtoon}
          page={page}
          images={images}
          active={active}
          pageLabel={pageLabel}
          error={error}
          group={group}
          fitSrc={fitSrc}
          hdSrc={hdSrc}
          cache={cache}
          setRetry={setRetry}
          loading={loading}
          openFolder={openFolder}
        />
      </div>
    </FocusTrap>
  )
  return embedded ? view : createPortal(view, document.body)
}
