import { Box, type BoxProps } from '@mantine/core'
import type { ReactNode } from 'react'

import { t as tr } from '../i18n'
import { Icon, type IconName } from './icons'
import { TipIconButton } from './TipIconButton'

// R-750: a line about the screen it stands in. Without a kind it is only a remark. What to do about it goes in
// `action`, at the end of the line or under the text when there is no room.
export function Banner({
  kind,
  icon,
  action,
  onClose,
  className = '',
  children,
  ...rest
}: {
  kind?: 'safe' | 'info' | 'warning' | 'danger'
  icon?: IconName
  action?: ReactNode
  onClose?: () => void
  className?: string
  role?: 'status' | 'alert'
  children: ReactNode
} & Pick<BoxProps, 'mt' | 'mb'>) {
  return (
    <Box className={'ui-banner ' + (kind ? `is-${kind} ` : '') + className} {...rest}>
      {icon && <Icon name={icon} size={14} />}
      <div className="ui-banner-text">{children}</div>
      {action && <div className="ui-banner-actions">{action}</div>}
      {onClose && (
        <TipIconButton label={tr('關閉')} size="xs" variant="subtle" color="gray" onClick={onClose}>
          <Icon name="close" size={14} />
        </TipIconButton>
      )}
    </Box>
  )
}
