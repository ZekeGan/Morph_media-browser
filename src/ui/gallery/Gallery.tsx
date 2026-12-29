import { Button, Group, Modal, Stack, Tooltip } from '@mantine/core'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { MediaEntry, OverviewEntry, ReadingPrefs } from '../../shared/explorer'
import {
  galleryLayout,
  type GalleryMode,
  type GalleryTile,
  galleryWindow,
  groupedGalleryLayout,
} from '../../shared/gallery'
import { canPreviewMedia, mediaIdentity } from '../../shared/media'
import { viewerImageUrl } from '../../shared/mediaUrl'

import { EmptyState } from '../common/EmptyState'
import { FoldArrow } from '../common/Fold'
import { Icon } from '../common/icons'
import { loadable } from '../common/loadable'
import { useSteadyLoading } from '../common/loadingFeedback'
import { LoadingMark } from '../common/LoadingMark'
import { ItemMoves, useMeasureOnMove } from '../common/moveItems'
import { Segments } from '../common/Segments'
import { fadeInPicture, pressThumb } from '../common/thumbMotion'
import { TipIconButton } from '../common/TipIconButton'
import { currentLocale, t as tr, useLocale } from '../i18n'
import { fileSize, friendlyType } from '../media/fileLabels'
import { FileMenu } from '../media/FileMenu'
import { audioCover } from '../media/MediaThumb'
import { knownRatio, learnRatio, ratioKey } from './pictureRatios'
import { PresentationSlide } from './PresentationSlide'

const ReaderWaiting = () => (
  <div className="reader-loading-overlay">
    <LoadingMark />
  </div>
)
const Reader = loadable(async () => (await import('../reader/Reader')).Reader, ReaderWaiting)
const Tile = memo(
  function Tile({
    entry,
    tile,
    mode,
    playing,
    selected,
    open,
    select,
    ratio,
    picking,
    picked,
    pick,
    menu,
    openFolder,
    progress,
    suspended,
    onHover,
  }: {
    entry: MediaEntry
    tile: GalleryTile
    mode: GalleryMode
    playing: boolean
    selected: boolean
    open: (index: number) => void
    select: (index: number) => void
    ratio: (index: number, entry: MediaEntry, value: number) => void
    picking?: boolean
    picked?: boolean
    pick: (index: number, mode: 'toggle' | 'range') => void
    menu: (index: number, event: React.MouseEvent) => void
    openFolder?: (entry: MediaEntry) => void
    // R-405: how far a video was watched (0..1), drawn as a thin line.
    progress?: number
    // R-670: while a fullscreen viewer is open, defer unstarted thumbnail loads so background gallery work yields CPU/I/O.
    suspended?: boolean
    onHover?: (entry?: MediaEntry) => void
  }) {
    useLocale()

    const [error, setError] = useState(false)
    const [fallback, setFallback] = useState(false)
    const [visible, setVisible] = useState(false)
    const [cover, setCover] = useState<string>()
    // R-317: music shows its embedded cover; a file without one keeps the note icon.
    useEffect(() => {
      setCover(undefined)
      if (entry.kind !== 'audio') return
      let active = true
      void audioCover(entry.url).then((url) => active && setCover(url))
      return () => {
        active = false
      }
    }, [entry.kind, entry.url])
    const image = useRef<HTMLImageElement | null>(null)
    const wanted = useRef<string | undefined>(undefined)
    const loadedSrc = useRef<string | undefined>(undefined)
    const bindImage = useCallback((node: HTMLImageElement | null) => {
      const previous = image.current
      image.current = node
      if (previous && previous !== node) previous.removeAttribute('src')
      // StrictMode detaches and re-attaches the same node; React does not set the cleared src again.
      if (node && wanted.current && !node.getAttribute('src')) node.src = wanted.current
    }, [])
    const animated = entry.mime === 'image/gif'
    const animate = animated && playing && visible
    const source =
      animated && !animate && (!entry.thumb || fallback)
        ? undefined
        : animate || fallback
          ? entry.url
          : (entry.thumb ?? entry.url)
    const rawStill = entry.kind === 'image' ? source : (entry.thumb ?? cover)
    // Keep already-loaded thumbnails painted while suspended, but avoid starting new background thumbnail requests.
    const still = suspended && rawStill && loadedSrc.current !== rawStill ? undefined : rawStill
    wanted.current = still
    useEffect(() => {
      if (!animated) return
      const element = image.current?.closest('.gallery-tile')
      if (!element) return
      const observer = new IntersectionObserver(
        ([seen]) => {
          // Sliding in from the side (R-817) it is out of the panel for a moment; it need not start again.
          if (!seen.isIntersecting && element.closest('.gallery[data-sliding]')) return
          setVisible(seen.isIntersecting)
        },
        { root: element.closest('.folder-panel-body') }
      )
      observer.observe(element)
      return () => observer.disconnect()
    }, [animated])
    useEffect(() => {
      const node = image.current
      // An edited picture is still the old one here until its new one has loaded.
      if (loadedSrc.current && loadedSrc.current === wanted.current && node?.naturalHeight) {
        ratio(tile.index, entry, node.naturalWidth / node.naturalHeight)
      }
    }, [mode, entry, ratio, tile.index])
    const playable = ['audio', 'video'].includes(entry.kind)
    const supported = canPreviewMedia(entry)
    const location =
      !supported && openFolder ? (
        <TipIconButton
          label={tr('開啟所在資料夾')}
          className="media-file-location"
          variant="default"
          onClick={(event) => {
            event.stopPropagation()
            openFolder(entry)
          }}
        >
          <Icon name="folder-go" size={16} />
        </TipIconButton>
      ) : null
    const activate = (event: React.MouseEvent) => {
      if (picking && (event.ctrlKey || event.metaKey)) return pick(tile.index, 'toggle')
      if (picking && event.shiftKey) return pick(tile.index, 'range')
      if (!supported) return select(tile.index)
      // A click made with the keyboard counts no presses.
      pressThumb(event.detail > 0 && entry.kind !== 'audio' ? image.current : undefined)
      open(tile.index)
    }
    const thumbnail = (
      <button
        className="media-thumbnail"
        title={'sourcePath' in entry ? String(entry.sourcePath) + '/' + entry.name : entry.name}
        aria-label={
          'sourcePath' in entry ? String(entry.sourcePath) + '/' + entry.name : entry.name
        }
        aria-pressed={picking && playable ? !!picked : undefined}
        onClick={(event) => {
          event.stopPropagation()
          activate(event)
        }}
        onPointerEnter={entry.kind === 'image' && onHover ? () => onHover(entry) : undefined}
        onPointerLeave={entry.kind === 'image' && onHover ? () => onHover(undefined) : undefined}
      >
        <span className="thumbnail-image">
          {!supported && mode === 'list' ? (
            <Icon name="file" size={20} />
          ) : !supported ? (
            <span className="unsupported-file-info">
              <Icon name="file" size={28} />
              <small>{tr('不支援內建預覽')}</small>
              <small>
                {friendlyType(entry)} · {fileSize(entry.size)}
              </small>
            </span>
          ) : entry.kind !== 'image' && !still ? (
            <Icon
              name={entry.kind === 'audio' ? 'music' : entry.kind === 'video' ? 'video' : 'file'}
              size={36}
            />
          ) : !error ? (
            <img
              ref={bindImage}
              decoding="async"
              src={still}
              alt={entry.name}
              data-animated={animate || undefined}
              onLoad={(event) => {
                const node = event.currentTarget
                loadedSrc.current = still
                fadeInPicture(node, entry.thumb ?? entry.url)
                ratio(tile.index, entry, node.naturalWidth / node.naturalHeight)
              }}
              onError={() => {
                if (entry.kind === 'image' && !fallback && entry.thumb) setFallback(true)
                else setError(true)
              }}
            />
          ) : (
            <span>{tr('圖片無法載入，點擊檢視')}</span>
          )}
          {progress !== undefined && (
            <span className="video-progress" style={{ width: Math.round(progress * 100) + '%' }} />
          )}
        </span>
        <small>{entry.name}</small>
      </button>
    )
    const style = { left: tile.x, top: tile.y, width: tile.width, height: tile.height }
    return mode === 'list' ? (
      <div
        className={
          'gallery-tile image-file-row ' + (selected ? 'selected ' : '') + (picked ? 'picked' : '')
        }
        style={style}
        data-index={tile.index}
        data-media={mediaIdentity(entry)}
        onClick={activate}
        onContextMenu={(event) => menu(tile.index, event)}
      >
        {thumbnail}
        {location}
        <span title={entry.name}>
          {entry.name}
          {!supported && (
            <small className="unsupported-file-reason">
              {tr('不支援內建預覽')} · {friendlyType(entry)}
            </small>
          )}
        </span>
        <small>{new Date(entry.modified).toLocaleDateString(currentLocale())}</small>
        <small>{fileSize(entry.size)}</small>
      </div>
    ) : (
      <div
        className={'gallery-tile ' + (picked ? 'picked' : '')}
        style={style}
        data-index={tile.index}
        data-media={mediaIdentity(entry)}
        onContextMenu={(event) => menu(tile.index, event)}
      >
        {thumbnail}
        {location}
      </div>
    )
  },
  (before, after) =>
    before.open === after.open &&
    before.openFolder === after.openFolder &&
    before.progress === after.progress &&
    before.suspended === after.suspended &&
    before.onHover === after.onHover &&
    before.picking === after.picking &&
    before.pick === after.pick &&
    before.menu === after.menu &&
    before.entry === after.entry &&
    before.mode === after.mode &&
    before.playing === after.playing &&
    before.selected === after.selected &&
    before.picked === after.picked &&
    before.tile.index === after.tile.index &&
    before.tile.x === after.tile.x &&
    before.tile.y === after.tile.y &&
    before.tile.width === after.tile.width &&
    before.tile.height === after.tile.height
)

// The topmost tile that is in view from its upper edge.
const firstTile = (tiles: GalleryTile[], top: number, height: number) =>
  tiles.filter((tile) => tile.y >= top && tile.y < top + height).sort((a, b) => a.y - b.y)[0] as
    GalleryTile | undefined

export function Gallery({
  entries,
  manga,
  prefs,
  save,
  onReader,
  loading = false,
  hasMore = false,
  onLoadMore,
  totalCount,
  mixed = false,
  presentation,
  suspended = false,
  onOpen,
  onOpenFolder,
  onEnqueue,
  progress,
  groupBySource = false,
  sourceRoot,
  onSource,
  onClearFilter,
}: {
  entries: MediaEntry[]
  manga: boolean
  prefs?: ReadingPrefs
  save: (prefs: ReadingPrefs) => void
  onReader: (opened: boolean) => void
  loading?: boolean
  hasMore?: boolean
  onLoadMore?: () => void
  totalCount?: number
  mixed?: boolean
  presentation?: string
  suspended?: boolean
  onOpen?: (entry: MediaEntry, entries: MediaEntry[]) => void
  onOpenFolder?: (entry: MediaEntry) => void
  onEnqueue?: (entries: MediaEntry[]) => void
  progress?: (entry: MediaEntry) => number | undefined
  groupBySource?: boolean
  sourceRoot?: string
  onSource?: (id: string) => void
  // R-759: given only while a filter is on, so an empty list says which of the two it is.
  onClearFilter?: () => void
}) {
  useLocale()

  const [mode, setMode] = useState('masonry')
  const [reader, setReader] = useState<number>()
  const [selected, setSelected] = useState<number>()
  const [focused, setFocused] = useState(-1)
  const [version, setVersion] = useState(0)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<{ x: number; y: number; entry: MediaEntry }>()
  const [info, setInfo] = useState<MediaEntry>()
  const [view, setView] = useState({ top: 0, height: 700, width: 0 })
  const actualTop = useRef(0)
  const grid = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLElement | null>(null)
  const frame = useRef(0)
  const ratioFrame = useRef(0)
  const anchor = useRef<{ index: number; y: number; scrollTop: number } | undefined>(undefined)
  // R-778, R-817: the picture kept in place when the width or the presentation changed, until the user scrolls.
  const held = useRef<{ index: number; scrollTop: number } | undefined>(undefined)
  const focusNext = useRef<number | undefined>(undefined)
  // The picture looked at when the presentation changed, and where in the panel the list starts.
  const modeAnchor = useRef<{ index: number; origin: number } | undefined>(undefined)
  const pickAnchor = useRef<number | undefined>(undefined)
  const images = useMemo(
    () => entries.filter((entry) => (mixed ? entry.kind !== 'folder' : entry.kind === 'image')),
    [entries, mixed]
  )
  // R-669: preload the Reader chunk shortly after a gallery with images mounts so clicking a thumbnail never waits on chunk fetch.
  const hasImages = useMemo(() => images.some((entry) => entry.kind === 'image'), [images])
  useEffect(() => {
    if (!hasImages) return
    const timer = window.setTimeout(() => void Reader.preload(), 150)
    return () => window.clearTimeout(timer)
  }, [hasImages])
  // R-600: all items flow in one continuous virtualized stream without a page split.
  const items = images
  const ids = useMemo(() => images.map(mediaIdentity), [images])
  const kind: GalleryMode =
    manga || presentation === 'tiles'
      ? 'manga'
      : (presentation ?? mode) === 'list'
        ? 'list'
        : 'masonry'
  useEffect(() => {
    if (focused >= items.length) setFocused(-1)
  }, [items.length, focused])
  const ratioKeys = useMemo(() => items.map(ratioKey), [items])
  const pageRatios = useMemo(
    () =>
      new Map(
        items.flatMap((entry, index) => {
          const value =
            knownRatio(ratioKeys[index]) ?? (entry.kind !== 'image' ? 16 / 9 : undefined)
          return value ? [[index, value] as const] : []
        })
      ),
    // The other presentations only learn the shapes; the masonry takes them all when it comes.
    [items, ratioKeys, version, kind]
  )
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // R-790: the files the list holds, without those of a folded group: those fade out and what follows moves up.
  const order = useMemo(
    () =>
      groupBySource && collapsed.size
        ? ids.filter((_, index) => !collapsed.has((images[index] as OverviewEntry).rowId))
        : ids,
    [ids, images, collapsed, groupBySource]
  )
  const sourceGroups = useMemo(() => {
    const groups = new Map<
      string,
      { id: string; name: string; path: string; count: number; indices: number[] }
    >()
    const counts = new Map<string, number>()
    if (groupBySource) {
      for (const item of images) {
        const id = (item as OverviewEntry).rowId
        counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    }
    if (groupBySource) {
      items.forEach((item, index) => {
        const source = item as OverviewEntry
        const group = groups.get(source.rowId) ?? {
          id: source.rowId,
          name: source.folderName,
          path: source.sourcePath,
          count: counts.get(source.rowId) ?? 0,
          indices: [],
        }
        group.indices.push(index)
        groups.set(source.rowId, group)
      })
    }
    return [...groups.values()]
  }, [items, images, groupBySource])
  const layout = useMemo(
    () =>
      groupBySource
        ? groupedGalleryLayout(sourceGroups, view.width || 300, kind, pageRatios, collapsed)
        : { ...galleryLayout(items.length, view.width || 300, kind, pageRatios), headers: [] },
    [items.length, view.width, kind, pageRatios, sourceGroups, collapsed, groupBySource]
  )
  const current = useRef({ layout, view, kind, pageRatios })
  current.current = { layout, view, kind, pageRatios }
  const paging = useRef({ hasMore, loading, onLoadMore })
  paging.current = { hasMore, loading, onLoadMore }
  const maybeLoadMore = useCallback((root: HTMLElement) => {
    const { hasMore: more, loading: busy, onLoadMore: load } = paging.current
    if (more && !busy && load && root.scrollTop + root.clientHeight >= root.scrollHeight - 480) {
      load()
    }
  }, [])
  // The picture that stays in place when the layout changes: the one kept last, until the user scrolls, or the topmost.
  const tileToKeep = useCallback((tiles: GalleryTile[], top: number, height: number) => {
    const last = held.current
    const isStill = !!last && Math.abs(last.scrollTop - (scroll.current?.scrollTop ?? 0)) < 2
    const kept = isStill ? tiles.find((tile) => tile.index === last.index) : undefined
    return kept ?? firstTile(tiles, top, height)
  }, [])
  const measure = useCallback(() => {
    const element = grid.current
    const root = scroll.current
    if (!element || !root) return
    // R-601: skip relayout while the right panel width is actively being dragged; relayout once on release.
    if (root.closest<HTMLElement>('.content-panel-slot')?.dataset.resizing === 'true') return
    const bounds = element.getBoundingClientRect()
    const port = root.getBoundingClientRect()
    actualTop.current = port.top + root.clientTop - bounds.top
    const shown = current.current
    if (
      shown.view.width &&
      shown.view.width !== element.clientWidth &&
      actualTop.current > 0 &&
      !anchor.current
    ) {
      const tile = tileToKeep(shown.layout.tiles, actualTop.current, shown.view.height)
      if (tile) {
        anchor.current = { index: tile.index, y: tile.y, scrollTop: root.scrollTop }
        held.current = { index: tile.index, scrollTop: root.scrollTop }
      }
    }
    const next = {
      top: Math.floor(actualTop.current / 120) * 120,
      height: root.clientHeight,
      width: element.clientWidth,
    }
    setView((previous) =>
      previous.top === next.top && previous.height === next.height && previous.width === next.width
        ? previous
        : next
    )
    maybeLoadMore(root)
  }, [maybeLoadMore, tileToKeep])
  useMeasureOnMove(measure)
  useLayoutEffect(() => {
    const element = grid.current
    const root = element?.closest<HTMLElement>('.folder-panel-body')
    if (!element || !root) return
    scroll.current = root
    const slot = root.closest<HTMLElement>('.content-panel-slot')
    const previous = root.style.overflowAnchor
    const previousGutter = root.style.scrollbarGutter
    root.style.overflowAnchor = 'none'
    // The layout follows the measured width, and its height decides whether the scrollbar shows. Without a reserved
    // gutter a width near the edge flips the scrollbar on and off and the re-measure never settles (React #185).
    root.style.scrollbarGutter = 'stable'
    const update = () => {
      if (slot?.dataset.resizing === 'true') return
      if (anchor.current && Math.abs(root.scrollTop - anchor.current.scrollTop) > 1) {
        anchor.current = undefined
      }
      if (!frame.current) {
        frame.current = requestAnimationFrame(() => {
          frame.current = 0
          measure()
        })
      }
    }
    const observer = new ResizeObserver(update)
    const resizeEnd = slot
      ? new MutationObserver(() => {
          if (slot.dataset.resizing !== 'true') update()
        })
      : undefined
    root.addEventListener('scroll', update, { passive: true })
    observer.observe(root)
    observer.observe(element)
    resizeEnd?.observe(slot!, { attributes: true, attributeFilter: ['data-resizing'] })
    measure()
    return () => {
      root.removeEventListener('scroll', update)
      observer.disconnect()
      resizeEnd?.disconnect()
      cancelAnimationFrame(frame.current)
      cancelAnimationFrame(ratioFrame.current)
      root.style.overflowAnchor = previous
      root.style.scrollbarGutter = previousGutter
      scroll.current = null
      frame.current = 0
      ratioFrame.current = 0
    }
  }, [measure])
  useEffect(() => {
    const root = scroll.current
    if (!root || !hasMore || loading || !onLoadMore) return
    if (root.scrollTop + root.clientHeight >= root.scrollHeight - 480) onLoadMore()
  }, [hasMore, loading, onLoadMore, items.length, layout.height, view.height])
  useLayoutEffect(() => {
    const root = scroll.current
    if (!root) return
    const saved = anchor.current
    anchor.current = undefined
    if (saved) {
      const tile = layout.tiles.find((tile) => tile.index === saved.index)
      // Scrolled away in the meantime: it stays there. A list that got shorter also moves, to its new end.
      const isScrolled =
        Math.abs(root.scrollTop - saved.scrollTop) > 1 &&
        root.scrollTop < root.scrollHeight - root.clientHeight - 1
      if (tile && !isScrolled) root.scrollTop = saved.scrollTop + tile.y - saved.y
      if (held.current?.index === saved.index) held.current.scrollTop = root.scrollTop
    }
    if (modeAnchor.current !== undefined) {
      const tile = layout.tiles.find((tile) => tile.index === modeAnchor.current!.index)
      const origin = modeAnchor.current.origin
      modeAnchor.current = undefined
      if (tile) {
        root.scrollTop = origin + tile.y
        held.current = { index: tile.index, scrollTop: root.scrollTop }
      }
    }
    measure()
  }, [layout, measure])
  const reportRatio = useCallback((index: number, entry: MediaEntry, value: number) => {
    const state = current.current
    const known = learnRatio(ratioKey(entry), value)
    if (!known || state.kind !== 'masonry' || state.pageRatios.get(index) === known) return
    if (!anchor.current) {
      const visible = tileToKeep(state.layout.tiles, actualTop.current, state.view.height)
      if (visible) {
        anchor.current = {
          index: visible.index,
          y: visible.y,
          scrollTop: scroll.current?.scrollTop ?? 0,
        }
      }
    }
    if (!ratioFrame.current) {
      ratioFrame.current = requestAnimationFrame(() => {
        ratioFrame.current = 0
        setVersion((value) => value + 1)
      })
    }
  }, [])
  useLayoutEffect(() => {
    const index = focusNext.current
    if (index === undefined) return
    const button = grid.current?.querySelector<HTMLButtonElement>(
      `[data-index="${index}"] .media-thumbnail`
    )
    if (button) {
      focusNext.current = undefined
      button.focus({ preventScroll: true })
    }
  }, [view, focused, layout])
  useEffect(() => {
    onReader(reader !== undefined)
    return () => onReader(false)
  }, [reader, onReader])
  // R-801: the same functions on every render, so the tiles are not all drawn again with the page around them.
  const openActions = useRef({ onOpen, onOpenFolder })
  openActions.current = { onOpen, onOpenFolder }
  const open = useCallback(
    (index: number) => {
      if (!images[index] || !canPreviewMedia(images[index])) return
      const { onOpen } = openActions.current
      if (onOpen) onOpen(images[index], images)
      else setReader(index)
    },
    [images]
  )
  const openFolder = useCallback(
    (entry: MediaEntry) => openActions.current.onOpenFolder?.(entry),
    []
  )
  const select = useCallback((index: number) => {
    pickAnchor.current = index
    setSelected(index)
  }, [])
  const pick = useCallback(
    (index: number, mode: 'toggle' | 'range') => {
      if (!images[index]) return
      if (mode === 'range') {
        const from = pickAnchor.current ?? index
        setPicked(
          new Set(
            images
              .slice(Math.min(from, index), Math.max(from, index) + 1)
              .map((entry) => mediaIdentity(entry))
          )
        )
        return
      }
      pickAnchor.current = index
      setPicked((previous) => {
        const next = new Set(previous)
        const id = mediaIdentity(images[index])
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    },
    [images]
  )
  const openMenu = useCallback(
    (index: number, event: React.MouseEvent) => {
      const entry = images[index]
      if (!entry) return
      event.preventDefault()
      const box = event.currentTarget.getBoundingClientRect()
      if (['audio', 'video'].includes(entry.kind)) {
        pickAnchor.current ??= index
        setPicked((previous) =>
          previous.has(mediaIdentity(entry)) ? previous : new Set([mediaIdentity(entry)])
        )
      }
      setMenu({ x: event.clientX || box.left + 8, y: event.clientY || box.top + 8, entry })
    },
    [images]
  )
  const pickedFiles = useMemo(
    () =>
      images.filter(
        (entry) => ['audio', 'video'].includes(entry.kind) && picked.has(mediaIdentity(entry))
      ),
    [images, picked]
  )
  // R-670: 100 ms hover prewarm warms the Rust viewport cache + Chromium 15 s view_port HTTP cache before the click lands.
  const prewarmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const prewarmAbort = useRef<AbortController | undefined>(undefined)
  const prewarmUrl = useRef<string | undefined>(undefined)
  const viewerActive = suspended || reader !== undefined
  const viewerActiveRef = useRef(viewerActive)
  viewerActiveRef.current = viewerActive
  const hoverPrewarm = useCallback((entry?: MediaEntry) => {
    if (prewarmTimer.current) {
      clearTimeout(prewarmTimer.current)
      prewarmTimer.current = undefined
    }
    if (!entry || entry.kind !== 'image' || entry.mime === 'image/gif' || viewerActiveRef.current) {
      prewarmAbort.current?.abort()
      prewarmAbort.current = undefined
      prewarmUrl.current = undefined
      return
    }
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const url = viewerImageUrl(entry.url, entry.mime, { h: window.innerHeight * dpr })
    if (prewarmUrl.current === url) return
    prewarmTimer.current = setTimeout(() => {
      prewarmTimer.current = undefined
      if (viewerActiveRef.current) return
      prewarmAbort.current?.abort()
      const controller = new AbortController()
      prewarmAbort.current = controller
      prewarmUrl.current = url
      void fetch(url, { signal: controller.signal, priority: 'low' } as RequestInit)
        .then((response) => (response.ok ? response.arrayBuffer() : undefined))
        .catch(() => {})
    }, 100)
  }, [])
  useEffect(
    () => () => {
      if (prewarmTimer.current) clearTimeout(prewarmTimer.current)
      prewarmAbort.current?.abort()
    },
    []
  )
  // R-817: another presentation starts at the picture that is topmost now. While the list's start is in view the page
  // stays where it is, with the folder's details.
  const keepPlace = () => {
    const root = scroll.current
    const element = grid.current
    modeAnchor.current = undefined
    if (!root || !element) return
    const top =
      root.getBoundingClientRect().top + root.clientTop - element.getBoundingClientRect().top
    if (top <= 0) return
    const tile =
      tileToKeep(layout.tiles, top, root.clientHeight) ??
      layout.tiles.find((tile) => tile.y < top && tile.y + tile.height > top)
    if (tile) modeAnchor.current = { index: tile.index, origin: root.scrollTop - top }
  }
  const showsLoading = useSteadyLoading(loading)
  const tiles = galleryWindow(layout, view.top, view.height, 240, focused)
  const isEmpty = !images.length && !loading
  const emptyText = onClearFilter
    ? tr('沒有符合條件的檔案')
    : mixed
      ? tr('此資料夾沒有檔案')
      : tr('此資料夾沒有直接圖片。')
  return (
    <div className="gallery">
      {!isEmpty && (
        <Group justify="space-between" mb="sm">
          <strong>
            {!mixed && (
              <>
                {Math.max(images.length, hasMore && totalCount ? totalCount : 0)} {tr('張圖片')}
              </>
            )}
            {showsLoading && (
              <small className="gallery-loading" role="status">
                {tr('· 讀取中…')}
              </small>
            )}
          </strong>
          {!manga && !mixed && (
            <>
              <Segments
                label={tr('顯示方式')}
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'masonry', label: tr('瀑布流') },
                  { value: 'list', label: tr('列表') },
                ]}
              />
            </>
          )}
        </Group>
      )}
      {isEmpty && (
        <EmptyState
          icon={onClearFilter ? 'search' : mixed ? 'file' : 'image'}
          text={emptyText}
          action={
            onClearFilter && (
              <Button size="xs" variant="default" onClick={onClearFilter}>
                {tr('清除篩選')}
              </Button>
            )
          }
        />
      )}
      <div
        ref={grid}
        className={
          'virtual-gallery ' +
          (kind === 'list'
            ? 'image-file-list'
            : kind === 'manga'
              ? 'manga-gallery'
              : 'masonry-gallery')
        }
        style={{ height: layout.height }}
        onFocusCapture={(event) => {
          const tile = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
          if (tile) setFocused(Number(tile.dataset.index))
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && picked.size) {
            setPicked(new Set())
            return
          }
          if (event.altKey || event.ctrlKey || event.metaKey) return
          const tile = (event.target as HTMLElement).closest<HTMLElement>('[data-index]')
          if (!tile) return
          const index = Number(tile.dataset.index)
          const delta =
            event.key === 'ArrowLeft'
              ? -1
              : event.key === 'ArrowRight'
                ? 1
                : event.key === 'ArrowUp'
                  ? -layout.columns
                  : event.key === 'ArrowDown'
                    ? layout.columns
                    : 0
          const visible = layout.tiles.map((tile) => tile.index)
          const position = visible.indexOf(index)
          const next =
            event.key === 'Home'
              ? visible[0]
              : event.key === 'End'
                ? visible.at(-1)
                : visible[position + delta]
          if ((!delta && !['Home', 'End'].includes(event.key)) || next === undefined) return
          event.preventDefault()
          if (event.shiftKey && onEnqueue) {
            pickAnchor.current ??= index
            pick(next, 'range')
          }
          focusNext.current = next
          setFocused(next)
          const target = layout.tiles.find((tile) => tile.index === next)!
          const root = scroll.current
          if (root) root.scrollTop += target.y - actualTop.current
          if (event.key === 'End' && hasMore && !loading) onLoadMore?.()
          measure()
        }}
      >
        {/* While the list is still arriving, files find their places without travelling. */}
        <ItemMoves list={grid} order={order} of={loading ? String(entries.length) : ''} fades />
        <PresentationSlide grid={grid} mode={kind} leave={keepPlace} />
        {layout.headers
          .filter(
            (header) =>
              header.top + 40 >= view.top - 240 && header.top <= view.top + view.height + 240
          )
          .map((header) => {
            const group = sourceGroups.find((group) => group.id === header.id)!
            const relative = sourceRoot
              ? group.path.slice(sourceRoot.length).replace(/^[/\\]+/, '')
              : group.path
            return (
              <div
                className="gallery-source-header"
                key={'source/' + group.id}
                style={{ top: header.top }}
              >
                <Tooltip label={group.path} events={{ hover: true, focus: true, touch: false }}>
                  <button
                    aria-expanded={!collapsed.has(group.id)}
                    onClick={() =>
                      setCollapsed((previous) => {
                        const next = new Set(previous)
                        if (next.has(group.id)) next.delete(group.id)
                        else next.add(group.id)
                        return next
                      })
                    }
                  >
                    <FoldArrow open={!collapsed.has(group.id)} size={14} />
                    <span>
                      <strong>{group.name}</strong>
                      <small>{relative || group.name}</small>
                    </span>
                    <small>{group.count}</small>
                  </button>
                </Tooltip>
                {onSource && (
                  <Stack>
                    <TipIconButton
                      label={tr('前往此資料夾')}
                      variant="subtle"
                      size="sm"
                      aria-label={tr('前往資料夾 {0}', group.name)}
                      onClick={() => onSource(group.id)}
                    >
                      <Icon name="arrow-right" size={14} />
                    </TipIconButton>
                  </Stack>
                )}
              </div>
            )
          })}
        {view.width > 0 &&
          tiles.map((tile) => (
            <Tile
              key={mediaIdentity(items[tile.index])}
              entry={items[tile.index]}
              tile={tile}
              mode={kind}
              playing={!suspended && reader === undefined && items[tile.index].mime === 'image/gif'}
              selected={selected === tile.index}
              open={open}
              select={select}
              ratio={reportRatio}
              picking={!!onEnqueue}
              picked={picked.has(mediaIdentity(items[tile.index]))}
              pick={pick}
              menu={openMenu}
              openFolder={onOpenFolder && openFolder}
              progress={progress?.(items[tile.index])}
              suspended={viewerActive}
              onHover={hoverPrewarm}
            />
          ))}
      </div>
      {menu && (
        <FileMenu
          x={menu.x}
          y={menu.y}
          count={pickedFiles.length}
          onClose={() => setMenu(undefined)}
          onAdd={
            onEnqueue && pickedFiles.length
              ? () => {
                  onEnqueue(pickedFiles)
                  setPicked(new Set())
                  setMenu(undefined)
                }
              : undefined
          }
          onInfo={() => {
            setInfo(menu.entry)
            setMenu(undefined)
          }}
        />
      )}
      <Modal
        opened={!!info}
        onClose={() => setInfo(undefined)}
        title={info?.name}
        size="sm"
        zIndex="var(--layer-top)"
      >
        {info && (
          <dl className="file-info">
            <dt>{tr('類型')}</dt>
            <dd>{friendlyType(info)}</dd>
            <dt>{tr('大小')}</dt>
            <dd>{fileSize(info.size)}</dd>
            <dt>{tr('修改時間')}</dt>
            <dd>{new Date(info.modified).toLocaleString(currentLocale())}</dd>
            <dt>{tr('位置')}</dt>
            <dd>{'sourcePath' in info ? String(info.sourcePath) : tr('目前資料夾')}</dd>
            <dt>MIME</dt>
            <dd>{info.mime}</dd>
          </dl>
        )}
      </Modal>

      {reader !== undefined && (
        <Reader
          images={images}
          start={reader}
          // R-517: a picked picture opens there and only offers the saved page.
          resume={false}
          manga={manga}
          prefs={prefs}
          save={save}
          close={() => setReader(undefined)}
        />
      )}
    </div>
  )
}
