// R-802: how far a player is, kept outside its React state: it changes about four times a second, and only the progress
// line and the times are drawn again for it, not the whole window with its queue.
import { type ComponentProps, useSyncExternalStore } from 'react'

import { clock as clockText, PlaybackProgress } from './PlaybackProgress'

interface Reading {
  // The queue item it was read from: the one after it starts at 0:00, whatever the old element still says.
  item?: string
  time: number
  duration: number
}

const zero: Reading = { time: 0, duration: 0 }

export type PlayerClock = ReturnType<typeof createPlayerClock>

export function createPlayerClock() {
  let reading = zero
  const listeners = new Set<() => void>()
  const set = (next: Reading) => {
    const isSame =
      next.item === reading.item && next.time === reading.time && next.duration === reading.duration
    if (isSame) return
    reading = next
    for (const listener of listeners) listener()
  }
  return {
    set,
    clear: () => set(zero),
    read: () => reading,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

interface ClockProps {
  clock: PlayerClock
  item: string
}

function useReading({ clock, item }: ClockProps) {
  const reading = useSyncExternalStore(clock.subscribe, clock.read)
  return reading.item === item ? reading : zero
}

export function PlayerProgress({
  clock,
  item,
  ...line
}: ClockProps & Pick<ComponentProps<typeof PlaybackProgress>, 'seek' | 'isOnEdge'>) {
  const { time, duration } = useReading({ clock, item })
  return <PlaybackProgress {...line} time={time} duration={duration} />
}

export function PlayerTimes(props: ClockProps) {
  const { time, duration } = useReading(props)
  return (
    <>
      {clockText(time)} / {clockText(duration)}
    </>
  )
}
