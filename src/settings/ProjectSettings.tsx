import { Alert, Button, Divider, Group, Stack, Text, TextInput, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'

import type {
  CleanupResult,
  FullRemovalPreview,
  Project,
  ProjectRemovalPreview,
  Request,
  Response,
} from '../../shared/model'

import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'

export interface ProjectSettingsStats {
  rootRowId?: string
  folders: number
  excluded: number
  fields: number
}

const relativeToRoot = (file: string, root: string) => {
  const cleanRoot = root.replace(/[\\/]+$/, '')
  if (!cleanRoot) return file
  const lowerFile = file.toLowerCase()
  const lowerRoot = cleanRoot.toLowerCase()
  if (lowerFile === lowerRoot) return '.'
  if (
    lowerFile.startsWith(lowerRoot) &&
    (file[cleanRoot.length] === '\\' || file[cleanRoot.length] === '/')
  ) {
    return file.slice(cleanRoot.length + 1)
  }
  return file
}

// R-589: single-page compact project settings with inline rename save, path quick actions,
// 3-card project overview, and a C-122 two-step removal danger zone (R-590).
export function ProjectSettings({
  project,
  root,
  stats,
  busy,
  dirty,
  change,
  act,
  close,
  saved,
}: {
  project: Project
  root: string
  stats: ProjectSettingsStats
  busy: boolean
  dirty: boolean
  change: (project: Project) => void
  act: (request: Request) => Promise<Response | undefined>
  close: () => void
  saved: Project
}) {
  useLocale()

  const [copied, setCopied] = useState(false)
  const [copiedRecovery, setCopiedRecovery] = useState(false)
  const [preview, setPreview] = useState<ProjectRemovalPreview>()
  const [result, setResult] = useState<CleanupResult>()
  const [fullPreview, setFullPreview] = useState<FullRemovalPreview>()
  const [alsoShared, setAlsoShared] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!copiedRecovery) return
    const timer = window.setTimeout(() => setCopiedRecovery(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedRecovery])

  // Deleting removes only this project's own info. Clearing everything M:orph made in the tree (shared info, game
  // decisions, projects removed from the list earlier) needs its own tick, even when no other linked project uses it.
  const deleteShared = !!fullPreview && alsoShared
  const resetDelete = () => {
    setPreview(undefined)
    setFullPreview(undefined)
    setAlsoShared(false)
  }
  const [pending, setPending] = useState<string | null>(null)
  const runPending = async <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    setPending(key)
    try {
      return await fn()
    } finally {
      setPending((current) => (current === key ? null : current))
    }
  }
  const planDelete = async () => {
    resetDelete()
    setResult(undefined)
    await runPending('planDelete', async () => {
      const full = (await act({ action: 'fullRemovalPreview', projectId: project.projectId }))
        ?.fullRemovalPreview
      if (!full) return
      const own = (await act({ action: 'removeProjectPreview', projectId: project.projectId }))
        ?.removalPreview
      if (!own) return
      setPreview(own)
      setFullPreview(full)
    })
  }
  const save = async () => {
    if (!dirty || busy || !project.name.trim()) return
    // The saved copy has a new revision; the draft follows it so the inline controls clear and the next save
    // is not refused as a conflict.
    const response = await runPending('save', () => act({ action: 'saveProject', project }))
    const stored = response?.snapshot.projects.find(
      (linked) => linked.projectId === project.projectId
    )?.project
    if (stored) change(structuredClone(stored))
  }
  const copyText = async (value: string, mark: (done: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(value)
      mark(true)
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }
  const activePaths = deleteShared ? (fullPreview?.paths ?? []) : (preview?.paths ?? [])
  const activeSkipped = deleteShared ? (fullPreview?.skipped ?? []) : (preview?.skipped ?? [])
  const activeRecoveryPath = deleteShared ? fullPreview?.recoveryPath : preview?.recoveryPath

  return (
    <Stack gap="md" className="project-settings">
      <div className="project-settings-name-row">
        <TextInput
          label={tr('專案名稱')}
          value={project.name}
          maxLength={100}
          onChange={(event) => change({ ...project, name: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void save()
            }
          }}
        />
        {dirty && (
          <div
            className="project-settings-inline-save"
            role="region"
            aria-label={tr('未保存的變更')}
          >
            <Button size="sm" variant="default" disabled={busy} onClick={() => change(saved)}>
              {tr('放棄')}
            </Button>
            <Button
              size="sm"
              loading={pending === 'save'}
              disabled={(busy && pending !== 'save') || !project.name.trim()}
              onClick={() => void save()}
            >
              {tr('保存')}
            </Button>
          </div>
        )}
      </div>

      <div>
        <Text size="xs" c="dimmed" mb={4}>
          {tr('資料夾位置')}
        </Text>
        <div className="project-settings-path">
          <Tooltip label={root} multiline maw={420} withArrow>
            <Text size="sm" className="path project-settings-path-text">
              {root}
            </Text>
          </Tooltip>
          <Group gap={4} wrap="nowrap">
            <TipIconButton
              label={copied ? tr('已複製') : tr('複製路徑')}
              size="sm"
              variant="subtle"
              color={copied ? 'teal' : 'gray'}
              onClick={() => void copyText(root, setCopied)}
            >
              <Icon name={copied ? 'check' : 'copy'} size={15} />
            </TipIconButton>
            {stats.rootRowId && (
              <TipIconButton
                label={tr('開啟所在資料夾')}
                size="sm"
                variant="subtle"
                color="gray"
                disabled={busy}
                onClick={() => void act({ action: 'open', rowId: stats.rootRowId! })}
              >
                <Icon name="folder-go" size={15} />
              </TipIconButton>
            )}
          </Group>
        </div>
      </div>

      <div className="project-settings-stats">
        <div className="project-settings-stat">
          <Text size="xs" c="dimmed">
            {tr('已收錄資料夾')}
          </Text>
          <span className="project-settings-stat-value">{stats.folders}</span>
        </div>
        <div className="project-settings-stat">
          <Text size="xs" c="dimmed">
            {tr('已排除資料夾')}
          </Text>
          <span className="project-settings-stat-value">{stats.excluded}</span>
        </div>
        <div className="project-settings-stat">
          <Text size="xs" c="dimmed">
            {tr('自訂欄位')}
          </Text>
          <span className="project-settings-stat-value">{stats.fields}</span>
        </div>
      </div>

      {!project.scanAll && (
        <Button
          variant="default"
          size="xs"
          disabled={busy}
          onClick={() => {
            if (
              window.confirm(tr('改成掃描所有層的資料夾？遊戲裡面和你清除過的資料夾仍然不會碰。'))
            ) {
              change({ ...project, scanAll: true })
            }
          }}
        >
          {tr('舊專案：擴大掃描範圍')}
        </Button>
      )}

      <Divider />

      <Stack gap="xs">
        <Text size="sm" fw={600}>
          {tr('移除專案')}
        </Text>
        <div className="project-settings-danger">
          <div className="project-settings-danger-row">
            <Text size="sm" c="dimmed">
              {tr('從清單移除後，資訊都會保留，之後可以加回來。')}
            </Text>
            <Button
              size="xs"
              variant="default"
              loading={pending === 'unlink'}
              disabled={(busy && pending !== 'unlink') || dirty}
              style={{ flexShrink: 0 }}
              onClick={async () => {
                const ok = await runPending('unlink', () =>
                  act({ action: 'unlink', projectId: project.projectId })
                )
                if (ok) close()
              }}
            >
              {tr('從清單移除')}
            </Button>
          </div>
          {!fullPreview && (
            <div className="project-settings-danger-row is-destructive">
              <Text size="sm" c="dimmed">
                {tr('想連資訊一起刪掉？')}
              </Text>
              <Button
                size="xs"
                variant="light"
                color="red"
                loading={pending === 'planDelete'}
                disabled={(busy && pending !== 'planDelete') || dirty}
                style={{ flexShrink: 0 }}
                onClick={() => void planDelete()}
              >
                {tr('刪除這個專案的資訊…')}
              </Button>
            </div>
          )}
          {fullPreview && (
            <Stack gap="sm" className="cleanup-section project-settings-danger-preview">
              <div className="project-settings-reassure">
                <Icon name="shield" size={16} />
                <Text size="sm" fw={500}>
                  {tr('你的檔案（漫畫、圖片、影片）不會被刪除。')}
                </Text>
              </div>
              <div
                className="project-settings-scope-group"
                role="radiogroup"
                aria-label={tr('選擇要刪除的範圍')}
              >
                <div
                  className={`project-settings-scope-card${!deleteShared ? ' is-selected' : ''}`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!deleteShared}
                    className="project-settings-scope-option"
                    disabled={busy}
                    onClick={() => setAlsoShared(false)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
                        event.preventDefault()
                        setAlsoShared(true)
                      }
                    }}
                  >
                    <span className="project-settings-radio-dot" aria-hidden="true" />
                    <div className="project-settings-scope-copy">
                      <Text size="sm" fw={600}>
                        {tr('只刪這個專案的設定')}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {tr(
                          '會刪除這個專案的設定，以及 {0} 個資料夾裡只屬於這個專案的資訊。',
                          preview?.privateCount ?? 0
                        )}
                      </Text>
                    </div>
                  </button>
                </div>
                <div
                  className={`project-settings-scope-card is-wider${deleteShared ? ' is-selected' : ''}`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={deleteShared}
                    className="project-settings-scope-option"
                    disabled={busy}
                    onClick={() => setAlsoShared(true)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
                        event.preventDefault()
                        setAlsoShared(false)
                      }
                    }}
                  >
                    <span className="project-settings-radio-dot" aria-hidden="true" />
                    <div className="project-settings-scope-copy">
                      <Text size="sm" fw={600}>
                        {tr('清除這裡所有 M:orph 建立的資訊')}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {tr(
                          '連各專案共用的資訊、遊戲判斷、以前從清單移除的專案也一起刪。其他用到這些資料夾的專案會少掉這些資訊。'
                        )}
                      </Text>
                    </div>
                  </button>
                  {deleteShared && (
                    <div className="project-settings-scope-extra">
                      {!!fullPreview.affectedProjects.length && (
                        <div>
                          <Text size="xs" fw={500} mb={4}>
                            {tr('這些資料夾也被下列專案使用：')}
                          </Text>
                          <Stack gap={2}>
                            {fullPreview.affectedProjects.map((ref) => (
                              <Text key={ref.projectId} size="xs">
                                {ref.name}
                                <span className="path"> · {ref.root}</span>
                              </Text>
                            ))}
                          </Stack>
                        </div>
                      )}
                      {fullPreview.recoveryPath && (
                        <div className="project-settings-recovery-row">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <Text size="xs" c="dimmed">
                              {tr('刪除前會先備份到：')}
                            </Text>
                            <Text
                              size="xs"
                              className="path project-settings-path-text"
                              title={fullPreview.recoveryPath}
                            >
                              {fullPreview.recoveryPath}
                            </Text>
                          </div>
                          <TipIconButton
                            label={copiedRecovery ? tr('已複製') : tr('複製備份位置')}
                            size="xs"
                            variant="subtle"
                            color={copiedRecovery ? 'teal' : 'gray'}
                            onClick={() =>
                              void copyText(fullPreview.recoveryPath!, setCopiedRecovery)
                            }
                          >
                            <Icon name={copiedRecovery ? 'check' : 'copy'} size={14} />
                          </TipIconButton>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <details className="project-settings-files">
                <summary>{tr('查看檔案清單（{0}）', activePaths.length)}</summary>
                <div className="file-list">
                  {activePaths.map((file) => (
                    <div key={file} title={file}>
                      {relativeToRoot(file, root)}
                    </div>
                  ))}
                </div>
                {!!activeSkipped.length && (
                  <Stack gap={2} mt="xs">
                    {activeSkipped.map((text, index) => (
                      <Text size="xs" c="dimmed" key={index}>
                        {text}
                      </Text>
                    ))}
                  </Stack>
                )}
                {!deleteShared && preview?.rootCleanup && activeRecoveryPath && (
                  <Text size="xs" c="dimmed" className="path" mt="xs">
                    {tr('復原位置：')}
                    {activeRecoveryPath}
                  </Text>
                )}
              </details>
              <Group justify="flex-end" gap="xs">
                <Button size="xs" variant="default" disabled={busy} onClick={resetDelete}>
                  {tr('取消')}
                </Button>
                <Button
                  size="xs"
                  color="red"
                  loading={pending === 'confirmDelete'}
                  disabled={(busy && pending !== 'confirmDelete') || dirty}
                  onClick={async () => {
                    const response = await runPending('confirmDelete', () =>
                      deleteShared
                        ? act({ action: 'fullRemoval', token: fullPreview.token })
                        : act({ action: 'removeProject', token: preview!.token })
                    )
                    resetDelete()
                    if (response?.removal) {
                      setResult(response.removal)
                      if (!response.removal.failed.length) close()
                    }
                  }}
                >
                  {deleteShared
                    ? tr('清除所有 M:orph 建立的資訊（{0} 個檔案）', fullPreview.paths.length)
                    : tr('刪除「{0}」的資訊', project.name)}
                </Button>
              </Group>
            </Stack>
          )}
        </div>
      </Stack>

      {result && (
        <Alert color="orange" title={tr('部分移除未完成')}>
          {result.failed.map((text, index) => (
            <Text size="xs" key={index}>
              {tr(text)}
            </Text>
          ))}
          <Text size="xs">{tr('已處理的資訊都有備份；其餘的資料保留，可以重新預覽。')}</Text>
        </Alert>
      )}
    </Stack>
  )
}
