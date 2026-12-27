// The one progress line of the player (R-748, R-750): in the large player and the mini window with the times at its
// ends, on the top edge of the bar without them. A pointer that only passes changes nothing; the line gets thicker
// and shows a time once the pointer rests, and at once when it is pressed, dragged or reached with the keyboard.
import {
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react'

import { trackClock } from '../../shared/album'

import { keyboardNavigation } from '../common/inputModality'
import { t as tr } from '../i18n'

const REST_MS = 300
// The same step as the arrow keys of the player.
const STEP = 5

const steps: Record<string, number> = {
  ArrowLeft: -STEP,
  ArrowDown: -STEP,
  ArrowRight: STEP,
  ArrowUp: STEP,
  Home: -Infinity,
  End: Infinity,
}

export const clock = (seconds: number) => trackClock(Math.floor(seconds)) || '0:00'

const between = (value: number, most: number) => Math.max(0, Math.min(most, value))

interface PlaybackProgressProps {
  time: number
  duration: number
  seek: (seconds: number) => void
  isOnEdge?: boolean
}

export function PlaybackProgress({
  time,
  duration,
  seek,
  isOnEdge = false,
}: PlaybackProgressProps) {
  const line = useRef<HTMLDivElement>(null)
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined)
  // Seconds under a pointer that rests on the line, and under one that drags.
  const [pointed, setPointed] = useState<number>()
  const [dragged, setDragged] = useState<number>()
  const [isKeyFocused, setKeyFocused] = useState(false)
  useEffect(() => () => clearTimeout(resting.current), [])

  const isReady = Number.isFinite(duration) && duration > 0
  const shown = isReady ? between(dragged ?? time, duration) : 0
  const percent = (seconds: number) => (isReady ? (seconds / duration) * 100 : 0) + '%'
  const hint = isReady ? (dragged ?? pointed ?? (isKeyFocused ? shown : undefined)) : undefined

  const secondsAt = (event: ReactPointerEvent) => {
    const box = line.current!.getBoundingClientRect()
    return between((event.clientX - box.left) / box.width, 1) * duration
  }
  const isDragging = (event: ReactPointerEvent) =>
    event.currentTarget.hasPointerCapture(event.pointerId)
  const drag = (event: ReactPointerEvent) => {
    const seconds = secondsAt(event)
    setDragged(seconds)
    seek(seconds)
  }

  const press = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !isReady) return
    clearTimeout(resting.current)
    event.currentTarget.setPointerCapture(event.pointerId)
    drag(event)
  }
  const move = (event: ReactPointerEvent) => {
    if (!isReady) return
    if (isDragging(event)) return drag(event)
    const seconds = secondsAt(event)
    if (pointed !== undefined) return setPointed(seconds)
    clearTimeout(resting.current)
    resting.current = setTimeout(() => setPointed(seconds), REST_MS)
  }
  const leave = () => {
    clearTimeout(resting.current)
    setPointed(undefined)
  }
  const drop = (event: ReactPointerEvent) => {
    setDragged(undefined)
    // Still on the line: it stays thick until the pointer leaves.
    const box = event.currentTarget.getBoundingClientRect()
    const isInside =
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom
    setPointed(isInside && isReady ? secondsAt(event) : undefined)
  }
  const step = (event: KeyboardEvent) => {
    const by = steps[event.key]
    if (by === undefined || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
    event.preventDefault()
    setKeyFocused(true)
    seek(between(time + by, duration))
  }

  return (
    <div
      className="playback-progress"
      data-edge={isOnEdge || undefined}
      data-active={hint !== undefined || undefined}
    >
      {!isOnEdge && <small>{clock(shown)}</small>}
      <div
        ref={line}
        className="playback-progress-line"
        role="slider"
        tabIndex={isReady ? 0 : -1}
        aria-label={tr('播放進度')}
        aria-valuemin={0}
        aria-valuemax={isReady ? Math.floor(duration) : 0}
        aria-valuenow={Math.floor(shown)}
        aria-valuetext={clock(shown) + ' / ' + clock(duration)}
        aria-disabled={!isReady || undefined}
        onPointerDown={press}
        onPointerMove={move}
        onPointerLeave={leave}
        onLostPointerCapture={drop}
        onKeyDown={isReady ? step : undefined}
        onFocus={() => setKeyFocused(keyboardNavigation())}
        onBlur={() => setKeyFocused(false)}
      >
        <span className="playback-progress-track">
          <i style={{ width: percent(shown) }} />
        </span>
        <span className="playback-progress-thumb" style={{ left: percent(shown) }} />
        {hint !== undefined && (
          <span
            className="playback-progress-time"
            style={{ left: `clamp(24px, ${percent(hint)}, calc(100% - 24px))` }}
          >
            {clock(hint)}
          </span>
        )}
      </div>
      {!isOnEdge && <small>{clock(duration)}</small>}
    </div>
  )
}
