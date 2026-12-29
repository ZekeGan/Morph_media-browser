import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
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
import { EmptyState } from '../common/EmptyState'
import { FoldIn } from '../common/Fold'
import { Icon } from '../common/icons'
import { loadable } from '../common/loadable'
import { LoadingMark } from '../common/LoadingMark'
import { EASE, MOTION_FAST } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'
import {
  isHelpOpen,
  overlayInPage,
  overlayShown,
  useChangedKeys,
  usePageShortcuts,
  withKey,
} from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { FileOverview } from '../files/FileOverview'
import type { FileFilter } from '../files/FileTools'
import { playValue, usePlaytimes } from '../game/playtime'
import { currentLocale, t as tr, useLocale } from '../i18n'
import { PanelSkeleton } from '../panel/PanelSkeleton'
import { type Direction, nextBox, useArrowKeys } from './arrowSelect'
import { backInViewer } from './backInViewer'
import { BrowseNav } from './BrowseNav'
import { BrowsePanel } from './BrowsePanel'
import { CardsSkeleton } from './BrowseSkeleton'
import { BrowseToolbar, type CardLayoutTarget, type ViewAxis } from './BrowseToolbar'
import { FolderCards, type Gestures } from './FolderCards'
import { isLayoutWork, KindRowsContext, LayoutWorksContext } from './folderKind'
import { FolderMenu, type FolderMenuAt } from './FolderMenu'
import { FolderTable } from './FolderTable'
import { KindBatchBar } from './KindBatchBar'
import { LayoutConfig } from './LayoutConfig'
import { usePanelMotion, usePanelSlide } from './panelMotion'
import {
  type SaveDisplay,
  useCardSettings,
  useDrawnProject,
  type WaitingDisplay,
} from './useCardSettings'
import { useFolderMarks } from './useFolderMarks'
import { useTableColumns } from './useTableColumns'
import { useWarmThumbnails } from './useWarmThumbnails'
import { useWidthDrag } from './useWidthDrag'

import '../media/media-workspace.css'

const FolderPanel = loadable(
  async () => (await import('../panel/FolderPanel')).FolderPanel,
  PanelSkeleton
)
const HeadlessReaderContent = loadable(
  async () => (await import('../panel/FolderContent')).FolderContent
)
const Tree = loadable(async () => (await import('./TreeView')).default, LoadingMark)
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
  saveDisplay: SaveDisplay
  waitingDisplay: WaitingDisplay
  onDirty: (v: boolean) => void
  // `rowId`: the folder the editor is opened for (its preview, R-460).
  edit: (category?: string, preset?: string, rowId?: string, createFor?: CardLayoutTarget) => void
  notify: (message: string) => void
  onOverlay: (v: boolean) => void
  // R-459: coming back from the layout editor: stay where the browser was, keeping the selected folder selected
  // without going into it.
  resume?: boolean
  onResumed?: () => void
  // When this project was asked for (performance.now()): its skeleton waits from there.
  openedAt: number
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
  saveDisplay,
  waitingDisplay,
  onDirty,
  edit,
  notify,
  onOverlay,
  resume,
  onResumed,
  openedAt,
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
  const [configRound, setConfigRound] = useState(0)
  const configAsked = useRef<string | undefined>(undefined)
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
  const viewChange = useRef(0)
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
  const [fileFilter, setFileFilter] = useState<FileFilter>('all')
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
  // R-801: folders are looked up by path; going through all of them on every render took long in a large project.
  const rowsByPath = useContext(KindRowsContext)!
  const rootRow = rowsByPath.get(pathKey(root))
  const detail = all.find((r) => r.rowId === selected)
  const config = all.find((r) => r.rowId === configId)
  const deepest = useMemo(() => maxBrowseDepth(all), [all])
  const { display, setDisplay, density, setDensity, liveList, cardSaveError, changedCard } =
    useCardSettings({ project, deepest, save: saveDisplay, waitingFor: waitingDisplay, mounted })
  const drawnProject = useDrawnProject(project)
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
        // R-717: settings opened before this answer keep the panel open and stay on their folder.
        const asked = configAsked.current && all.find((r) => r.rowId === configAsked.current)
        const target =
          asked ||
          (resume
            ? (all.find((r) => r.rowId === (selected ?? saved.detailId)) ?? rootRow)
            : (explicitTarget ?? rootRow))
        // If the user already navigated before workspace prefs finished loading, keep their live location/selection.
        const userActed =
          navigation.current !== startNav || state.current.location !== startLocation
        const next = userActed
          ? {
              ...saved,
              location: state.current.location,
              locations: undefined,
              detailId: state.current.detailId ?? target?.rowId,
              panelVisible: !!asked || (state.current.panelVisible ?? saved.panelVisible ?? false),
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
              panelVisible: !!asked || (saved.panelVisible ?? false),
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
  }, [browse.location, browse.mode, display, browse.sortKeys, browse.foldersFirst])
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
        !overlayInPage('.reader,.mantine-Drawer-content,.mantine-Modal-content') &&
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
    browse.location && rowsByPath.has(pathKey(browse.location)) ? browse.location : ''
  const currentFolder = rowsByPath.get(pathKey(location || root))
  // Opened while the startup scan still ran, the project had no folders to select. The folder shown is selected once
  // they arrive, as on any other opening, so a panel that is open (or was asked for meanwhile) has something to show.
  const awaitingFolders = useRef(false)
  useEffect(() => {
    if (!ready) return
    const target = currentFolder ?? rootRow
    if (!target) {
      awaitingFolders.current = true
      return
    }
    if (!awaitingFolders.current) return
    awaitingFolders.current = false
    if (selected || highlight) return
    const next = { ...state.current, detailId: target.rowId }
    state.current = next
    setBrowse(next)
    browseCache.set(project.projectId, next)
    setHighlight(target.rowId)
    if (target.record) onSelect(target.rowId)
  }, [ready, currentFolder?.rowId, rootRow?.rowId])
  // Entering another folder, or showing it as cards, table, tree or files (R-768), replaces the list at once; a short
  // fade keeps the swap from flashing.
  const shownAs = browse.contentMode === 'files' ? 'files' : browse.mode
  const shownList = useRef({ location, shownAs, viewReady })
  useLayoutEffect(() => {
    const last = shownList.current
    shownList.current = { location, shownAs, viewReady }
    // What follows the skeleton is the first list, not a swap.
    if (!last.viewReady || (last.location === location && last.shownAs === shownAs)) return
    if (!isReducedMotion()) {
      scroll.current?.animate([{ opacity: 0.35 }, { opacity: 1 }], {
        duration: MOTION_FAST,
        easing: EASE,
      })
    }
  }, [location, shownAs, viewReady])
  const base = useMemo(
    () =>
      browserRows(
        all,
        { ...drawnProject, cardView: display, list: liveList },
        root,
        browse.mode,
        location
      ),
    [all, drawnProject, root, browse.mode, location, display, density]
  )
  const plays = usePlaytimes()
  // R-466: TREE nodes as cards, when chosen.
  const treeCards = useMemo(
    () =>
      browse.treeCards
        ? {
            project: drawnProject,
            isWork: (rowId: string) => isLayoutWork(works, rowId),
            card: (row: FolderRow, open: () => void) => (
              <Card project={drawnProject} row={row} open={open} />
            ),
          }
        : undefined,
    [browse.treeCards, drawnProject, works]
  )
  const valueOf = useCallback(
    (row: FolderRow, id: string) =>
      id.startsWith('@') ? playValue(row, id, plays) : columnValue(drawnProject, row, id),
    [drawnProject, plays]
  )
  const labelsOf = useCallback(
    (id: string) =>
      drawnProject.fieldBindings.find(
        (field) =>
          field.attributeId === id ||
          drawnProject.fieldGroups?.some(
            (group) => 'group:' + group.groupId === id && group.memberIds[0] === field.attributeId
          )
      ),
    [drawnProject]
  )
  // R-467: the sort keys and folders first are this project's saved browse choices (cards, table and, since
  // R-705, the tree share them).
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
    [base, sortKeys, foldersFirst, works, locale, valueOf]
  )
  const current = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount])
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
    // Entering wins over a pending "clear the selection" from a click on the selected folder, and over the details
    // still to follow an arrow key: starting later, they would take the place of the entering.
    cancelClear()
    clearTimeout(arrowPreview.current)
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
  // While a visit runs, keys are kept for after it (R-733) instead of being ignored.
  const trackVisit = (task: Promise<unknown>) => {
    const pending = Promise.all([previewing.current, task]).then(() => {})
    previewing.current = pending
    void pending.finally(() => {
      if (previewing.current === pending) previewing.current = undefined
    })
  }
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
    // The visit of the folder before may still run; this one's is then skipped and must not hide it.
    trackVisit(task)
    return true
  }
  const latestPreview = useRef(previewDetail)
  latestPreview.current = previewDetail
  // The panel always shows what is selected; when it is hidden nothing loads until it is opened.
  // Moving through the list with a held arrow key only shows the folder it stops at.
  const arrowed = useRef(false)
  const arrowPreview = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!highlight || browse.panelVisible === false) return
    if (!arrowed.current) {
      previewDetail(highlight)
      return
    }
    arrowed.current = false
    arrowPreview.current = window.setTimeout(() => latestPreview.current(highlight), 150)
    return () => clearTimeout(arrowPreview.current)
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
  const motion = usePanelMotion(panelSlot)
  const { collapsing, clearSlide, clearCollapse, startCollapse, instantPanel } = motion
  const panelGone = useRef(() => {})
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
        startCollapse()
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
      const overlayOpen = overlayInPage(
        '.reader,.mantine-Drawer-content,.mantine-Modal-content,[role="dialog"],.mantine-Menu-dropdown,.mantine-Popover-dropdown'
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
    const view = viewChange.current
    const result = await run({ action: 'visit', rowId: entry.rowId })
    if (
      !mounted.current ||
      operation !== navigation.current ||
      view !== viewChange.current ||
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
      overlayInPage(
        '.reader,.media-viewer-shell,.document-viewer,.mantine-Drawer-content,.mantine-Modal-content,.mantine-Menu-dropdown,.mantine-Select-dropdown,[role="dialog"]'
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
    configAsked.current = id
    if (state.current.panelVisible === false) persist({ ...state.current, panelVisible: true })
  }
  const closeConfig = () => {
    if (configDirty) {
      if (!window.confirm(tr('放棄尚未保存的資料夾設定？'))) return
      // R-786: the settings slide out for a moment; what was dropped must not come back with them.
      reportDirty(false)
      setConfigRound((round) => round + 1)
    }
    setConfigId(undefined)
    configAsked.current = undefined
  }
  // The settings tab belongs to the folder shown in the panel: follow it when another folder is opened.
  useEffect(() => {
    if (!configId || !detail || detail.rowId === configId || configDirty) return
    setConfigId(detail.rowId)
  }, [detail?.rowId])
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
  const hasGames = useMemo(() => all.some(isGameFolder), [all])
  const hasBooks = useMemo(() => all.some((row) => !!row.record?.details?.novels), [all])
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
    project: drawnProject,
    browse,
    busy,
    saveOrder: (columnOrder) => persist({ ...state.current, columnOrder }),
    games: hasGames,
    books: hasBooks,
  })
  const crumbs = useMemo(
    () => folderBreadcrumbs(all, root, currentFolder?.path ?? root),
    [all, root, currentFolder?.path]
  )
  const overviewRoot = currentFolder ?? rootRow
  const folderMode = browse.contentMode !== 'files'
  const panelOpen = !!detail && browse.panelVisible !== false
  const settingsBody = config && (
    <FolderPanel
      key={config.rowId + '/' + configRound}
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
  )
  useEffect(() => {
    const body = panelBody.current
    setCanReturnTop(false)
    if (!body || !panelOpen) return
    const update = () => setCanReturnTop(body.scrollTop > 0)
    const resize = new ResizeObserver(update)
    const mutation = new MutationObserver(update)
    resize.observe(body)
    // No attributes: they change all the time, and a move of the content they cause is a scroll event (R-801).
    mutation.observe(body, { childList: true, subtree: true })
    body.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      resize.disconnect()
      mutation.disconnect()
      body.removeEventListener('scroll', update)
    }
  }, [panelOpen, detail?.rowId, filePreview?.id])
  usePanelSlide({ panelSlot, panelToggle, centerPane, panelGone, panelOpen, expanded, ready })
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
  // R-811: another view is one step: what is listed, how, and the folder it is of change in the same drawing. Only a
  // folder that may be refused is visited first; a view chosen during that wait wins over this one.
  const showView = async (view: {
    contentMode?: 'folders' | 'files'
    mode?: BrowseMode
    works?: boolean
  }) => {
    if (!ready) return
    const change = ++viewChange.current
    const last = state.current
    const isFiles = view.contentMode === 'files'
    // The files view lists what is under the folder shown in the path bar. Switching to it from a selected folder goes
    // there first, so both views always describe the same place. Another mode does so only with the panel closed: with
    // it open, its details may only be on their way (an arrow key was just pressed).
    const isGoing = isFiles
      ? highlight !== currentFolder?.rowId
      : !!view.mode &&
        view.mode !== last.mode &&
        highlight !== last.detailId &&
        last.panelVisible === false
    let target = isGoing && highlight ? all.find((r) => r.rowId === highlight) : undefined
    if (target && isFiles && draftBlocks(target.rowId, true)) target = undefined
    const isSafe = !!target?.record && !target.error && !target.stopped && !target.readonly
    if (target && !isSafe) {
      // The visit of a click just before would have this one skipped.
      await previewing.current
      const result = await run({ action: 'visit', rowId: target.rowId })
      if (!mounted.current || change !== viewChange.current) return
      if (!result?.snapshot) target = undefined
    }
    setFilePreview(undefined)
    setFileFilter('all')
    if (target) {
      cancelClear()
      clearTimeout(arrowPreview.current)
      // Whatever is still being visited no longer takes the list or the panel elsewhere.
      navigation.current++
      onSelect(target.rowId)
      setHighlight(target.rowId)
      moveTo(target.path)
    }
    if (view.works !== undefined && view.works !== !!display.works) {
      setDisplay(
        view.works
          ? { mode: 'multi', level: 'all', works: true }
          : { mode: 'single', level: 1, works: false }
      )
      changedCard()
    }
    const next = state.current
    persist({
      ...next,
      detailId: target?.rowId ?? next.detailId,
      contentMode: view.contentMode ?? next.contentMode,
      mode: view.mode ?? next.mode,
      locations: undefined,
      filePresentation: next.filePresentation ?? 'tiles',
      fileScope: next.fileScope ?? 'descendants',
    })
    // The visit refreshes the folder's record; while something else runs it is skipped, as for a click.
    if (target && isSafe) trackVisit(run({ action: 'visit', rowId: target.rowId }))
  }
  const switchMode = (mode: BrowseMode) => showView({ mode })
  const showPanelFor = (id: string) => {
    setHighlight(id)
    persist({ ...state.current, panelVisible: true, panelAuto: undefined })
  }
  // R-778: the same functions on every render, so opening the panel or selecting a folder does not draw all cards
  // or table rows.
  const cardActions = useRef({ gestures, showPanelFor })
  cardActions.current = { gestures, showPanelFor }
  const cardGestures = useCallback<Gestures>(
    (id) => ({
      onClick: (e: ReactMouseEvent) => cardActions.current.gestures(id).onClick(e),
      onDoubleClick: () => cardActions.current.gestures(id).onDoubleClick(),
      onContextMenu: (e: ReactMouseEvent) => cardActions.current.gestures(id).onContextMenu(e),
      onKeyDown: (e: ReactKeyboardEvent) => cardActions.current.gestures(id).onKeyDown(e),
    }),
    []
  )
  const showCardPanel = useCallback((id: string) => cardActions.current.showPanelFor(id), [])
  // R-536: single view axis uniting folder/file switch with step-by-step / all-works.
  const viewAxis: ViewAxis = !folderMode
    ? 'files'
    : browse.mode === 'CARD' && display.works
      ? 'works'
      : 'step'
  const switchView = (value: ViewAxis) =>
    showView(
      value === 'files'
        ? { contentMode: 'files' }
        : value === 'works'
          ? { contentMode: 'folders', mode: 'CARD', works: true }
          : { contentMode: 'folders', works: false }
    )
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
    void FolderPanel.preload()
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
  // R-714: plain arrows move the selection; the tree moves along its branches itself.
  const treeMove = useRef<((direction: Direction) => void) | undefined>(undefined)
  const waiting = useRef<Direction | undefined>(undefined)
  const selectByArrow = (id: string) => {
    arrowed.current = id !== highlight
    if (marked.length) setMarked([])
    selectFolder(id)
  }
  const moveSelection = (direction: Direction) => {
    if (browse.mode === 'TREE') {
      treeMove.current?.(direction)
      return
    }
    const list = scroll.current
    if (!list) return
    const shown = new Map(
      Array.from(list.querySelectorAll<HTMLElement>('[data-row-id]'), (node) => [
        node.dataset.rowId!,
        node,
      ])
    )
    const boxes = current.flatMap((row) => {
      const box = shown.get(row.rowId)?.getBoundingClientRect()
      return box
        ? [{ id: row.rowId, left: box.left, top: box.top, right: box.right, bottom: box.bottom }]
        : []
    })
    const from = boxes.find((box) => box.id === highlight)
    if (browse.mode === 'TABLE' && (direction === 'left' || direction === 'right')) return
    const next = from
      ? nextBox(boxes, from.id, direction, !browse.cardMasonry || browse.mode === 'TABLE')
      : (boxes.find((box) => box.top >= list.getBoundingClientRect().top) ?? boxes[0])
    if (!next) {
      if (direction === 'down' && filtered.length > visibleCount) {
        waiting.current = direction
        setVisibleCount((count) => Math.min(filtered.length, count + BROWSE_BATCH))
      }
      return
    }
    selectByArrow(next.id)
    const node = shown.get(next.id)!
    node.focus({ preventScroll: true })
    // After the panel, which the first selection may open, has changed the columns.
    requestAnimationFrame(() => node.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }
  // More of the list was asked for: go on once it is there.
  useEffect(() => {
    const direction = waiting.current
    waiting.current = undefined
    if (direction) moveSelection(direction)
  }, [visibleCount])
  useArrowKeys(centerPane, folderMode && ready && !expanded ? moveSelection : undefined)
  // R-711: the page's shortcuts. A folder is shown full width without having been entered, so "up" first leaves that.
  const showAs = (mode: BrowseMode) => showView({ contentMode: 'folders', mode })
  const parent = crumbs.at(-2)
  const inHand = highlight ?? currentFolder?.rowId
  // R-811: like the buttons in the toolbar, these also work while a visit runs.
  const viewShortcuts: Parameters<typeof usePageShortcuts>[1] = {
    'browse.cards': () => showAs('CARD'),
    'browse.table': () => showAs('TABLE'),
    'browse.tree': () => showAs('TREE'),
    'browse.files': () => folderMode && switchView('files'),
  }
  const shortcuts: Parameters<typeof usePageShortcuts>[1] = {
    ...viewShortcuts,
    'browse.back': back,
    'browse.forward': () => navHistory(1),
    'browse.up': () => (expanded ? back() : parent && void open(parent.rowId)),
    'browse.panel': togglePanel,
    'browse.explorer': () => inHand && act({ action: 'open', rowId: inHand }),
    'browse.settings': () => currentFolder && openConfig(currentFolder.rowId),
  }
  // R-733: a key pressed while the details are still following the selection waits for them; the last one counts.
  const held = useRef<{ id: keyof typeof shortcuts; inHand?: string } | undefined>(undefined)
  const holding = Object.fromEntries(
    Object.keys(shortcuts).map((id) => [
      id,
      () => (held.current = { id: id as keyof typeof shortcuts, inHand }),
    ])
  )
  const busyShortcuts = { ...(previewing.current ? holding : {}), ...viewShortcuts }
  usePageShortcuts('main', !ready ? {} : !busy ? shortcuts : busyShortcuts)
  useEffect(() => {
    const key = held.current
    if (busy || !key) return
    held.current = undefined
    if (!ready || isHelpOpen() || overlayShown()) return
    // The folder that was selected when the key was pressed, not one selected since.
    if (key.id === 'browse.explorer' && key.inHand) void act({ action: 'open', rowId: key.inHand })
    else shortcuts[key.id]?.()
  }, [busy])
  useChangedKeys()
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
            label={withKey(panelOpen ? tr('隱藏詳情內容') : tr('顯示詳情內容'), 'browse.panel')}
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
          fileFilter={fileFilter}
          setFileFilter={setFileFilter}
          changeFiles={(fileScope, filePresentation) => {
            setFilePreview(undefined)
            persist({ ...state.current, fileScope, filePresentation })
          }}
          state={state}
          switchMode={(mode) => void switchMode(mode)}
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
          {folderMode && (
            <FoldIn className="kind-batch-slot">
              {marked.length > 0 && (
                <KindBatchBar
                  rows={all.filter((r) => marked.includes(r.rowId))}
                  busy={busy}
                  run={run}
                  clear={() => setMarked([])}
                />
              )}
            </FoldIn>
          )}
          {!viewReady ? (
            <CardsSkeleton since={openedAt} />
          ) : !folderMode && overviewRoot ? (
            <FileOverview
              root={overviewRoot}
              scope={browse.fileScope ?? 'descendants'}
              presentation={browse.filePresentation ?? 'tiles'}
              filter={fileFilter}
              busy={busy}
              chooseRoot={(id) => void open(id)}
              open={(entry) => void previewFile(entry)}
              rows={all}
              project={drawnProject}
            />
          ) : browse.mode === 'TREE' ? (
            <Tree
              rows={filtered}
              selected={highlight}
              focusId={location ? currentFolder?.rowId : undefined}
              onSelect={selectFolder}
              move={treeMove}
              onArrow={selectByArrow}
              onOpen={activate}
              onMenu={(rowId, x, y) => setMenu({ rowId, x, y })}
              collapsed={browse.treeCollapsed}
              onCollapsed={(treeCollapsed) => persist({ ...state.current, treeCollapsed })}
              viewport={browse.viewport}
              save={(viewport) => persist({ ...state.current, viewport })}
              cards={treeCards}
            />
          ) : browse.mode === 'TABLE' ? (
            <FolderTable
              columns={columns}
              rows={current}
              location={location}
              sort={sortKeys}
              setSort={setSort}
              browse={browse}
              busy={busy}
              dragColumn={dragColumn}
              draggingColumn={draggingColumn}
              valueOf={valueOf}
              labelsOf={labelsOf}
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
              gestures={cardGestures}
              panelOpen={panelOpen}
              showPanelFor={showCardPanel}
            />
          ) : (
            <FolderCards
              rows={current}
              location={location}
              project={drawnProject}
              itemsPerRow={liveList.itemsPerRow}
              masonry={!!browse.cardMasonry}
              highlight={highlight}
              marked={marked}
              gestures={cardGestures}
              showPanelFor={showCardPanel}
              act={act}
            />
          )}
          {viewReady && !current.length && browse.mode !== 'TREE' && (
            <EmptyState
              icon="folder"
              text={tr('此資料夾沒有子資料夾')}
              note={tr('資料夾的內容顯示在詳情面板。')}
            />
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
        panelGone={panelGone}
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
          )
        })()}
    </div>
  )
}
