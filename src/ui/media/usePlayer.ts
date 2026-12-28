// One player of the app: the music player and the video player are the same thing twice (R-780). It holds its queue,
// what it plays and its size; PlayerWindow.tsx draws it, Playback.tsx holds the two together and soundDesk.ts decides
// which of them sounds.
import { type SyntheticEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { restoreUpcoming, shuffleUpcoming } from '../../shared/play-queue'

import { requestMemoryTrim } from '../common/memoryTrim'
import { t as tr } from '../i18n'
import type { ShuffleSwitch } from './PlaybackControls'
import type { Item, Source } from './PlaybackQueue'
import { createPlayerClock } from './playerClock'
import { type PlayerSize, rememberedSize, rememberSize } from './playerSizes'
import { usePlayOrder } from './playOrder'
import { episodePlace, isPodcast, podcastFolder, saveEpisodePlace, usePodcasts } from './podcast'
import type { PlayerKind, SoundDesk } from './soundDesk'

// Seconds into a song after which "previous" means its start.
const RESTART_AFTER = 3

// What a player needs of the other one and of the app around both.
export interface PlayerHub {
  desk: SoundDesk
  // The player lies in front of the other from now on.
  toFront: (kind: PlayerKind, size?: PlayerSize) => void
  // Something is opened in it, and it was closed.
  opens: (kind: PlayerKind) => void
  closed: (kind: PlayerKind) => void
  // The other small window is where a small window appears.
  isCornerTaken: (kind: PlayerKind) => boolean
  // Its queue was replaced; `restore` puts the old one back.
  replaced: (count: number, restore: () => void) => void
}

export type Player = ReturnType<typeof usePlayer>

const make = (value: Source, file: MediaEntry): Item => ({
  ...value,
  file,
  id: crypto.randomUUID(),
})

export function usePlayer(kind: PlayerKind, hub: PlayerHub) {
  const { desk } = hub
  const order = usePlayOrder()
  // In the order they play. While shuffle is on, `original` holds the ids in the order they had before (R-748).
  const [items, setItems] = useState<Item[]>([])
  const [original, setOriginal] = useState<string[]>()
  const [current, setCurrent] = useState<Item>()
  const [folder, setFolder] = useState<Source>()
  // R-675: over the whole window, a small window, or a bar at the bottom that covers nothing.
  const [size, showSize] = useState<PlayerSize>('full')
  // A small window beside the usual corner, where the other one is.
  const [isBeside, setBeside] = useState(false)
  // In every size; changing the size closes it (R-763).
  const [isQueueOpen, setQueueOpen] = useState(false)
  const [error, setError] = useState('')
  const [isPending, setPending] = useState(false)
  const [isPaused, setPaused] = useState(true)
  const [clock] = useState(createPlayerClock)
  // Nothing of an item is left when it is chosen again later.
  useLayoutEffect(clock.clear, [current?.id])
  // The element around its viewer, which stays while the size changes.
  const body = useRef<HTMLDivElement>(null)
  const focus = useRef<HTMLElement | null>(null)
  // R-793: 1 when the song that starts comes after the last one, -1 before it, 0 without an order.
  const way = useRef(0)

  // Where the music was before a video sent it to the bar; it goes back there when the video is closed.
  const sizeBefore = useRef<PlayerSize>(undefined)
  const sequence = useRef(0)
  const itemsRef = useRef(items)
  const originalRef = useRef(original)
  const currentRef = useRef(current)
  const sizeRef = useRef(size)
  const isPendingRef = useRef(false)
  itemsRef.current = items
  originalRef.current = original
  currentRef.current = current

  const node = () => body.current?.querySelector<HTMLMediaElement>('audio,video')
  const isPlayable = (file: MediaEntry) => file.kind === kind
  const markPending = (value: boolean) => {
    isPendingRef.current = value
    setPending(value)
  }

  const setSize = (next: PlayerSize) => {
    if (next === 'mini' && sizeRef.current !== 'mini') setBeside(hub.isCornerTaken(kind))
    sizeRef.current = next
    sizeBefore.current = undefined
    setQueueOpen(false)
    showSize(next)
  }
  const changeSize = (next: PlayerSize) => {
    setSize(next)
    rememberSize(kind, next)
    hub.toFront(kind, next)
  }
  // Something is opened in it: it comes in the size the user last put it in (R-781).
  const showUp = (usual: PlayerSize) => {
    focus.current = document.activeElement as HTMLElement
    hub.opens(kind)
    setSize(rememberedSize(kind) ?? usual)
  }
  const giveWay = () => {
    if (sizeRef.current === 'bar' || !(currentRef.current || isPendingRef.current)) return
    const before = sizeRef.current
    setSize('bar')
    sizeBefore.current = before
  }
  const comeBack = () => {
    const before = sizeBefore.current
    if (!before) return
    sizeBefore.current = undefined
    sizeRef.current = before
    setQueueOpen(false)
    showSize(before)
  }

  const hush = () => {
    desk.turns[kind].stop()
    desk.control(kind)?.pause()
  }
  const close = () => {
    sequence.current++
    const media = node()
    if (media) {
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
    currentRef.current = undefined
    setCurrent(undefined)
    setSize('full')
    setError('')
    markPending(false)
    requestMemoryTrim(450)
    if (focus.current?.isConnected) focus.current.focus()
    hub.closed(kind)
  }

  // The element of the item before, which pauses only to make room for the next one.
  const leaving = useRef<HTMLMediaElement>(undefined)
  // With `isSilent` it is only put there, paused.
  const select = async (item: Item, direction?: number, isSilent = false) => {
    const places = [currentRef.current, item].map((one) =>
      itemsRef.current.findIndex(({ id }) => id === one?.id)
    )
    const nextWay = places.includes(-1) ? 0 : (direction ?? Math.sign(places[1] - places[0]))
    const token = ++sequence.current
    const wasWanted = desk.turns[kind].isWanted()
    markPending(true)
    setError('')
    // The other player gives way at once, not only when this file has been found.
    if (!isSilent) desk.turns[kind].ask()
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
      if (!file || !isPlayable(file)) throw Error(tr('媒體不存在或需重新載入'))
      if (token === sequence.current) {
        const isSame = currentRef.current?.id === item.id
        setCurrent({ ...item, row, file, entries: result.content!.entries })
        if (isSame) {
          // Its viewer is there already, possibly paused or not started yet.
          if (!isSilent) desk.control(kind)?.play()
          return
        }
        leaving.current = node() ?? undefined
        leaving.current?.pause()
        way.current = nextWay
        setPaused(true)
      }
    } catch (reason) {
      if (token === sequence.current) {
        setError(String(reason))
        if (isSilent) return
        if (!currentRef.current) hub.closed(kind)
        else if (!wasWanted) desk.turns[kind].stop()
      }
    } finally {
      if (token === sequence.current) markPending(false)
    }
  }

  const add = (value: Source, files: MediaEntry[]) => {
    const wanted = files.filter(isPlayable)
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
    // R-799: a queue without a player would have no button to open it.
    if (trial || isPendingRef.current) return
    setFolder((folder) => folder ?? value)
    setSize('bar')
    hub.toFront(kind, 'bar')
    void select(itemsRef.current[0] ?? added[0], undefined, true)
  }
  // Playing never edits the queue: a file already queued keeps its slot, any other file is a one-off trial.
  const play = (value: Source, file: MediaEntry) => {
    setFolder(value)
    const queued = itemsRef.current.find(
      (item) => item.row.rowId === value.row.rowId && item.file.id === file.id
    )
    return select(queued ?? make(value, file))
  }
  const open = async (value: Source, file: MediaEntry) => {
    showUp('full')
    await play(value, file)
  }
  const replace = (value: Source, files: MediaEntry[], start: number, isShuffled = false) => {
    const previous = itemsRef.current
    const previousOriginal = originalRef.current
    const made = files.map((file) => make(value, file))
    const mixed = isShuffled ? shuffleUpcoming(made, undefined) : undefined
    const next = mixed?.items ?? made
    const change = (list: Item[], order: string[] | undefined) => {
      itemsRef.current = list
      originalRef.current = order
      setItems(list)
      setOriginal(order)
    }
    change(next, mixed?.original)
    setFolder(value)
    showUp(kind === 'video' ? 'full' : 'mini')
    void select(next[Math.min(Math.max(0, start), next.length - 1)])
    const restore = () => change(previous, previousOriginal)
    hub.replaced(previous.length, restore)
    return restore
  }
  const reconcile = (ids: string[]) => {
    const isGone = (item: Item) => !ids.includes(item.project.projectId)
    const hasGone = itemsRef.current.some(isGone)
    if (currentRef.current && isGone(currentRef.current)) close()
    if (!hasGone) return
    sequence.current++
    markPending(false)
    setError(tr('媒體不存在或需重新載入'))
    setItems((list) => list.filter((item) => !isGone(item)))
  }

  const index = items.findIndex((item) => item.id === current?.id)
  const clearQueue = () => {
    if (index >= 0) hush()
    setItems([])
    setOriginal(undefined)
  }
  const moveItem = (from: number, to: number) =>
    setItems((list) => {
      const copy = [...list]
      copy.splice(to, 0, ...copy.splice(from, 1))
      return copy
    })
  // Removing the playing entry moves on to the next one; with none left it pauses and stays open as a trial (R-267).
  const removeItem = (position: number) => {
    const { id } = items[position]
    if (current?.id === id) {
      const after = items[position + 1]
      if (after) void select(after)
      else hush()
    }
    setItems((list) => list.filter((value) => value.id !== id))
  }
  const shuffle: ShuffleSwitch = {
    isOn: !!original,
    isDisabled: isPending || (!original && items.length < 2),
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
  // A folder can become a podcast while it plays.
  usePodcasts()
  // R-708: "previous" first goes back to the start of a song, and to the song before it only when pressed again. Not
  // for podcasts and videos, where it would lose the place in something long.
  const restarts = !!current && kind === 'audio' && !isPodcast(podcastFolder(current.row))
  const goPrevious = () => {
    const media = node()
    if (restarts && media && (index <= 0 || media.currentTime > RESTART_AFTER)) {
      media.currentTime = 0
    } else step(-1)
  }
  const previous = index > 0 || restarts ? goPrevious : undefined
  const next = index >= 0 && index < items.length - 1 ? () => step(1) : undefined
  const first = index > 0 ? () => void select(items[0], 1) : undefined
  const toggle = () => desk.control(kind)?.toggle()

  // R-451: where a podcast episode goes on from, read once when it becomes the current item; the stored place may
  // change while it loads, and the episode must still start where it was left.
  const startAt = useMemo(
    () =>
      current && kind === 'audio' && isPodcast(podcastFolder(current.row))
        ? episodePlace(podcastFolder(current.row), current.file.id)?.time
        : undefined,
    [current?.id]
  )
  // R-390: a podcast episode's place is kept on this computer every few seconds and whenever it pauses or ends.
  const savedAt = useRef(-1)
  // R-451: the item whose playback has started. Before that the element still sits at 0:00 (its length arriving
  // fires durationchange first), and saving then wiped the place it was about to go back to.
  const started = useRef<string>(undefined)
  const sync = () => {
    const media = node()
    if (!media) return
    if (!media.getAttribute('src')) {
      setPaused(true)
      return
    }
    const duration = Number.isFinite(media.duration) ? media.duration : 0
    const playing = currentRef.current
    clock.set({ item: playing?.id, time: media.currentTime, duration })
    setPaused(media.paused)
    if (!playing || kind !== 'audio') return
    if (!media.paused) started.current = playing.id
    if (started.current !== playing.id) return
    const folder = podcastFolder(playing.row)
    if (
      isPodcast(folder) &&
      (media.paused || media.ended || Math.abs(media.currentTime - savedAt.current) >= 5)
    ) {
      savedAt.current = media.currentTime
      saveEpisodePlace(
        folder,
        playing.file.id,
        media.ended ? duration : media.currentTime,
        duration
      )
    }
  }
  const onPause = (event: SyntheticEvent) => {
    const media = event.target as HTMLMediaElement
    sync()
    if (media.paused && !media.ended && media !== leaving.current) desk.paused(kind)
  }
  const onEnded = () => {
    sync()
    // Music follows the play order inside AudioViewer; videos follow it here.
    if (kind === 'audio') return
    const turn = desk.turns[kind]
    // Its last moment, while the music takes the sound: nothing takes it back.
    if (!turn.isWanted()) return
    turn.stop()
    if (order === 'stop') return
    const replay = () => {
      const media = node()
      if (media) media.currentTime = 0
      desk.control(kind)?.play()
    }
    if (order === 'one') replay()
    else if (next) next()
    else if (order === 'all') (first ?? replay)()
  }
  const seek = (value: number) => {
    const media = node()
    if (media) {
      if (!media.getAttribute('src') && current?.file.url) media.src = current.file.url
      media.currentTime = value
    }
    sync()
  }

  return {
    kind,
    items,
    index,
    current,
    folder,
    size,
    isBeside,
    isQueueOpen,
    error,
    isPending,
    isPaused,
    clock,
    startAt,
    shuffle,
    body,
    way,
    setFolder,
    setQueueOpen,
    changeSize,
    giveWay,
    comeBack,
    // What the size will be, before it is drawn.
    sizeNow: () => sizeRef.current,
    isOpen: () => !!currentRef.current,
    close,
    select,
    add,
    play,
    open,
    replace,
    reconcile,
    clearQueue,
    moveItem,
    removeItem,
    previous,
    next,
    first,
    toggle,
    sync,
    onPause,
    onEnded,
    seek,
  }
}
