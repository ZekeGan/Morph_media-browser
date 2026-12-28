import { type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef } from 'react'

import { isReducedMotion } from './moveItems'
import { SlideViews } from './SlideViews'
import { choiceForKey, useSlidingMark } from './slidingMark'

export interface SlidingTab<T extends string> {
  value: T
  label: ReactNode
  ariaLabel?: string
  panel: () => ReactNode
}

// R-789: every row of tabs in the app: the mark slides to the chosen tab and the content follows the same way.
export function SlidingTabs<T extends string>({
  value,
  onChange,
  tabs,
  label,
  grow = false,
  keep,
  keepFromStart,
  className = '',
}: {
  value: T
  onChange: (value: T) => void
  tabs: readonly (SlidingTab<T> | false | null | undefined)[]
  label?: string
  grow?: boolean
  keep?: readonly T[]
  keepFromStart?: boolean
  className?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const shown = tabs.filter((tab) => !!tab)
  const order = shown.map((tab) => tab.value)
  useSlidingMark(list, value)

  // A row too long for its place scrolls to the chosen tab.
  useLayoutEffect(() => {
    const row = list.current
    const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!row || !tab || row.scrollWidth <= row.clientWidth) return
    const box = row.getBoundingClientRect()
    const at = tab.getBoundingClientRect()
    const by = at.left < box.left ? at.left - box.left : Math.max(0, at.right - box.right)
    if (by) row.scrollBy({ left: by, behavior: isReducedMotion() ? 'auto' : 'smooth' })
  }, [value])

  const chooseByKey = (event: KeyboardEvent) => {
    const next = choiceForKey(event.key, order, value)
    if (next === undefined) return
    event.preventDefault()
    event.stopPropagation()
    onChange(next)
    list.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next)}"]`)?.focus()
  }

  return (
    <div className={'ui-tabs ' + className}>
      <div
        ref={list}
        className="ui-tabs-list"
        role="tablist"
        aria-label={label}
        data-grow={grow || undefined}
      >
        {shown.map((tab) => {
          const isActive = tab.value === value
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              id={`${id}-${tab.value}-tab`}
              className="ui-tab"
              data-value={tab.value}
              data-active={isActive || undefined}
              aria-selected={isActive}
              aria-controls={isActive ? `${id}-${tab.value}` : undefined}
              aria-label={tab.ariaLabel}
              tabIndex={isActive ? 0 : -1}
              onClick={() => !isActive && onChange(tab.value)}
              onKeyDown={chooseByKey}
            >
              {isActive && <span className="ui-mark" />}
              <span className="ui-tab-name">{tab.label}</span>
            </button>
          )
        })}
      </div>
      <SlideViews
        value={value}
        order={order}
        keep={keep}
        keepFromStart={keepFromStart}
        viewProps={(one) => ({
          id: `${id}-${one}`,
          role: 'tabpanel',
          'aria-labelledby': `${id}-${one}-tab`,
        })}
        view={(one) => shown.find((tab) => tab.value === one)?.panel()}
      />
    </div>
  )
}
