import { ActionIcon, Button, Tooltip } from '@mantine/core'
import { useState } from 'react'

import { launchChoice } from '../../shared/explorer'
import type { Cell, FolderRow, Project } from '../../shared/model'

import { Icon, type IconName } from '../common/icons'
import { t as tr } from '../i18n'
import { describeError } from '../notices/errors'
import { GameExtraCell } from './GameExtraCell'

// R-575: shared action button for card cells, isolating click/keyboard events from card selection.
export function CardActionButton({
  label,
  icon,
  iconOnly,
  tooltip,
  disabled,
  loading,
  color,
  variant = 'light',
  inheritColor,
  preview,
  onTrigger,
}: {
  label: string
  icon?: IconName
  iconOnly?: boolean
  tooltip?: string
  disabled?: boolean
  loading?: boolean
  color?: string
  variant?: 'filled' | 'light' | 'default' | 'subtle'
  inheritColor?: boolean
  preview?: boolean
  onTrigger: () => void | Promise<void>
}) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  const button =
    iconOnly && icon ? (
      <ActionIcon
        size="sm"
        variant={variant}
        color={color}
        style={inheritColor ? { color: 'inherit' } : undefined}
        disabled={disabled}
        loading={loading}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation()
          void onTrigger()
        }}
        onDoubleClick={stop}
        onKeyDown={stop}
      >
        <Icon name={icon} size={14} />
      </ActionIcon>
    ) : (
      <Button
        size="compact-sm"
        variant={variant}
        color={color}
        style={inheritColor ? { color: 'inherit' } : undefined}
        leftSection={icon ? <Icon name={icon} size={14} /> : undefined}
        disabled={disabled}
        loading={loading}
        onClick={(e) => {
          e.stopPropagation()
          void onTrigger()
        }}
        onDoubleClick={stop}
        onKeyDown={stop}
      >
        {label}
      </Button>
    )
  return tooltip ? (
    <Tooltip label={tooltip} withArrow disabled={preview}>
      <span>{button}</span>
    </Tooltip>
  ) : (
    button
  )
}

// R-575: renders card-level action button cells (open-folder, game-launch, game-extra).
export function CardActionCell({
  cell,
  row,
  project,
  preview,
  open,
}: {
  cell: Cell
  row?: FolderRow
  project?: Project
  preview?: boolean
  open?: () => void
}) {
  const [linkError, setLinkError] = useState('')

  if (cell.kind === 'open-folder') {
    return (
      <CardActionButton
        label={tr('開啟資料夾')}
        variant="light"
        inheritColor
        disabled={!row || preview}
        preview={preview}
        onTrigger={() => open?.()}
      />
    )
  }

  if (cell.kind === 'game-launch') {
    const template = launchChoice(
      project ?? {},
      cell.actionId,
      cell.fallbackActionIds,
      row?.record?.details?.targets
    )
    const target = template ? row?.record?.details?.targets?.[template.id] : undefined
    const ready = !!template && !!target && target.kind === template.kind
    const label =
      template && template.id !== 'default-launch-game' ? template.label : tr('啟動遊戲')
    const tooltip = !template
      ? tr('還沒有可用的動作，請先在版面編輯器的「啟動遊戲」新增')
      : ready
        ? target.path
        : tr('尚未設定')
    return (
      <span className="cell-launch">
        <Button
          size="compact-sm"
          color={template?.color}
          disabled={!row || preview || !ready}
          title={tooltip}
          onClick={async (e) => {
            e.stopPropagation()
            if (!row || !template) return
            if (
              ['exe', 'file-app', 'shortcut'].includes(template.kind) &&
              !window.confirm(tr('啟動「{0}」？', tr(template.label)))
            ) {
              return
            }
            try {
              await window.explorer.request({
                action: 'runTarget',
                rowId: row.rowId,
                templateId: template.id,
              })
              setLinkError('')
            } catch (reason) {
              setLinkError(describeError(reason).message)
            }
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {label}
        </Button>
        {linkError && <small role="alert">{linkError}</small>}
      </span>
    )
  }

  if (cell.kind === 'game-extra') {
    return <GameExtraCell extra={cell.gameExtra ?? 'save'} row={row} preview={!!preview} />
  }

  return null
}
