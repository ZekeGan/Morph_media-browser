import { type RefObject, useEffect, useRef } from 'react'

import { keyboardNavigation } from '../common/inputModality'
import { isHelpOpen, isTyping, overlayShown } from '../common/shortcuts'

export type Direction = 'left' | 'right' | 'up' | 'down'

export interface Box {
  id: string
  left: number
  top: number
  right: number
  bottom: number
}

const directions: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
}

const overlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.min(a1, b1) - Math.max(a0, b0)

// The nearest box on that side which lies in the same column or row (more shared edge wins a tie).
export function neighbour(boxes: Box[], from: Box, direction: Direction): Box | undefined {
  const upright = direction === 'up' || direction === 'down'
  let best: { box: Box; far: number; shared: number } | undefined
  for (const box of boxes) {
    if (box.id === from.id) continue
    const far =
      direction === 'left'
        ? from.left - box.right
        : direction === 'right'
          ? box.left - from.right
          : direction === 'up'
            ? from.top - box.bottom
            : box.top - from.bottom
    const shared = upright
      ? overlap(from.left, from.right, box.left, box.right)
      : overlap(from.top, from.bottom, box.top, box.bottom)
    if (far < -1 || shared <= 0) continue
    if (!best || far < best.far - 1 || (far <= best.far + 1 && shared > best.shared)) {
      best = { box, far, shared }
    }
  }
  return best?.box
}

// R-714: the folder an arrow leads to in a list of cards or rows. Boxes come in reading order. Left and right go on
// to the next or previous line at its end, except in columns of uneven cards; down from a full line reaches the last,
// shorter one.
export function nextBox(
  boxes: Box[],
  id: string,
  direction: Direction,
  lines: boolean
): Box | undefined {
  const at = boxes.findIndex((box) => box.id === id)
  if (at < 0) return undefined
  const found = neighbour(boxes, boxes[at], direction)
  if (found) return found
  if (!lines) return undefined
  if (direction === 'left') return boxes[at - 1]
  if (direction === 'right') return boxes[at + 1]
  const last = boxes.at(-1)!
  return direction === 'down' && last.top >= boxes[at].bottom - 1 ? last : undefined
}

// Plain arrows on the browse page, while the focus is in it or nowhere. A view switch that was only clicked does not
// keep them; one reached with Tab does.
export function useArrowKeys(
  pane: RefObject<HTMLElement | null>,
  move: ((direction: Direction) => void) | undefined
) {
  const latest = useRef(move)
  latest.current = move
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const direction = directions[event.key]
      const act = latest.current
      if (!direction || !act || event.defaultPrevented || isHelpOpen() || isTyping(event)) return
      if (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
      const target = event.target as HTMLElement
      if (target !== document.body && !pane.current?.contains(target)) return
      if (target.closest('[role="slider"],[role="tab"],[role="separator"]')) return
      if (target.closest('input') && keyboardNavigation()) return
      if (overlayShown()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      act(direction)
    }
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  }, [pane])
}
