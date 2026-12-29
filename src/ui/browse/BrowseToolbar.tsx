import {
  Button,
  Checkbox,
  Menu,
  NumberInput,
  Popover,
  Select,
  Stack,
  Switch,
  TextInput,
  Tooltip,
} from '@mantine/core'
import { type ReactNode, useState } from 'react'

import { cardDisplay } from '../../shared/browse'
import type { BrowseMode, BrowseState } from '../../shared/explorer'
import type { FolderKind } from '../../shared/kind'
import { cardPresets } from '../../shared/layouts'
import { type FolderRow, type Project } from '../../shared/model'

import { Icon, type IconName } from '../common/icons'
import { Segments } from '../common/Segments'
import { type ShortcutId, withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { layoutName } from '../editor/layoutName'
import {
  type FileFilter,
  type FilePresentation,
  filePresentations,
  type FileScope,
  FileTools,
} from '../files/FileTools'
import { t as tr } from '../i18n'
import { SortMenu } from './SortMenu'

import '../media/media-workspace.css'

export type ViewAxis = 'step' | 'works' | 'files'
export type CardLayoutTarget = { kind: FolderKind } | { default: true }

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
  // R-603: single Layout popover — lists project work kinds + default, each with edit pencil and layout dropdown (+ new layout), plus LayoutConfig footer.
  presentKinds: FolderKind[]
  editLayout: (id: string, kind?: FolderKind) => void
  setKindLayout: (kind: FolderKind, id?: string) => void
  setDefaultLayout: (id: string) => void
  createLayout: (target: CardLayoutTarget) => void
  openLayouts: () => void
  project: Project
  ready: boolean
  setColumnQuery: (value: string) => void
  setDensity: (value: { itemsPerRow: number | string }) => void
  setDisplay: (value: ReturnType<typeof cardDisplay>) => void
  fileFilter: FileFilter
  setFileFilter: (filter: FileFilter) => void
  changeFiles: (scope: FileScope, presentation: FilePresentation) => void
  state: { current: BrowseState }
  switchMode: (mode: BrowseMode) => void
}

const kindLabels: Record<FolderKind, string> = {
  game: '遊戲',
  book: '書籍',
  music: '音樂',
  video: '影片',
  general: '一般',
}

// R-547, R-536, R-603: single-row main toolbar (with inline root nav on wide panes), unified view switcher,
// single layout popover button, and one View Options popover for density/depth/tree-cards/table-columns.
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
    presentKinds,
    editLayout,
    setKindLayout,
    setDefaultLayout,
    createLayout,
    openLayouts,
    project,
    ready,
    setColumnQuery,
    setDensity,
    setDisplay,
    fileFilter,
    setFileFilter,
    changeFiles,
    state,
    switchMode,
  } = props
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false)
  const presets = cardPresets(project)
  const defaultLayoutId = project.activeLayoutId ?? presets[0].id
  const defaultPreset = presets.find((p) => p.id === defaultLayoutId) ?? presets[0]
  const defaultPresetName = layoutName(defaultPreset)
  const cardRule = project.layoutRules?.card
  const axes: { value: ViewAxis; icon: IconName; label: string }[] = [
    { value: 'step', icon: 'folder', label: tr('逐層瀏覽') },
    { value: 'works', icon: 'layers', label: tr('所有作品') },
    { value: 'files', icon: 'file', label: tr('檔案總覽') },
  ]
  const modes: { value: BrowseMode; icon: IconName; label: string; key: ShortcutId }[] = [
    { value: 'CARD', icon: 'grid', label: tr('卡片'), key: 'browse.cards' },
    { value: 'TABLE', icon: 'list', label: tr('表格'), key: 'browse.table' },
    { value: 'TREE', icon: 'tree', label: tr('樹狀圖'), key: 'browse.tree' },
  ]
  const shownView = folderMode
    ? modes.find((m) => m.value === browse.mode)
    : axes.find((a) => a.value === viewAxis)
  const isTable = browse.mode === 'TABLE'
  const fileScope = browse.fileScope ?? 'descendants'
  const filePresentation = browse.filePresentation ?? 'tiles'
  const check = (on: boolean) =>
    on ? <Icon name="check" size={14} /> : <span className="folder-menu-blank" />
  return (
    <div className={'workspace-toolbar' + (folderMode ? '' : ' file-mode-toolbar')}>
      {nav}
      <div className="toolbar-left">
        {/* R-578: on a narrow pane the content switch shows only its icons. */}
        <Segments
          className="content-switch"
          label={tr('展示內容')}
          show="icon-wide-text"
          value={viewAxis}
          disabled={!ready}
          options={axes.map(({ value, icon, label }) => ({
            value,
            icon,
            label,
            tip: value === 'files' ? withKey(label, 'browse.files') : label,
          }))}
          onChange={switchView}
        />
        {/* R-578, R-812: on the narrowest pane the switch above and the one beside it fold into this one menu. */}
        <Menu position="bottom-start" shadow="md" width={200}>
          <Menu.Target>
            <TipIconButton
              label={tr('瀏覽方式')}
              className="toolbar-views-menu"
              variant="default"
              disabled={!ready}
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
            <Menu.Divider />
            <Menu.Label>{folderMode ? tr('瀏覽模式') : tr('檔案總覽展示方式')}</Menu.Label>
            {folderMode
              ? modes.map((m) => (
                  <Menu.Item
                    key={m.value}
                    leftSection={check(m.value === browse.mode)}
                    onClick={() => m.value !== browse.mode && switchMode(m.value)}
                  >
                    {m.label}
                  </Menu.Item>
                ))
              : filePresentations.map(({ value, label }) => (
                  <Menu.Item
                    key={value}
                    leftSection={check(value === filePresentation)}
                    onClick={() => value !== filePresentation && changeFiles(fileScope, value)}
                  >
                    {tr(label)}
                  </Menu.Item>
                ))}
          </Menu.Dropdown>
        </Menu>
        {/* R-812: the controls of the folders and those of the files lie in the same place, the unused ones unseen:
            the wider set gives the width, so nothing moves when the view changes. */}
        <div className="toolbar-tools">
          <div className="toolbar-set" inert={!folderMode}>
            <Segments
              className="center-mode"
              label={tr('瀏覽模式')}
              show="icon"
              value={browse.mode}
              options={modes.map(({ value, icon, label, key }) => ({
                value,
                icon,
                label,
                tip: withKey(label, key),
              }))}
              disabled={!ready}
              onChange={switchMode}
            />
            <SortMenu
              columns={orderedColumns}
              keys={browse.sortKeys ?? []}
              foldersFirst={browse.foldersFirst !== false}
              busy={busy || !ready}
              onChange={(sortKeys, foldersFirst) => {
                persist({ ...state.current, sortKeys, foldersFirst })
              }}
            />
            {/* R-603: single Layout button opening a popover with per-kind & default rows (edit pencil + layout dropdown w/ new layout) and LayoutConfig. */}
            <Popover
              position="bottom-end"
              withArrow
              shadow="md"
              width={300}
              opened={layoutMenuOpen}
              onChange={setLayoutMenuOpen}
              transitionProps={{ transition: 'fade' }}
            >
              <Popover.Target>
                {/* R-812: the table keeps the button in its place; it still takes the focus, so the reason can be read. */}
                <Tooltip
                  label={isTable ? tr('表格不使用卡片版面') : tr('版面')}
                  withArrow
                  events={{ hover: true, focus: isTable, touch: false }}
                >
                  <Button
                    size="xs"
                    variant="default"
                    className="layout-config-button"
                    leftSection={<Icon name="layout" size={15} />}
                    rightSection={<Icon name="chevron-down" size={13} />}
                    aria-label={tr('版面')}
                    disabled={busy}
                    data-disabled={isTable || undefined}
                    aria-disabled={isTable || undefined}
                    onClick={() => !isTable && setLayoutMenuOpen((v) => !v)}
                  >
                    <span className="layout-config-label">{tr('版面')}</span>
                  </Button>
                </Tooltip>
              </Popover.Target>
              <Popover.Dropdown className="layout-popover">
                <div className="layout-popover-title">{tr('卡片版面')}</div>
                <div className="layout-popover-rows">
                  {presentKinds.map((kind) => {
                    const label = tr(kindLabels[kind])
                    const explicit = cardRule?.types?.[kind]
                    const explicitPreset = explicit
                      ? presets.find((p) => p.id === explicit)
                      : undefined
                    const effectivePreset = explicitPreset ?? defaultPreset
                    const isInherited = !explicitPreset
                    return (
                      <div className="layout-popover-row" key={kind}>
                        <TipIconButton
                          label={tr('編輯 {0} 版面', label)}
                          size="sm"
                          variant="subtle"
                          disabled={busy}
                          onClick={() => {
                            setLayoutMenuOpen(false)
                            editLayout(effectivePreset.id, kind)
                          }}
                        >
                          <Icon name="edit" size={14} />
                        </TipIconButton>
                        <span className="layout-popover-kind">{label}</span>
                        <Menu position="bottom-end" shadow="md" width={210} withinPortal>
                          <Menu.Target>
                            <Button
                              size="compact-xs"
                              variant="default"
                              className={
                                'layout-popover-select' + (isInherited ? ' is-inherited' : '')
                              }
                              rightSection={<Icon name="chevron-down" size={12} />}
                              disabled={busy}
                              aria-label={tr('{0}的版面', label)}
                            >
                              <span className="layout-popover-select-label">
                                {isInherited
                                  ? tr('沿用預設（{0}）', defaultPresetName)
                                  : layoutName(effectivePreset)}
                              </span>
                            </Button>
                          </Menu.Target>
                          <Menu.Dropdown>
                            <Menu.Item
                              leftSection={check(isInherited)}
                              onClick={() => !isInherited && setKindLayout(kind, undefined)}
                            >
                              {tr('沿用預設（{0}）', defaultPresetName)}
                            </Menu.Item>
                            {presets.map((preset) => (
                              <Menu.Item
                                key={preset.id}
                                leftSection={check(
                                  !isInherited && explicitPreset?.id === preset.id
                                )}
                                onClick={() =>
                                  (isInherited || explicitPreset?.id !== preset.id) &&
                                  setKindLayout(kind, preset.id)
                                }
                              >
                                {layoutName(preset)}
                              </Menu.Item>
                            ))}
                            <Menu.Divider />
                            <Menu.Item
                              leftSection={<Icon name="plus" size={14} />}
                              onClick={() => {
                                setLayoutMenuOpen(false)
                                createLayout({ kind })
                              }}
                            >
                              {tr('新增版面…')}
                            </Menu.Item>
                          </Menu.Dropdown>
                        </Menu>
                      </div>
                    )
                  })}
                  <div className="layout-popover-row is-default">
                    <TipIconButton
                      label={tr('編輯預設版面')}
                      size="sm"
                      variant="subtle"
                      disabled={busy}
                      onClick={() => {
                        setLayoutMenuOpen(false)
                        editLayout(defaultPreset.id)
                      }}
                    >
                      <Icon name="edit" size={14} />
                    </TipIconButton>
                    <span className="layout-popover-kind">{tr('預設')}</span>
                    <Menu position="bottom-end" shadow="md" width={210} withinPortal>
                      <Menu.Target>
                        <Button
                          size="compact-xs"
                          variant="default"
                          className="layout-popover-select"
                          rightSection={<Icon name="chevron-down" size={12} />}
                          disabled={busy}
                          aria-label={tr('預設版面')}
                        >
                          <span className="layout-popover-select-label">{defaultPresetName}</span>
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        {presets.map((preset) => (
                          <Menu.Item
                            key={preset.id}
                            leftSection={check(preset.id === defaultLayoutId)}
                            onClick={() =>
                              preset.id !== defaultLayoutId && setDefaultLayout(preset.id)
                            }
                          >
                            {layoutName(preset)}
                          </Menu.Item>
                        ))}
                        <Menu.Divider />
                        <Menu.Item
                          leftSection={<Icon name="plus" size={14} />}
                          onClick={() => {
                            setLayoutMenuOpen(false)
                            createLayout({ default: true })
                          }}
                        >
                          {tr('新增版面…')}
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  </div>
                </div>
                <div className="layout-popover-footer">
                  <Button
                    size="xs"
                    variant="subtle"
                    fullWidth
                    justify="flex-start"
                    leftSection={<Icon name="layout" size={14} />}
                    disabled={busy}
                    onClick={() => {
                      setLayoutMenuOpen(false)
                      openLayouts()
                    }}
                  >
                    {tr('版面配置…')}
                  </Button>
                </div>
              </Popover.Dropdown>
            </Popover>
            {/* R-547: density, max depth, tree card-nodes switch, and table columns all live in one View Options popover. */}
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
                                  : [
                                      ...new Set([
                                        ...(state.current.hiddenColumns ?? []),
                                        column.id,
                                      ]),
                                    ],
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
          </div>
          <div className="toolbar-set workspace-file-tools" inert={folderMode}>
            <FileTools
              scope={fileScope}
              presentation={filePresentation}
              filter={fileFilter}
              disabled={!ready}
              change={changeFiles}
              setFilter={setFileFilter}
            />
          </div>
        </div>
      </div>
      <div className="toolbar-right">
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
