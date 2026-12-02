import {
  Button,
  Checkbox,
  Menu,
  NumberInput,
  Popover,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  TextInput,
  Tooltip,
} from '@mantine/core'
import type { ReactNode } from 'react'

import { cardDisplay } from '../../shared/browse'
import type { BrowseMode, BrowseState } from '../../shared/explorer'
import type { FolderKind } from '../../shared/kind'
import { cardPresets } from '../../shared/layouts'
import { type FolderRow, type Project } from '../../shared/model'

import { iconLabel } from '../common/IconLabel'
import { Icon, type IconName } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { layoutName } from '../editor/layoutName'
import { t as tr } from '../i18n'
import { SortMenu } from './SortMenu'

import '../media/media-workspace.css'

export type ViewAxis = 'step' | 'works' | 'files'

type Props = {
  nav: ReactNode
  browse: BrowseState
  busy: boolean
  cardSaveError: string
  changedCard: () => void
  columnQuery: string
  currentFolder?: FolderRow
  deepest: number
  density: { itemsPerRow: number | string }
  display: ReturnType<typeof cardDisplay>
  folderMode: boolean
  viewAxis: ViewAxis
  switchView: (value: ViewAxis) => void
  openConfig: (id: string, tab?: string) => void
  orderedColumns: { id: string; label: string }[]
  persist: (next: BrowseState) => void
  // R-603: split layout button — main button opens LayoutConfig, arrow menu opens card layout editor directly.
  editLayout: (id: string) => void
  openLayouts: () => void
  project: Project
  ready: boolean
  setColumnQuery: (value: string) => void
  setDensity: (value: { itemsPerRow: number | string }) => void
  setDisplay: (value: ReturnType<typeof cardDisplay>) => void
  setOverviewTools: (element: HTMLDivElement | null) => void
  setOverviewScope: (element: HTMLDivElement | null) => void
  state: { current: BrowseState }
  switchMode: (mode: BrowseMode) => Promise<void>
}

// R-578: on a narrow pane the content switch shows only its icons (the name stays as tooltip and hidden label).
function contentLabel(icon: IconName, text: string) {
  return (
    <Tooltip label={text} openDelay={350} withArrow>
      <span className="content-switch-label">
        <Icon name={icon} size={14} />
        <span className="content-switch-text">{text}</span>
      </span>
    </Tooltip>
  )
}

const kindLabels: Record<FolderKind, string> = {
  game: '遊戲',
  book: '書籍',
  music: '音樂',
  video: '影片',
  general: '一般',
}

// R-603: short dimmed hint showing which card rules currently reference a preset.
function layoutRuleHint(project: Project, id: string, defaultLayoutId: string): string {
  const rule = project.layoutRules?.card
  const tags: string[] = []
  if (rule?.types) {
    for (const [kind, target] of Object.entries(rule.types)) {
      if (target === id) tags.push(tr(kindLabels[kind as FolderKind] ?? kind))
    }
  }
  if (rule?.levels) {
    rule.levels.forEach((target, index) => {
      if (target === id) tags.push(tr('第 {0} 層', index + 1))
    })
  }
  if (rule?.folders && Object.values(rule.folders).includes(id)) {
    tags.push(tr('專屬'))
  }
  if (id === defaultLayoutId) tags.push(tr('預設'))
  if (!tags.length) return ''
  if (tags.length <= 2) return tags.join(' · ')
  return `${tags[0]} +${tags.length - 1}`
}

// R-547, R-536, R-603: single-row main toolbar (with inline root nav on wide panes), unified view switcher,
// split layout button, and one View Options popover for density/depth/tree-cards/table-columns.
export function BrowseToolbar(props: Props) {
  const {
    nav,
    browse,
    busy,
    cardSaveError,
    changedCard,
    columnQuery,
    currentFolder,
    deepest,
    density,
    display,
    folderMode,
    viewAxis,
    switchView,
    openConfig,
    orderedColumns,
    persist,
    editLayout,
    openLayouts,
    project,
    ready,
    setColumnQuery,
    setDensity,
    setDisplay,
    setOverviewTools,
    setOverviewScope,
    state,
    switchMode,
  } = props
  const presets = cardPresets(project)
  const defaultLayoutId = project.activeLayoutId ?? presets[0].id
  const axes: { value: ViewAxis; icon: IconName; label: string }[] = [
    { value: 'step', icon: 'folder', label: tr('逐層瀏覽') },
    { value: 'works', icon: 'layers', label: tr('所有作品') },
    { value: 'files', icon: 'file', label: tr('檔案總覽') },
  ]
  const modes: { value: BrowseMode; icon: IconName; label: string }[] = [
    { value: 'CARD', icon: 'grid', label: tr('卡片') },
    { value: 'TABLE', icon: 'list', label: tr('表格') },
    { value: 'TREE', icon: 'tree', label: tr('樹狀圖') },
  ]
  const shownView = folderMode
    ? modes.find((m) => m.value === browse.mode)
    : axes.find((a) => a.value === viewAxis)
  const check = (on: boolean) =>
    on ? <Icon name="check" size={14} /> : <span className="folder-menu-blank" />
  return (
    <div className={'workspace-toolbar' + (folderMode ? '' : ' file-mode-toolbar')}>
      {nav}
      <div className="toolbar-left">
        <SegmentedControl
          className="content-switch"
          aria-label={tr('展示內容')}
          size="xs"
          value={viewAxis}
          disabled={busy || !ready}
          data={axes.map((a) => ({ value: a.value, label: contentLabel(a.icon, a.label) }))}
          onChange={(value) => switchView(value as ViewAxis)}
        />
        {folderMode && (
          <SegmentedControl
            className="center-mode"
            aria-label={tr('瀏覽模式')}
            size="xs"
            value={browse.mode}
            data={modes.map((m) => ({ value: m.value, label: iconLabel(m.icon, m.label) }))}
            disabled={busy || !ready}
            onChange={(mode) => void switchMode(mode as BrowseMode)}
          />
        )}
        {/* R-578: on the narrowest pane the two switches above fold into this one menu. */}
        <Menu position="bottom-start" shadow="md" width={200}>
          <Menu.Target>
            <TipIconButton
              label={tr('瀏覽方式')}
              className="toolbar-views-menu"
              variant="default"
              disabled={busy || !ready}
            >
              <Icon name={shownView?.icon ?? 'folder'} size={15} />
            </TipIconButton>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>{tr('展示內容')}</Menu.Label>
            {axes.map((a) => (
              <Menu.Item
                key={a.value}
                leftSection={check(a.value === viewAxis)}
                onClick={() => a.value !== viewAxis && switchView(a.value)}
              >
                {a.label}
              </Menu.Item>
            ))}
            {folderMode && (
              <>
                <Menu.Divider />
                <Menu.Label>{tr('瀏覽模式')}</Menu.Label>
                {modes.map((m) => (
                  <Menu.Item
                    key={m.value}
                    leftSection={check(m.value === browse.mode)}
                    onClick={() => m.value !== browse.mode && void switchMode(m.value)}
                  >
                    {m.label}
                  </Menu.Item>
                ))}
              </>
            )}
          </Menu.Dropdown>
        </Menu>
        <div
          ref={setOverviewTools}
          className="workspace-file-tools"
          style={{ display: folderMode ? 'none' : undefined }}
        />
        {folderMode && browse.mode !== 'TREE' && (
          <SortMenu
            columns={orderedColumns}
            keys={browse.sortKeys ?? []}
            foldersFirst={browse.foldersFirst !== false}
            busy={busy || !ready}
            onChange={(sortKeys, foldersFirst) => {
              persist({ ...state.current, sortKeys, foldersFirst })
            }}
          />
        )}
        {folderMode && browse.mode !== 'TABLE' && (
          // R-603: main button opens LayoutConfig; split arrow opens the card layout editor for any preset without changing rules.
          <Button.Group className="layout-split-button">
            <Tooltip label={tr('版面配置')} withArrow>
              <Button
                size="xs"
                variant="default"
                className="layout-config-button"
                leftSection={<Icon name="layout" size={15} />}
                aria-label={tr('版面配置')}
                disabled={busy}
                onClick={openLayouts}
              >
                <span className="layout-config-label">{tr('版面配置')}</span>
              </Button>
            </Tooltip>
            <Menu position="bottom-end" shadow="md" width={240}>
              <Menu.Target>
                <Tooltip label={tr('編輯版面')} withArrow>
                  <Button
                    size="xs"
                    variant="default"
                    className="layout-split-arrow"
                    aria-label={tr('編輯版面')}
                    disabled={busy}
                  >
                    <Icon name="chevron-down" size={14} />
                  </Button>
                </Tooltip>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{tr('編輯卡片版面')}</Menu.Label>
                {presets.map((preset) => {
                  const hint = layoutRuleHint(project, preset.id, defaultLayoutId)
                  return (
                    <Menu.Item
                      key={preset.id}
                      disabled={busy}
                      leftSection={<Icon name="edit" size={14} />}
                      rightSection={
                        hint ? <span className="layout-menu-hint">{hint}</span> : undefined
                      }
                      onClick={() => editLayout(preset.id)}
                    >
                      {layoutName(preset)}
                    </Menu.Item>
                  )
                })}
              </Menu.Dropdown>
            </Menu>
          </Button.Group>
        )}
      </div>
      <div className="toolbar-right">
        <div
          ref={setOverviewScope}
          className="workspace-file-scope"
          style={{ display: folderMode ? 'none' : undefined }}
        />
        {folderMode && (
          // R-547: density, max depth, tree card-nodes switch, and table columns all live in one View Options popover.
          <Popover
            position="bottom-end"
            withArrow
            shadow="md"
            width={browse.mode === 'TABLE' ? 240 : 250}
            transitionProps={{ transition: 'fade' }}
          >
            <Popover.Target>
              <TipIconButton
                label={tr('檢視選項')}
                className="card-display-button scope-button"
                variant="default"
                disabled={busy || !ready}
              >
                <Icon name="sliders" size={15} />
              </TipIconButton>
            </Popover.Target>
            <Popover.Dropdown>
              {browse.mode === 'CARD' ? (
                <div className="card-inline-controls">
                  {display.works && (
                    <Select
                      size="xs"
                      label={tr('最多往下幾層')}
                      aria-label={tr('最多往下幾層')}
                      value={String(display.level)}
                      allowDeselect={false}
                      data={[
                        { value: 'all', label: tr('不限') },
                        ...Array.from({ length: deepest }, (_, index) => ({
                          value: String(index + 1),
                          label: tr('{0} 層', index + 1),
                        })),
                      ]}
                      onChange={(value) => {
                        if (value) {
                          setDisplay({
                            ...display,
                            level: value === 'all' ? 'all' : Number(value),
                          })
                          changedCard()
                        }
                      }}
                    />
                  )}
                  <NumberInput
                    size="xs"
                    label={tr('每列卡片數')}
                    min={1}
                    max={6}
                    allowDecimal={false}
                    value={density.itemsPerRow}
                    onChange={(value) => {
                      setDensity({ itemsPerRow: value })
                      changedCard()
                    }}
                  />
                  <Switch
                    size="xs"
                    label={tr('瀑布流排列')}
                    aria-label={tr('瀑布流排列')}
                    checked={!!browse.cardMasonry}
                    disabled={busy || !ready}
                    onChange={(event) =>
                      persist({ ...state.current, cardMasonry: event.currentTarget.checked })
                    }
                  />
                  {cardSaveError && (
                    <Button size="compact-xs" color="red" variant="subtle" onClick={changedCard}>
                      {cardSaveError}
                    </Button>
                  )}
                </div>
              ) : browse.mode === 'TREE' ? (
                <div className="card-inline-controls">
                  <Switch
                    size="xs"
                    label={tr('以卡片顯示節點')}
                    aria-label={tr('以卡片顯示節點')}
                    checked={!!browse.treeCards}
                    disabled={busy || !ready}
                    onChange={(event) =>
                      persist({ ...state.current, treeCards: event.currentTarget.checked })
                    }
                  />
                </div>
              ) : (
                <Stack gap="xs">
                  <TextInput
                    size="xs"
                    placeholder={tr('搜尋欄位')}
                    aria-label={tr('搜尋欄位')}
                    value={columnQuery}
                    onChange={(event) => setColumnQuery(event.currentTarget.value)}
                  />
                  <Stack gap="xs" style={{ maxHeight: 'min(48vh,320px)', overflowY: 'auto' }}>
                    {orderedColumns
                      .filter((column) =>
                        column.label.toLocaleLowerCase().includes(columnQuery.toLocaleLowerCase())
                      )
                      .map((column) => (
                        <Checkbox
                          key={column.id}
                          size="xs"
                          label={column.label}
                          disabled={column.id === 'name' || busy}
                          checked={
                            column.id === 'name' || !browse.hiddenColumns?.includes(column.id)
                          }
                          onChange={(event) =>
                            persist({
                              ...state.current,
                              hiddenColumns: event.currentTarget.checked
                                ? (state.current.hiddenColumns ?? []).filter(
                                    (id) => id !== column.id
                                  )
                                : [...new Set([...(state.current.hiddenColumns ?? []), column.id])],
                            })
                          }
                        />
                      ))}
                  </Stack>
                  <Button
                    variant="subtle"
                    size="xs"
                    onClick={() => persist({ ...state.current, hiddenColumns: [] })}
                  >
                    {tr('恢復預設')}
                  </Button>
                </Stack>
              )}
            </Popover.Dropdown>
          </Popover>
        )}
        <TipIconButton
          label={tr('目前資料夾設定')}
          variant="subtle"
          color="gray"
          disabled={!currentFolder || busy}
          onClick={() => currentFolder && openConfig(currentFolder.rowId)}
        >
          <Icon name="folder-settings" />
        </TipIconButton>
      </div>
    </div>
  )
}
