import { flushSync } from 'react-dom'

import { EASE, MOTION } from './motion'

// With more than this below the fold everything simply appears in its place.
const LIMIT = 150

const isScroller = (node: Element) => /auto|scroll/.test(getComputedStyle(node).overflowY)

// What lies under `fold` and in view, up to the box it scrolls in.
function followersOf(fold: HTMLElement, below: number, reach: number) {
  const found: HTMLElement[] = []
  for (let node: HTMLElement = fold; node.parentElement; node = node.parentElement) {
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (!(next instanceof HTMLElement)) continue
      const box = next.getBoundingClientRect()
      // Beside the fold rather than under it, or out of view.
      if (!box.height || box.top < below - 1 || box.top - reach > innerHeight) continue
      if (/sticky|fixed|absolute/.test(getComputedStyle(next).position)) continue
      found.push(next)
    }
    const parent = node.parentElement
    if (parent === document.body || isScroller(parent) || parent.matches('[role=dialog]')) break
  }
  return found
}

// R-790: the page is laid out once, open or closed; then the content is uncovered downwards (or covered upwards) while
// what follows travels along. `translate` leaves `transform` to moveItems.ts. Gives back a way to stop, which tells how
// many pixels of the way were shown by then; `from` is that of the fold this one interrupts (R-809).
export function playFold(
  fold: HTMLElement,
  open: boolean,
  done: () => void,
  from?: number
): () => number | undefined {
  const body = fold.firstElementChild as HTMLElement
  const gap = parseFloat(getComputedStyle(fold.parentElement!).rowGap) || 0
  // Folded away, it must not leave the gap of one more item in its list.
  if (!open) fold.style.marginBlockEnd = `${-gap}px`
  const height = body.offsetHeight
  const top = fold.getBoundingClientRect().top
  // Only the part in view is worth the way; the rest is there, or gone, at once.
  const way = Math.min(height, Math.max(0, innerHeight - top)) + gap
  const rest = height + gap - way
  const followers = followersOf(fold, open ? top + height : top, height + gap)
  // Out of view, or too much to move: it is there, or gone, before anything is painted.
  if (way <= gap || followers.length > LIMIT) {
    fold.style.marginBlockEnd = ''
    done()
    return () => undefined
  }
  // How much of the way is shown at the start and at the end.
  const start = from === undefined ? (open ? 0 : way) : Math.min(from, way)
  const end = open ? way : 0
  // A little outside the sides, so focus frames are not cut. With nothing shown all is covered, however high the
  // content grows meanwhile.
  const cover = (shown: number) => {
    const hidden = shown > 0 ? `${height - (height - rest) * (shown / way)}px` : '100%'
    return `inset(-4px -8px ${hidden} -8px)`
  }
  const timing: KeyframeAnimationOptions = { duration: MOTION, easing: EASE }
  const covering = body.animate(
    { clipPath: [cover(start), cover(end)] },
    { ...timing, fill: 'both' }
  )
  const animations = [covering]
  // Where what follows lies when nothing is shown, seen from its place in the layout.
  const closed = open ? -(height + gap) : 0
  for (const item of followers) {
    const translate = [start, end].map((shown) => `0 ${closed + shown}px`)
    animations.push(item.animate({ translate }, timing))
  }
  let isOver = false
  const stop = () => {
    if (isOver) return undefined
    isOver = true
    const progress = covering.effect?.getComputedTiming().progress
    clearTimeout(timer)
    fold.style.marginBlockEnd = ''
    for (const animation of animations) animation.cancel()
    return typeof progress === 'number' ? start + (end - start) * progress : undefined
  }
  const finish = () => {
    if (isOver) return
    stop()
    // In the same step: the end of an animation is not an event of React, which would hide the content only after one
    // frame had shown all of it again (R-809).
    flushSync(done)
  }
  // The timer is for a window nobody sees, where animations do not end.
  const timer = setTimeout(finish, MOTION + 100)
  covering.onfinish = finish
  return stop
}
