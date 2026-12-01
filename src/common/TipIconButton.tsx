import { ActionIcon, type ActionIconProps, Tooltip, type TooltipProps } from '@mantine/core'
import type { ComponentPropsWithoutRef, ReactNode, Ref } from 'react'

type TipIconButtonProps = Omit<ActionIconProps, 'children'> &
  Omit<ComponentPropsWithoutRef<'button'>, keyof ActionIconProps> & {
    label: ReactNode
    ariaLabel?: string
    tooltipProps?: Omit<TooltipProps, 'label' | 'children'>
    ref?: Ref<HTMLButtonElement>
    children: ReactNode
  }

// Shared icon-button + tooltip wrapper (R-586): keeps tooltip label and aria-label aligned.
export function TipIconButton({
  label,
  ariaLabel,
  tooltipProps,
  children,
  ...rest
}: TipIconButtonProps) {
  const accessible = rest['aria-hidden']
    ? undefined
    : (ariaLabel ?? (typeof label === 'string' ? label : undefined))
  return (
    <Tooltip label={label} withArrow {...tooltipProps}>
      <ActionIcon aria-label={accessible} {...rest}>
        {children}
      </ActionIcon>
    </Tooltip>
  )
}
