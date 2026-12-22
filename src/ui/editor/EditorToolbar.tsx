import { Button, Group, Menu, Select } from '@mantine/core'
import type { Dispatch, SetStateAction } from 'react'

import type { FolderKind } from '../../shared/kind'
import {
  removePreset,
  starterCardCells,
  type StarterCardTemplate,
  syncPresetDraft,
} from '../../shared/layouts'
import type { FolderRow, Project } from '../../shared/model'

import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { EXTREME } from './editorOps'
import { layoutName } from './layoutName'

// The editor's top bar: back, layouts, the folder used as a preview, undo and save.
export function EditorToolbar({
  leave,
  dirty,
  project,
  targetLabel,
  presetUi,
  draft,
  switchTo,
  panelKind,
  change,
  setSelected,
  setSchemeName,
  setSchemeAction,
  rows,
  step,
  previewId,
  setPreviewId,
  past,
  setFuture,
  future,
  setDraft,
  setPast,
  spinning,
  busy,
  pending,
  runPending,
  save,
  close,
}: {
  leave: () => void
  dirty: boolean
  project: Project
  targetLabel: string
  presetUi: boolean
  draft: Project
  switchTo: (id: string) => void
  panelKind: FolderKind | undefined
  change: (proposed: Project) => void
  setSelected: Dispatch<SetStateAction<string>>
  setSchemeName: Dispatch<SetStateAction<string>>
  setSchemeAction: Dispatch<SetStateAction<'new' | 'copy' | 'rename' | undefined>>
  rows: FolderRow[]
  step: (delta: number) => void
  previewId: string | undefined
  setPreviewId: Dispatch<SetStateAction<string | undefined>>
  past: Project[]
  setFuture: Dispatch<SetStateAction<Project[]>>
  future: Project[]
  setDraft: Dispatch<SetStateAction<Project>>
  setPast: Dispatch<SetStateAction<Project[]>>
  spinning: string | null
  busy: boolean
  pending: string | null
  runPending: (key: string, action: () => Promise<unknown>) => Promise<void>
  save: (p: Project, preset?: { name: string; asNew: boolean }) => Promise<Project | undefined>
  close: () => void
}) {
  return (
    <header className="editor-toolbar">
      {/* R-550: 4-group focused top bar — 1. back + title, 2. layout dropdown (+ starter templates), 3. preview, 4. undo/redo + save. */}
      <Group className="editor-back" gap="xs" wrap="nowrap">
        <Button
          size="xs"
          variant="subtle"
          leftSection={<Icon name="arrow-left" size={14} />}
          onClick={leave}
        >
          {dirty ? tr('放棄變更') : tr('關閉')}
        </Button>
        <strong title={project.name}>
          {tr('版面編輯')} · {targetLabel}
          {dirty && <span className="tab-dirty-dot" role="img" aria-label={tr('未保存')} />}
        </strong>
      </Group>
      {presetUi && (
        <div className="scheme-toolbar">
          <Menu position="bottom-start" shadow="md" width={230}>
            <Menu.Target>
              <Button
                size="xs"
                variant="default"
                className="scheme-dropdown-button"
                aria-label={tr('卡片外觀')}
                rightSection={<Icon name="chevron-down" size={12} />}
                title={
                  draft.layoutPresets!.find((preset) => preset.id === draft.activeLayoutId)?.name
                }
              >
                {layoutName(
                  draft.layoutPresets!.find((preset) => preset.id === draft.activeLayoutId)!
                )}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>{tr('切換版面')}</Menu.Label>
              {draft.layoutPresets!.map((preset) => (
                <Menu.Item
                  key={preset.id}
                  leftSection={
                    preset.id === draft.activeLayoutId ? <Icon name="check" size={14} /> : null
                  }
                  onClick={() => switchTo(preset.id)}
                >
                  {layoutName(preset)}
                </Menu.Item>
              ))}
              {!panelKind && (
                <>
                  <Menu.Divider />
                  <Menu.Label>{tr('套用起手範本')}</Menu.Label>
                  {(
                    [
                      ['cover', tr('大封面極簡')],
                      ['detailed', tr('資訊完整')],
                      ['compact', tr('緊湊清單')],
                    ] as [StarterCardTemplate, string][]
                  ).map(([template, label]) => (
                    <Menu.Item
                      key={template}
                      onClick={() => {
                        change({ ...draft, cells: starterCardCells(template, draft) })
                        setSelected('')
                      }}
                    >
                      {label}
                    </Menu.Item>
                  ))}
                </>
              )}
              <Menu.Divider />
              <Menu.Item
                leftSection={<Icon name="plus" size={14} />}
                onClick={() => {
                  setSchemeName('')
                  setSchemeAction('new')
                }}
              >
                {tr('新增外觀')}
              </Menu.Item>
              <Menu.Item
                onClick={() => {
                  setSchemeName('')
                  setSchemeAction('copy')
                }}
              >
                {tr('複製外觀')}
              </Menu.Item>
              <Menu.Item
                onClick={() => {
                  setSchemeName(
                    draft.layoutPresets!.find((p) => p.id === draft.activeLayoutId)!.name
                  )
                  setSchemeAction('rename')
                }}
              >
                {tr('重新命名')}
              </Menu.Item>
              <Menu.Item
                color="red"
                disabled={draft.layoutPresets!.length < 2}
                onClick={() => change(removePreset(draft))}
              >
                {tr('刪除外觀')}
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </div>
      )}
      <Group className="editor-preview" gap={4} wrap="nowrap">
        <TipIconButton
          label={tr('上一個資料夾')}
          size="sm"
          variant="subtle"
          disabled={!rows.length}
          onClick={() => step(-1)}
        >
          <Icon name="chevron-left" />
        </TipIconButton>
        <Select
          size="xs"
          aria-label={tr('使用真實資料預覽')}
          title={tr('使用真實資料預覽')}
          placeholder={tr('尚無資料夾')}
          leftSection={<Icon name="eye" size={14} />}
          data={[
            ...(rows.length
              ? [
                  {
                    group: tr('極端情況'),
                    items: [
                      { value: EXTREME.sample, label: tr('範例資料（沒有值的欄位填示意值）') },
                      ...(rows.length > 1
                        ? [
                            { value: EXTREME.longest, label: tr('各欄位最長的資料') },
                            { value: EXTREME.shortest, label: tr('各欄位最短的資料') },
                          ]
                        : []),
                    ],
                  },
                ]
              : []),
            {
              group: tr('資料夾'),
              items: rows.map((r) => ({ value: r.rowId, label: `${r.name} · ${r.path}` })),
            },
          ]}
          searchable
          allowDeselect={false}
          comboboxProps={{ width: 360, position: 'bottom-start' }}
          value={previewId ?? null}
          onChange={(v) => setPreviewId(v ?? undefined)}
        />
        <TipIconButton
          label={tr('下一個資料夾')}
          size="sm"
          variant="subtle"
          disabled={!rows.length}
          onClick={() => step(1)}
        >
          <Icon name="chevron-right" />
        </TipIconButton>
      </Group>
      <Group className="editor-save" gap={6} wrap="nowrap">
        <TipIconButton
          label={tr('復原')}
          size="sm"
          variant="subtle"
          disabled={!past.length}
          onClick={() => {
            setFuture([draft, ...future])
            setDraft(past.at(-1)!)
            setPast(past.slice(0, -1))
          }}
        >
          <Icon name="undo" />
        </TipIconButton>
        <TipIconButton
          label={tr('重做')}
          size="sm"
          variant="subtle"
          disabled={!future.length}
          onClick={() => {
            setPast([...past, draft])
            setDraft(future[0])
            setFuture(future.slice(1))
          }}
        >
          <Icon name="redo" />
        </TipIconButton>
        <Button
          size="xs"
          loading={spinning === 'save'}
          disabled={busy && pending !== 'save'}
          onClick={() =>
            void runPending('save', async () => {
              if (await save(presetUi ? syncPresetDraft(draft) : draft)) close()
            })
          }
        >
          {tr('儲存')}
        </Button>
      </Group>
    </header>
  )
}
