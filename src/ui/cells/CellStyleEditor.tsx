import {
  Button,
  ColorInput,
  Group,
  Menu,
  Popover,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core'
import { type ReactNode, useState } from 'react'

import type { Cell, Project } from '../../shared/model'

import { CollapsibleSection } from '../common/CollapsibleSection'
import { Icon, type IconName } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { SettingRow } from '../editor/InspectorControls'
import { t as tr } from '../i18n'

type Style = Cell['style']

// The two groups of the Style tab (R-233). Colours are always set, so they only count as changed when the background
// is not transparent.
const textKeys: (keyof Style)[] = [
  'fontSize',
  'weight',
  'italic',
  'underline',
  'strike',
  'align',
  'valign',
  'lineHeight',
  'letterSpacing',
]
const boxKeys: (keyof Style)[] = ['padding', 'radius', 'borderColor', 'borderWidth', 'opacity']
// A few ready-made looks; they only touch the optional style fields, never the colours.
const presets: Record<string, Partial<Style>> = {
  title: { weight: 'bold', fontSize: 'large' },
  note: { fontSize: 'small', opacity: 'soft' },
  highlight: {
    weight: 'bold',
    padding: 'roomy',
    radius: 'small',
    borderColor: '#3fb68b',
    borderWidth: 'thin',
  },
}

// CollapsibleSection is shared in src/ui/common/CollapsibleSection.tsx (R-575).

// Each option is a segmented control whose first entry means "default" (the field is then removed from the cell).
function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
  isStacked,
}: {
  label: string
  value: T | undefined
  options: { value: T | 'default'; label: string }[]
  onChange: (value: T | undefined) => void
  isStacked?: boolean
}) {
  return (
    <SettingRow label={label} isStacked={isStacked}>
      <SegmentedControl
        size="xs"
        aria-label={label}
        value={value ?? 'default'}
        data={options}
        onChange={(next) => onChange(next === 'default' ? undefined : (next as T))}
      />
    </SettingRow>
  )
}

function ColorRow({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (color: string) => void
}) {
  return (
    <SettingRow label={label}>
      <ColorInput
        size="xs"
        className="setting-row-color"
        aria-label={label}
        format="hex"
        value={value}
        onChange={(next) => /^#[0-9a-f]{6}$/i.test(next) && onChange(next)}
      />
    </SettingRow>
  )
}

// An option shown as a picture; its name is the tooltip and what a screen reader says (R-774).
const pictured = (value: string, icon: IconName, label: string) => ({
  value,
  label: (
    <Tooltip label={label} withArrow>
      <span className="segment-icon" role="img" aria-label={label}>
        <Icon name={icon} size={14} />
      </span>
    </Tooltip>
  ),
})

// The Style tab: a preset menu, then Text (open) and Box (folded, its title naming what changed). Changed groups show a
// dot and can be reset; position and size follow in the inspector (R-233).
export function CellStyleEditor({
  cell,
  updateCell,
  textMode = 'full',
  topExtra,
  textExtra,
  textExtraSummary,
  resetTextExtra,
  saved = [],
  onSaved,
}: {
  cell: Cell
  updateCell: (update: Partial<Cell>) => void
  textMode?: 'full' | 'icon' | 'none'
  topExtra?: ReactNode
  // The last setting of the Text group (what happens to text that does not fit), its name when changed, and the cell
  // values that take it back.
  textExtra?: ReactNode
  textExtraSummary?: string
  resetTextExtra?: Partial<Cell>
  // This project's own named styles; changing them edits the layout draft, saved with the layout.
  saved?: NonNullable<Project['stylePresets']>
  onSaved?: (presets: NonNullable<Project['stylePresets']>) => void
}) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const trimmed = name.trim()
  const duplicate = saved.some(
    (p) => p.name.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase()
  )
  const saveCurrent = () => {
    if (!onSaved || !trimmed || duplicate || saved.length >= 20) return
    onSaved([
      ...saved,
      { id: crypto.randomUUID(), name: trimmed, style: structuredClone(cell.style) },
    ])
    setName('')
    setNaming(false)
  }
  const style = cell.style
  const transparent = style.backgroundColor === 'transparent'
  const textChanged = !!textExtraSummary || textKeys.some((key) => style[key] !== undefined)
  const boxChanged = !transparent || boxKeys.some((key) => style[key] !== undefined)
  const [textOpen, setTextOpen] = useState(true)
  const [boxOpen, setBoxOpen] = useState(textMode === 'none')
  const patch = (changes: Partial<Style>) => {
    const next = { ...style, ...changes }
    for (const key of Object.keys(next) as (keyof Style)[]) {
      if (next[key] === undefined) delete next[key]
    }
    updateCell({ style: next })
  }
  const without = (
    keys: (keyof Style)[],
    extraChanges: Partial<Style> = {},
    more: Partial<Cell> = {}
  ) => {
    const next: Style = { ...style, ...extraChanges }
    for (const key of keys) delete next[key]
    updateCell({ ...more, style: next })
  }
  const toggles: { key: 'italic' | 'underline' | 'strike'; label: string; glyph: ReactNode }[] = [
    { key: 'italic', label: tr('斜體'), glyph: <i>I</i> },
    { key: 'underline', label: tr('底線'), glyph: <u>U</u> },
    { key: 'strike', label: tr('刪除線'), glyph: <s>S</s> },
  ]
  const boxSummary = [
    !transparent && tr('背景'),
    style.borderWidth && tr('邊框'),
    style.radius && tr('圓角'),
    style.padding && tr('內距'),
    style.opacity && tr('透明度'),
  ]
    .filter(Boolean)
    .join(tr('、'))
  const textSummary = [
    style.fontSize && tr('字級'),
    (style.weight || style.italic || style.underline || style.strike) && tr('粗細'),
    (style.align || style.valign) && tr('對齊'),
    (style.lineHeight || style.letterSpacing) && tr('行距'),
    textExtraSummary,
  ]
    .filter(Boolean)
    .join(tr('、'))
  return (
    <Stack gap="sm">
      <Popover opened={naming} onChange={setNaming} position="bottom-start" withinPortal trapFocus>
        <Popover.Target>
          <Group gap={4} wrap="nowrap">
            <Select
              size="xs"
              style={{ flex: 1 }}
              aria-label={tr('套用預設樣式')}
              placeholder={tr('套用預設樣式…')}
              value={null}
              data={[
                {
                  group: tr('內建'),
                  items: [
                    { value: 'title', label: tr('標題') },
                    { value: 'note', label: tr('次要說明') },
                    { value: 'highlight', label: tr('強調') },
                  ],
                },
                ...(saved.length
                  ? [
                      {
                        group: tr('此專案的樣式'),
                        items: saved.map((p) => ({ value: 'saved:' + p.id, label: p.name })),
                      },
                    ]
                  : []),
              ]}
              onChange={(value) => {
                if (!value) return
                // A saved style replaces the whole look, colours included.
                const own = saved.find((p) => 'saved:' + p.id === value)
                if (own) {
                  updateCell({ style: structuredClone(own.style) })
                  return
                }
                const { textColor, backgroundColor } = style
                updateCell({ style: { textColor, backgroundColor, ...presets[value] } })
              }}
            />
            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <TipIconButton label={tr('樣式操作')} variant="subtle" color="gray">
                  <Icon name="more" size={14} />
                </TipIconButton>
              </Menu.Target>
              <Menu.Dropdown>
                {onSaved && (
                  <Menu.Item
                    disabled={saved.length >= 20}
                    title={saved.length >= 20 ? tr('最多 20 個自訂樣式') : undefined}
                    onClick={() => setNaming(true)}
                  >
                    {tr('存成樣式…')}
                  </Menu.Item>
                )}
                {onSaved && saved.length > 0 && (
                  <Menu.Sub>
                    <Menu.Sub.Target>
                      <Menu.Sub.Item>{tr('刪除樣式')}</Menu.Sub.Item>
                    </Menu.Sub.Target>
                    <Menu.Sub.Dropdown>
                      {saved.map((p) => (
                        <Menu.Item
                          key={p.id}
                          color="red"
                          onClick={() => onSaved(saved.filter((other) => other.id !== p.id))}
                        >
                          {p.name}
                        </Menu.Item>
                      ))}
                    </Menu.Sub.Dropdown>
                  </Menu.Sub>
                )}
                <Menu.Item
                  onClick={() =>
                    updateCell({
                      style: { textColor: style.textColor, backgroundColor: style.backgroundColor },
                    })
                  }
                >
                  {tr('清除樣式（保留顏色）')}
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Popover.Target>
        <Popover.Dropdown>
          <Stack gap="xs" w={220}>
            <TextInput
              size="xs"
              label={tr('樣式名稱')}
              maxLength={40}
              value={name}
              error={duplicate ? tr('已有同名的樣式') : undefined}
              onChange={(event) => setName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  saveCurrent()
                }
              }}
            />
            <Text size="xs" c="dimmed">
              {tr('只在這個專案裡；套用後會蓋掉這個組件原本的樣式。')}
            </Text>
            <Button size="xs" disabled={!trimmed || duplicate} onClick={saveCurrent}>
              {tr('保存樣式')}
            </Button>
          </Stack>
        </Popover.Dropdown>
      </Popover>
      {topExtra}
      {textMode !== 'none' && (
        <CollapsibleSection
          title={textMode === 'icon' ? tr('圖示') : tr('文字')}
          open={textOpen}
          toggle={() => setTextOpen(!textOpen)}
          changed={textChanged}
          summary={textSummary}
          reset={() => without(textKeys, {}, resetTextExtra)}
        >
          {textMode === 'full' && (
            <>
              <Segments
                label={tr('字級')}
                value={style.fontSize}
                options={[
                  { value: 'xsmall', label: tr('特小') },
                  { value: 'small', label: tr('小') },
                  { value: 'default', label: tr('中') },
                  { value: 'large', label: tr('大') },
                  { value: 'xlarge', label: tr('特大') },
                ]}
                onChange={(fontSize) => patch({ fontSize })}
                isStacked
              />
              <SettingRow label={tr('粗細')}>
                <SegmentedControl
                  size="xs"
                  aria-label={tr('粗細')}
                  value={style.weight ?? 'default'}
                  data={[
                    { value: 'light', label: tr('細') },
                    { value: 'default', label: tr('一般') },
                    { value: 'bold', label: tr('粗') },
                  ]}
                  onChange={(value) =>
                    patch({
                      weight: value === 'default' ? undefined : (value as Style['weight']),
                    })
                  }
                />
                {toggles.map((toggle) => (
                  <TipIconButton
                    label={toggle.label}
                    tooltipProps={{ key: toggle.key }}
                    variant={style[toggle.key] ? 'filled' : 'default'}
                    aria-pressed={!!style[toggle.key]}
                    onClick={() => patch({ [toggle.key]: style[toggle.key] ? undefined : true })}
                  >
                    {toggle.glyph}
                  </TipIconButton>
                ))}
              </SettingRow>
            </>
          )}
          <ColorRow
            label={tr('文字顏色')}
            value={style.textColor}
            onChange={(textColor) => patch({ textColor })}
          />
          <SettingRow label={tr('對齊')}>
            <SegmentedControl
              size="xs"
              aria-label={tr('對齊')}
              value={style.align ?? 'default'}
              data={[
                pictured('default', 'align-left', tr('左')),
                pictured('center', 'align-center', tr('中')),
                pictured('right', 'align-right', tr('右')),
              ]}
              onChange={(value) =>
                patch({ align: value === 'default' ? undefined : (value as Style['align']) })
              }
            />
            <SegmentedControl
              size="xs"
              aria-label={tr('垂直對齊')}
              value={style.valign ?? 'default'}
              data={[
                pictured('top', 'valign-top', tr('上')),
                pictured('default', 'valign-middle', tr('中')),
                pictured('bottom', 'valign-bottom', tr('下')),
              ]}
              onChange={(value) =>
                patch({ valign: value === 'default' ? undefined : (value as Style['valign']) })
              }
            />
          </SettingRow>
          {textMode === 'full' && (
            <>
              <Segments
                label={tr('行距')}
                value={style.lineHeight}
                options={[
                  { value: 'tight', label: tr('緊') },
                  { value: 'default', label: tr('標準') },
                  { value: 'loose', label: tr('鬆') },
                ]}
                onChange={(lineHeight) => patch({ lineHeight })}
              />
              <Segments
                label={tr('字距')}
                value={style.letterSpacing}
                options={[
                  { value: 'default', label: tr('標準') },
                  { value: 'wide', label: tr('加寬') },
                ]}
                onChange={(letterSpacing) => patch({ letterSpacing })}
              />
            </>
          )}
          {textExtra}
        </CollapsibleSection>
      )}
      <CollapsibleSection
        title={tr('外框')}
        open={boxOpen}
        toggle={() => setBoxOpen(!boxOpen)}
        changed={boxChanged}
        summary={boxSummary}
        reset={() => without(boxKeys, { backgroundColor: 'transparent' })}
      >
        <SettingRow label={tr('背景顏色')}>
          <Button
            size="xs"
            variant={transparent ? 'filled' : 'default'}
            aria-pressed={transparent}
            onClick={() => patch({ backgroundColor: 'transparent' })}
          >
            {tr('無')}
          </Button>
          <ColorInput
            size="xs"
            className="setting-row-color"
            aria-label={tr('背景顏色')}
            format="hex"
            placeholder={tr('選擇顏色')}
            value={transparent ? '' : style.backgroundColor}
            onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && patch({ backgroundColor: v })}
          />
        </SettingRow>
        <Segments
          label={tr('邊框')}
          value={style.borderWidth}
          options={[
            { value: 'default', label: tr('無') },
            { value: 'thin', label: tr('細') },
            { value: 'thick', label: tr('粗') },
          ]}
          onChange={(borderWidth) =>
            patch({
              borderWidth,
              borderColor: borderWidth ? (style.borderColor ?? '#8a8f98') : undefined,
            })
          }
        />
        {style.borderWidth && (
          <ColorRow
            label={tr('邊框顏色')}
            value={style.borderColor ?? '#8a8f98'}
            onChange={(borderColor) => patch({ borderColor })}
          />
        )}
        <Segments
          label={tr('圓角')}
          value={style.radius}
          options={[
            { value: 'default', label: tr('無') },
            { value: 'small', label: tr('小') },
            { value: 'large', label: tr('大') },
          ]}
          onChange={(radius) => patch({ radius })}
        />
        <Segments
          label={tr('內距')}
          value={style.padding}
          options={[
            { value: 'none', label: tr('無') },
            { value: 'compact', label: tr('緊湊') },
            { value: 'default', label: tr('標準') },
            { value: 'roomy', label: tr('寬鬆') },
          ]}
          onChange={(padding) => patch({ padding })}
        />
        <Segments
          label={tr('透明度')}
          value={style.opacity}
          options={[
            { value: 'default', label: tr('不透明') },
            { value: 'soft', label: tr('柔和') },
            { value: 'faint', label: tr('淡') },
          ]}
          onChange={(opacity) => patch({ opacity })}
        />
      </CollapsibleSection>
    </Stack>
  )
}
