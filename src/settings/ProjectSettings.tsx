import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Group,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core'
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

// R-589: single-page compact project settings with inline rename save, path quick actions,
// 3-card project overview, and a C-122 two-step removal danger zone.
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
  const [preview, setPreview] = useState<ProjectRemovalPreview>()
  const [result, setResult] = useState<CleanupResult>()
  const [fullPreview, setFullPreview] = useState<FullRemovalPreview>()
  const [alsoShared, setAlsoShared] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  // Deleting removes only this project's own info. Clearing everything M:orph made in the tree (shared info, game
  // decisions, projects removed from the list earlier) needs its own tick, even when no other linked project uses it.
  const deleteShared = !!fullPreview && alsoShared
  const resetDelete = () => {
    setPreview(undefined)
    setFullPreview(undefined)
    setAlsoShared(false)
  }
  const planDelete = async () => {
    resetDelete()
    setResult(undefined)
    const full = (await act({ action: 'fullRemovalPreview', projectId: project.projectId }))
      ?.fullRemovalPreview
    if (!full) return
    const own = (await act({ action: 'removeProjectPreview', projectId: project.projectId }))
      ?.removalPreview
    if (!own) return
    setPreview(own)
    setFullPreview(full)
  }
  const save = async () => {
    if (!dirty || busy || !project.name.trim()) return
    // The saved copy has a new revision; the draft follows it so the inline controls clear and the next save
    // is not refused as a conflict.
    const response = await act({ action: 'saveProject', project })
    const stored = response?.snapshot.projects.find(
      (linked) => linked.projectId === project.projectId
    )?.project
    if (stored) change(structuredClone(stored))
  }
  const copyRoot = async () => {
    try {
      await navigator.clipboard.writeText(root)
      setCopied(true)
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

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
              loading={busy}
              disabled={!project.name.trim()}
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
              onClick={() => void copyRoot()}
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
              disabled={busy || dirty}
              style={{ flexShrink: 0 }}
              onClick={async () => {
                if (await act({ action: 'unlink', projectId: project.projectId })) close()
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
                disabled={busy || dirty}
                style={{ flexShrink: 0 }}
                onClick={() => void planDelete()}
              >
                {tr('刪除這個專案的資訊…')}
              </Button>
            </div>
          )}
          {fullPreview && (
            <Stack gap="sm" className="cleanup-section project-settings-danger-preview">
              <Alert color="red" title={tr('刪除「{0}」的資訊', project.name)}>
                <Text size="sm">
                  {deleteShared
                    ? tr(
                        '會刪除 M:orph 在這些資料夾建立的所有資訊（{0} 個檔案）。',
                        fullPreview.paths.length
                      )
                    : tr(
                        '會刪除這個專案的設定，以及 {0} 個資料夾裡只屬於這個專案的資訊。',
                        preview?.privateCount ?? 0
                      )}
                </Text>
                <Text size="sm" fw={600} mt="xs">
                  {tr('你的檔案（漫畫、圖片、影片）不會被刪除。')}
                </Text>
              </Alert>
              <div>
                {!!fullPreview.affectedProjects.length && (
                  <>
                    <Text size="sm">{tr('這些資料夾也被下列專案使用：')}</Text>
                    {fullPreview.affectedProjects.map((ref) => (
                      <Text key={ref.projectId} size="sm">
                        {ref.name}
                        <small className="path"> · {ref.root}</small>
                      </Text>
                    ))}
                  </>
                )}
                <Checkbox
                  mt="sm"
                  color="red"
                  checked={alsoShared}
                  disabled={busy}
                  onChange={(event) => setAlsoShared(event.currentTarget.checked)}
                  label={tr('也刪除這些資料夾裡 M:orph 建立的其他資訊')}
                  description={tr(
                    '連各專案共用的資訊、遊戲判斷、以前從清單移除的專案也一起刪。其他用到這些資料夾的專案會少掉這些資訊。'
                  )}
                />
                {alsoShared && (
                  <Text size="xs" mt="xs" className="path">
                    {tr('刪除前會先備份到：')}
                    {fullPreview.recoveryPath}
                  </Text>
                )}
              </div>
              <details>
                <summary>{tr('查看詳細')}</summary>
                <div className="file-list">
                  {(deleteShared ? fullPreview.paths : (preview?.paths ?? [])).map((file) => (
                    <div key={file}>{file}</div>
                  ))}
                </div>
                {(deleteShared ? fullPreview.skipped : (preview?.skipped ?? [])).map(
                  (text, index) => (
                    <Text size="xs" key={index}>
                      {text}
                    </Text>
                  )
                )}
                {(deleteShared || preview?.rootCleanup) && (
                  <Text size="xs" className="path">
                    {tr('復原位置：')}
                    {deleteShared ? fullPreview.recoveryPath : preview?.recoveryPath}
                  </Text>
                )}
              </details>
              <Group justify="flex-end">
                <Button size="xs" variant="default" disabled={busy} onClick={resetDelete}>
                  {tr('取消')}
                </Button>
                <Button
                  size="xs"
                  color="red"
                  loading={busy}
                  disabled={dirty}
                  onClick={async () => {
                    const response = deleteShared
                      ? await act({ action: 'fullRemoval', token: fullPreview.token })
                      : await act({ action: 'removeProject', token: preview!.token })
                    resetDelete()
                    if (response?.removal) {
                      setResult(response.removal)
                      if (!response.removal.failed.length) close()
                    }
                  }}
                >
                  {tr('刪除「{0}」的資訊', project.name)}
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
