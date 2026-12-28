import { Button, NumberInput, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import { type ReactNode, useEffect, useState } from 'react'

import { MAX_GROW_ROWS } from '../../shared/cardGrid'
import { isFieldKind } from '../../shared/explorer'
import {
  type Cell,
  type CellCondition,
  MAX_MORE_CONDITIONS,
  type Project,
} from '../../shared/model'

import { cellCapabilities, type OverflowMode } from '../cells/cellRegistry'
import { CollapsibleSection } from '../common/CollapsibleSection'
import { HelpLabel } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { t as tr } from '../i18n'
import { ConditionEditor } from './ConditionEditor'
import { yesNo } from './fieldTypes'

// R-774: one setting of the inspector, title left and control right. The control goes under the title when both do not
// fit, so a longer language needs nothing of its own; `isStacked` always puts it there.
export function SettingRow({
  label,
  isStacked = false,
  children,
}: {
  label: string
  isStacked?: boolean
  children: ReactNode
}) {
  return (
    <div className={'setting-row' + (isStacked ? ' is-stacked' : '')}>
      <Text size="xs" fw={500} className="setting-row-label">
        {label}
      </Text>
      <div className="setting-row-control">{children}</div>
    </div>
  )
}

// R-571, R-572, R-575, R-616: unified button display mode (icon+text vs icon-only) with inline text input.
export function ButtonContentSettings({
  cell,
  updateCell,
}: {
  cell: Cell
  updateCell: (update: Partial<Cell>) => void
}) {
  return (
    <Stack gap={6}>
      <SettingRow label={tr('按鈕顯示')}>
        <SegmentedControl
          size="xs"
          aria-label={tr('按鈕顯示')}
          value={cell.iconOnly ? 'icon' : 'both'}
          data={[
            { value: 'both', label: tr('圖示＋文字') },
            { value: 'icon', label: tr('只顯示圖示') },
          ]}
          onChange={(value) => updateCell({ iconOnly: value === 'icon' ? true : undefined })}
        />
      </SettingRow>
      {!cell.iconOnly && (
        <TextInput
          size="xs"
          aria-label={tr('按鈕文字')}
          placeholder={tr('留空使用預設文字')}
          maxLength={60}
          value={cell.text ?? ''}
          onChange={(event) => updateCell({ text: event.currentTarget.value || undefined })}
        />
      )}
    </Stack>
  )
}

// R-575: single segmented control replacing the three mutually exclusive wrap/grow/scroll checkboxes.
export function OverflowModeControl({
  cell,
  updateCell,
}: {
  cell: Cell
  updateCell: (update: Partial<Cell>) => void
}) {
  const modes = cellCapabilities(cell.kind).overflowModes
  if (!modes.length) return null

  const current: OverflowMode = cell.scroll
    ? 'scroll'
    : cell.growMax
      ? 'grow'
      : cell.wrap
        ? 'wrap'
        : 'truncate'

  const labels: Record<OverflowMode, string> = {
    truncate: tr('單行'),
    wrap: tr('換行'),
    grow: tr('自動加高'),
    scroll: tr('可捲動'),
  }

  return (
    <Stack gap={6}>
      <SettingRow label={tr('內容溢出')}>
        <SegmentedControl
          size="xs"
          aria-label={tr('內容溢出')}
          value={modes.includes(current) ? current : 'truncate'}
          data={modes.map((value) => ({ value, label: labels[value] }))}
          onChange={(value) => {
            const next = value as OverflowMode
            updateCell({
              wrap: next === 'wrap' ? true : undefined,
              growMax: next === 'grow' ? (cell.growMax ?? 3) : undefined,
              scroll: next === 'scroll' ? true : undefined,
            })
          }}
        />
      </SettingRow>
      {current === 'grow' && (
        <NumberInput
          size="xs"
          label={<HelpLabel label={tr('最多加高幾列')} help={tr('文字太多時，卡片自動變高。')} />}
          min={1}
          max={MAX_GROW_ROWS}
          allowDecimal={false}
          clampBehavior="strict"
          value={cell.growMax}
          onChange={(value) =>
            typeof value === 'number' && value >= 1 && updateCell({ growMax: value })
          }
        />
      )}
    </Stack>
  )
}

type VisibilityMode = 'always' | 'nonempty' | 'true' | 'custom'

// R-575: unified visibility control combining hide-when-empty, show-only-true, and custom conditions.
export function VisibilityControl({
  cell,
  draft,
  updateCell,
}: {
  cell: Cell
  draft: Project
  updateCell: (update: Partial<Cell>) => void
}) {
  const [open, setOpen] = useState(false)
  const [editingCustom, setEditingCustom] = useState(false)
  useEffect(() => {
    setOpen(false)
    setEditingCustom(false)
  }, [cell.cellId])

  const binding = draft.fieldBindings.find((f) => f.attributeId === cell.attributeId)
  const condition = cell.condition
  const conditionRows = condition ? [condition, ...(cell.moreConditions ?? [])] : []
  const isField = isFieldKind(cell.kind) && !!cell.attributeId
  const isBoolean = cell.kind === 'field-boolean' && !!cell.attributeId

  const hidesWhenEmpty =
    isField &&
    conditionRows.length === 1 &&
    condition?.operator === 'set' &&
    condition.attributeId === cell.attributeId
  const showsOnlyTrue =
    isBoolean &&
    conditionRows.length === 1 &&
    condition?.operator === 'equals' &&
    condition.value === true &&
    condition.attributeId === cell.attributeId
  const hasCustom = conditionRows.length > 0 && !hidesWhenEmpty && !showsOnlyTrue

  const mode: VisibilityMode = editingCustom
    ? 'custom'
    : !conditionRows.length
      ? 'always'
      : hidesWhenEmpty
        ? 'nonempty'
        : showsOnlyTrue
          ? 'true'
          : 'custom'

  const setConditions = (list: CellCondition[]) =>
    updateCell({
      condition: list[0],
      moreConditions: list.length > 1 ? list.slice(1) : undefined,
      conditionMode: list.length > 1 ? cell.conditionMode : undefined,
    })

  const expanded = open || hasCustom || editingCustom
  const summary =
    mode === 'nonempty'
      ? tr('沒有值時隱藏')
      : mode === 'true'
        ? tr('只在「{0}」時顯示', yesNo(true, binding))
        : mode === 'custom'
          ? tr('已設條件')
          : undefined

  const modeOptions: { value: VisibilityMode; label: string }[] = [
    { value: 'always', label: tr('一律顯示') },
    ...(isField ? [{ value: 'nonempty' as const, label: tr('有值才顯示') }] : []),
    ...(isBoolean
      ? [{ value: 'true' as const, label: tr('只顯示「{0}」', yesNo(true, binding)) }]
      : []),
    { value: 'custom', label: tr('自訂條件') },
  ]

  const switchMode = (next: VisibilityMode) => {
    setEditingCustom(next === 'custom')
    if (next === 'always') {
      setConditions([])
    } else if (next === 'nonempty' && cell.attributeId) {
      setConditions([{ attributeId: cell.attributeId, operator: 'set' }])
    } else if (next === 'true' && cell.attributeId) {
      setConditions([{ attributeId: cell.attributeId, operator: 'equals', value: true }])
    } else if (next === 'custom') {
      setOpen(true)
    }
  }

  return (
    <CollapsibleSection
      title={tr('顯示時機')}
      open={expanded}
      toggle={() => setOpen(!expanded)}
      summary={summary}
      changed={mode !== 'always'}
      reset={() => setConditions([])}
      className="inspector-more"
    >
      <Stack gap="sm">
        {modeOptions.length > 2 && (
          <SegmentedControl
            size="xs"
            fullWidth
            aria-label={tr('顯示時機')}
            value={mode}
            data={modeOptions}
            onChange={(value) => switchMode(value as VisibilityMode)}
          />
        )}
        {(mode === 'custom' || modeOptions.length <= 2) && (
          <>
            {(conditionRows.length ? conditionRows : [undefined]).map((cond, index) => (
              <div key={index} className="inspector-condition">
                <ConditionEditor
                  condition={cond}
                  fields={draft.fieldBindings}
                  placeholder={index === 0 ? tr('一律顯示') : undefined}
                  help={index === 0 ? tr('符合條件才顯示，例如：評分 ≥ 4。') : undefined}
                  labels={
                    index === 0
                      ? { field: tr('顯示條件欄位'), operator: tr('顯示條件'), value: tr('比較值') }
                      : {
                          field: tr('條件 {0} 的欄位', index + 1),
                          operator: tr('條件 {0}', index + 1),
                          value: tr('條件 {0} 的比較值', index + 1),
                        }
                  }
                  onChange={(next) =>
                    setConditions(
                      !cond
                        ? next
                          ? [next]
                          : []
                        : next
                          ? conditionRows.map((c, i) => (i === index ? next : c))
                          : conditionRows.filter((_, i) => i !== index)
                    )
                  }
                />
              </div>
            ))}
            {conditionRows.length > 1 && (
              <SegmentedControl
                size="xs"
                fullWidth
                aria-label={tr('條件要')}
                value={cell.conditionMode ?? 'all'}
                data={[
                  { value: 'all', label: tr('全部符合') },
                  { value: 'any', label: tr('任一符合') },
                ]}
                onChange={(value) =>
                  updateCell({ conditionMode: value === 'any' ? 'any' : undefined })
                }
              />
            )}
            {conditionRows.length > 0 && conditionRows.length <= MAX_MORE_CONDITIONS && (
              <Button
                size="compact-xs"
                variant="subtle"
                leftSection={<Icon name="plus" size={12} />}
                onClick={() =>
                  setConditions([
                    ...conditionRows,
                    { attributeId: conditionRows[0].attributeId, operator: 'set' },
                  ])
                }
              >
                {tr('新增條件')}
              </Button>
            )}
          </>
        )}
      </Stack>
    </CollapsibleSection>
  )
}
