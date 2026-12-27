import { ActionIcon, type ActionIconProps, Tooltip, type TooltipProps } from '@mantine/core'
import { type ComponentPropsWithoutRef, type ReactNode, type Ref, useState } from 'react'

type TipIconButtonProps = Omit<ActionIconProps, 'children'> &
  Omit<ComponentPropsWithoutRef<'button'>, keyof ActionIconProps> & {
    label: ReactNode
    ariaLabel?: string
    tooltipProps?: Omit<TooltipProps, 'label' | 'children'>
    keepOnPress?: boolean
    ref?: Ref<HTMLButtonElement>
    children: ReactNode
  }

// Shared icon-button + tooltip wrapper (R-586): keeps tooltip label and aria-label aligned.
export function TipIconButton({
  label,
  ariaLabel,
  tooltipProps,
  keepOnPress = false,
  children,
  onClick,
  onFocus,
  onMouseLeave,
  ...rest
}: TipIconButtonProps) {
  // R-749: a pressed button keeps its tooltip away until the pointer leaves or focus comes back, so it does
  // not return over the menu it just opened.
  const [isPressed, setPressed] = useState(false)
  const accessible = rest['aria-hidden']
    ? undefined
    : (ariaLabel ?? (typeof label === 'string' ? label : undefined))
  return (
    <Tooltip
      label={label}
      withArrow
      events={{ hover: true, focus: true, touch: false }}
      {...tooltipProps}
      disabled={isPressed || tooltipProps?.disabled}
    >
      <ActionIcon
        aria-label={accessible}
        {...rest}
        onClick={(event) => {
          if (!keepOnPress) setPressed(true)
          onClick?.(event)
        }}
        onFocus={(event) => {
          setPressed(false)
          onFocus?.(event)
        }}
        onMouseLeave={(event) => {
          setPressed(false)
          onMouseLeave?.(event)
        }}
      >
        {children}
      </ActionIcon>
    </Tooltip>
  )
}
