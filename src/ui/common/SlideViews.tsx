import { type HTMLAttributes, type ReactNode, useLayoutEffect, useRef, useState } from 'react'

import { EASE, MOTION } from './motion'
import { isReducedMotion } from './moveItems'

interface Shown<T> {
  value: T
  leaving?: T
  /** 1: the new view lies further on (right, or down) and comes from there; -1: the other way. */
  way: 1 | -1
  /** Views that stay in the page, hidden, once they were shown. */
  kept: readonly T[]
}

// R-766, R-786, R-789: the content under a row of tabs. A view further right comes in from the right while the old one
// leaves to the left, and the other way round. Only the view left last slides out, so quick clicks go straight to the
// last one chosen. R-815: along `axis` 'y', for choices listed one under the other, the views go up and down.
export function SlideViews<T extends string>({
  value,
  order,
  view,
  axis = 'x',
  keep = [],
  keepFromStart = false,
  viewProps,
  className = '',
  viewClassName = '',
}: {
  value: T
  order: readonly T[]
  view: (value: T) => ReactNode
  axis?: 'x' | 'y'
  keep?: readonly T[]
  keepFromStart?: boolean
  viewProps?: (value: T) => HTMLAttributes<HTMLElement>
  className?: string
  viewClassName?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState<Shown<T>>({
    value,
    way: 1,
    kept: keepFromStart ? keep : keep.filter((one) => one === value),
  })
  if (shown.value !== value) {
    const from = order.indexOf(shown.value)
    const to = order.indexOf(value)
    const canSlide = from >= 0 && to >= 0 && !isReducedMotion()
    const isNewlyKept = keep.includes(value) && !shown.kept.includes(value)
    setShown({
      value,
      leaving: canSlide ? shown.value : undefined,
      way: to > from ? 1 : -1,
      kept: isNewlyKept ? [...shown.kept, value] : shown.kept,
    })
  }

  useLayoutEffect(() => {
    if (!shown.leaving) return
    const find = (which: T) =>
      box.current?.querySelector(`:scope > [data-view="${CSS.escape(which)}"]`)
    const timing = { duration: MOTION, easing: EASE }
    // Up and down both views move by the height that can be seen (under whatever stays above them in the scrolled box),
    // whatever their own heights are, and are cut to it (common.css): they neither overlap nor part.
    let far = ''
    if (axis === 'y') {
      const root = box.current!
      const frame = root.parentElement!
      const above = root.getBoundingClientRect().top - frame.getBoundingClientRect().top
      far = frame.clientHeight - (above - frame.clientTop + frame.scrollTop) + 'px'
      root.style.setProperty('--slide-far', far)
    }
    const beside = (way: number) =>
      axis === 'y' ? `translateY(calc(${far} * ${way}))` : `translateX(${way * 100}%)`
    const entering = find(shown.value)?.animate({ transform: [beside(shown.way), 'none'] }, timing)
    const leaving = find(shown.leaving)?.animate(
      { transform: ['none', beside(-shown.way)] },
      { ...timing, fill: 'forwards' }
    )
    const settle = () => setShown((now) => (now === shown ? { ...now, leaving: undefined } : now))
    if (leaving) leaving.onfinish = settle
    // For a window nobody sees, where animations do not end.
    const timer = setTimeout(settle, MOTION + 100)
    return () => {
      clearTimeout(timer)
      entering?.cancel()
      leaving?.cancel()
    }
  }, [shown, axis])

  const views = order.filter(
    (one) => one === shown.value || one === shown.leaving || shown.kept.includes(one)
  )
  return (
    <div
      ref={box}
      className={'ui-slide-views ' + className}
      data-sliding={!!shown.leaving || undefined}
      data-axis={axis}
    >
      {views.map((one) => {
        const isCurrent = one === shown.value
        const isLeaving = one === shown.leaving
        return (
          <div
            key={one}
            {...viewProps?.(one)}
            className={'ui-slide-view ' + viewClassName}
            data-view={one}
            data-leaving={isLeaving || undefined}
            hidden={!isCurrent && !isLeaving}
            inert={!isCurrent}
            aria-hidden={!isCurrent || undefined}
          >
            {view(one)}
          </div>
        )
      })}
    </div>
  )
}
