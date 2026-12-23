import { ActionIcon, Button, FocusTrap, Slider, Tabs } from '@mantine/core'
import {
  createContext,
  lazy,
  type ReactNode,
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

import type { MediaEntry } from '../../shared/explorer'
import { mediaUrl } from '../../shared/mediaUrl'
import type { FolderRow, Project } from '../../shared/model'

import { ViewToggle } from '../browse/ViewToggle'
import { folderCoverAsset } from '../cells/folderCover'
import { Icon } from '../common/icons'
import { requestMemoryTrim } from '../common/memoryTrim'
import { useChangedKeys, withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { FileMenu } from './FileMenu'
import { ownCover, useMediaPanel } from './mediaPanel'
import { MediaThumb } from './MediaThumb'
import { PlayOrderButton, usePlayOrder } from './playOrder'
import { episodePlace, isPodcast, podcastFolder, saveEpisodePlace } from './podcast'

import './media-workspace.css'

// Seconds into a song after which "previous" means its start.
const RESTART_AFTER = 3

const VideoViewer = lazy(() =>
  import('../video/VideoViewer').then((module) => ({ default: module.VideoViewer }))
)
const AudioViewer = lazy(() =>
  import('./AudioViewer').then((module) => ({ default: module.AudioViewer }))
)

type Source = { row: FolderRow; project: Project; entries: MediaEntry[] }
type Item = Source & { id: string; file: MediaEntry }
type PlaybackApi = {
  open: (source: Source, file: MediaEntry) => Promise<void>
  add: (source: Source, files: MediaEntry[]) => void
  // R-390: the queue becomes these files and the one at `start` plays in the mini player; the answer puts the
  // previous queue back (what is playing goes on). Nothing happens without a playable file.
  // `big` plays in the big viewer instead of the mini player (videos).
  replace: (
    source: Source,
    files: MediaEntry[],
    start: number,
    big?: boolean
  ) => (() => void) | undefined
  // The file playing now, so a folder page can mark it.
  playing?: { rowId: string; fileId: string }
  source: (source: Source) => void
  reconcile: (ids: string[]) => void
  openQueue: () => void
  count: number
}

const Context = createContext<PlaybackApi | null>(null)
export const usePlayback = () => useContext(Context)
const clock = (value: number) =>
  Number.isFinite(value)
    ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
    : '0:00'

const rowPriorityCover = (row?: FolderRow) => {
  const asset = folderCoverAsset(row)
  return row && asset ? mediaUrl(`asset/${row.rowId}/${asset.assetId}`) : undefined
}
const rowFallbackCover = (row?: FolderRow, full = false) =>
  row ? mediaUrl(`cover/${row.rowId}${full ? '?full=1' : ''}`) : undefined

export function PlaybackProvider({ children }: { children: ReactNode }) {
  useLocale()
  const order = usePlayOrder()
  useChangedKeys()
  const [items, setItems] = useState<Item[]>([])
  const [current, setCurrent] = useState<Item>()
  const [folder, setFolder] = useState<Source>()
  // R-675: three-state playback shell — full overlay, floating mini window, or zero-occlusion 44px bottom dock bar.
  const [mode, setMode] = useState<'full' | 'mini' | 'background'>('full')
  const full = mode === 'full'
  const mini = mode === 'mini'
  const background = mode === 'background'
  const [tab, setTab] = useState<string | null>('queue')
  const [showQueue, setShowQueue] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [queueView, setQueueView] = useState<'list' | 'images'>('list')
  const [confirmClear, setConfirmClear] = useState(false)
  const [dragOverId, setDragOverId] = useState<string>()
  const [picked, setPicked] = useState<string[]>([])
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const [state, setState] = useState({ time: 0, duration: 0, paused: true })
  const [position, setPosition] = useState<{ x: number; y: number }>()
  const queuePanel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (queuePanel.current) queuePanel.current.inert = !showQueue
  }, [showQueue, mode, current])
  useEffect(() => {
    const active = !!current && background
    document.documentElement.classList.toggle('has-bg-playback', active)
    return () => {
      document.documentElement.classList.remove('has-bg-playback')
    }
  }, [current, background])
  useEffect(() => {
    if (!items.length || !showQueue) setConfirmClear(false)
  }, [items.length, showQueue])
  const focus = useRef<HTMLElement | null>(null)
  const itemsRef = useRef(items)
  const currentRef = useRef(current)
  const pickAnchor = useRef<number | undefined>(undefined)
  itemsRef.current = items
  currentRef.current = current
  // R-451: where a podcast episode goes on from, read once when it becomes the current item; the stored place may
  // change while it loads, and the episode must still start where it was left.
  const resumeAt = useMemo(
    () =>
      current?.file.kind === 'audio' && isPodcast(podcastFolder(current.row))
        ? episodePlace(podcastFolder(current.row), current.file.id)?.time
        : undefined,
    [current?.id]
  )
  const body = useRef<HTMLDivElement>(null)
  const sequence = useRef(0)
  const drag = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined)
  const dragged = useRef<string | undefined>(undefined)
  useEffect(() => {
    const resize = () => setPosition((value) => (value ? constrain(value.x, value.y) : value))
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const media = () => body.current?.querySelector<HTMLMediaElement>('audio,video')
  const stop = () => {
    sequence.current++
    const node = media()
    if (node) {
      node.pause()
      node.removeAttribute('src')
      node.load()
    }
    setCurrent(undefined)
    setMode('full')
    setError('')
    setPending(false)
    requestMemoryTrim(450)
    if (focus.current?.isConnected) focus.current.focus()
  }
  const source = useCallback((value: Source) => setFolder(value), [])
  const make = (value: Source, file: MediaEntry): Item => ({
    ...value,
    file,
    id: crypto.randomUUID(),
  })
  const add = useCallback((value: Source, files: MediaEntry[]) => {
    const wanted = files.filter((file) => ['audio', 'video'].includes(file.kind))
    if (!wanted.length) return
    // Adding the file that is playing as a trial turns the trial into that queue entry (R-266).
    const trial = currentRef.current
    const adopt =
      trial && !itemsRef.current.some((item) => item.id === trial.id) ? trial : undefined
    let adopted = false
    const added = wanted.map((file) => {
      const item = make(value, file)
      if (adopt && !adopted && adopt.row.rowId === value.row.rowId && adopt.file.id === file.id) {
        adopted = true
        return { ...item, id: adopt.id }
      }
      return item
    })
    setItems((list) => [...list, ...added])
  }, [])
  const select = async (item: Item) => {
    const token = ++sequence.current
    setPending(true)
    setError('')
    try {
      const visited = await window.explorer.request({ action: 'visit', rowId: item.row.rowId })
      const row = (visited.snapshot?.structure ?? visited.snapshot?.rows)?.find(
        (row) => row.rowId === item.row.rowId
      )
      if (!row?.record || row.error || row.readonly || row.stopped) {
        throw Error(tr('媒體不存在或需重新載入'))
      }
      const result = await window.explorer.request({ action: 'content', rowId: row.rowId })
      const file = result.content?.entries.find((file) => file.id === item.file.id)
      if (!file || !['audio', 'video'].includes(file.kind)) {
        throw Error(tr('媒體不存在或需重新載入'))
      }
      if (token === sequence.current) {
        media()?.pause()
        setCurrent({ ...item, row, file, entries: result.content!.entries })
        setState({ time: 0, duration: 0, paused: true })
      }
    } catch (reason) {
      if (token === sequence.current) setError(String(reason))
    } finally {
      if (token === sequence.current) setPending(false)
    }
  }
  // Playing never edits the queue: a file already queued keeps its slot, any other file is a one-off trial.
  const resolve = (value: Source, file: MediaEntry) =>
    itemsRef.current.find(
      (item) => item.row.rowId === value.row.rowId && item.file.id === file.id
    ) ?? make(value, file)
  const play = (value: Source, file: MediaEntry) => {
    setFolder(value)
    return select(resolve(value, file))
  }
  const open = useCallback(async (value: Source, file: MediaEntry) => {
    focus.current = document.activeElement as HTMLElement
    setMode('full')
    setShowQueue(false)
    await play(value, file)
  }, [])
  const [undo, setUndo] = useState<{ id: number; restore: () => void; count: number }>()
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(undoTimer.current), [])
  const replace = useCallback((value: Source, files: MediaEntry[], start: number, big = false) => {
    const wanted = files.filter((file) => ['audio', 'video'].includes(file.kind))
    if (!wanted.length) return undefined
    const previous = itemsRef.current
    const next = wanted.map((file) => make(value, file))
    itemsRef.current = next
    setItems(next)
    setFolder(value)
    focus.current = document.activeElement as HTMLElement
    setShowQueue(false)
    // R-675: keep background playback mode when switching albums/tracks instead of popping the mini window back up.
    setMode((prev) =>
      big ? 'full' : currentRef.current && prev === 'background' ? 'background' : 'mini'
    )
    void select(next[Math.min(Math.max(0, start), next.length - 1)])
    const restore = () => {
      itemsRef.current = previous
      setItems(previous)
    }
    clearTimeout(undoTimer.current)
    if (previous.length) {
      setUndo({ id: Date.now(), restore, count: previous.length })
      undoTimer.current = setTimeout(() => setUndo(undefined), 8000)
    } else {
      setUndo(undefined)
    }
    return restore
  }, [])
  const openQueue = useCallback(() => {
    setMode('full')
    setShowQueue(true)
    setTab('queue')
    if (!currentRef.current && itemsRef.current.length) void select(itemsRef.current[0])
  }, [])
  const coverUrl = rowPriorityCover(current?.row)
  const fallbackCoverUrl = rowFallbackCover(current?.row, true)
  const index = items.findIndex((item) => item.id === current?.id)
  const clearQueue = () => {
    if (index >= 0) media()?.pause()
    setItems([])
    setConfirmClear(false)
  }
  const step = (delta: number) => {
    const item = index < 0 ? undefined : items[index + delta]
    if (item) void select(item)
  }
  // R-708: "previous" first goes back to the start of a song, and to the song before it only when pressed again. Not
  // for podcasts and videos, where it would lose the place in something long.
  const restarts =
    !!current && current.file.kind === 'audio' && !isPodcast(podcastFolder(current.row))
  const goPrevious = () => {
    const node = media()
    if (restarts && node && (index <= 0 || node.currentTime > RESTART_AFTER)) node.currentTime = 0
    else step(-1)
  }
  const previous = index > 0 || restarts ? goPrevious : undefined
  // Goes through the player's own button: the player keeps whether playing is wanted, and would stop a sound that
  // starts without it.
  const togglePlay = () => {
    const node = media()
    const control = body.current?.querySelector<HTMLButtonElement>(
      `button[aria-label="${tr(node?.paused ? '播放' : '暫停')}"]`
    )
    if (control) control.click()
    else if (node?.paused) void node.play()
    else node?.pause()
  }
  useMediaPanel(
    current,
    current ? [coverUrl, ownCover(current.file), fallbackCoverUrl] : [],
    state.paused,
    {
      play: () => media()?.paused && togglePlay(),
      // The keys are the queue's while it has an item; when it is silent, Pause still stops a video of a folder page.
      pause: () => {
        if (media()?.paused === false) togglePlay()
        else {
          for (const node of document.querySelectorAll('audio,video')) {
            ;(node as HTMLMediaElement).pause()
          }
        }
      },
      previous: previous && (() => !pending && previous()),
      next: index >= 0 && index < items.length - 1 ? () => !pending && step(1) : undefined,
    }
  )
  // R-390: a podcast episode's place is kept on this computer every few seconds and whenever it pauses or ends.
  const savedAt = useRef(-1)
  // R-451: the item whose playback has started. Before that the element still sits at 0:00 (its length arriving
  // fires durationchange first), and saving then wiped the place it was about to go back to.
  const started = useRef<string>(undefined)
  const sync = () => {
    const node = media()
    if (!node) return
    if (!node.getAttribute('src')) {
      setState((previous) => (previous.paused ? previous : { ...previous, paused: true }))
      return
    }
    const duration = Number.isFinite(node.duration) ? node.duration : 0
    setState({ time: node.currentTime, duration, paused: node.paused })
    const playing = currentRef.current
    if (playing?.file.kind !== 'audio') return
    if (!node.paused) started.current = playing.id
    if (started.current !== playing.id) return
    const folder = podcastFolder(playing.row)
    if (
      isPodcast(folder) &&
      (node.paused || node.ended || Math.abs(node.currentTime - savedAt.current) >= 5)
    ) {
      savedAt.current = node.currentTime
      saveEpisodePlace(folder, playing.file.id, node.ended ? duration : node.currentTime, duration)
    }
  }
  const constrain = (x: number, y: number) => ({
    x: Math.max(0, Math.min(x, window.innerWidth - Math.min(380, window.innerWidth))),
    y: Math.max(0, Math.min(y, window.innerHeight - 300)),
  })
  const snap = (x: number, y: number) => {
    const point = constrain(x, y)
    const right = Math.max(0, window.innerWidth - 380)
    const bottom = Math.max(0, window.innerHeight - 300)
    const edges = [point.x, right - point.x, point.y, bottom - point.y]
    const edge = edges.indexOf(Math.min(...edges))
    return constrain(
      edge === 0 ? 8 : edge === 1 ? right - 8 : point.x,
      edge === 2 ? 8 : edge === 3 ? bottom - 8 : point.y
    )
  }
  const reconcile = useCallback(
    (ids: string[]) => {
      const removed = items.some((item) => !ids.includes(item.project.projectId))
      if (current && !ids.includes(current.project.projectId)) stop()
      if (removed) {
        sequence.current++
        setPending(false)
        setError(tr('媒體不存在或需重新載入'))
      }
      setItems((list) => list.filter((item) => ids.includes(item.project.projectId)))
    },
    [items, current]
  )
  // Time updates stay inside the player; they must not rerender the folder workspace.
  const playingRow = current?.row.rowId
  const playingFile = current?.file.id
  const api = useMemo(
    () => ({
      open,
      add,
      replace,
      source,
      reconcile,
      openQueue,
      count: items.length,
      playing: playingRow && playingFile ? { rowId: playingRow, fileId: playingFile } : undefined,
    }),
    [open, add, replace, source, reconcile, openQueue, items.length, playingRow, playingFile]
  )
  const views = <ViewToggle view={queueView} change={setQueueView} />
  const folderFiles = folder?.entries.filter((file) => ['audio', 'video'].includes(file.kind)) ?? []
  const pickFolder = (file: MediaEntry, mode: 'toggle' | 'range') => {
    const at = folderFiles.findIndex((value) => value.id === file.id)
    if (mode === 'range') {
      const from = pickAnchor.current ?? at
      setPicked(
        folderFiles.slice(Math.min(from, at), Math.max(from, at) + 1).map((value) => value.id)
      )
    } else {
      pickAnchor.current = at
      setPicked((list) =>
        list.includes(file.id) ? list.filter((id) => id !== file.id) : [...list, file.id]
      )
    }
  }
  const queueMenu = (event: React.MouseEvent, file: MediaEntry) => {
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    pickAnchor.current ??= folderFiles.findIndex((value) => value.id === file.id)
    if (!picked.includes(file.id)) setPicked([file.id])
    setMenu({ x: event.clientX || box.left + 8, y: event.clientY || box.top + 8 })
  }
  return (
    <Context.Provider value={api}>
      {children}
      {!current && error && (
        <p className="playback-launcher" role="alert">
          {error}
        </p>
      )}
      {current &&
        createPortal(
          <FocusTrap active={full}>
            <div
              className={
                'global-playback ' +
                (full
                  ? 'playback-full media-viewer-shell overlay-frame'
                  : mini
                    ? 'playback-mini'
                    : 'playback-background')
              }
              role={full ? 'dialog' : 'region'}
              aria-modal={full ? true : undefined}
              aria-label={tr('播放佇列')}
              style={
                mini && position
                  ? { left: position.x, top: position.y, right: 'auto', bottom: 'auto' }
                  : undefined
              }
              onKeyDown={(event) => {
                if (event.key === 'Escape' && full) {
                  event.stopPropagation()
                  // R-554: when the queue drawer is open, Esc closes only the drawer without interrupting playback.
                  if (showQueue) setShowQueue(false)
                  else setMode('mini')
                }
              }}
            >
              {!background && (
                <header
                  onPointerDown={(event) => {
                    if (!mini || (event.target as HTMLElement).closest('button')) return
                    const rect = event.currentTarget.parentElement!.getBoundingClientRect()
                    drag.current = {
                      x: event.clientX,
                      y: event.clientY,
                      left: rect.left,
                      top: rect.top,
                    }
                    event.currentTarget.setPointerCapture(event.pointerId)
                  }}
                  onPointerMove={(event) => {
                    const start = drag.current
                    if (start) {
                      setPosition(
                        constrain(
                          start.left + event.clientX - start.x,
                          start.top + event.clientY - start.y
                        )
                      )
                    }
                  }}
                  onPointerUp={(event) => {
                    const start = drag.current
                    if (start) {
                      setPosition(
                        snap(
                          start.left + event.clientX - start.x,
                          start.top + event.clientY - start.y
                        )
                      )
                      drag.current = undefined
                    }
                  }}
                >
                  <strong title={current.file.name}>{current.file.name}</strong>
                  <small className="media-viewer-source" title={current.row.path}>
                    {current.project.name} · {current.row.name}
                  </small>
                  <TipIconButton
                    label={tr('背景播放')}
                    tooltipProps={{ zIndex: 450 }}
                    variant="subtle"
                    onClick={() => {
                      setShowQueue(false)
                      setMode('background')
                    }}
                  >
                    <Icon name="minus" />
                  </TipIconButton>
                  <ActionIcon
                    variant="subtle"
                    aria-label={tr(mini ? '返回播放佇列' : '縮小播放')}
                    onClick={() => {
                      if (mini) {
                        setShowQueue(true)
                        setMode('full')
                      } else {
                        setMode('mini')
                      }
                    }}
                  >
                    <Icon name="layout" />
                  </ActionIcon>
                  {full && (
                    <ActionIcon
                      variant="subtle"
                      aria-label={tr('切換媒體佇列')}
                      aria-pressed={showQueue}
                      onClick={() => setShowQueue(!showQueue)}
                    >
                      <Icon name="list" />
                    </ActionIcon>
                  )}
                  <ActionIcon variant="subtle" aria-label={tr('關閉媒體檢視器')} onClick={stop}>
                    <Icon name="close" />
                  </ActionIcon>
                </header>
              )}
              <div className="playback-layout">
                {/* Opening the big player puts the focus here, not on its first button. */}
                <div
                  ref={body}
                  className="playback-media"
                  tabIndex={-1}
                  data-autofocus
                  onTimeUpdateCapture={sync}
                  onDurationChangeCapture={sync}
                  onPlayCapture={sync}
                  onPauseCapture={sync}
                  onEndedCapture={() => {
                    sync()
                    // Music follows the play order inside AudioViewer; videos follow it here.
                    if (current.file.kind === 'audio' || order === 'stop') return
                    const replay = () => {
                      const node = media()
                      if (!node) return
                      node.currentTime = 0
                      void node.play()
                    }
                    const last = index < 0 || index === items.length - 1
                    if (order === 'one') replay()
                    else if (!last) step(1)
                    else if (order === 'all') {
                      if (index > 0) void select(items[0])
                      else replay()
                    }
                  }}
                >
                  <Suspense
                    fallback={<div className="media-viewer-loading">{tr('載入播放器…')}</div>}
                  >
                    {current.file.kind === 'audio' ? (
                      <AudioViewer
                        key={current.id}
                        background
                        file={current.file}
                        cover={coverUrl}
                        fallbackCover={fallbackCoverUrl}
                        covers={current.entries.filter((file) => file.kind === 'image')}
                        previous={previous}
                        next={index >= 0 && index < items.length - 1 ? () => step(1) : undefined}
                        first={index > 0 ? () => void select(items[0]) : undefined}
                        startAt={resumeAt}
                      />
                    ) : (
                      <VideoViewer
                        key={current.id}
                        background
                        row={current.row}
                        entries={[
                          current.file,
                          ...current.entries.filter((file) => file.kind === 'subtitle'),
                        ]}
                        run={(request) => window.explorer.request(request)}
                        busy={false}
                        autoplay
                        autoNext={false}
                        changeAutoNext={async () => false}
                        changeAutoplay={async () => false}
                        previous={index > 0 ? previous : undefined}
                        next={index >= 0 && index < items.length - 1 ? () => step(1) : undefined}
                        initialFileId={current.file.id}
                        hideStrip
                      />
                    )}
                  </Suspense>
                </div>
                {full && (
                  <aside
                    ref={queuePanel}
                    className={showQueue ? 'playback-queue-open' : ''}
                    aria-hidden={!showQueue}
                  >
                    <Tabs className="playback-tabs" value={tab} onChange={setTab}>
                      <Tabs.List className="playback-tabs-list">
                        <Tabs.Tab value="queue" aria-label={tr('播放佇列')}>
                          <span className="playback-tab-label">{tr('播放佇列')}</span>
                          {items.length > 0 && (
                            <span className="playback-tab-badge" aria-hidden="true">
                              {items.length}
                            </span>
                          )}
                        </Tabs.Tab>
                        <Tabs.Tab value="folder">
                          <span className="playback-tab-label">{tr('目前資料夾')}</span>
                          {folder?.row.name && (
                            <span className="playback-tab-sub"> · {folder.row.name}</span>
                          )}
                        </Tabs.Tab>
                      </Tabs.List>
                      <Tabs.Panel value="queue">
                        <div className="playback-queue-head">
                          <span className="playback-queue-summary">
                            {index >= 0
                              ? tr('第 {0} / {1} 首', String(index + 1), String(items.length))
                              : tr('共 {0} 項', String(items.length))}
                          </span>
                          <div className="playback-tools">
                            <PlayOrderButton zIndex={450} />
                            {views}
                            {items.length > 0 && (
                              <TipIconButton
                                label={tr('清空佇列')}
                                size="sm"
                                variant={confirmClear ? 'light' : 'subtle'}
                                color={confirmClear ? 'red' : 'gray'}
                                tooltipProps={{ zIndex: 450 }}
                                disabled={pending}
                                onClick={() => setConfirmClear((value) => !value)}
                              >
                                <Icon name="trash" size={14} />
                              </TipIconButton>
                            )}
                          </div>
                        </div>
                        {confirmClear && items.length > 0 && (
                          <div
                            className="ui-confirm-bar playback-clear-confirm"
                            role="region"
                            aria-label={tr('清空佇列')}
                          >
                            <span>{tr('確定清空目前佇列（{0} 項）？', String(items.length))}</span>
                            <div className="playback-clear-actions">
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                color="gray"
                                onClick={() => setConfirmClear(false)}
                              >
                                {tr('取消')}
                              </Button>
                              <Button
                                size="compact-xs"
                                variant="filled"
                                color="red"
                                onClick={clearQueue}
                              >
                                {tr('清空')}
                              </Button>
                            </div>
                          </div>
                        )}
                        {index < 0 && (
                          <div className="ui-banner is-info playback-trial" role="status">
                            <span className="ui-dot is-info" aria-hidden="true" />
                            <span className="playback-trial-text" title={current.file.name}>
                              {tr('試播中（未加入佇列）')} · {current.file.name}
                            </span>
                            <Button
                              size="compact-xs"
                              variant="light"
                              leftSection={<Icon name="plus" size={12} />}
                              onClick={() =>
                                add(
                                  {
                                    row: current.row,
                                    project: current.project,
                                    entries: current.entries,
                                  },
                                  [current.file]
                                )
                              }
                            >
                              {tr('加入')}
                            </Button>
                          </div>
                        )}
                        {!items.length && (
                          <div className="playback-empty">
                            <Icon name="music" size={28} />
                            <p className="muted">{tr('佇列是空的，在檔案上按右鍵可加入')}</p>
                          </div>
                        )}
                        <div
                          className={
                            'playback-items' +
                            (queueView === 'images' ? ' playback-items-images' : '')
                          }
                        >
                          {items.map((item, position) => {
                            const isPlaying = item.id === current.id
                            const num = String(position + 1).padStart(2, '0')
                            return (
                              <div
                                key={item.id}
                                className={
                                  'playback-item' +
                                  (isPlaying ? ' playing' : '') +
                                  (dragOverId === item.id ? ' drag-over' : '')
                                }
                                draggable
                                onDragEnd={() => {
                                  dragged.current = undefined
                                  setDragOverId(undefined)
                                }}
                                onDragStart={() => (dragged.current = item.id)}
                                onDragOver={(event) => {
                                  event.preventDefault()
                                  if (dragged.current && dragged.current !== item.id) {
                                    setDragOverId(item.id)
                                  }
                                }}
                                onDragLeave={() =>
                                  setDragOverId((id) => (id === item.id ? undefined : id))
                                }
                                onDrop={(event) => {
                                  event.preventDefault()
                                  const id = dragged.current
                                  setDragOverId(undefined)
                                  if (!id || id === item.id) return
                                  setItems((list) => {
                                    const copy = list.filter((value) => value.id !== id)
                                    const moving = list.find((value) => value.id === id)
                                    if (moving) {
                                      copy.splice(
                                        copy.findIndex((value) => value.id === item.id),
                                        0,
                                        moving
                                      )
                                    }
                                    return copy
                                  })
                                }}
                              >
                                <Button
                                  variant="subtle"
                                  disabled={pending}
                                  aria-label={item.file.name}
                                  aria-current={isPlaying ? 'true' : undefined}
                                  onClick={() => void select(item)}
                                  title={queueView === 'images' ? item.file.name : item.row.path}
                                >
                                  <span className="playback-item-slot" aria-hidden="true">
                                    {isPlaying ? (
                                      <span
                                        className={'playback-eq' + (state.paused ? ' paused' : '')}
                                      >
                                        <i />
                                        <i />
                                        <i />
                                      </span>
                                    ) : (
                                      <>
                                        <span className="playback-item-index">{num}</span>
                                        <span className="playback-item-grip">
                                          <Icon name="grip" size={14} />
                                        </span>
                                      </>
                                    )}
                                  </span>
                                  <span className="playback-item-preview">
                                    <MediaThumb
                                      entry={item.file}
                                      size={18}
                                      priorityCover={rowPriorityCover(item.row)}
                                      fallbackCover={rowFallbackCover(item.row)}
                                      icon={
                                        isPlaying ? (state.paused ? 'pause' : 'play') : undefined
                                      }
                                    />
                                  </span>
                                  <span className="playback-item-text">
                                    <small className="playback-item-order">{num}</small>
                                    <strong>{item.file.name}</strong>
                                    <small className="playback-item-sub">
                                      {item.project.name} · {item.row.name}
                                    </small>
                                  </span>
                                </Button>
                                <ActionIcon
                                  className="playback-item-remove"
                                  size="sm"
                                  variant="subtle"
                                  color="gray"
                                  disabled={pending}
                                  aria-label={tr('移除') + ' ' + item.file.name}
                                  onClick={() => {
                                    // Removing the playing entry moves on to the next one; with none left it
                                    // pauses and stays open as a trial (R-267).
                                    if (current.id === item.id) {
                                      const after = items[position + 1]
                                      if (after) void select(after)
                                      else media()?.pause()
                                    }
                                    setItems((list) => list.filter((value) => value.id !== item.id))
                                  }}
                                >
                                  <Icon name="close" size={14} />
                                </ActionIcon>
                              </div>
                            )
                          })}
                        </div>
                      </Tabs.Panel>
                      <Tabs.Panel value="folder">
                        <div className="playback-queue-head">
                          <span className="playback-queue-summary">
                            {tr('{0} 個檔案', String(folderFiles.length))}
                          </span>
                          <div className="playback-tools">{views}</div>
                        </div>
                        <div
                          className={
                            'playback-items' +
                            (queueView === 'images' ? ' playback-items-images' : '')
                          }
                        >
                          {folderFiles.map((file, position) => {
                            const isPlaying =
                              folder?.row.rowId === current.row.rowId && file.id === current.file.id
                            const num = String(position + 1).padStart(2, '0')
                            return (
                              <div
                                key={file.id}
                                className={
                                  'playback-item' +
                                  (isPlaying ? ' playing' : '') +
                                  (picked.includes(file.id) ? ' picked' : '')
                                }
                                onContextMenu={(event) => queueMenu(event, file)}
                              >
                                <Button
                                  variant="subtle"
                                  aria-label={file.name}
                                  aria-pressed={picked.includes(file.id)}
                                  title={file.name}
                                  onClick={(event) =>
                                    event.ctrlKey || event.metaKey
                                      ? pickFolder(file, 'toggle')
                                      : event.shiftKey
                                        ? pickFolder(file, 'range')
                                        : void play(folder!, file)
                                  }
                                >
                                  <span className="playback-item-slot" aria-hidden="true">
                                    {isPlaying ? (
                                      <span
                                        className={'playback-eq' + (state.paused ? ' paused' : '')}
                                      >
                                        <i />
                                        <i />
                                        <i />
                                      </span>
                                    ) : (
                                      <span className="playback-item-index">{num}</span>
                                    )}
                                  </span>
                                  <span className="playback-item-preview">
                                    <MediaThumb
                                      entry={file}
                                      size={18}
                                      priorityCover={rowPriorityCover(folder?.row)}
                                      fallbackCover={rowFallbackCover(folder?.row)}
                                      icon={
                                        isPlaying ? (state.paused ? 'pause' : 'play') : undefined
                                      }
                                    />
                                  </span>
                                  <span className="playback-item-text">
                                    <small className="playback-item-order">{num}</small>
                                    <strong>{file.name}</strong>
                                  </span>
                                </Button>
                              </div>
                            )
                          })}
                        </div>
                      </Tabs.Panel>
                    </Tabs>
                  </aside>
                )}
              </div>
              {mini && (
                <footer>
                  <Slider
                    aria-label={tr('播放進度')}
                    thumbLabel={tr('播放進度')}
                    min={0}
                    max={state.duration || 1}
                    value={state.time}
                    disabled={!state.duration}
                    label={clock}
                    onChange={(value) => {
                      const node = media()
                      if (node) {
                        if (!node.getAttribute('src') && current.file.url) {
                          node.src = current.file.url
                        }
                        node.currentTime = value
                      }
                      sync()
                    }}
                  />
                  <small>
                    {clock(state.time)} / {clock(state.duration)}
                  </small>
                  <div>
                    <ActionIcon
                      variant="subtle"
                      disabled={!previous || pending}
                      aria-label={tr('上一個媒體')}
                      onClick={previous}
                    >
                      <Icon name="chevron-left" />
                    </ActionIcon>
                    <TipIconButton
                      label={withKey(tr(state.paused ? '播放' : '暫停'), 'play.toggle')}
                      tooltipProps={{ zIndex: 450 }}
                      variant="subtle"
                      aria-label={tr(state.paused ? '播放' : '暫停')}
                      onClick={togglePlay}
                    >
                      <Icon name={state.paused ? 'play' : 'pause'} />
                    </TipIconButton>
                    <ActionIcon
                      variant="subtle"
                      disabled={index < 0 || index >= items.length - 1 || pending}
                      aria-label={tr('下一個媒體')}
                      onClick={() => step(1)}
                    >
                      <Icon name="chevron-right" />
                    </ActionIcon>
                  </div>
                </footer>
              )}
              {background && (
                <div className="playback-bg-bar">
                  <div className="playback-bg-progress" aria-hidden="true">
                    <i
                      style={{
                        width:
                          state.duration > 0
                            ? `${Math.min(100, (state.time / state.duration) * 100)}%`
                            : '0%',
                      }}
                    />
                  </div>
                  <span className="playback-bg-thumb">
                    <MediaThumb
                      entry={current.file}
                      size={16}
                      priorityCover={rowPriorityCover(current.row)}
                      fallbackCover={rowFallbackCover(current.row)}
                    />
                  </span>
                  <div className="playback-bg-meta">
                    <strong title={current.file.name}>{current.file.name}</strong>
                    <small>
                      {clock(state.time)} / {clock(state.duration)}
                      {index >= 0
                        ? ` · ${tr('第 {0} / {1} 首', String(index + 1), String(items.length))}`
                        : ''}
                    </small>
                  </div>
                  <div className="playback-bg-actions">
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      disabled={!previous || pending}
                      aria-label={tr('上一個媒體')}
                      onClick={previous}
                    >
                      <Icon name="chevron-left" size={16} />
                    </ActionIcon>
                    <TipIconButton
                      label={withKey(tr(state.paused ? '播放' : '暫停'), 'play.toggle')}
                      tooltipProps={{ zIndex: 450 }}
                      variant="light"
                      size="md"
                      aria-label={tr(state.paused ? '播放' : '暫停')}
                      onClick={togglePlay}
                    >
                      <Icon name={state.paused ? 'play' : 'pause'} size={16} />
                    </TipIconButton>
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      disabled={index < 0 || index >= items.length - 1 || pending}
                      aria-label={tr('下一個媒體')}
                      onClick={() => step(1)}
                    >
                      <Icon name="chevron-right" size={16} />
                    </ActionIcon>
                    <Button
                      size="compact-xs"
                      variant="default"
                      leftSection={<Icon name="layout" size={13} />}
                      onClick={() => setMode('mini')}
                    >
                      {tr('小視窗')}
                    </Button>
                    <TipIconButton
                      label={tr('返回播放佇列')}
                      tooltipProps={{ zIndex: 450 }}
                      size="sm"
                      variant="subtle"
                      onClick={() => {
                        setShowQueue(true)
                        setMode('full')
                      }}
                    >
                      <Icon name="list" size={15} />
                    </TipIconButton>
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      aria-label={tr('關閉媒體檢視器')}
                      onClick={stop}
                    >
                      <Icon name="close" size={15} />
                    </ActionIcon>
                  </div>
                </div>
              )}
              {error && <p role="alert">{error}</p>}
            </div>
          </FocusTrap>,
          document.body
        )}
      {undo &&
        createPortal(
          <div
            key={undo.id}
            className={'playback-undo' + (background ? ' over-bg' : '')}
            role="status"
          >
            <div className="playback-undo-row">
              <span className="playback-undo-dot" aria-hidden="true" />
              <span className="playback-undo-text">
                <strong>{tr('已切換佇列')}</strong>
                <span> · {tr('原 {0} 項', String(undo.count))}</span>
              </span>
              <Button
                size="compact-xs"
                variant="light"
                onClick={() => {
                  undo.restore()
                  clearTimeout(undoTimer.current)
                  setUndo(undefined)
                }}
              >
                {tr('復原')}
              </Button>
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                aria-label={tr('關閉')}
                onClick={() => {
                  clearTimeout(undoTimer.current)
                  setUndo(undefined)
                }}
              >
                <Icon name="close" size={12} />
              </ActionIcon>
            </div>
            <div className="playback-undo-timer" aria-hidden="true">
              <i />
            </div>
          </div>,
          document.body
        )}
      {menu && folder && (
        <FileMenu
          x={menu.x}
          y={menu.y}
          count={picked.length}
          onClose={() => setMenu(undefined)}
          onAdd={() => {
            add(
              folder,
              folderFiles.filter((file) => picked.includes(file.id))
            )
            setPicked([])
            setMenu(undefined)
          }}
        />
      )}
    </Context.Provider>
  )
}
