import type { ReactNode } from 'react'

import { Icon, type IconName } from './icons'

// R-750: a screen or list with nothing in it says what belongs here, with at most one thing to do about it.
// `isCompact` is for a side panel, a pop-up or a list beside others.
export function EmptyState({
  icon,
  text,
  note,
  action,
  isCompact = false,
}: {
  icon: IconName
  text: string
  note?: string
  action?: ReactNode
  isCompact?: boolean
}) {
  return (
    <div className={'ui-empty' + (isCompact ? ' is-compact' : '')}>
      <Icon name={icon} size={isCompact ? 20 : 48} />
      <p>{text}</p>
      {note && <small>{note}</small>}
      {action}
    </div>
  )
}
