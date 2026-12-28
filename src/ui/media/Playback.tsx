// The players of the app: one for music and one for videos, which can be open together (R-780). This part holds the two,
// sends what is to be played to the right one, and says which lies in front.
import { Button } from '@mantine/core'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

import type { MediaEntry } from '../../shared/explorer'

import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { ownCover, useMediaPanel } from './mediaPanel'
import { rowFallbackCover, rowPriorityCover, type Source, tip } from './PlaybackQueue'
import { usePlayingNames } from './PlaybackTags'
import { swapBars } from './playerMotion'
import { loadPlayerSizes } from './playerSizes'
import { MINI, PlayerWindow } from './PlayerWindow'
import type { QueueView } from './QueueViewSwitch'
import { createSoundDesk, otherKind, type PlayerKind } from './soundDesk'
import { type PlayerHub, usePlayer } from './usePlayer'

import './media-workspace.css'

type PlaybackApi = {
  open: (source: Source, file: MediaEntry) => Promise<void>
  add: (source: Source, files: MediaEntry[]) => void
  // R-390: the queue of the player for the file at `start` becomes these files (those of its kind) and that one plays;
  // the answer puts the previous queue back (what is playing goes on). Nothing happens without a playable file.
  // `shuffle` mixes all of them with the shuffle switch on (R-748); without it the new queue plays in the order given,
  // with the switch off.
  // The folder on screen, which the large player lists beside its queue.
  source: (source: Source) => void
  replace: (
    source: Source,
    files: MediaEntry[],
    start: number,
    options?: { shuffle?: boolean }
  ) => (() => void) | undefined
  // The song playing now, so a folder page can mark it.
  playing?: { rowId: string; fileId: string }
  reconcile: (ids: string[]) => void
}

const Context = createContext<PlaybackApi | null>(null)
export const usePlayback = () => useContext(Context)

const kindOf = (file: MediaEntry | undefined): PlayerKind | undefined =>
  file?.kind === 'audio' || file?.kind === 'video' ? file.kind : undefined
const shellOf = (kind: PlayerKind) =>
  document.querySelector(`.global-playback[data-player="${kind}"]`)

const UNDO_MS = 8000

export function PlaybackProvider({ children }: { children: ReactNode }) {
  useLocale()
  // The one that sounded last has the keys; the one in front is what was touched last, and what the bar shows.
  const [last, setLast] = useState<PlayerKind>('audio')
  const [front, setFront] = useState<PlayerKind>('audio')
  const [view, setView] = useState<QueueView>('list')
  const [undo, setUndo] = useState<{ id: number; restore: () => void; count: number }>()
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(undoTimer.current), [])
  useEffect(loadPlayerSizes, [])

  const [desk] = useState(() =>
    createSoundDesk((kind) => {
      setLast(kind)
      setFront(kind)
    })
  )
  const [hub] = useState<PlayerHub>(() => ({
    desk,
    toFront: (kind, size) => {
      const other = otherKind(kind)
      // Alone it is the one the keys are for, also before it has played.
      if (!latest.current[other].isOpen()) return desk.choose(kind)
      const isOtherShown = inBar(other) && desk.turns[other].isWanted()
      // Put into the bar while silent, it does not hide the one that sounds there.
      if (size === 'bar' && isOtherShown && !desk.turns[kind].isWanted()) setFront(other)
      else setFront(kind)
    },
    opens: (kind) => {
      if (kind === 'video') latest.current.audio.giveWay()
    },
    closed: (kind) => {
      desk.leave(kind)
      if (kind === 'video') latest.current.audio.comeBack()
    },
    isCornerTaken: (kind) => {
      const other = latest.current[otherKind(kind)]
      if (!other.isOpen() || other.sizeNow() !== 'mini') return false
      const box = shellOf(other.kind)?.getBoundingClientRect()
      // The usual place in media-workspace.css: 8px from the right, 72px from the bottom.
      return (
        !box ||
        (box.right > window.innerWidth - 8 - MINI.width &&
          box.bottom > window.innerHeight - 72 - MINI.height)
      )
    },
    replaced: (count, restore) => {
      clearTimeout(undoTimer.current)
      setUndo(count ? { id: Date.now(), restore, count } : undefined)
      if (count) undoTimer.current = setTimeout(() => setUndo(undefined), UNDO_MS)
    },
  }))
  const audio = usePlayer('audio', hub)
  const video = usePlayer('video', hub)
  const players = { audio, video }
  const latest = useRef(players)
  latest.current = players
  const inBar = (kind: PlayerKind) =>
    latest.current[kind].isOpen() && latest.current[kind].sizeNow() === 'bar'

  const isBar = (kind: PlayerKind) => !!players[kind].current && players[kind].size === 'bar'
  const hasBar = isBar('audio') || isBar('video')
  // There is one bar: with both in it, one lies behind the other.
  const shownBar = isBar('audio') && isBar('video') ? front : undefined
  useEffect(() => {
    document.documentElement.classList.toggle('has-bg-playback', hasBar)
    return () => document.documentElement.classList.remove('has-bg-playback')
  }, [hasBar])
  // The bar's switch names the one behind.
  const behind = shownBar && players[otherKind(shownBar)].current
  const namesOf = usePlayingNames(useMemo(() => (behind ? [behind] : []), [behind]))
  const wasShown = useRef(shownBar)
  useLayoutEffect(() => {
    const before = wasShown.current
    wasShown.current = shownBar
    if (!before || !shownBar || before === shownBar) return
    const [next, old] = [shellOf(shownBar), shellOf(before)]
    if (next && old) swapBars(next, old)
  }, [shownBar])
  // What played goes on in the other one; both stay silent if nothing did.
  const swap = () => {
    const other = otherKind(front)
    const isPlaying = desk.turns[front].isWanted()
    players[front].setQueueOpen(false)
    if (!isPlaying) return desk.choose(other)
    desk.turns[other].ask()
    desk.control(other)?.play()
  }

  // The media keys are for the player that sounded last.
  const keyed = players[last].current ? players[last] : players[otherKind(last)]
  const isSilent = () => desk.control(keyed.kind)?.node()?.paused !== false
  useMediaPanel(
    keyed.current,
    keyed.current
      ? [
          rowPriorityCover(keyed.current.row),
          ownCover(keyed.current.file),
          rowFallbackCover(keyed.current.row, true),
        ]
      : [],
    keyed.isPaused,
    {
      play: () => isSilent() && keyed.toggle(),
      // The keys are the queue's while it has an item; when it is silent, Pause still stops a video of a folder page.
      pause: () => {
        if (!isSilent()) return keyed.toggle()
        for (const node of document.querySelectorAll<HTMLMediaElement>('audio,video')) node.pause()
      },
      previous: keyed.previous && (() => !keyed.isPending && keyed.previous?.()),
      next: keyed.next && (() => !keyed.isPending && keyed.next?.()),
    }
  )

  // Time updates stay inside the player; they must not rerender the folder workspace.
  const playingRow = audio.current?.row.rowId
  const playingFile = audio.current?.file.id
  const api = useMemo<PlaybackApi>(
    () => ({
      open: async (source, file) => {
        const kind = kindOf(file)
        if (kind) await latest.current[kind].open(source, file)
      },
      add: (source, files) => {
        latest.current.audio.add(source, files)
        latest.current.video.add(source, files)
      },
      replace: (source, files, start, { shuffle } = {}) => {
        const wanted = files.filter(kindOf)
        const first = files[start] && kindOf(files[start]) ? files[start] : wanted[0]
        const kind = kindOf(first)
        if (!kind) return undefined
        const same = wanted.filter((file) => file.kind === kind)
        return latest.current[kind].replace(source, same, same.indexOf(first), shuffle)
      },
      source: (source) => {
        latest.current.audio.setFolder(source)
        latest.current.video.setFolder(source)
      },
      reconcile: (ids) => {
        latest.current.audio.reconcile(ids)
        latest.current.video.reconcile(ids)
      },
      playing: playingRow && playingFile ? { rowId: playingRow, fileId: playingFile } : undefined,
    }),
    [playingRow, playingFile]
  )

  return (
    <Context.Provider value={api}>
      {children}
      {(['audio', 'video'] as const).map((kind) => {
        return (
          <PlayerWindow
            key={kind}
            player={players[kind]}
            desk={desk}
            isFront={front === kind}
            isBehind={!!shownBar && shownBar !== kind}
            swap={
              shownBar === kind && behind ? { name: namesOf(behind).title, run: swap } : undefined
            }
            touch={() => setFront(kind)}
            view={view}
            changeView={setView}
          />
        )
      })}
      {undo &&
        createPortal(
          <div key={undo.id} className={'playback-undo' + (hasBar ? ' over-bg' : '')} role="status">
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
    </Context.Provider>
  )
}
