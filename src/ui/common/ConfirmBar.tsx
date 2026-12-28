import { Box, type BoxProps, Button } from '@mantine/core'
import type { ReactNode } from 'react'

import { t as tr } from '../i18n'

// R-750: the second step of something that cannot be undone, in the place it is about (UI_RULES, design rule 5).
// `isBusy` holds both buttons, `disabled` only the one that goes on.
export function ConfirmBar({
  question,
  action,
  cancel = tr('取消'),
  onConfirm,
  onCancel,
  color,
  size = 'compact-xs',
  isBusy = false,
  disabled = false,
  className = '',
  ...rest
}: {
  question: ReactNode
  action: string
  cancel?: string
  onConfirm: () => void
  onCancel: () => void
  color?: 'red' | 'orange'
  /** `xs` in the middle of a window, `compact-xs` in panels and lists. */
  size?: 'compact-xs' | 'xs'
  isBusy?: boolean
  disabled?: boolean
  className?: string
  role?: 'alert' | 'region'
  'aria-label'?: string
} & Pick<BoxProps, 'mt' | 'mb'>) {
  return (
    <Box className={'ui-confirm-bar' + (size === 'xs' ? ' is-large ' : ' ') + className} {...rest}>
      <div className="ui-confirm-text">{question}</div>
      <div className="ui-confirm-actions">
        <Button size={size} variant="default" disabled={isBusy} onClick={onCancel}>
          {cancel}
        </Button>
        <Button size={size} color={color} disabled={isBusy || disabled} onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </Box>
  )
}
