import {
  Badge,
  Button,
  Checkbox,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core'
import { useState } from 'react'

import { gameActionTemplates, isFieldKind } from '../../shared/explorer'
import {
  type Attribute,
  type Cell,
  type CellKind,
  type FolderRow,
  MAX_TEXT_RULES,
  type Project,
} from '../../shared/model'

import { cellCapabilities, systemInfoGroups } from '../cells/cellRegistry'
import { CellStyleEditor } from '../cells/CellStyleEditor'
import { EnumColors } from '../cells/EnumColors'
import { FallbackActions } from '../cells/FallbackActions'
import { gameExtraLabels } from '../cells/GameExtraCell'
import { Banner } from '../common/Banner'
import { CollapsibleSection } from '../common/CollapsibleSection'
import { HelpLabel } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { Segments } from '../common/Segments'
import { SlidingTabs } from '../common/SlidingTabs'
import { NewGameAction } from '../game/GameActions'
import { t as tr } from '../i18n'
import { ConditionEditor } from './ConditionEditor'
import { DisplaySource } from './DisplaySource'
import {
  ButtonContentSettings,
  OverflowModeControl,
  SettingRow,
  VisibilityControl,
} from './InspectorControls'

export type InspectorTab = 'content' | 'style'

// R-575: right-hand inspector with logical Content vs Style placement and shared registry/controls.
export type EditorInspectorProps = {
  selectedCell?: Cell
  draft: Project
  preview?: FolderRow
  fieldSources: { attributeId: string; key: string; type: string }[]
  attributes: Attribute[]
  setFieldIds: (ids: string[], newSource?: string) => void
  setGroup: (groupId: string) => void
  convertToGroup: () => void
  openGroup: (groupId: string) => void
  showSample?: () => void
  hasNamespaces: boolean
  hasContent: boolean
  hints: Record<CellKind, string>
  labels: Record<CellKind, string>
  tab: InspectorTab
  setTab: (tab: InspectorTab) => void
  openFieldSettings: (attributeId: string) => void
  change: (next: Project) => void
  updateCell: (update: Partial<Cell>) => void
  setRenaming: (value: { id: string; name: string }) => void
  cells: Cell[]
  overflowing: string[]
  selectCell: (cellId: string) => void
}

export function EditorInspector(props: EditorInspectorProps) {
  const {
    selectedCell,
    draft,
    preview,
    fieldSources,
    attributes,
    setFieldIds,
    setGroup,
    convertToGroup,
    openGroup,
    showSample,
    hasNamespaces,
    hasContent,
    hints,
    labels,
    tab,
    setTab,
    openFieldSettings,
    change,
    updateCell,
    setRenaming,
    cells,
    overflowing,
    selectCell,
  } = props
  const [advanced, setAdvanced] = useState(false)
  const binding = draft.fieldBindings.find((f) => f.attributeId === selectedCell?.attributeId)
  const cap = selectedCell ? cellCapabilities(selectedCell.kind) : undefined

  const modes: { value: string; label: string }[] | undefined = !selectedCell
    ? undefined
    : ['field-text', 'field-tags'].includes(selectedCell.kind)
      ? [
          { value: 'field-text', label: tr('文字') },
          { value: 'field-tags', label: tr('標籤') },
        ]
      : ['field-enum', 'field-boolean'].includes(selectedCell.kind)
        ? [
            { value: 'plain', label: tr('文字') },
            { value: 'badge', label: tr('徽章') },
          ]
        : selectedCell.kind === 'field-number'
          ? [
              { value: 'plain', label: tr('數字') },
              { value: 'rating', label: tr('星等') },
              { value: 'progress', label: tr('進度條') },
            ]
          : undefined

  const displayMode = selectedCell && modes && (
    <div className="inspector-display-mode">
      <SettingRow label={tr('顯示方式')}>
        <Segments
          label={tr('顯示方式')}
          value={
            ['field-text', 'field-tags'].includes(selectedCell.kind)
              ? selectedCell.kind
              : (selectedCell.presentation ?? 'plain')
          }
          options={modes}
          onChange={(value) =>
            ['field-text', 'field-tags'].includes(selectedCell.kind)
              ? updateCell({
                  kind: value as CellKind,
                  wrap: undefined,
                  tagColors: undefined,
                  tagPrefix: undefined,
                })
              : updateCell({
                  presentation: value === 'plain' ? undefined : (value as Cell['presentation']),
                })
          }
        />
      </SettingRow>
      {selectedCell.kind === 'field-tags' &&
        (hasNamespaces || !!selectedCell.tagColors || selectedCell.tagPrefix === false) && (
          <Checkbox
            size="xs"
            label={tr('顯示分類前綴')}
            checked={selectedCell.tagPrefix !== false}
            onChange={(event) =>
              updateCell({ tagPrefix: event.currentTarget.checked ? undefined : false })
            }
          />
        )}
    </div>
  )

  const rules = selectedCell?.textRules ?? []
  const setRules = (next: NonNullable<Cell['textRules']>) =>
    updateCell({ textRules: next.length ? next : undefined })

  const styleTopExtra = selectedCell && (
    <>
      {selectedCell.kind === 'image' && (
        <Stack gap="xs">
          <Select
            size="xs"
            label={tr('圖片填滿方式')}
            allowDeselect={false}
            value={selectedCell.imageFit ?? 'contain'}
            data={[
              { value: 'blur', label: tr('完整顯示，空白處以模糊背景填滿') },
              { value: 'cover', label: tr('填滿容器（裁切多餘部分）') },
              { value: 'contain', label: tr('完整顯示（保留空白）') },
            ]}
            onChange={(value) => updateCell({ imageFit: value as Cell['imageFit'] })}
          />
          <Checkbox
            size="xs"
            label={tr('貼齊卡片邊緣')}
            checked={!!selectedCell.imageBleed}
            onChange={(event) =>
              updateCell({ imageBleed: event.currentTarget.checked || undefined })
            }
          />
        </Stack>
      )}
      {selectedCell.kind === 'field-tags' &&
        (hasNamespaces || !!selectedCell.tagColors || selectedCell.tagPrefix === false) && (
          <SettingRow label={tr('標籤顏色')}>
            <Segments
              label={tr('標籤顏色')}
              value={selectedCell.tagColors ?? 'default'}
              options={[
                { value: 'default', label: tr('一律灰色') },
                { value: 'namespace', label: tr('依分類上色') },
              ]}
              onChange={(value) =>
                updateCell({ tagColors: value === 'namespace' ? 'namespace' : undefined })
              }
            />
          </SettingRow>
        )}
      {selectedCell.kind === 'field-enum' && selectedCell.presentation === 'badge' && (
        <div>
          <EnumColors
            binding={binding}
            options={binding?.options ?? []}
            onChange={(optionColors) =>
              change({
                ...draft,
                fieldBindings: draft.fieldBindings.map((field) => {
                  if (field.attributeId !== selectedCell.attributeId) return field
                  const { optionColors: _old, ...rest } = field
                  return optionColors ? { ...rest, optionColors } : rest
                }),
              })
            }
          />
          <Text size="xs" c="dimmed" mt={4}>
            {tr('選項顏色屬於欄位，所有顯示這個欄位的組件共用。')}
          </Text>
        </div>
      )}
    </>
  )

  const styleBody = selectedCell && (
    <Stack gap="sm">
      <CellStyleEditor
        key={selectedCell.cellId}
        cell={selectedCell}
        updateCell={updateCell}
        textMode={
          !cap?.hasTextStyle ? 'none' : cap.isButton && selectedCell.iconOnly ? 'icon' : 'full'
        }
        topExtra={styleTopExtra}
        textExtra={<OverflowModeControl cell={selectedCell} updateCell={updateCell} />}
        textExtraSummary={
          selectedCell.wrap || selectedCell.growMax || selectedCell.scroll
            ? tr('內容溢出')
            : undefined
        }
        resetTextExtra={{ wrap: undefined, growMax: undefined, scroll: undefined }}
        saved={draft.stylePresets}
        onSaved={(stylePresets) =>
          change({
            ...draft,
            stylePresets: stylePresets.length ? stylePresets : undefined,
          })
        }
      />
      <CollapsibleSection
        title={tr('位置與大小')}
        open={advanced}
        toggle={() => setAdvanced(!advanced)}
      >
        <div className="coordinates">
          {(['x', 'y', 'w', 'h'] as const).map((key) => (
            <NumberInput
              key={key}
              size="xs"
              label={
                {
                  x: tr('水平位置 X'),
                  y: tr('垂直位置 Y'),
                  w: tr('寬度'),
                  h: tr('高度'),
                }[key]
              }
              min={key === 'w' || key === 'h' ? 1 : 0}
              max={
                key === 'x'
                  ? 12 - selectedCell.grid.w
                  : key === 'w'
                    ? 12 - selectedCell.grid.x
                    : 100
              }
              value={selectedCell.grid[key]}
              onChange={(v) =>
                typeof v === 'number' && updateCell({ grid: { ...selectedCell.grid, [key]: v } })
              }
            />
          ))}
        </div>
      </CollapsibleSection>
    </Stack>
  )

  const cellName = (cell: Cell) => {
    const alias = draft.fieldBindings.find((f) => f.attributeId === cell.attributeId)?.alias
    return alias ? `${labels[cell.kind]} · ${alias}` : labels[cell.kind]
  }

  return (
    <aside className="editor-inspector" aria-label={tr('組件設定')}>
      {selectedCell ? (
        <Stack gap="sm">
          <div className="inspector-head">
            <h3>{labels[selectedCell.kind]}</h3>
            <Text size="xs" c="dimmed">
              {hints[selectedCell.kind]}
            </Text>
          </div>
          {!hasContent ? (
            <>
              {styleBody}
              <VisibilityControl
                key={selectedCell.cellId}
                cell={selectedCell}
                draft={draft}
                updateCell={updateCell}
              />
            </>
          ) : (
            <SlidingTabs
              value={tab}
              onChange={setTab}
              className="inspector-tabs"
              grow
              tabs={[
                {
                  value: 'content',
                  label: tr('內容'),
                  panel: () => (
                    <Stack gap="sm">
                      {showSample && (
                        <div className="display-source-empty">
                          <Text size="xs" c="dimmed">
                            {tr('這個欄位還沒有任何資料夾有值。')}
                          </Text>
                          <Button size="compact-xs" variant="light" onClick={showSample}>
                            {tr('用範例資料預覽')}
                          </Button>
                        </div>
                      )}
                      {isFieldKind(selectedCell.kind) && (
                        <DisplaySource
                          cell={selectedCell}
                          draft={draft}
                          preview={preview}
                          sources={fieldSources}
                          attributes={attributes}
                          setFieldIds={setFieldIds}
                          setGroup={setGroup}
                          convertToGroup={convertToGroup}
                          openGroup={openGroup}
                          setRenaming={setRenaming}
                        />
                      )}
                      {displayMode}
                      {selectedCell.kind === 'static-text' && (
                        <div className="inspector-rules">
                          <HelpLabel
                            label={
                              <Text size="xs" fw={500}>
                                {tr('依條件顯示文字')}
                              </Text>
                            }
                            help={tr('用第一條符合的文字。')}
                          />
                          {rules.map((rule, index) => (
                            <div key={index} className="inspector-rule">
                              <ConditionEditor
                                condition={rule.when}
                                fields={draft.fieldBindings}
                                labels={{
                                  field: tr('規則 {0} 的欄位', index + 1),
                                  operator: tr('規則 {0} 的條件', index + 1),
                                  value: tr('規則 {0} 的比較值', index + 1),
                                }}
                                onChange={(when) =>
                                  setRules(
                                    when
                                      ? rules.map((r, i) => (i === index ? { ...r, when } : r))
                                      : rules.filter((_, i) => i !== index)
                                  )
                                }
                              />
                              <TextInput
                                size="xs"
                                label={tr('規則 {0} 顯示的文字', index + 1)}
                                maxLength={1000}
                                value={rule.text}
                                placeholder={tr('留空就不顯示')}
                                onChange={(event) => {
                                  const text = event.currentTarget.value
                                  setRules(rules.map((r, i) => (i === index ? { ...r, text } : r)))
                                }}
                              />
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                color="red"
                                onClick={() => setRules(rules.filter((_, i) => i !== index))}
                              >
                                {tr('移除規則 {0}', index + 1)}
                              </Button>
                            </div>
                          ))}
                          {rules.length < MAX_TEXT_RULES && (
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              leftSection={<Icon name="plus" size={12} />}
                              disabled={!draft.fieldBindings.length}
                              onClick={() =>
                                setRules([
                                  ...rules,
                                  {
                                    when: {
                                      attributeId: draft.fieldBindings[0].attributeId,
                                      operator: 'set',
                                    },
                                    text: tr('文字'),
                                  },
                                ])
                              }
                            >
                              {tr('新增規則')}
                            </Button>
                          )}
                        </div>
                      )}
                      {selectedCell.kind === 'static-text' && (
                        <Textarea
                          size="xs"
                          label={
                            rules.length
                              ? tr('其他情況顯示的文字（留空就不顯示）')
                              : tr('版面文字內容')
                          }
                          value={selectedCell.text ?? ''}
                          maxLength={10000}
                          onChange={(event) => updateCell({ text: event.currentTarget.value })}
                        />
                      )}
                      {selectedCell.kind === 'field-url' && (
                        <TextInput
                          size="xs"
                          label={tr('連結顯示文字')}
                          value={selectedCell.text ?? ''}
                          maxLength={200}
                          onChange={(event) => updateCell({ text: event.currentTarget.value })}
                        />
                      )}
                      {selectedCell.kind === 'game-extra' && (
                        <Select
                          size="xs"
                          label={tr('按鈕')}
                          allowDeselect={false}
                          value={selectedCell.gameExtra ?? 'save'}
                          data={(['save', 'steam', 'store'] as const).map((value) => ({
                            value,
                            label: tr(gameExtraLabels[value]),
                          }))}
                          onChange={(value) =>
                            updateCell({ gameExtra: value as Cell['gameExtra'] })
                          }
                        />
                      )}
                      {selectedCell.kind === 'system-info' && (
                        <Select
                          size="xs"
                          label={tr('系統資訊')}
                          allowDeselect={false}
                          value={selectedCell.systemInfo ?? 'category'}
                          data={systemInfoGroups()}
                          onChange={(value) =>
                            updateCell({ systemInfo: value as Cell['systemInfo'] })
                          }
                        />
                      )}
                      {selectedCell.kind === 'field-enum' && selectedCell.attributeId && (
                        <div className="inspector-options-link">
                          <Text size="xs" c="dimmed">
                            {tr('選項到「管理欄位」修改')}
                          </Text>
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            onClick={() => openFieldSettings(selectedCell.attributeId!)}
                          >
                            {tr('編輯選項')}
                          </Button>
                        </div>
                      )}
                      {selectedCell.kind === 'game-launch' && (
                        <>
                          <NewGameAction
                            disabled={gameActionTemplates(draft).length >= 30}
                            onAdd={(template) =>
                              change({
                                ...draft,
                                actionTemplates: [...gameActionTemplates(draft), template],
                                cells: draft.cells.map((cell) =>
                                  cell.cellId === selectedCell.cellId
                                    ? { ...cell, actionId: template.id }
                                    : cell
                                ),
                              })
                            }
                          />
                          {gameActionTemplates(draft).length ? (
                            <>
                              <Select
                                size="xs"
                                label={
                                  <HelpLabel
                                    label={tr('啟動動作')}
                                    help={tr('按下這顆按鈕要做的事。')}
                                  />
                                }
                                placeholder={tr('自動（預設啟動遊戲）')}
                                clearable
                                value={selectedCell.actionId ?? null}
                                data={gameActionTemplates(draft).map((t) => ({
                                  value: t.id,
                                  label: tr(t.label),
                                }))}
                                onChange={(value) => updateCell({ actionId: value ?? undefined })}
                              />
                              <FallbackActions
                                cell={selectedCell}
                                draft={draft}
                                preview={preview}
                                updateCell={updateCell}
                              />
                            </>
                          ) : (
                            <Text size="sm" c="orange">
                              {tr('還沒有可用的動作，請先在版面編輯器的「啟動遊戲」新增。')}
                            </Text>
                          )}
                        </>
                      )}
                      {selectedCell.kind === 'image' && (
                        <Stack gap="xs">
                          <Text size="xs" fw={600}>
                            {tr('選用圖片')}
                          </Text>
                          <Select
                            size="xs"
                            label={tr('沒有手動選圖時')}
                            allowDeselect={false}
                            value={
                              selectedCell.imageCover || selectedCell.imageRole
                                ? 'cover'
                                : selectedCell.imageIndex
                                  ? 'nth'
                                  : 'none'
                            }
                            data={[
                              { value: 'cover', label: tr('資料夾封面') },
                              { value: 'nth', label: tr('顯示資料夾內第 N 張圖片') },
                              { value: 'none', label: tr('留空') },
                            ]}
                            onChange={(value) =>
                              updateCell({
                                imageCover: value === 'cover' || undefined,
                                imageRole: undefined,
                                imageIndex: value === 'nth' ? 1 : undefined,
                              })
                            }
                          />
                          {(selectedCell.imageCover || selectedCell.imageRole) && (
                            <Text size="xs" c="dimmed">
                              {tr('顯示資料夾封面；要換到資料夾設定 › 圖片。')}
                            </Text>
                          )}
                          {selectedCell.imageIndex && (
                            <NumberInput
                              size="xs"
                              label={
                                <HelpLabel
                                  label={tr('第幾張圖片')}
                                  help={tr('依檔名順序，例如 3 = 資料夾裡第 3 張圖。')}
                                />
                              }
                              min={1}
                              max={999}
                              allowDecimal={false}
                              clampBehavior="strict"
                              value={selectedCell.imageIndex}
                              onChange={(value) =>
                                typeof value === 'number' && updateCell({ imageIndex: value })
                              }
                            />
                          )}
                        </Stack>
                      )}
                      {selectedCell.kind === 'field-number' && selectedCell.presentation && (
                        <NumberInput
                          size="xs"
                          label={tr('滿分／總量')}
                          min={0.001}
                          max={1e9}
                          value={
                            selectedCell.maximum ??
                            (selectedCell.presentation === 'rating' ? 5 : 100)
                          }
                          onChange={(value) =>
                            typeof value === 'number' && value > 0 && updateCell({ maximum: value })
                          }
                        />
                      )}
                      {selectedCell.kind === 'field-number' && (
                        <NumberInput
                          size="xs"
                          label={
                            <HelpLabel label={tr('小數位數')} help={tr('例如填 1：3.14 → 3.1')} />
                          }
                          min={0}
                          max={6}
                          allowDecimal={false}
                          value={selectedCell.decimals ?? ''}
                          onChange={(value) =>
                            updateCell({
                              decimals: typeof value === 'number' ? value : undefined,
                            })
                          }
                        />
                      )}
                      {selectedCell.kind === 'field-number' && !selectedCell.presentation && (
                        <Stack gap="xs">
                          <TextInput
                            size="xs"
                            label={<HelpLabel label={tr('單位文字')} help={tr('例如：分、集')} />}
                            maxLength={20}
                            value={selectedCell.unit ?? ''}
                            onChange={(event) =>
                              updateCell({ unit: event.currentTarget.value || undefined })
                            }
                          />
                          {selectedCell.unit && (
                            <Segments
                              fullWidth
                              label={tr('單位位置')}
                              value={selectedCell.unitPosition ?? 'suffix'}
                              options={[
                                { value: 'prefix', label: tr('數字前') },
                                { value: 'suffix', label: tr('數字後') },
                              ]}
                              onChange={(value) =>
                                updateCell({
                                  unitPosition: value === 'suffix' ? undefined : 'prefix',
                                })
                              }
                            />
                          )}
                        </Stack>
                      )}
                      {cap?.isButton && (
                        <ButtonContentSettings cell={selectedCell} updateCell={updateCell} />
                      )}
                      {cap?.copyable && (
                        <Checkbox
                          size="xs"
                          label={tr('顯示複製按鈕')}
                          checked={selectedCell.copyValue ?? false}
                          onChange={(event) =>
                            updateCell({ copyValue: event.currentTarget.checked || undefined })
                          }
                        />
                      )}
                      <VisibilityControl
                        key={selectedCell.cellId}
                        cell={selectedCell}
                        draft={draft}
                        updateCell={updateCell}
                      />
                    </Stack>
                  ),
                },
                { value: 'style', label: tr('樣式'), panel: () => styleBody },
              ]}
            />
          )}
        </Stack>
      ) : (
        <Stack gap="sm" className="inspector-empty">
          <section className="ui-card">
            <div className="ui-card-header">
              <Group gap={6} wrap="nowrap">
                <Text component="h3" size="sm" fw={600} m={0}>
                  {tr('整張卡片')}
                </Text>
                <Badge size="xs" variant="light" color="gray">
                  {tr('{0} 個組件', cells.length)}
                </Badge>
              </Group>
            </div>
            <div className="ui-card-body">
              <Stack gap="xs">
                {overflowing.length > 0 ? (
                  <Banner kind="warning">
                    <Stack gap={4}>
                      <Text size="xs" fw={500}>
                        {tr('在預覽中被截掉的組件（點一下選取並處理）：')}
                      </Text>
                      <Stack gap={2}>
                        {cells
                          .filter((cell) => overflowing.includes(cell.cellId))
                          .map((cell) => (
                            <Button
                              key={cell.cellId}
                              size="compact-xs"
                              variant="subtle"
                              color="orange"
                              justify="flex-start"
                              onClick={() => selectCell(cell.cellId)}
                            >
                              {cellName(cell)}
                            </Button>
                          ))}
                      </Stack>
                    </Stack>
                  </Banner>
                ) : (
                  cells.length > 0 && (
                    <Banner kind="safe" icon="check">
                      {tr('預覽中沒有內容被截掉')}
                    </Banner>
                  )
                )}
                <Stack gap={4}>
                  <Text size="xs" c="dimmed">
                    {tr('點選畫布上的組件，就能在這裡調整內容與樣式。')}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {tr('拖曳移動、拉邊角縮放；Delete 移除、Ctrl+D 複製。')}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {tr('要加入新組件或欄位，請從左側拖入畫布，或直接點選。')}
                  </Text>
                </Stack>
              </Stack>
            </div>
          </section>
        </Stack>
      )}
    </aside>
  )
}
