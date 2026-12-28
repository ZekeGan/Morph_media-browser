import { Alert, Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core'
import { type Dispatch, type SetStateAction, useRef } from 'react'

import { presetDraft, selectPreset, syncPresetDraft } from '../../shared/layouts'
import type { FieldDeletionPreview, Project, Request, Response } from '../../shared/model'

import { t as tr } from '../i18n'

// R-798: what a dialog shows stays as it was while it closes.
export function useLast<T>(value: T | undefined) {
  const last = useRef(value)
  if (value !== undefined) last.current = value
  return last.current
}

// The editor's questions: deleting a field, naming a layout, leaving one with unsaved changes, renaming a cell.
export function EditorDialogs({
  fieldDeletion,
  busy,
  setFieldDeletion,
  spinning,
  pending,
  runPending,
  act,
  project,
  fromSaved,
  presetUi,
  setDraft,
  setInitial,
  setPast,
  setFuture,
  setSelected,
  schemeAction,
  setSchemeAction,
  error,
  schemeName,
  setSchemeName,
  applyScheme,
  pendingPreset,
  setPendingPreset,
  draft,
  save,
  change,
  renaming,
  setRenaming,
  applyRename,
  renameError,
}: {
  fieldDeletion: FieldDeletionPreview | undefined
  busy: boolean
  setFieldDeletion: Dispatch<SetStateAction<FieldDeletionPreview | undefined>>
  spinning: string | null
  pending: string | null
  runPending: (key: string, action: () => Promise<unknown>) => Promise<void>
  act: (request: Request) => Promise<Response | undefined>
  project: Project
  fromSaved: ((saved: Project) => Project) | undefined
  presetUi: boolean
  setDraft: Dispatch<SetStateAction<Project>>
  setInitial: Dispatch<SetStateAction<Project>>
  setPast: Dispatch<SetStateAction<Project[]>>
  setFuture: Dispatch<SetStateAction<Project[]>>
  setSelected: Dispatch<SetStateAction<string>>
  schemeAction: 'new' | 'copy' | 'rename' | undefined
  setSchemeAction: Dispatch<SetStateAction<'new' | 'copy' | 'rename' | undefined>>
  error: string
  schemeName: string
  setSchemeName: Dispatch<SetStateAction<string>>
  applyScheme: () => void
  pendingPreset: string | undefined
  setPendingPreset: Dispatch<SetStateAction<string | undefined>>
  draft: Project
  save: (p: Project, preset?: { name: string; asNew: boolean }) => Promise<Project | undefined>
  change: (proposed: Project) => void
  renaming: { id: string; name: string } | undefined
  setRenaming: Dispatch<SetStateAction<{ id: string; name: string } | undefined>>
  applyRename: () => void
  renameError: (name: string, id: string) => string
}) {
  const deletion = useLast(fieldDeletion)
  const scheme = useLast(schemeAction)
  const renamed = useLast(renaming)
  return (
    <>
      <Modal
        opened={!!fieldDeletion}
        onClose={() => !busy && setFieldDeletion(undefined)}
        title={tr('刪除自訂欄位')}
        zIndex="var(--layer-viewer)"
      >
        <Stack>
          {deletion && (
            <>
              <Text>{tr('刪除欄位「{0}」及其資料', deletion.name)}</Text>
              <Text size="sm" c="dimmed">
                {tr('用到這個欄位的組件和常用搜尋會一起刪掉；其他欄位不受影響。')}
              </Text>
              <Text size="sm">
                {tr(
                  '會刪掉 {0} 個欄位，{1} 個資料夾裡共 {2} 個值',
                  deletion.fields,
                  deletion.folders,
                  deletion.values
                )}
              </Text>
              <Text size="sm">
                {tr(
                  '用到它的：版面 {0} 個、表格 {1} 個、常用搜尋 {2} 個',
                  deletion.layouts,
                  deletion.tables,
                  deletion.searches
                )}
              </Text>
              {!!deletion.groups?.length && (
                <Text size="sm">{tr('會從群組移出：{0}', deletion.groups.join('、'))}</Text>
              )}
              <Text size="sm">{tr('已驗證備份：{0}', deletion.backups)}</Text>
              <Alert color="orange">
                {tr('下列專案會受影響；你的檔案不會被刪。')}
                {deletion.projects.map((ref) => (
                  <Text size="sm" key={ref.projectId}>
                    {ref.name}
                    <small className="path"> · {ref.root}</small>
                  </Text>
                ))}
              </Alert>
              {deletion.skipped.map((text) => (
                <Text key={text} size="xs" c="dimmed">
                  {tr(text)}
                </Text>
              ))}
              <Text size="xs" className="path">
                {tr('復原位置：')}
                {deletion.recoveryPath}
              </Text>
              <Group justify="flex-end">
                <Button
                  variant="default"
                  disabled={busy}
                  onClick={() => setFieldDeletion(undefined)}
                >
                  {tr('取消')}
                </Button>
                <Button
                  color="red"
                  loading={spinning === 'deleteField'}
                  disabled={busy && pending !== 'deleteField'}
                  onClick={() =>
                    void runPending('deleteField', async () => {
                      const result = await act({
                        action: 'deleteField',
                        token: deletion.token,
                      })
                      if (result?.recoveryPath) {
                        const saved = result.snapshot.projects.find(
                          (ref) => ref.projectId === project.projectId
                        )?.project
                        if (saved) {
                          const base = fromSaved ? fromSaved(saved) : saved
                          const next = presetUi
                            ? presetDraft(base)
                            : {
                                ...base,
                                cells: base.cells,
                              }
                          setDraft(next)
                          setInitial(structuredClone(next))
                          setPast([])
                          setFuture([])
                          setSelected('')
                        }
                      }
                      setFieldDeletion(undefined)
                    })
                  }
                >
                  {tr('確認刪除欄位及資料')}
                </Button>
              </Group>
            </>
          )}
        </Stack>
      </Modal>
      <Modal
        opened={!!schemeAction}
        onClose={() => setSchemeAction(undefined)}
        title={
          scheme === 'new' ? tr('新增外觀') : scheme === 'copy' ? tr('複製外觀') : tr('重新命名')
        }
      >
        <Stack>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <TextInput
            label={tr('外觀名稱')}
            value={schemeName}
            maxLength={100}
            onChange={(event) => setSchemeName(event.currentTarget.value)}
          />
          <Button disabled={!schemeName.trim()} onClick={applyScheme}>
            {tr('確認')}
          </Button>
        </Stack>
      </Modal>
      <Modal
        opened={!!pendingPreset}
        onClose={() => setPendingPreset(undefined)}
        title={tr('目前外觀有未保存的調整')}
      >
        <Stack>
          <Button
            loading={spinning === 'saveAndSwitch'}
            disabled={busy && pending !== 'saveAndSwitch'}
            onClick={() =>
              void runPending('saveAndSwitch', async () => {
                const synced = syncPresetDraft(draft)
                const saved = await save(synced)
                if (saved) {
                  const updated: Project = {
                    ...synced,
                    revision: saved.revision,
                    savedSearches: saved.savedSearches,
                  }
                  setInitial(updated)
                  setDraft(selectPreset(updated, pendingPreset!))
                  setPast([])
                  setFuture([])
                  setPendingPreset(undefined)
                }
              })
            }
          >
            {tr('保存後切換')}
          </Button>
          <Button
            variant="default"
            onClick={() => {
              const current = draft.layoutPresets!.find((p) => p.id === draft.activeLayoutId)!
              change(
                selectPreset({ ...draft, cells: structuredClone(current.cells) }, pendingPreset!)
              )
              setPendingPreset(undefined)
            }}
          >
            {tr('捨棄')}
          </Button>
          <Button variant="subtle" onClick={() => setPendingPreset(undefined)}>
            {tr('繼續編輯')}
          </Button>
        </Stack>
      </Modal>
      <Modal
        opened={!!renaming}
        onClose={() => setRenaming(undefined)}
        title={tr('重新命名欄位')}
        size="sm"
        zIndex="var(--layer-viewer)"
      >
        {renamed && (
          <form
            onSubmit={(event) => {
              event.preventDefault()
              applyRename()
            }}
          >
            <Stack gap="sm">
              <TextInput
                data-autofocus
                label={tr('欄位名稱')}
                value={renamed.name}
                maxLength={100}
                error={
                  renamed.name === ''
                    ? undefined
                    : renameError(renamed.name, renamed.id) || undefined
                }
                onChange={(event) => setRenaming({ ...renamed, name: event.currentTarget.value })}
              />
              <Text size="xs" c="dimmed">
                {tr('只改名字，資料夾裡的資料不變；搜尋時也改用新名字。')}
              </Text>
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setRenaming(undefined)}>
                  {tr('取消')}
                </Button>
                <Button type="submit" disabled={!!renameError(renamed.name, renamed.id)}>
                  {tr('確認')}
                </Button>
              </Group>
            </Stack>
          </form>
        )}
      </Modal>
    </>
  )
}
