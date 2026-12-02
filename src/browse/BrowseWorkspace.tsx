import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

import {
  browserRows,
  columnValue,
  expandsOnOpen,
  folderBreadcrumbs,
  isWork,
  maxBrowseDepth,
  pathKey,
  type SortKey,
  sortRows,
  treeStructure,
} from '../../shared/browse'
import type {
  BrowseMode,
  BrowseState,
  ExplorerRequest,
  ExplorerResponse,
  OverviewEntry,
  ReadingPrefs,
} from '../../shared/explorer'
import { effectiveKind, type FolderKind, folderKinds } from '../../shared/kind'
import { editLayoutRules } from '../../shared/layoutRules'
import { cardChoice, cardPresets } from '../../shared/layouts'
import { isGameFolder } from '../../shared/media'
import type { FolderRow, Project, Request, Response } from '../../shared/model'
import type { FolderNavigation } from '../../shared/workspace'

import { Card } from '../cells/Card'
import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { FileOverview } from '../files/FileOverview'
import { playValue, usePlaytimes } from '../game/playtime'
import { currentLocale, t as tr, useLocale } from '../i18n'
import { BrowseNav } from './BrowseNav'
import { BrowsePanel } from './BrowsePanel'
import { BrowseToolbar, type CardLayoutTarget, type ViewAxis } from './BrowseToolbar'
import { FolderCards } from './FolderCards'
import { isLayoutWork, KindRowsContext, LayoutWorksContext } from './folderKind'
import { FolderMenu, type FolderMenuAt } from './FolderMenu'
import { FolderTable } from './FolderTable'
import { KindBatchBar } from './KindBatchBar'
import { LayoutConfig } from './LayoutConfig'
import { useCardSettings } from './useCardSettings'
import { useFolderMarks } from './useFolderMarks'
import { useTableColumns } from './useTableColumns'
import { useWarmThumbnails } from './useWarmThumbnails'
import { useWidthDrag } from './useWidthDrag'

import '../media/media-workspace.css'

const FolderPanel = lazy(() =>
  import('../panel/FolderPanel').then((m) => ({ default: m.FolderPanel }))
)
const HeadlessReaderContent = lazy(() =>
  import('../panel/FolderContent').then((m) => ({ default: m.FolderContent }))
)
const Tree = lazy(() => import('./TreeView'))
const initial: BrowseState = {
  mode: 'CARD',
  location: '',
  widths: { name: 200, path: 320, depth: 90 },
  panelWidth: 420,
  // R-533: a project starts with the list using the full width; a click on a folder slides the panel out.
  panelVisible: false,
}
// R-609: remembers each project's last known BrowseState across remounts so switching projects
// never flashes the default CARD view while workspace prefs reload asynchronously.
const browseCache = new Map<string, BrowseState>()

const anyShown = (selector: string) =>
  Array.from(document.querySelectorAll(selector)).some(
    (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
  )

type Act = (r: Request) => Promise<Response | undefined>
type Run = (r: ExplorerRequest) => Promise<ExplorerResponse | undefined>

interface Props {
  toolbarTarget: HTMLDivElement | null
  project: Project
  root: string
  rows: FolderRow[]
  sharedFolders: Set<string>
  structure: FolderRow[]
  busy: boolean
  selected?: string
  onSelect: (id: string) => boolean
  onClose: () => void
  act: Act
  run: Run
  onDirty: (v: boolean) => void
  // `rowId`: the folder the editor is opened for (its preview, R-460).
  edit: (category?: string, preset?: string, rowId?: string, createFor?: CardLayoutTarget) => void
  notify: (message: string) => void
  onOverlay: (v: boolean) => void
  // R-459: coming back from the layout editor: stay where the browser was, keeping the selected folder selected
  // without going into it.
  resume?: boolean
  onResumed?: () => void
}

// R-404: lets a folder's icon, badge and panel find the folder above it by path.
export function BrowseWorkspace(props: Props) {
  const all = props.structure.length ? props.structure : props.rows
  const kindRows = useMemo(() => new Map(all.map((r) => [pathKey(r.path), r])), [all])
  const works = useMemo(() => {
    const { children } = treeStructure(all)
    return new Map(all.map((r) => [r.rowId, isWork(r, children)]))
  }, [all])
  return (
    <KindRowsContext.Provider value={kindRows}>
      <LayoutWorksContext.Provider value={works}>
        <BrowseWorkspaceBody {...props} />
      </LayoutWorksContext.Provider>
    </KindRowsContext.Provider>
  )
}

const BROWSE_BATCH = 100

function BrowseWorkspaceBody({
  toolbarTarget,
  project,
  root,
  rows,
  sharedFolders,
  structure,
  busy,
  selected,
  onSelect,
  act,
  run,
  onDirty,
  edit,
  notify,
  onOverlay,
  resume,
  onResumed,
}: Props) {
  const locale = useLocale()
  const works = useContext(LayoutWorksContext)
  const [layoutsOpen, setLayoutsOpen] = useState(false)
  // R-409: the layout window opened from a folder's settings starts at that folder, on cards or the right panel.
  const [layoutsFrom, setLayoutsFrom] = useState<{ row: FolderRow; target: 'card' | 'panel' }>()

  const cachedBrowse = browseCache.get(project.projectId)
  const [browse, setBrowse] = useState<BrowseState>(() =>
    cachedBrowse
      ? resume
        ? cachedBrowse
        : { ...cachedBrowse, location: '', detailId: selected }
      : initial
  )
  const [readNext, setReadNext] = useState<{
    id: string
    immersive: boolean
    resume?: boolean
    settings?: ReadingPrefs
  }>()
  const [headlessRead, setHeadlessRead] = useState<{
    id: string
    immersive: boolean
    resume?: boolean
    settings?: ReadingPrefs
  }>()
  const [ready, setReady] = useState(false)
  const viewReady = ready || cachedBrowse !== undefined
  const [visibleCount, setVisibleCount] = useState(BROWSE_BATCH)
  const [highlight, setHighlight] = useState<string>()
  const [configId, setConfigId] = useState<string>()
  const [configDirty, setConfigDirty] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [filePreview, setFilePreview] = useState<OverviewEntry>()
  const [menu, setMenu] = useState<FolderMenuAt>()
  // Read at the time of a gesture; everything here is defined further down.
  const { marked, setMarked, gestures, cancelClear } = useFolderMarks(() => ({
    current,
    highlight,
    select: selectFolder,
    open: activate,
    openMenu: (rowId, x, y) => setMenu({ rowId, x, y }),
    clearSelection,
  }))
  const panelSlot = useRef<HTMLDivElement>(null)
  const panelToggle = useRef<HTMLButtonElement>(null)
  const panelBody = useRef<HTMLDivElement>(null)
  const [canReturnTop, setCanReturnTop] = useState(false)
  const navigation = useRef(0)
  const mounted = useRef(false)
  const workspaceRoot = useRef<HTMLDivElement>(null)
  const centerPane = useRef<HTMLElement>(null)
  const sideNavigation = useRef<(event: FolderNavigation) => void>(() => {})
  useEffect(() => window.desktop.onFolderNavigation((event) => sideNavigation.current(event)), [])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      navigation.current++
    }
  }, [])
  const [overviewScope, setOverviewScope] = useState<HTMLDivElement | null>(null)
  const [overviewTools, setOverviewTools] = useState<HTMLDivElement | null>(null)
  const [columnQuery, setColumnQuery] = useState('')
  const [configTab, setConfigTab] = useState('fields')
  const histories = useRef<Partial<Record<BrowseMode, { items: string[]; index: number }>>>({})
  const [, renderHistory] = useState(0)
  const scroll = useRef<HTMLDivElement>(null)
  const state = useRef(browse)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The dragged width is kept in the browse state and saved once the drag ends.
  const { resize, moveWidth, stopWidth } = useWidthDrag((id, width) =>
    persist(
      id === 'panel'
        ? { ...state.current, panelWidth: width }
        : { ...state.current, widths: { ...state.current.widths, [id]: width } }
    )
  )
  const all = structure.length ? structure : rows
  const rootRow = all.find((r) => pathKey(r.path) === pathKey(root))
  const detail = all.find((r) => r.rowId === selected)
  const config = all.find((r) => r.rowId === configId)
  const deepest = maxBrowseDepth(all)
  const { display, setDisplay, density, setDensity, liveList, cardSaveError, changedCard } =
    useCardSettings({ project, deepest, busy, act, mounted })
  const card = display
  state.current = browse
  useEffect(() => {
    let alive = true
    const startNav = navigation.current
    const startLocation = state.current.location
    window.desktop
      .workspace()
      .then((r) => {
        if (!alive) return
        for (const [id, value] of Object.entries(r.prefs.browse ?? {})) {
          browseCache.set(id, value)
        }
        const saved = r.prefs.browse?.[project.projectId] ?? initial
        const explicitTarget = selected ? all.find((r) => r.rowId === selected) : undefined
        const target = resume
          ? (all.find((r) => r.rowId === (selected ?? saved.detailId)) ?? rootRow)
          : (explicitTarget ?? rootRow)
        // If the user already navigated before workspace prefs finished loading, keep their live location/selection.
        const userActed =
          navigation.current !== startNav || state.current.location !== startLocation
        const next = userActed
          ? {
              ...saved,
              location: state.current.location,
              locations: undefined,
              detailId: state.current.detailId ?? target?.rowId,
              panelVisible: state.current.panelVisible ?? saved.panelVisible ?? false,
            }
          : {
              ...saved,
              // R-610: entering a project starts at ROOT unless returning from the layout editor (`resume`)
              // or jumping straight to a specific folder (`selected`, e.g. from search or problems).
              location: resume
                ? saved.location || ''
                : explicitTarget && pathKey(explicitTarget.path) !== pathKey(root)
                  ? explicitTarget.path
                  : '',
              locations: undefined,
              detailId: target?.rowId,
              panelVisible: saved.panelVisible ?? false,
            }
        setBrowse(next)
        state.current = next
        browseCache.set(project.projectId, next)
        if (!userActed) {
          const history = { items: [next.location], index: 0 }
          histories.current = { CARD: history, TABLE: history, TREE: history }
          setHighlight(target?.rowId)
          if (target?.record) onSelect(target.rowId)
        }
        setReady(true)
        if (resume) onResumed?.()
      })
      .catch((e) => {
        notify(String(e))
        setReady(true)
      })
    return () => {
      alive = false
      clearTimeout(timer.current)
    }
  }, [project.projectId])
  const persist = (next: BrowseState) => {
    state.current = next
    setBrowse(next)
    if (ready) {
      browseCache.set(project.projectId, next)
      void window.desktop
        .updateWorkspace({ action: 'browse', projectId: project.projectId, value: next })
        .catch((e) => notify(String(e)))
    }
  }
  const reportDirty = useCallback(
    (value: boolean) => {
      setConfigDirty(value)
      onDirty(value)
    },
    [onDirty]
  )
  useEffect(() => {
    onOverlay(!!configId)
    return () => onOverlay(false)
  }, [configId, onOverlay])
  useEffect(() => {
    setVisibleCount(BROWSE_BATCH)
  }, [browse.location, browse.mode, project.cardView, browse.sortKeys, browse.foldersFirst])
  useEffect(() => {
    if (ready) scroll.current?.scrollTo(0, browse.scrolls?.[browse.mode] ?? 0)
  }, [browse.mode, ready])
  useEffect(() => {
    if (ready && selected && selected !== state.current.detailId && !busy) void open(selected)
  }, [selected, ready, busy])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector('.reader,.mantine-Drawer-content,.mantine-Modal-content') &&
        expanded
      ) {
        e.preventDefault()
        if (hideAfterExpand.current || state.current.panelVisible === false) {
          clearCollapse()
          instantPanel()
        }
        setExpanded(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [expanded])
  const location =
    browse.location && all.some((r) => pathKey(r.path) === pathKey(browse.location))
      ? browse.location
      : ''
  const currentFolder = all.find((r) => pathKey(r.path) === pathKey(location || root))
  // Entering another folder replaces the list at once; a short fade keeps the swap from flashing.
  const shownLocation = useRef(location)
  useEffect(() => {
    if (shownLocation.current === location) return
    shownLocation.current = location
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      scroll.current?.animate([{ opacity: 0.35 }, { opacity: 1 }], {
        duration: 140,
        easing: 'ease-out',
      })
    }
  }, [location])
  const base = useMemo(
    () =>
      browserRows(
        all,
        { ...project, cardView: display, list: liveList },
        root,
        browse.mode,
        location
      ),
    [all, project, root, browse.mode, location, display, density]
  )
  const plays = usePlaytimes()
  // R-466: TREE nodes as cards, when chosen.
  const treeCards = useMemo(
    () =>
      browse.treeCards
        ? {
            project,
            isWork: (rowId: string) => isLayoutWork(works, rowId),
            card: (row: FolderRow, open: () => void) => (
              <Card project={project} row={row} open={open} />
            ),
          }
        : undefined,
    [browse.treeCards, project, works]
  )
  const valueOf = (row: FolderRow, id: string) =>
    id.startsWith('@') ? playValue(row, id, plays) : columnValue(project, row, id)
  // R-467: the sort keys and folders first are this project's saved browse choices (cards and table share them).
  const sortKeys = useMemo(() => browse.sortKeys ?? [], [browse.sortKeys])
  const foldersFirst = browse.foldersFirst !== false
  const setSort = (keys: SortKey[]) => {
    persist({ ...state.current, sortKeys: keys })
    setVisibleCount(BROWSE_BATCH)
  }
  const filtered = useMemo(
    () =>
      sortRows(
        base,
        sortKeys,
        currentLocale(),
        valueOf,
        foldersFirst ? (row) => !isLayoutWork(works, row.rowId) : undefined
      ),
    [base, sortKeys, foldersFirst, works, locale, project.cells, plays]
  )
  const current = filtered.slice(0, visibleCount)
  // R-505: the listed folders' pictures get their thumbnails while the window is idle.
  useWarmThumbnails(
    ready && !busy
      ? current.filter((r) => r.record && !r.readonly && !r.error).map((r) => r.rowId)
      : []
  )
  useEffect(() => {
    if (browse.mode !== 'CARD' || !ready || card.mode !== 'multi' || !selected) return
    const index = filtered.findIndex((r) => r.rowId === selected)
    if (index < 0) return
    setVisibleCount((count) =>
      index < count ? count : Math.ceil((index + 1) / BROWSE_BATCH) * BROWSE_BATCH
    )
    const frame = requestAnimationFrame(() =>
      scroll.current
        ?.querySelector<HTMLElement>('[data-row-id="' + selected + '"]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    )
    return () => cancelAnimationFrame(frame)
  }, [browse.mode, browse.location, ready, selected, filtered, card.mode])
  const history = histories.current[browse.mode] ?? { items: [location], index: 0 }
  const moveTo = (target: string) => {
    const mode = state.current.mode
    const h = histories.current[mode] ?? { items: [state.current.location], index: 0 }
    if (pathKey(target || root) !== pathKey(state.current.location || root)) {
      const items = [...h.items.slice(0, h.index + 1), target].slice(-100)
      const next = { items, index: items.length - 1 }
      histories.current = { CARD: next, TABLE: next, TREE: next }
      renderHistory((v) => v + 1)
    }
    persist({
      ...state.current,
      location: target,
      locations: undefined,
    })
  }
  // Entering a folder: the center moves there and the panel follows. Whether the panel is open stays the user's call.
  const open = async (id: string, fromHistory?: number, via?: string) => {
    // Entering wins over a pending "clear the selection" from a click on the selected folder.
    cancelClear()
    // A single click already started showing this folder in the panel; let that finish instead of dropping the double click.
    const pending = previewing.current
    if (pending) await pending
    const row = all.find((r) => r.rowId === id)
    if (!row || (busy && !pending) || draftBlocks(id, true)) return
    const operation = ++navigation.current
    const result = await run({ action: 'visit', rowId: id })
    if (
      !mounted.current ||
      operation !== navigation.current ||
      !result?.snapshot ||
      !onSelect(id)
    ) {
      return
    }
    setFilePreview(undefined)
    setHighlight(id)
    persist({
      ...state.current,
      detailId: id,
    })
    {
      if (fromHistory !== undefined) {
        const next = { ...history, index: fromHistory }
        histories.current = { CARD: next, TABLE: next, TREE: next }
        renderHistory((v) => v + 1)
        persist({
          ...state.current,
          location: row.path,
          locations: undefined,
        })
      } else {
        // Entering from the panel's subfolder list: the previewed folder goes into the history first, so Back returns to it.
        if (via) moveTo(via)
        moveTo(row.path)
      }
    }
  }
  // A single click shows that folder in the right panel at once, without entering it: the center stays where it is.
  const previewing = useRef<Promise<void> | undefined>(undefined)
  // R-255: the folder after the shown one in the current list and order, if it can be read.
  const detailAt = detail ? filtered.findIndex((row) => row.rowId === detail.rowId) : -1
  const following = detailAt >= 0 ? filtered[detailAt + 1] : undefined
  const nextBook =
    following?.record && !following.error && !following.stopped && !following.readonly
      ? following
      : undefined
  // The folder to open straight into reading is only good for the switch it was asked for.
  useEffect(() => {
    setReadNext((current) => (current && current.id === detail?.rowId ? current : undefined))
  }, [detail?.rowId])
  // Returns false when the switch was not started (nothing to wait for).
  const previewDetail = (id: string) => {
    const target = all.find((r) => r.rowId === id)
    if (!ready || !target || id === state.current.detailId) return false
    // A folder that can be visited as-is is shown at once; the visit (which refreshes its record) runs behind it.
    // Anything that might be refused (no record, protected, broken) still waits for the answer.
    const healthy = !!target.record && !target.error && !target.stopped && !target.readonly
    if (!healthy && busy) return false
    if (draftBlocks(id, false)) return false
    const operation = ++navigation.current
    const task = (async () => {
      if (healthy) {
        const previous = state.current.detailId
        if (!onSelect(id)) return
        setFilePreview(undefined)
        persist({ ...state.current, detailId: id })
        // Another request in flight means the visit is skipped (not refused), so only an idle refusal is undone.
        const idle = !busy
        const result = await run({ action: 'visit', rowId: id })
        if (
          idle &&
          !result?.snapshot &&
          mounted.current &&
          operation === navigation.current &&
          previous &&
          state.current.detailId === id
        ) {
          // The visit was refused (for example the record is gone on disk): go back to what was shown.
          onSelect(previous)
          persist({ ...state.current, detailId: previous })
        }
        return
      }
      const result = await run({ action: 'visit', rowId: id })
      if (
        !mounted.current ||
        operation !== navigation.current ||
        !result?.snapshot ||
        !onSelect(id)
      ) {
        return
      }
      setFilePreview(undefined)
      persist({ ...state.current, detailId: id })
    })()
    previewing.current = task
    void task.finally(() => {
      if (previewing.current === task) previewing.current = undefined
    })
    return true
  }
  // The panel always shows what is selected; when it is hidden nothing loads until it is opened.
  useEffect(() => {
    if (highlight && browse.panelVisible !== false) previewDetail(highlight)
  }, [highlight, browse.panelVisible])
  // R-533: a click on a folder shows it in the panel, sliding the panel out unless the user closed it themselves.
  const selectFolder = (id: string) => {
    setHighlight(id)
    if (ready && state.current.panelVisible === false && state.current.panelAuto !== false) {
      persist({ ...state.current, panelVisible: true })
    }
  }
  // R-534 / R-566: opening a work folder shows its details full width instead of entering an empty or auxiliary
  // subfolder list. Folders that may be refused go the usual way, with its notices.
  const children = useMemo(() => treeStructure(all).children, [all])
  const hideAfterExpand = useRef(false)
  const [collapsing, setCollapsing] = useState(false)
  const [panelSlide, setPanelSlide] = useState<'in' | 'out'>()
  const instantFrame = useRef<number | undefined>(undefined)
  const collapseTimer = useRef<number | undefined>(undefined)
  const slideTimer = useRef<number | undefined>(undefined)
  const clearSlide = () => {
    if (slideTimer.current !== undefined) {
      window.clearTimeout(slideTimer.current)
      slideTimer.current = undefined
    }
    setPanelSlide(undefined)
  }
  const clearCollapse = () => {
    if (collapseTimer.current !== undefined) {
      window.clearTimeout(collapseTimer.current)
      collapseTimer.current = undefined
    }
    setCollapsing(false)
  }
  const instantPanel = () => {
    const slot = panelSlot.current
    if (!slot) return
    slot.dataset.instant = 'true'
    if (instantFrame.current !== undefined) cancelAnimationFrame(instantFrame.current)
    instantFrame.current = requestAnimationFrame(() => {
      instantFrame.current = requestAnimationFrame(() => {
        instantFrame.current = undefined
        delete panelSlot.current?.dataset.instant
      })
    })
  }
  useEffect(
    () => () => {
      if (instantFrame.current !== undefined) cancelAnimationFrame(instantFrame.current)
      if (collapseTimer.current !== undefined) window.clearTimeout(collapseTimer.current)
      if (slideTimer.current !== undefined) window.clearTimeout(slideTimer.current)
    },
    []
  )
  const activate = (id: string) => {
    const row = all.find((r) => r.rowId === id)
    const healthy = !!row?.record && !row.error && !row.stopped && !row.readonly
    const inWorksView =
      state.current.contentMode !== 'files' && state.current.mode === 'CARD' && !!display.works
    if (!row || !healthy || !expandsOnOpen(row, children, inWorksView)) {
      void open(id)
      return
    }
    cancelClear()
    const closed = state.current.panelVisible === false
    hideAfterExpand.current = closed
    // R-613: double-clicking into a work enters full-width immediately without a width transition.
    clearCollapse()
    clearSlide()
    instantPanel()
    setHighlight(id)
    persist({ ...state.current, panelVisible: true })
    setExpanded(true)
  }
  // R-537: Back goes one layer at a time: out of the full-width details (once the steps taken inside them are
  // retraced), then through the history. Leaving them puts the list back as it was: its scroll, and the panel
  // closed again when opening a work had opened it.
  const expandedAt = useRef(0)
  const wasExpanded = useRef(false)
  useLayoutEffect(() => {
    if (centerPane.current) centerPane.current.inert = expanded
    if (expanded) {
      clearCollapse()
      expandedAt.current = histories.current[state.current.mode]?.index ?? 0
    } else if (wasExpanded.current) {
      if (hideAfterExpand.current || state.current.panelVisible === false) {
        clearCollapse()
        instantPanel()
        if (hideAfterExpand.current) persist({ ...state.current, panelVisible: false })
      } else if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setCollapsing(true)
        if (collapseTimer.current !== undefined) window.clearTimeout(collapseTimer.current)
        collapseTimer.current = window.setTimeout(() => {
          collapseTimer.current = undefined
          setCollapsing(false)
        }, 240)
      }
      scroll.current?.scrollTo(0, state.current.scrolls?.[state.current.mode] ?? 0)
    }
    hideAfterExpand.current &&= expanded
    wasExpanded.current = expanded
  }, [expanded])
  const toggleExpanded = () => {
    if (expanded) hideAfterExpand.current = false
    setExpanded((v) => !v)
  }
  const back = () => {
    if (expanded && history.index <= expandedAt.current) {
      if (hideAfterExpand.current || state.current.panelVisible === false) {
        clearCollapse()
        instantPanel()
      }
      setExpanded(false)
    } else navHistory(-1)
  }
  // R-537: while a reader or player fills the view, the mouse's Back button does what Esc does there (leaving
  // immersive reading first, then the reader).
  const backInViewer = () => {
    if (!anyShown('.reader,.media-viewer-shell,.document-viewer')) return false
    if (
      !anyShown(
        '.mantine-Drawer-content,.mantine-Modal-content,.mantine-Menu-dropdown,.mantine-Select-dropdown,.mantine-Popover-dropdown'
      )
    ) {
      const focused =
        document.activeElement instanceof HTMLElement ? document.activeElement : document.body
      focused.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    }
    return true
  }
  // Unsaved folder settings are never dropped silently: switching waits for an answer shown in the panel.
  const [switching, setSwitching] = useState<{ id: string; enter: boolean }>()
  const draftBlocks = (id: string, enter: boolean) => {
    if (discardOnce.current) {
      discardOnce.current = false
      return false
    }
    if (!configDirty || !configId || id === configId) return false
    setSwitching({ id, enter })
    return true
  }
  useEffect(() => {
    if (!configDirty) setSwitching(undefined)
  }, [configDirty])
  const discardOnce = useRef(false)
  const switchDiscard = () => {
    const target = switching
    if (!target) return
    setSwitching(undefined)
    discardOnce.current = true
    setConfigDirty(false)
    onDirty(false)
    if (target.enter) void open(target.id)
    else previewDetail(target.id)
  }
  const switchStay = () => {
    setSwitching(undefined)
    if (configId) setHighlight(configId)
  }
  // With nothing selected the panel shows the folder the path bar is on.
  const clearSelection = () => {
    setHighlight(undefined)
    if (currentFolder && currentFolder.rowId !== state.current.detailId) {
      previewDetail(currentFolder.rowId)
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || expanded || !(highlight || marked.length)) return
      // Closed selects keep an invisible dropdown in the page, so only visible overlays count.
      const overlayOpen = Array.from(
        document.querySelectorAll(
          '.reader,.mantine-Drawer-content,.mantine-Modal-content,[role="dialog"],.mantine-Menu-dropdown,.mantine-Popover-dropdown'
        )
      ).some(
        (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
      )
      if (
        overlayOpen ||
        (e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable="true"]')
      ) {
        return
      }
      e.preventDefault()
      if (marked.length) setMarked([])
      else clearSelection()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const previewFile = async (entry: OverviewEntry) => {
    if (busy) return
    const operation = ++navigation.current
    const result = await run({ action: 'visit', rowId: entry.rowId })
    if (
      !mounted.current ||
      operation !== navigation.current ||
      !result?.snapshot ||
      !onSelect(entry.rowId)
    ) {
      return
    }
    setFilePreview(entry)
    persist({ ...state.current, detailId: entry.rowId, panelVisible: true })
  }
  const navHistory = (delta: number) => {
    if (
      !ready ||
      busy ||
      Array.from(
        document.querySelectorAll(
          '.reader,.media-viewer-shell,.document-viewer,.mantine-Drawer-content,.mantine-Modal-content,.mantine-Menu-dropdown,.mantine-Select-dropdown,[role="dialog"]'
        )
      ).some(
        (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
      )
    ) {
      return
    }
    const i = history.index + delta
    if (i < 0 || i >= history.items.length) return
    const target = all.find((r) => pathKey(r.path) === pathKey(history.items[i] || root))
    if (target) void open(target.rowId, i)
  }
  sideNavigation.current = (event) => {
    if (
      !Number.isFinite(event.x) ||
      !Number.isFinite(event.y) ||
      (event.delta !== -1 && event.delta !== 1)
    ) {
      return
    }
    if (event.delta === -1 && backInViewer()) return
    const target = document.elementFromPoint(event.x, event.y)
    if (target && workspaceRoot.current?.contains(target)) {
      if (event.delta === -1) back()
      else navHistory(1)
    }
  }
  const openConfig = (id: string, tab = 'fields') => {
    if (configDirty && id !== configId && !window.confirm(tr('放棄尚未保存的資料夾設定？'))) return
    setHighlight(id)
    setConfigTab(tab)
    setConfigId(id)
    if (state.current.panelVisible === false) persist({ ...state.current, panelVisible: true })
  }
  const closeConfig = () => {
    if (!configDirty || window.confirm(tr('放棄尚未保存的資料夾設定？'))) setConfigId(undefined)
  }
  // The settings tab belongs to the folder shown in the panel: follow it when another folder is opened.
  useEffect(() => {
    if (!configId || !detail || detail.rowId === configId || configDirty) return
    setConfigId(detail.rowId)
  }, [detail?.rowId])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        event.key === 'Enter' &&
        !event.isComposing &&
        !event.repeat &&
        currentFolder &&
        !busy &&
        !document.querySelector('.reader,.mantine-Drawer-content,.mantine-Modal-content') &&
        !(event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable="true"]')
      ) {
        event.preventDefault()
        openConfig(currentFolder.rowId)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [currentFolder?.rowId, busy, configDirty])
  const child = (name: string) => {
    if (!detail) return
    const next = all.find((r) => pathKey(r.path) === pathKey(detail.path + '/' + name))
    if (next) void open(next.rowId, undefined, detail.path)
    else {
      notify(
        detail.boundary
          ? tr('這是遊戲裡面的資料夾，受保護，不能加資訊')
          : tr('此資料夾尚未建立資料，請先明確重新掃描')
      )
    }
  }
  const {
    orderedColumns,
    columns,
    dragColumn,
    setDragColumn,
    draggingColumn,
    columnDrop,
    setColumnDrop,
    droppedColumn,
    reorderColumn,
    endColumnDrag,
  } = useTableColumns({
    project,
    browse,
    busy,
    saveOrder: (columnOrder) => persist({ ...state.current, columnOrder }),
    games: all.some(isGameFolder),
    books: all.some((row) => !!row.record?.details?.novels),
  })
  const crumbs = folderBreadcrumbs(all, root, currentFolder?.path ?? root)
  const overviewRoot = currentFolder ?? rootRow
  const folderMode = browse.contentMode !== 'files'
  const panelOpen = !!detail && browse.panelVisible !== false
  const settingsBody = config && (
    <Suspense fallback={<p>{tr('載入設定…')}</p>}>
      <FolderPanel
        key={config.rowId}
        initialTab={configTab}
        row={config}
        shared={!!config.record && sharedFolders.has(config.record.folderId)}
        project={project}
        busy={busy}
        act={act}
        run={run}
        onDirty={reportDirty}
        // R-460: the card layout this folder shows, with its data in the preview.
        onEditLayout={() =>
          config
            ? edit(
                undefined,
                cardChoice(project, config, isLayoutWork(works, config.rowId)).id,
                config.rowId
              )
            : edit()
        }
        onLayoutConfig={(target) => {
          setLayoutsFrom({ row: config, target })
          setLayoutsOpen(true)
        }}
      />
    </Suspense>
  )
  useEffect(() => {
    const body = panelBody.current
    setCanReturnTop(false)
    if (!body || !panelOpen) return
    const update = () => setCanReturnTop(body.scrollTop > 0)
    const resize = new ResizeObserver(update)
    const mutation = new MutationObserver(update)
    resize.observe(body)
    mutation.observe(body, { childList: true, subtree: true, attributes: true })
    body.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      resize.disconnect()
      mutation.disconnect()
      body.removeEventListener('scroll', update)
    }
  }, [panelOpen, detail?.rowId, filePreview?.id])
  const prevPanelOpen = useRef(panelOpen)
  useLayoutEffect(() => {
    const slot = panelSlot.current
    if (!slot) return
    if (!panelOpen && slot.contains(document.activeElement)) panelToggle.current?.focus()
    slot.inert = !panelOpen
    if (prevPanelOpen.current !== panelOpen) {
      prevPanelOpen.current = panelOpen
      if (slideTimer.current !== undefined) {
        window.clearTimeout(slideTimer.current)
        slideTimer.current = undefined
      }
      // R-602: slide the panel as a GPU-composited overlay during open/close, then dock side-by-side once settled
      // so the center card grid reflows at most once instead of every frame.
      if (
        !slot.dataset.instant &&
        !expanded &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        setPanelSlide(panelOpen ? 'in' : 'out')
        slideTimer.current = window.setTimeout(() => {
          slideTimer.current = undefined
          setPanelSlide(undefined)
        }, 200)
      } else {
        setPanelSlide(undefined)
      }
    }
  }, [panelOpen, expanded])
  // R-379: the panel a project opens with is simply there. The workspace is built anew for each project and its
  // saved folder arrives a moment later, so the panel used to slide shut and open again on every project change.
  // Only opening or closing it afterwards slides.
  useLayoutEffect(() => {
    if (panelSlot.current) panelSlot.current.dataset.instant = 'true'
  }, [])
  useEffect(() => {
    if (!ready) return
    const timer = setTimeout(() => delete panelSlot.current?.dataset.instant, 600)
    return () => clearTimeout(timer)
  }, [ready])
  // R-603: work kinds present anywhere in this project, in canonical kind order.
  const presentKinds = useMemo(() => {
    const found = new Set<FolderKind>()
    for (const row of all) {
      if (row.depth <= 1 || !isLayoutWork(works, row.rowId)) continue
      found.add(effectiveKind(row, row.contents))
    }
    return folderKinds.filter((k) => found.has(k))
  }, [all, works])
  const previewForKind = (kind?: FolderKind, presetId?: string) => {
    if (kind) {
      const matchKind = (row: FolderRow) =>
        isLayoutWork(works, row.rowId) && effectiveKind(row, row.contents) === kind
      const sample = filtered.find(matchKind) ?? all.find(matchKind)
      if (sample) return sample.rowId
    }
    if (presetId) {
      const matchPreset = (row: FolderRow) =>
        cardChoice(project, row, isLayoutWork(works, row.rowId)).id === presetId
      if (currentFolder && matchPreset(currentFolder)) return currentFolder.rowId
      const sample = filtered.find(matchPreset) ?? all.find(matchPreset)
      if (sample) return sample.rowId
    }
    return currentFolder?.rowId
  }
  const editLayout = (id: string, kind?: FolderKind) =>
    edit(undefined, id, previewForKind(kind, id))
  const setKindLayout = (kind: FolderKind, id?: string) => {
    const next = editLayoutRules(project, (rules) => {
      const types = { ...rules.card.types }
      if (id) types[kind] = id
      else delete types[kind]
      rules.card.types = types
    })
    void act({ action: 'saveProject', project: next })
  }
  const setDefaultLayout = (id: string) => {
    const preset = cardPresets(project).find((p) => p.id === id)
    if (!preset) return
    void act({
      action: 'saveProject',
      project: { ...project, activeLayoutId: preset.id, cells: preset.cells },
    })
  }
  const createLayout = (target: CardLayoutTarget) => {
    const sampleRowId = 'kind' in target ? previewForKind(target.kind) : currentFolder?.rowId
    edit(undefined, undefined, sampleRowId, target)
  }
  const switchMode = async (mode: BrowseMode) => {
    if (busy || !ready) return
    if (highlight && highlight !== state.current.detailId) {
      const row = all.find((r) => r.rowId === highlight)
      const result = await run({ action: 'visit', rowId: highlight })
      if (!row || !result?.snapshot || !onSelect(highlight)) return
      moveTo(row.path)
      persist({ ...state.current, detailId: highlight })
    }
    persist({ ...state.current, mode, locations: undefined })
    renderHistory((v) => v + 1)
  }
  const showPanelFor = (id: string) => {
    setHighlight(id)
    persist({ ...state.current, panelVisible: true, panelAuto: undefined })
  }
  // The files view lists what is under the folder shown in the path bar. Switching to it from a selected folder
  // goes there first, so both views always describe the same place.
  const switchContent = async (value: 'folders' | 'files') => {
    setFilePreview(undefined)
    if (value === 'files' && highlight && highlight !== currentFolder?.rowId) await open(highlight)
    persist({
      ...state.current,
      contentMode: value,
      filePresentation: state.current.filePresentation ?? 'tiles',
      fileScope: state.current.fileScope ?? 'descendants',
    })
  }
  // R-536: single view axis uniting folder/file switch with step-by-step / all-works.
  const viewAxis: ViewAxis = !folderMode
    ? 'files'
    : browse.mode === 'CARD' && display.works
      ? 'works'
      : 'step'
  const switchView = async (value: ViewAxis) => {
    if (value === 'files') {
      await switchContent('files')
      return
    }
    if (!folderMode) await switchContent('folders')
    if (value === 'works') {
      if (state.current.mode !== 'CARD') await switchMode('CARD')
      if (!display.works) {
        setDisplay({ mode: 'multi', level: 'all', works: true })
        changedCard()
      }
    } else if (display.works) {
      setDisplay({ mode: 'single', level: 1, works: false })
      changedCard()
    }
  }
  // R-572, R-615: clicking a card's "繼續閱讀 / 開始閱讀" button opens the reader directly without
  // pushing the center browse location; when the right panel is closed it stays closed.
  useEffect(() => {
    const onCardRead = (event: Event) => {
      const rowId = (event as CustomEvent<{ rowId?: string }>).detail?.rowId
      if (!rowId) return
      cancelClear()
      setHighlight(rowId)
      if (state.current.panelVisible === false) {
        setHeadlessRead({ id: rowId, immersive: false, resume: true })
        return
      }
      setReadNext({ id: rowId, immersive: false, resume: true })
      if (state.current.detailId !== rowId) {
        previewDetail(rowId)
      }
    }
    window.addEventListener('morph:card-read', onCardRead)
    return () => window.removeEventListener('morph:card-read', onCardRead)
  }, [previewDetail])
  // opening does not wait for it.
  const preloadPanel = () => {
    void import('../panel/FolderContent')
    void import('../panel/FolderPanel')
  }
  useEffect(() => {
    const timer = window.setTimeout(preloadPanel, 1200)
    return () => window.clearTimeout(timer)
  }, [])
  // Closing the panel with its button or X is remembered: clicks then only select until it is opened again (R-533).
  // R-563: derive toggle from actual panelOpen and fall back to currentFolder/rootRow if selection was cleared.
  const togglePanel = () => {
    if (panelSlot.current?.contains(document.activeElement)) panelToggle.current?.focus()
    if (expanded) {
      clearCollapse()
      instantPanel()
    }
    setExpanded(false)
    const opening = !panelOpen
    if (opening && !detail) {
      const fallback = currentFolder ?? rootRow
      if (fallback) onSelect(fallback.rowId)
    }
    persist({ ...state.current, panelVisible: opening, panelAuto: opening ? undefined : false })
  }
  // The dimmed list beside the overlay panel in a narrow window: a click there only puts the panel away.
  const closePanel = () => {
    if (panelSlot.current?.contains(document.activeElement)) panelToggle.current?.focus()
    if (expanded) {
      clearCollapse()
      instantPanel()
    }
    setExpanded(false)
    persist({ ...state.current, panelVisible: false })
  }
  const menuRow = menu && all.find((r) => r.rowId === menu.rowId)
  return (
    <div
      ref={workspaceRoot}
      className={
        'project-workspace' +
        (expanded ? ' content-expanded' : collapsing ? ' content-collapsing' : '')
      }
      style={{ '--panel-width': browse.panelWidth + 'px' } as React.CSSProperties}
    >
      {toolbarTarget &&
        createPortal(
          <TipIconButton
            label={panelOpen ? tr('隱藏詳情內容') : tr('顯示詳情內容')}
            ref={panelToggle}
            variant="subtle"
            color="gray"
            aria-label={tr('切換詳情內容')}
            onMouseEnter={preloadPanel}
            aria-pressed={panelOpen}
            disabled={!ready}
            onClick={togglePanel}
          >
            <Icon name="panel-right" size={20} />
          </TipIconButton>,
          toolbarTarget
        )}
      <LayoutConfig
        opened={layoutsOpen}
        close={() => {
          setLayoutsOpen(false)
          setLayoutsFrom(undefined)
        }}
        project={project}
        rows={all}
        start={layoutsFrom?.row ?? currentFolder}
        initialTarget={layoutsFrom?.target}
        editPanel={(kind, preset, rowId) => edit(kind, preset, rowId)}
        editCard={(preset, rowId) => edit(undefined, preset, rowId)}
        busy={busy}
        save={async (next) => !!(await act({ action: 'saveProject', project: next }))}
      />
      <section
        ref={centerPane}
        className="center-pane"
        aria-label={tr('資料夾瀏覽區')}
        aria-hidden={expanded || undefined}
      >
        {/* R-578: one toolbar row at every width; the path sits in it and shortens itself (BrowseNav). */}
        <BrowseToolbar
          nav={
            <BrowseNav
              ready={ready}
              busy={busy}
              history={history}
              navHistory={navHistory}
              crumbs={crumbs}
              title={location || root}
              open={(id) => void open(id)}
              openConfig={openConfig}
              summary={
                folderMode
                  ? filtered.length +
                    ' ' +
                    tr('筆') +
                    (browse.mode === 'CARD' && card.works && card.level !== 'all'
                      ? ' · ' + tr('最多 {0} 層', card.level)
                      : '')
                  : undefined
              }
            />
          }
          browse={browse}
          busy={busy}
          cardSaveError={cardSaveError}
          changedCard={changedCard}
          columnQuery={columnQuery}
          currentFolder={currentFolder}
          deepest={deepest}
          density={density}
          display={display}
          folderMode={folderMode}
          viewAxis={viewAxis}
          switchView={(value) => void switchView(value)}
          openConfig={openConfig}
          orderedColumns={orderedColumns}
          persist={persist}
          presentKinds={presentKinds}
          editLayout={editLayout}
          setKindLayout={setKindLayout}
          setDefaultLayout={setDefaultLayout}
          createLayout={createLayout}
          openLayouts={() => setLayoutsOpen(true)}
          project={project}
          ready={ready}
          setColumnQuery={setColumnQuery}
          setDensity={setDensity}
          setDisplay={setDisplay}
          setOverviewTools={setOverviewTools}
          setOverviewScope={setOverviewScope}
          state={state}
          switchMode={switchMode}
        />
        <div
          className="browse-main"
          ref={scroll}
          onScroll={(e) => {
            const el = e.currentTarget
            if (
              folderMode &&
              browse.mode !== 'TREE' &&
              filtered.length > visibleCount &&
              el.scrollTop + el.clientHeight >= el.scrollHeight - 320
            ) {
              setVisibleCount((count) => Math.min(filtered.length, count + BROWSE_BATCH))
            }
            state.current = {
              ...state.current,
              scrolls: { ...state.current.scrolls, [browse.mode]: el.scrollTop },
            }
            clearTimeout(timer.current)
            timer.current = setTimeout(() => persist(state.current), 400)
          }}
        >
          {folderMode && marked.length > 0 && (
            <KindBatchBar
              rows={all.filter((r) => marked.includes(r.rowId))}
              busy={busy}
              run={run}
              clear={() => setMarked([])}
            />
          )}
          {!viewReady ? null : !folderMode && overviewRoot ? (
            <FileOverview
              toolbarTarget={overviewTools}
              scopeTarget={overviewScope}
              root={overviewRoot}
              scope={browse.fileScope ?? 'descendants'}
              presentation={browse.filePresentation ?? 'tiles'}
              busy={busy}
              change={(scope, presentation) => {
                setFilePreview(undefined)
                persist({ ...state.current, fileScope: scope, filePresentation: presentation })
              }}
              chooseRoot={(id) => void open(id)}
              open={(entry) => void previewFile(entry)}
              rows={all}
              project={project}
            />
          ) : browse.mode === 'TREE' ? (
            <Suspense fallback={<p>{tr('載入樹狀圖…')}</p>}>
              <Tree
                rows={base}
                selected={highlight}
                focusId={location ? currentFolder?.rowId : undefined}
                onSelect={selectFolder}
                onOpen={activate}
                onMenu={(rowId, x, y) => setMenu({ rowId, x, y })}
                collapsed={browse.treeCollapsed}
                onCollapsed={(treeCollapsed) => persist({ ...state.current, treeCollapsed })}
                viewport={browse.viewport}
                save={(viewport) => persist({ ...state.current, viewport })}
                cards={treeCards}
              />
            </Suspense>
          ) : browse.mode === 'TABLE' ? (
            <FolderTable
              columns={columns}
              rows={current}
              sort={sortKeys}
              setSort={setSort}
              browse={browse}
              busy={busy}
              dragColumn={dragColumn}
              draggingColumn={draggingColumn}
              valueOf={valueOf}
              labelsOf={(id) =>
                project.fieldBindings.find(
                  (field) =>
                    field.attributeId === id ||
                    project.fieldGroups?.some(
                      (group) =>
                        'group:' + group.groupId === id && group.memberIds[0] === field.attributeId
                    )
                )
              }
              setDragColumn={setDragColumn}
              columnDrop={columnDrop}
              setColumnDrop={setColumnDrop}
              droppedColumn={droppedColumn}
              reorderColumn={reorderColumn}
              endColumnDrag={endColumnDrag}
              persist={persist}
              state={state}
              resize={resize}
              moveWidth={moveWidth}
              stopWidth={stopWidth}
              highlight={highlight}
              marked={marked}
              gestures={gestures}
              panelOpen={panelOpen}
              showPanelFor={showPanelFor}
            />
          ) : (
            <FolderCards
              rows={current}
              project={project}
              itemsPerRow={liveList.itemsPerRow}
              masonry={!!browse.cardMasonry}
              highlight={highlight}
              marked={marked}
              gestures={gestures}
              showPanelFor={showPanelFor}
              act={act}
            />
          )}
          {viewReady && !current.length && browse.mode !== 'TREE' && (
            <div className="empty-folder">
              {tr('此資料夾沒有子資料夾')}
              <small>{tr('資料夾的內容顯示在詳情面板。')}</small>
            </div>
          )}
        </div>
      </section>
      {panelOpen && <div className="panel-scrim" aria-hidden="true" onClick={closePanel} />}
      {menu && menuRow && (
        <FolderMenu
          row={menuRow}
          x={menu.x}
          y={menu.y}
          busy={busy}
          close={() => setMenu(undefined)}
          openConfig={() => openConfig(menuRow.rowId)}
          openInExplorer={() => void act({ action: 'open', rowId: menuRow.rowId })}
          setKind={(kind) =>
            menuRow.record &&
            void run({
              action: 'folderKind',
              rowId: menuRow.rowId,
              revision: menuRow.record.revision,
              kind,
            })
          }
          chooseLayout={() => {
            setLayoutsFrom({ row: menuRow, target: 'card' })
            setLayoutsOpen(true)
          }}
        />
      )}
      <BrowsePanel
        persist={persist}
        act={act}
        all={all}
        browse={browse}
        busy={busy}
        canReturnTop={canReturnTop}
        child={child}
        closeConfig={closeConfig}
        config={config}
        detail={detail}
        layoutConfig={(row) => {
          setLayoutsFrom({ row, target: 'panel' })
          setLayoutsOpen(true)
        }}
        expanded={expanded}
        filePreview={filePreview}
        folderMode={folderMode}
        canEnter={!!detail && pathKey(detail.path) !== pathKey(location || root)}
        switchTo={switching ? all.find((r) => r.rowId === switching.id) : undefined}
        switchDiscard={switchDiscard}
        switchStay={switchStay}
        nextBook={
          nextBook && {
            name: nextBook.name,
            open: (immersive: boolean, settings?: ReadingPrefs) => {
              // R-430: no fixed time limit. The request stays until the next folder's panel has taken it (it opens
              // reading when its pictures are listed), and is dropped when the switch is refused or the user goes elsewhere.
              if (previewDetail(nextBook.rowId)) {
                setReadNext({ id: nextBook.rowId, immersive, settings })
              }
            },
          }
        }
        readNext={readNext}
        readNextDone={() => setReadNext(undefined)}
        moveWidth={moveWidth}
        navHistory={navHistory}
        back={back}
        open={open}
        openConfig={openConfig}
        panelBody={panelBody}
        panelOpen={panelOpen}
        panelSlide={panelSlide}
        onPanelAnimationEnd={clearSlide}
        panelSlot={panelSlot}
        project={project}
        ready={ready}
        resize={resize}
        onPanelTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === 'width') clearCollapse()
        }}
        run={run}
        toggleExpanded={toggleExpanded}
        settingsBody={settingsBody}
        stopWidth={stopWidth}
        togglePanel={togglePanel}
        history={history}
      />
      {!panelOpen &&
        headlessRead &&
        (() => {
          const headlessRow = all.find((row) => row.rowId === headlessRead.id)
          if (!headlessRow) return null
          const idx = filtered.findIndex((row) => row.rowId === headlessRow.rowId)
          const nextCandidate = idx >= 0 ? filtered[idx + 1] : undefined
          const headlessNext =
            nextCandidate?.record &&
            !nextCandidate.error &&
            !nextCandidate.stopped &&
            !nextCandidate.readonly
              ? nextCandidate
              : undefined
          return (
            <Suspense fallback={null}>
              <HeadlessReaderContent
                key={headlessRow.rowId}
                row={headlessRow}
                project={project}
                run={run}
                act={act}
                busy={busy}
                configure={() => {}}
                sourceRows={all}
                onSource={(id) => void open(id)}
                onChild={() => {}}
                autoRead={
                  headlessRead.resume ? 'resume' : headlessRead.immersive ? 'immersive' : 'normal'
                }
                autoReadSettings={headlessRead.settings}
                readerOnly
                onReaderClose={() => setHeadlessRead(undefined)}
                nextBook={
                  headlessNext && {
                    name: headlessNext.name,
                    open: (immersive: boolean, settings?: ReadingPrefs) =>
                      setHeadlessRead({ id: headlessNext.rowId, immersive, settings }),
                  }
                }
              />
            </Suspense>
          )
        })()}
    </div>
  )
}
