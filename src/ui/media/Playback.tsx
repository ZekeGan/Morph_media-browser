import { Button, FocusTrap, Tabs } from '@mantine/core'
import {
  createContext,
  type ReactNode,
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
import { restoreUpcoming, shuffleUpcoming } from '../../shared/play-queue'

import { ViewToggle } from '../browse/ViewToggle'
import { folderCoverAsset } from '../cells/folderCover'
import { Banner } from '../common/Banner'
import { ConfirmBar } from '../common/ConfirmBar'
import { EmptyState } from '../common/EmptyState'
import { Icon } from '../common/icons'
import { loadable } from '../common/loadable'
import { LoadingMark } from '../common/LoadingMark'
import { requestMemoryTrim } from '../common/memoryTrim'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { FileMenu } from './FileMenu'
import { ownCover, useMediaPanel } from './mediaPanel'
import { MediaThumb } from './MediaThumb'
import { PlaybackControls, ShuffleButton, type ShuffleSwitch } from './PlaybackControls'
import { clock, PlaybackProgress } from './PlaybackProgress'
import { type PlayingFile, type PlayingNames, usePlayingNames } from './PlaybackTags'
import { PlayOrderButton, usePlayOrder } from './playOrder'
import { episodePlace, isPodcast, podcastFolder, saveEpisodePlace } from './podcast'
import { useVideoPlaces } from './videoPlace'
import { VideoPlaceMark, videoPlaceText } from './VideoPlaceMark'

import './media-workspace.css'

// Seconds into a song after which "previous" means its start.
const RESTART_AFTER = 3

const VideoViewer = loadable(
  async () => (await import('../video/VideoViewer')).VideoViewer,
  LoadingMark
)
const AudioViewer = loadable(async () => (await import('./AudioViewer')).AudioViewer, LoadingMark)

type Source = { row: FolderRow; project: Project; entries: MediaEntry[] }
type Item = Source & { id: string; file: MediaEntry }
type PlaybackApi = {
  open: (source: Source, file: MediaEntry) => Promise<void>
  add: (source: Source, files: MediaEntry[]) => void
  // R-390: the queue becomes these files and the one at `start` plays in the mini player; the answer puts the
  // previous queue back (what is playing goes on). Nothing happens without a playable file.
  // `big` plays in the big viewer instead of the mini player (videos). `shuffle` mixes all of them with the shuffle
  // switch on (R-748); without it the new queue plays in the order given, with the switch off.
  replace: (
    source: Source,
    files: MediaEntry[],
    start: number,
    options?: { big?: boolean; shuffle?: boolean }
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
// Tooltips of the player lie above it.
const tip = { zIndex: 'var(--layer-viewer-menu)' }

// The whole name on hover, for lines that may be cut off.
const fullName = ({ title, artist }: PlayingNames) => (artist ? title + '\n' + artist : title)

const rowPriorityCover = (row?: FolderRow) => {
  const asset = folderCoverAsset(row)
  return row && asset ? mediaUrl(`asset/${row.rowId}/${asset.assetId}`) : undefined
}
const rowFallbackCover = (row?: FolderRow, full = false) =>
  row ? mediaUrl(`cover/${row.rowId}${full ? '?full=1' : ''}`) : undefined

export function PlaybackProvider({ children }: { children: ReactNode }) {
  useLocale()
  const order = usePlayOrder()
  // In the order they play. While shuffle is on, `original` holds the ids in the order they had before (R-748).
  const [items, setItems] = useState<Item[]>([])
  const [original, setOriginal] = useState<string[]>()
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
  const originalRef = useRef(original)
  const currentRef = useRef(current)
  const pickAnchor = useRef<number | undefined>(undefined)
  itemsRef.current = items
  originalRef.current = original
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
  const replace = useCallback<PlaybackApi['replace']>((value, files, start, options = {}) => {
    const wanted = files.filter((file) => ['audio', 'video'].includes(file.kind))
    if (!wanted.length) return undefined
    const previous = itemsRef.current
    const previousOriginal = originalRef.current
    const made = wanted.map((file) => make(value, file))
    const mixed = options.shuffle ? shuffleUpcoming(made, undefined) : undefined
    const next = mixed?.items ?? made
    const change = (list: Item[], order: string[] | undefined) => {
      itemsRef.current = list
      originalRef.current = order
      setItems(list)
      setOriginal(order)
    }
    change(next, mixed?.original)
    setFolder(value)
    focus.current = document.activeElement as HTMLElement
    setShowQueue(false)
    // R-675: keep background playback mode when switching albums/tracks instead of popping the mini window back up.
    setMode((prev) =>
      options.big ? 'full' : currentRef.current && prev === 'background' ? 'background' : 'mini'
    )
    void select(next[Math.min(Math.max(0, start), next.length - 1)])
    const restore = () => change(previous, previousOriginal)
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
    setOriginal(undefined)
    setConfirmClear(false)
  }
  const shuffle: ShuffleSwitch = {
    isOn: !!original,
    isDisabled: pending || (!original && items.length < 2),
    change: () => {
      if (original) {
        setItems(restoreUpcoming(items, original, current?.id))
        setOriginal(undefined)
      } else {
        const mixed = shuffleUpcoming(items, current?.id)
        setItems(mixed.items)
        setOriginal(mixed.original)
      }
    },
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
  const next = index >= 0 && index < items.length - 1 ? () => step(1) : undefined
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
      next: next && (() => !pending && next()),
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
  const seek = (value: number) => {
    const node = media()
    if (node) {
      if (!node.getAttribute('src') && current?.file.url) node.src = current.file.url
      node.currentTime = value
    }
    sync()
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
  // The queue's names are read once it is looked at.
  const namedFiles = useMemo<PlayingFile[]>(
    () => [
      ...(current ? [current] : []),
      ...(full && showQueue
        ? [...items, ...folderFiles.map((file) => ({ row: folder!.row, file }))]
        : []),
    ],
    [current, full, showQueue, items, folder]
  )
  const namesOf = usePlayingNames(namedFiles)
  // R-747: the lists follow how far each video was watched.
  useVideoPlaces()
  const names = current && namesOf(current)
  const isVideo = current?.file.kind === 'video'
  const openLarge = () => {
    setShowQueue(true)
    setMode('full')
  }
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
  const progress = (isOnEdge: boolean) => (
    // Another song ends a drag, which would otherwise go on in it.
    <PlaybackProgress
      key={current?.id}
      time={state.time}
      duration={state.duration}
      seek={seek}
      isOnEdge={isOnEdge}
    />
  )
  const smallControls = (
    <PlaybackControls
      isVideo={isVideo}
      isPaused={state.paused}
      toggle={togglePlay}
      previous={pending ? undefined : previous}
      next={pending ? undefined : next}
      shuffle={shuffle}
    />
  )
  return (
    <Context.Provider value={api}>
      {children}
      {!current && error && (
        <p className="playback-launcher" role="alert">
          {error}
        </p>
      )}
      {current &&
        names &&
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
                  <div className="playback-names" data-reading={names.isReading || undefined}>
                    {/* The large music player has the name under its cover (R-755). */}
                    {(mini || isVideo) && <strong title={names.title}>{names.title}</strong>}
                    {mini && names.artist ? (
                      <small title={names.artist}>{names.artist}</small>
                    ) : (
                      <small title={current.row.path}>
                        {current.project.name} · {current.row.name}
                      </small>
                    )}
                  </div>
                  <TipIconButton
                    label={tr('背景播放')}
                    tooltipProps={tip}
                    variant="subtle"
                    onClick={() => {
                      setShowQueue(false)
                      setMode('background')
                    }}
                  >
                    <Icon name="to-bar" size={16} />
                  </TipIconButton>
                  <TipIconButton
                    key={mode}
                    label={tr(mini ? '返回播放佇列' : '縮小播放')}
                    tooltipProps={tip}
                    variant="subtle"
                    onClick={mini ? openLarge : () => setMode('mini')}
                  >
                    <Icon name={mini ? 'large-window' : 'mini-window'} size={16} />
                  </TipIconButton>
                  {full && (
                    <TipIconButton
                      label={tr('切換媒體佇列')}
                      tooltipProps={tip}
                      variant={showQueue ? 'light' : 'subtle'}
                      aria-pressed={showQueue}
                      onClick={() => setShowQueue(!showQueue)}
                    >
                      <Icon name="list" size={16} />
                    </TipIconButton>
                  )}
                  <TipIconButton
                    label={tr('關閉媒體檢視器')}
                    tooltipProps={tip}
                    variant="subtle"
                    onClick={stop}
                  >
                    <Icon name="close" size={16} />
                  </TipIconButton>
                </header>
              )}
              {/* In the bar the player only plays on, out of sight: Tab must not stop in it. */}
              <div className="playback-layout" inert={background}>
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
                  {current.file.kind === 'audio' ? (
                    <AudioViewer
                      key={current.id}
                      background
                      file={current.file}
                      cover={coverUrl}
                      fallbackCover={fallbackCoverUrl}
                      covers={current.entries.filter((file) => file.kind === 'image')}
                      previous={previous}
                      next={next}
                      first={index > 0 ? () => void select(items[0]) : undefined}
                      startAt={resumeAt}
                      names={names}
                      shuffle={shuffle}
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
                      next={next}
                      initialFileId={current.file.id}
                      hideStrip
                    />
                  )}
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
                            {/* Music has them among its controls; the video player has no room of its own. */}
                            {isVideo && <ShuffleButton shuffle={shuffle} />}
                            {isVideo && <PlayOrderButton />}
                            {views}
                            {items.length > 0 && (
                              <TipIconButton
                                label={tr('清空佇列')}
                                size="sm"
                                variant={confirmClear ? 'light' : 'subtle'}
                                color={confirmClear ? 'red' : 'gray'}
                                tooltipProps={{ zIndex: 'var(--layer-viewer-menu)' }}
                                disabled={pending}
                                onClick={() => setConfirmClear((value) => !value)}
                              >
                                <Icon name="trash" size={14} />
                              </TipIconButton>
                            )}
                          </div>
                        </div>
                        {confirmClear && items.length > 0 && (
                          <ConfirmBar
                            className="playback-clear-confirm"
                            role="region"
                            aria-label={tr('清空佇列')}
                            question={tr('確定清空目前佇列（{0} 項）？', String(items.length))}
                            action={tr('清空')}
                            color="red"
                            onCancel={() => setConfirmClear(false)}
                            onConfirm={clearQueue}
                          />
                        )}
                        {index < 0 && (
                          <Banner
                            className="playback-trial"
                            kind="info"
                            icon="music"
                            role="status"
                            action={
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
                            }
                          >
                            <span className="playback-trial-text" title={names.title}>
                              {tr('試播中（未加入佇列）')} · {names.title}
                            </span>
                          </Banner>
                        )}
                        {!items.length && (
                          <EmptyState
                            isCompact
                            icon="music"
                            text={tr('佇列是空的，在檔案上按右鍵可加入')}
                          />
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
                            const named = namesOf(item)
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
                                  aria-label={named.label}
                                  aria-current={isPlaying ? 'true' : undefined}
                                  onClick={() => void select(item)}
                                  title={queueView === 'images' ? fullName(named) : item.row.path}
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
                                  <span
                                    className="playback-item-preview"
                                    data-kind={item.file.kind}
                                  >
                                    <VideoPlaceMark row={item.row} file={item.file} />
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
                                  <span
                                    className="playback-item-text"
                                    data-reading={named.isReading || undefined}
                                  >
                                    <small className="playback-item-order">{num}</small>
                                    <strong title={named.title}>{named.title}</strong>
                                    <small className="playback-item-sub">
                                      {[
                                        videoPlaceText(item.row, item.file),
                                        named.artist || item.project.name + ' · ' + item.row.name,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </small>
                                  </span>
                                </Button>
                                <TipIconButton
                                  className="playback-item-remove"
                                  label={tr('移除')}
                                  tooltipProps={tip}
                                  size="sm"
                                  variant="subtle"
                                  color="gray"
                                  disabled={pending}
                                  aria-label={tr('移除') + ' ' + named.label}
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
                                </TipIconButton>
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
                            const named = namesOf({ row: folder!.row, file })
                            const watched = videoPlaceText(folder!.row, file)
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
                                  aria-label={named.label}
                                  aria-pressed={picked.includes(file.id)}
                                  title={fullName(named)}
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
                                  <span className="playback-item-preview" data-kind={file.kind}>
                                    <VideoPlaceMark row={folder!.row} file={file} />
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
                                  <span
                                    className="playback-item-text"
                                    data-reading={named.isReading || undefined}
                                  >
                                    <small className="playback-item-order">{num}</small>
                                    <strong>{named.title}</strong>
                                    {watched && (
                                      <small className="playback-item-sub">{watched}</small>
                                    )}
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
                  {progress(false)}
                  {smallControls}
                </footer>
              )}
              {background && (
                <div className="playback-bg-bar">
                  {progress(true)}
                  <div className="playback-bg-song">
                    <span className="playback-bg-thumb">
                      <MediaThumb
                        entry={current.file}
                        size={16}
                        priorityCover={rowPriorityCover(current.row)}
                        fallbackCover={rowFallbackCover(current.row)}
                      />
                    </span>
                    <div className="playback-bg-meta">
                      <strong title={fullName(names)} data-reading={names.isReading || undefined}>
                        {names.title}
                      </strong>
                      <small>
                        {clock(state.time)} / {clock(state.duration)}
                      </small>
                    </div>
                  </div>
                  {smallControls}
                  <div className="playback-bg-actions">
                    <TipIconButton
                      label={tr('小視窗')}
                      tooltipProps={tip}
                      variant="subtle"
                      onClick={() => setMode('mini')}
                    >
                      <Icon name="mini-window" size={16} />
                    </TipIconButton>
                    <TipIconButton
                      label={tr('返回播放佇列')}
                      tooltipProps={tip}
                      variant="subtle"
                      onClick={openLarge}
                    >
                      <Icon name="list" size={16} />
                    </TipIconButton>
                    <TipIconButton
                      label={tr('關閉媒體檢視器')}
                      tooltipProps={tip}
                      variant="subtle"
                      onClick={stop}
                    >
                      <Icon name="close" size={16} />
                    </TipIconButton>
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
              <TipIconButton
                label={tr('關閉')}
                tooltipProps={tip}
                size={24}
                variant="subtle"
                color="gray"
                onClick={() => {
                  clearTimeout(undoTimer.current)
                  setUndo(undefined)
                }}
              >
                <Icon name="close" size={14} />
              </TipIconButton>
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
