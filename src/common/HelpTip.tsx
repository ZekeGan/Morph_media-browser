import { Group } from '@mantine/core'
import type { ReactNode } from 'react'

import { t as tr } from '../i18n'
import { Icon } from './icons'
import { TipIconButton } from './TipIconButton'

// A small "?" that explains a control on hover or keyboard focus, so help text does not take up room in the layout.
// Inside a form label the icon must not become part of the control's accessible name, so it is hover-only there.
export function HelpTip({ text, inLabel = false }: { text: string; inLabel?: boolean }) {
  return (
    <TipIconButton
      label={text}
      ariaLabel={inLabel ? undefined : tr('說明：{0}', text)}
      tooltipProps={{
        multiline: true,
        maw: 260,
        openDelay: 150,
        events: { hover: true, focus: true, touch: true },
      }}
      variant="transparent"
      size="xs"
      color="gray"
      className="help-tip"
      aria-hidden={inLabel || undefined}
      tabIndex={inLabel ? -1 : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.preventDefault()}
    >
      <Icon name="help" size={13} />
    </TipIconButton>
  )
}

// A control label followed by its "?" help.
export function HelpLabel({ label, help }: { label: ReactNode; help: string }) {
  return (
    <Group gap={4} wrap="nowrap" component="span" display="inline-flex">
      <span>{label}</span>
      <HelpTip text={help} inLabel />
    </Group>
  )
}
