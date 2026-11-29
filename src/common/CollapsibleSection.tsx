import { ActionIcon, Button, Collapse, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core'
import type { ReactNode } from 'react'

import { t as tr } from '../i18n'
import { Icon } from './icons'

// R-575: shared collapsible section used across EditorPalette, CellStyleEditor, and EditorInspector.
export function CollapsibleSection({
  id,
  title,
  open,
  toggle,
  action,
  changed,
  summary,
  reset,
  variant = 'style',
  className = '',
  children,
}: {
  id?: string
  title: ReactNode
  open: boolean
  toggle: () => void
  action?: ReactNode
  changed?: boolean
  summary?: string
  reset?: () => void
  variant?: 'palette' | 'style'
  className?: string
  children: ReactNode
}) {
  if (variant === 'palette') {
    const panelId = id ? 'palette-' + id : undefined
    return (
      <section className={'palette-section' + (className ? ' ' + className : '')}>
        <div className="palette-section-head">
          <UnstyledButton
            className="palette-section-toggle"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={toggle}
          >
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
            <h4>{title}</h4>
          </UnstyledButton>
          {action}
        </div>
        {open && <div id={panelId}>{children}</div>}
      </section>
    )
  }
  const titleText = typeof title === 'string' ? title : ''
  return (
    <section className={'style-section' + (className ? ' ' + className : '')}>
      <div className="style-section-head">
        <Button
          variant="subtle"
          size="compact-sm"
          color="gray"
          className="style-section-toggle"
          aria-expanded={open}
          leftSection={<Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />}
          onClick={toggle}
        >
          {title}
        </Button>
        {changed && (
          <span
            className="style-changed"
            role="img"
            aria-label={tr('已調整')}
            title={tr('已調整')}
          />
        )}
        {!open && summary && (
          <Text size="xs" c="dimmed" className="style-section-summary">
            {summary}
          </Text>
        )}
        {action}
        {changed && reset && (
          <Tooltip label={tr('重設{0}', titleText)}>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              className="style-section-reset"
              aria-label={tr('重設{0}', titleText)}
              onClick={reset}
            >
              <Icon name="undo" size={12} />
            </ActionIcon>
          </Tooltip>
        )}
      </div>
      <Collapse in={open}>
        <Stack gap="sm" pt={4}>
          {children}
        </Stack>
      </Collapse>
    </section>
  )
}
