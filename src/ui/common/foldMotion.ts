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
// what follows travels along. `translate` leaves `transform` to moveItems.ts. Gives back a way to stop.
export function playFold(fold: HTMLElement, open: boolean, done: () => void): () => void {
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
  const animations: Animation[] = []
  const timing: KeyframeAnimationOptions = { duration: MOTION, easing: EASE }
  if (way > gap && followers.length <= LIMIT) {
    // A little outside the sides, so focus frames are not cut.
    const cover = (hidden: number) => `inset(-4px -8px ${hidden}px -8px)`
    const covered = [cover(height), cover(Math.max(0, rest))]
    animations.push(
      body.animate({ clipPath: open ? covered : covered.reverse() }, { ...timing, fill: 'both' })
    )
    const ways = open ? [-(way + rest), -rest] : [way, 0]
    for (const item of followers) {
      animations.push(item.animate({ translate: ways.map((y) => `0 ${y}px`) }, timing))
    }
  }
  let isOver = false
  const stop = () => {
    if (isOver) return
    isOver = true
    clearTimeout(timer)
    fold.style.marginBlockEnd = ''
    for (const animation of animations) animation.cancel()
  }
  const finish = () => {
    if (isOver) return
    stop()
    done()
  }
  // The timer is for a window nobody sees, where animations do not end.
  const timer = setTimeout(finish, animations.length ? MOTION + 100 : 0)
  if (animations.length) animations[0].onfinish = finish
  return stop
}
