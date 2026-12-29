import { type RefObject, useLayoutEffect, useRef } from 'react'

import { EASE, MOTION } from './motion'
import { isReducedMotion } from './moveItems'

export interface MarkPlace {
  left: number
  // Of the middle: `.ui-mark` is scaled from the middle of its left side.
  middle: number
  width: number
  height: number
}

// Where `node` is drawn in its row at this moment. The row itself may move in the window meanwhile (R-812).
function placeIn(root: HTMLElement, node: Element): MarkPlace | undefined {
  const { left, top, width, height } = node.getBoundingClientRect()
  if (!width || !height) return undefined
  const row = root.getBoundingClientRect()
  return { left: left - row.left, middle: top + height / 2 - row.top, width, height }
}

// The transform that draws a mark lying at `to` where it was at `from`. The origin stays the one of the style sheet: an
// animated `transform-origin` would take the animation off the compositor, and it would stop during long work.
export const markTransform = (from: MarkPlace, to: MarkPlace) =>
  `translateX(${from.left - to.left}px) translateY(${from.middle - to.middle}px) ` +
  `scaleX(${from.width / to.width}) scaleY(${from.height / to.height})`

// R-787, R-789: the mark lies inside the chosen item, so it is always in the right place without being measured
// (R-446). Only its way from the item chosen before is an animation. Items carry `data-value`, the mark `.ui-mark`.
// R-811: a choice made while the mark is still on its way goes on from where it is drawn, in rows and in columns.
export function useSlidingMark(root: RefObject<HTMLElement | null>, value: string) {
  const shown = useRef(value)
  const from = useRef<MarkPlace | undefined>(undefined)
  // Read while drawing: once React has changed the page, the mark in the old item is gone.
  if (shown.current !== value && root.current) {
    const mark = root.current.querySelector('.ui-mark')
    from.current = mark ? placeIn(root.current, mark) : undefined
  }
  useLayoutEffect(() => {
    const isSame = shown.current === value
    shown.current = value
    const start = from.current
    from.current = undefined
    if (isSame || !start || isReducedMotion() || !root.current) return
    const mark = root.current.querySelector('.ui-mark')
    const end = mark && placeIn(root.current, mark)
    if (!end) return
    mark.animate(
      { transform: [markTransform(start, end), 'none'] },
      { duration: MOTION, easing: EASE }
    )
  }, [root, value])
}

// The next choice for a key pressed on a row of tabs, or undefined for any other key.
export function choiceForKey<T>(key: string, values: readonly T[], value: T): T | undefined {
  const at = values.indexOf(value)
  const last = values.length - 1
  if (key === 'ArrowRight') return values[at < last ? at + 1 : 0]
  if (key === 'ArrowLeft') return values[at > 0 ? at - 1 : last]
  if (key === 'Home') return values[0]
  if (key === 'End') return values[last]
  return undefined
}
