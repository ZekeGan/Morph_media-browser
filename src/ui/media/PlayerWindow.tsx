// Draws one player (usePlayer.ts) in each of its three sizes: over the whole window, a small window that can be moved,
// and the bar at the bottom.
import { FocusTrap } from '@mantine/core'
import {
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

import type { MediaEntry } from '../../shared/explorer'

import { Icon } from '../common/icons'
import { loadable } from '../common/loadable'
import { LoadingMark } from '../common/LoadingMark'
import { useThumbMotion } from '../common/thumbMotion'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { MediaThumb } from './MediaThumb'
import { PlaybackControls } from './PlaybackControls'
import { fullName, type Item, rowFallbackCover, rowPriorityCover, tip } from './PlaybackQueue'
import { type PlayingFile, usePlayingNames } from './PlaybackTags'
import { PlaybackTray } from './PlaybackTray'
import { PlayerProgress, PlayerTimes } from './playerClock'
import { glideFrom, usePlayerSizeMotion, useSongMotion } from './playerMotion'
import { PlayerQueuePanel } from './PlayerQueuePanel'
import type { QueueView } from './QueueViewSwitch'
import type { SoundDesk } from './soundDesk'
import type { Player } from './usePlayer'
import { useVideoPlaces } from './videoPlace'

const VideoViewer = loadable(
  async () => (await import('../video/VideoViewer')).VideoViewer,
  LoadingMark
)
const AudioViewer = loadable(async () => (await import('./AudioViewer')).AudioViewer, LoadingMark)

// A press on the small window's name that moves less than this many pixels is a click, not a drag.
const CLICK_SLIP = 4
export const MINI = { width: 380, height: 300 }

const constrain = (x: number, y: number) => ({
  x: Math.max(0, Math.min(x, window.innerWidth - Math.min(MINI.width, window.innerWidth))),
  y: Math.max(0, Math.min(y, window.innerHeight - MINI.height)),
})
// To the nearest edge.
const snap = (x: number, y: number) => {
  const point = constrain(x, y)
  const right = Math.max(0, window.innerWidth - MINI.width)
  const bottom = Math.max(0, window.innerHeight - MINI.height)
  const edges = [point.x, right - point.x, point.y, bottom - point.y]
  const edge = edges.indexOf(Math.min(...edges))
  return constrain(
    edge === 0 ? 8 : edge === 1 ? right - 8 : point.x,
    edge === 2 ? 8 : edge === 3 ? bottom - 8 : point.y
  )
}

// Where the small window was moved to, and what the pointer does to its header.
function useMiniPlace(inside: RefObject<HTMLElement | null>, isMini: boolean, onName: () => void) {
  const [place, setPlace] = useState<{ x: number; y: number }>()
  const drag = useRef<{
    x: number
    y: number
    left: number
    top: number
    isOnName: boolean
    isMoved: boolean
  }>(undefined)
  // Where it was let go; it glides from there to the edge.
  const dropped = useRef<DOMRect>(undefined)
  useLayoutEffect(() => {
    const shell = inside.current?.closest('.global-playback')
    if (shell && dropped.current) glideFrom(shell, dropped.current)
    dropped.current = undefined
  }, [place])
  useEffect(() => {
    const resize = () => setPlace((value) => (value ? constrain(value.x, value.y) : value))
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  const header = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const target = event.target as HTMLElement
      if (!isMini || target.closest('button')) return
      const rect = event.currentTarget.parentElement!.getBoundingClientRect()
      drag.current = {
        x: event.clientX,
        y: event.clientY,
        left: rect.left,
        top: rect.top,
        isOnName: !!target.closest('.playback-names'),
        isMoved: false,
      }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const start = drag.current
      if (!start) return
      const [x, y] = [event.clientX - start.x, event.clientY - start.y]
      if (Math.hypot(x, y) >= CLICK_SLIP) start.isMoved = true
      if (start.isMoved) setPlace(constrain(start.left + x, start.top + y))
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const start = drag.current
      drag.current = undefined
      if (start?.isMoved) {
        dropped.current = event.currentTarget.parentElement!.getBoundingClientRect()
        setPlace(snap(start.left + event.clientX - start.x, start.top + event.clientY - start.y))
      } else if (start?.isOnName) onName()
    },
  }
  return { place, header }
}

// R-767: comes and goes with the player's window, which a video part that is still loading does not.
function WindowMotion({
  inside,
  media,
}: {
  inside: RefObject<HTMLElement | null>
  media?: string
}) {
  useThumbMotion(inside, media, '.global-playback')
  return null
}

interface PlayerWindowProps {
  player: Player
  desk: SoundDesk
  // In front of the other player.
  isFront: boolean
  // Both are in the bar and the other one is shown there.
  isBehind: boolean
  // Shows the other one in the bar.
  swap?: { name: string; run: () => void }
  touch: () => void
  view: QueueView
  changeView: (view: QueueView) => void
}

export function PlayerWindow(props: PlayerWindowProps) {
  const { player, isBehind } = props
  const { kind, items, current, folder, size, body, index } = player
  useLocale()
  const isFull = size === 'full'
  const isMini = size === 'mini'
  const isVideo = kind === 'video'
  const isQueueOpen = player.isQueueOpen && !isBehind
  const openLarge = () => player.changeSize('full')

  usePlayerSizeMotion(body, size)
  // A video shows its own first picture.
  useSongMotion(body, isVideo ? undefined : current?.id, player.way)
  const { place, header } = useMiniPlace(body, isMini, openLarge)
  // R-747: the lists follow how far each video was watched.
  useVideoPlaces()

  const queuePanel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (queuePanel.current) queuePanel.current.inert = !isQueueOpen
  }, [isQueueOpen, size, current])

  const folderFiles = useMemo<MediaEntry[]>(
    () => folder?.entries.filter((file) => file.kind === kind) ?? [],
    [folder]
  )
  // The queue's names are read once it is looked at.
  const namedFiles = useMemo<PlayingFile[]>(
    () => [
      ...(current ? [current] : []),
      ...(isQueueOpen ? items : []),
      ...(isFull && isQueueOpen ? folderFiles.map((file) => ({ row: folder!.row, file })) : []),
    ],
    [current, isFull, isQueueOpen, items, folder]
  )
  const namesOf = usePlayingNames(namedFiles)

  if (!current) {
    return player.error ? (
      <p className="playback-launcher" role="alert">
        {player.error}
      </p>
    ) : null
  }

  const names = namesOf(current)
  const cover = rowPriorityCover(current.row)
  const fallbackCover = rowFallbackCover(current.row, true)
  const queue = {
    items,
    currentId: current.id,
    isPaused: player.isPaused,
    isPending: player.isPending,
    namesOf,
    play: (item: Item) => void player.select(item),
    move: player.moveItem,
    remove: player.removeItem,
  }
  const progress = (isOnEdge: boolean) => (
    // Another song ends a drag, which would otherwise go on in it.
    <PlayerProgress
      key={current.id}
      clock={player.clock}
      item={current.id}
      seek={player.seek}
      isOnEdge={isOnEdge}
    />
  )
  const smallControls = (
    <PlaybackControls
      isVideo={isVideo}
      isPaused={player.isPaused}
      toggle={player.toggle}
      previous={player.isPending ? undefined : player.previous}
      next={player.isPending ? undefined : player.next}
      shuffle={player.shuffle}
    />
  )
  const queueButton = (
    <TipIconButton
      label={tr('切換媒體佇列')}
      tooltipProps={tip}
      variant={isQueueOpen ? 'light' : 'subtle'}
      aria-pressed={isQueueOpen}
      data-queue-button
      onClick={() => player.setQueueOpen((isOpen) => !isOpen)}
    >
      <Icon name="list" size={16} />
    </TipIconButton>
  )
  const closeButton = (
    <TipIconButton
      label={tr('關閉媒體檢視器')}
      tooltipProps={tip}
      variant="subtle"
      onClick={player.close}
    >
      <Icon name="close" size={16} />
    </TipIconButton>
  )

  const viewer = isVideo ? (
    <VideoViewer
      key={current.id}
      background
      row={current.row}
      entries={[current.file, ...current.entries.filter((file) => file.kind === 'subtitle')]}
      run={(request) => window.explorer.request(request)}
      busy={false}
      autoplay
      autoNext={false}
      changeAutoNext={async () => false}
      changeAutoplay={async () => false}
      previous={index > 0 ? player.previous : undefined}
      next={player.next}
      initialFileId={current.file.id}
      hideStrip
      turn={props.desk.turns.video}
      control={props.desk.attach.video}
    />
  ) : (
    <AudioViewer
      key={current.id}
      background
      file={current.file}
      cover={cover}
      fallbackCover={fallbackCover}
      covers={current.entries.filter((file) => file.kind === 'image')}
      previous={player.previous}
      next={player.next}
      first={player.first}
      startAt={player.startAt}
      names={names}
      shuffle={player.shuffle}
      turn={props.desk.turns.audio}
      control={props.desk.attach.audio}
    />
  )

  const sizeClass = isFull
    ? 'playback-full media-viewer-shell overlay-frame'
    : isMini
      ? 'playback-mini'
      : 'playback-background'
  const smallName = tr(isVideo ? '影片播放器' : '音樂播放器')
  return createPortal(
    <FocusTrap active={isFull}>
      <div
        className={'global-playback ' + sizeClass}
        role={isFull ? 'dialog' : 'region'}
        aria-modal={isFull ? true : undefined}
        aria-label={isFull ? tr('播放佇列') : smallName}
        data-player={kind}
        data-queue={(!isFull && isQueueOpen) || undefined}
        data-front={props.isFront || undefined}
        data-behind={isBehind || undefined}
        data-beside={(isMini && player.isBeside) || undefined}
        inert={isBehind}
        style={
          isMini && place
            ? ({
                left: place.x,
                top: place.y,
                right: 'auto',
                bottom: 'auto',
                marginBottom: 0,
                '--mini-top': place.y + 'px',
              } as CSSProperties)
            : undefined
        }
        onPointerDownCapture={props.touch}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !isFull) return
          event.stopPropagation()
          // R-554: when the queue drawer is open, Esc closes only the drawer without interrupting playback.
          if (isQueueOpen) player.setQueueOpen(false)
          else player.changeSize('mini')
        }}
      >
        {size !== 'bar' && (
          <header {...header}>
            <div className="playback-names" data-reading={names.isReading || undefined}>
              {/* The large music player has the name under its cover (R-755). */}
              {(isMini || isVideo) && <strong title={names.title}>{names.title}</strong>}
              {isMini && names.artist ? (
                <small title={names.artist}>{names.artist}</small>
              ) : (
                <small title={current.row.path}>
                  {current.project.name} · {current.row.name}
                </small>
              )}
            </div>
            <TipIconButton
              label={tr(isVideo ? '只聽聲音' : '背景播放')}
              tooltipProps={tip}
              variant="subtle"
              onClick={() => player.changeSize('bar')}
            >
              <Icon name="to-bar" size={16} />
            </TipIconButton>
            <TipIconButton
              key={size}
              label={tr(isMini ? '回到大視窗' : '縮小播放')}
              tooltipProps={tip}
              variant="subtle"
              onClick={isMini ? openLarge : () => player.changeSize('mini')}
            >
              <Icon name={isMini ? 'large-window' : 'mini-window'} size={16} />
            </TipIconButton>
            {!isMini && queueButton}
            {closeButton}
          </header>
        )}
        {/* In the bar the player only plays on, out of sight: Tab must not stop in it. */}
        <div className="playback-layout" inert={size === 'bar'}>
          {/* Opening the big player puts the focus here, not on its first button. */}
          <div
            ref={body}
            className="playback-media"
            tabIndex={-1}
            data-autofocus
            onClick={(event) => {
              // The keyboard opens the menu of the cover instead.
              const isOnCover = (event.target as HTMLElement).closest('.album-cover')
              if (isMini && event.detail && isOnCover) openLarge()
            }}
            onTimeUpdateCapture={player.sync}
            onDurationChangeCapture={player.sync}
            onPlayCapture={player.sync}
            onPauseCapture={player.onPause}
            onEndedCapture={player.onEnded}
          >
            {viewer}
          </div>
          {isFull && (
            <aside
              ref={queuePanel}
              className={isQueueOpen ? 'playback-queue-open' : ''}
              aria-hidden={!isQueueOpen}
            >
              <PlayerQueuePanel
                player={player}
                current={current}
                queue={queue}
                folderFiles={folderFiles}
                view={props.view}
                changeView={props.changeView}
              />
            </aside>
          )}
        </div>
        {isMini && (
          <footer>
            {progress(false)}
            {/* R-814: the queue button at the far right of the controls, under which the queue unfolds. */}
            <div className="playback-mini-row">
              {smallControls}
              {queueButton}
            </div>
          </footer>
        )}
        {size === 'bar' && (
          <div className="playback-bg-bar">
            {progress(true)}
            <button
              type="button"
              className="playback-bg-song"
              aria-label={tr('回到大視窗') + ' ' + names.title}
              onClick={openLarge}
            >
              <span className="playback-bg-thumb">
                <MediaThumb
                  entry={current.file}
                  size={16}
                  priorityCover={cover}
                  fallbackCover={rowFallbackCover(current.row)}
                />
              </span>
              <span className="playback-bg-meta">
                <strong title={fullName(names)} data-reading={names.isReading || undefined}>
                  {names.title}
                </strong>
                <small>
                  <PlayerTimes clock={player.clock} item={current.id} />
                </small>
              </span>
            </button>
            {smallControls}
            <div className="playback-bg-actions">
              {props.swap && (
                <TipIconButton
                  label={tr(isVideo ? '切換到音樂：{0}' : '切換到影片：{0}', props.swap.name)}
                  tooltipProps={tip}
                  variant="subtle"
                  onClick={props.swap.run}
                >
                  <Icon name={isVideo ? 'music' : 'video'} size={16} />
                </TipIconButton>
              )}
              <TipIconButton
                label={tr('小視窗')}
                tooltipProps={tip}
                variant="subtle"
                onClick={() => player.changeSize('mini')}
              >
                <Icon name="mini-window" size={16} />
              </TipIconButton>
              {queueButton}
              {closeButton}
            </div>
          </div>
        )}
        <WindowMotion
          inside={body}
          // As the list names it (mediaIdentity); the player's own copy of the file does not know its folder.
          media={isVideo ? current.row.rowId + '/' + current.file.id : undefined}
        />
        {!isFull && (
          <PlaybackTray
            key={size}
            {...queue}
            isOpen={isQueueOpen}
            isBar={size === 'bar'}
            current={current}
            close={() => player.setQueueOpen(false)}
            openLarge={openLarge}
          />
        )}
        {player.error && <p role="alert">{player.error}</p>}
      </div>
    </FocusTrap>,
    document.body
  )
}
