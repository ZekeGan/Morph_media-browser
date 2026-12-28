import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'

import { EASE, MOTION } from './motion'

// R-768: the bar for unsaved changes comes up from below and goes down again once there is nothing left to save. It
// keeps its place, and what it said, until it is out of sight, so the content under it moves only once.
export function SaveBar({
  isShown,
  label,
  children,
}: {
  isShown: boolean
  label: string
  children: ReactNode
}) {
  const [isKept, setIsKept] = useState(isShown)
  if (isShown && !isKept) setIsKept(true)
  const bar = useRef<HTMLDivElement>(null)
  const slide = useRef<Animation | undefined>(undefined)
  const said = useRef(children)
  if (isShown) said.current = children
  useLayoutEffect(() => {
    const node = bar.current
    if (!node) return
    const gone = () => {
      slide.current = undefined
      setIsKept(false)
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      slide.current?.cancel()
      slide.current = undefined
    } else if (isShown && !slide.current) {
      // `backwards` keeps the bar out of sight at the end of the way down, until it is taken away.
      slide.current = node.animate(
        { transform: ['translateY(100%)', 'none'] },
        { duration: MOTION, easing: EASE, fill: 'backwards' }
      )
    }
    const animation = slide.current
    if (!animation) {
      if (!isShown) gone()
      return
    }
    animation.onfinish = isShown ? null : gone
    // Changed again while it was still moving: it turns round where it is.
    if (animation.playbackRate > 0 !== isShown) animation.reverse()
  }, [isShown])
  if (!isShown && !isKept) return null
  return (
    <div className="settings-savebar-place" inert={!isShown}>
      <div ref={bar} className="settings-savebar" role="region" aria-label={label}>
        {said.current}
      </div>
    </div>
  )
}
