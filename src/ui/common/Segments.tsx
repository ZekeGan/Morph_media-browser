import { Tooltip } from '@mantine/core'
import { type KeyboardEvent, type ReactElement, useId, useRef } from 'react'

import { Icon, type IconName } from './icons'
import { choiceForKey, useSlidingMark } from './slidingMark'

export interface SegmentOption<T extends string> {
  value: T
  label: string
  icon?: IconName
  /** The tooltip where it says more than the name, such as its shortcut. */
  tip?: string
  /** Why it cannot be chosen now; said by its tooltip. */
  off?: string
}

// R-787: every row of segments in the app. Its height, the centring of its icons, the sliding mark and the tooltips are
// decided here; `className` only places it. `icon-wide-text` drops the text where the middle of the window is narrow.
export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
  show = 'text',
  role = 'radiogroup',
  fullWidth = false,
  disabled = false,
  className = '',
  tipZIndex,
}: {
  label: string
  value: T
  options: readonly SegmentOption<T>[]
  onChange: (value: T) => void
  show?: 'text' | 'icon' | 'icon-wide-text'
  role?: 'radiogroup' | 'tablist'
  fullWidth?: boolean
  disabled?: boolean
  className?: string
  tipZIndex?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const name = useId()
  useSlidingMark(root, value)

  const chooseByKey = (event: KeyboardEvent) => {
    const values = options.filter((option) => !option.off).map((option) => option.value)
    const next = choiceForKey(event.key, values, value)
    if (next === undefined || disabled) return
    event.preventDefault()
    event.stopPropagation()
    onChange(next)
    root.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next)}"]`)?.focus()
  }

  return (
    <div
      ref={root}
      className={'ui-segments ' + className}
      role={role}
      aria-label={label}
      data-show={show}
      data-full-width={fullWidth || undefined}
      data-disabled={disabled || undefined}
    >
      {options.map((option) => {
        const isActive = option.value === value
        const shared = {
          className: 'ui-segment',
          'data-value': option.value,
          'data-active': isActive || undefined,
          'data-off': !!option.off || undefined,
        }
        const content = (
          <>
            {isActive && <span className="ui-mark" />}
            {option.icon && <Icon name={option.icon} size={16} />}
            <span className="ui-segment-name">{option.label}</span>
          </>
        )
        const tip = option.off ?? option.tip ?? (show === 'text' ? undefined : option.label)
        const segment: ReactElement =
          role === 'tablist' ? (
            <button
              key={option.value}
              {...shared}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              disabled={disabled || !!option.off}
              onClick={() => !isActive && onChange(option.value)}
              onKeyDown={chooseByKey}
            >
              {content}
            </button>
          ) : (
            <label key={option.value} {...shared}>
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={isActive}
                disabled={disabled || !!option.off}
                onChange={() => onChange(option.value)}
              />
              {content}
            </label>
          )
        if (!tip) return segment
        return (
          <Tooltip key={option.value} label={tip} withArrow zIndex={tipZIndex}>
            {segment}
          </Tooltip>
        )
      })}
    </div>
  )
}
