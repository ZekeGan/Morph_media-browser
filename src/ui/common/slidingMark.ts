import { type RefObject, useLayoutEffect, useRef } from 'react'

import { EASE, MOTION } from './motion'
import { isReducedMotion } from './moveItems'

// R-787, R-789: the mark lies inside the chosen item, so it is always in the right place without being measured
// (R-446). Only its way from the item chosen before is an animation. Items carry `data-value`, the mark `.ui-mark`.
export function useSlidingMark(root: RefObject<HTMLElement | null>, value: string) {
  const shown = useRef(value)
  useLayoutEffect(() => {
    const before = shown.current
    shown.current = value
    if (before === value || isReducedMotion() || !root.current) return
    const items = [...root.current.querySelectorAll<HTMLElement>('[data-value]')]
    const from = items.find((item) => item.dataset.value === before)?.getBoundingClientRect()
    const item = items.find((item) => item.dataset.value === value)
    const to = item?.getBoundingClientRect()
    if (!from?.width || !to?.width) return
    const start = `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})`
    item!
      .querySelector('.ui-mark')
      ?.animate({ transform: [start, 'none'] }, { duration: MOTION, easing: EASE })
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
