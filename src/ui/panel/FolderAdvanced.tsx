import { Button, Checkbox, Group, Stack, Tabs, Text, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'

import type {
  CleanupPreview,
  CleanupResult,
  FolderRow,
  Request,
  Response,
} from '../../shared/model'
import { isNewerFormat } from '../../shared/upgrade'

import { HelpTip } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { usePendingAction } from '../common/loadingFeedback'
import { TipIconButton } from '../common/TipIconButton'
import { evidenceText } from '../game/BoundaryFlag'
import { t as tr } from '../i18n'

const relativeToFolder = (file: string, base: string) => {
  const clean = base.replace(/[\\/]+$/, '')
  if (!clean) return file
  const lowerFile = file.toLowerCase()
  const lowerBase = clean.toLowerCase()
  if (lowerFile === lowerBase) return '.'
  if (
    lowerFile.startsWith(lowerBase) &&
    (file[clean.length] === '\\' || file[clean.length] === '/')
  ) {
    return file.slice(clean.length + 1)
  }
  return file
}

// The scan boundary section: shown in the game tab for games, and in Advanced when a game was detected but the folder is not one by type.
export function FolderBoundary({
  row,
  disabled,
  boundary,
}: {
  row: FolderRow
  disabled: boolean
  boundary: (state: 'root' | 'not-game' | 'candidate', tool?: boolean) => void
}) {
  // R-508: a confirmed ROOT (game, or a tool, R-457) only shows what it is and the way back, no confirming again.
  const saved = row.record?.details?.boundary
  const confirmed = saved?.state === 'root'
  const tool = confirmed && saved?.role === 'tool'
  const toolButton = (
    <Tooltip
      multiline
      maw={240}
      withArrow
      label={tr('當成工具程式：不顯示遊戲頁，裡面的檔案一樣不會被改動。')}
    >
      <Button
        size="compact-xs"
        variant={!confirmed && row.boundary?.tool ? 'filled' : 'default'}
        disabled={disabled}
        onClick={() => boundary('root', true)}
      >
        {/* R-758: answering the question reads the same as on the game page. */}
        {!confirmed && row.boundary ? tr('這是工具') : tr('設為工具資料夾')}
      </Button>
    </Tooltip>
  )
  const notThis = (
    <Tooltip
      multiline
      maw={240}
      withArrow
      label={tool ? tr('改回一般資料夾，以後不再詢問。') : tr('改回一般資料夾，以後不再詢問。')}
    >
      <Button
        size="compact-xs"
        variant="subtle"
        disabled={disabled}
        onClick={() => boundary('not-game')}
      >
        {tool ? tr('這不是工具') : tr('不是遊戲')}
      </Button>
    </Tooltip>
  )
  return (
    <section className="ui-card">
      <div className="ui-card-header">
        <Group gap={6} wrap="nowrap">
          <span className={`ui-dot ${confirmed ? 'is-info' : 'is-neutral'}`} aria-hidden="true" />
          <Text size="sm" fw={600}>
            {tr('掃描範圍')}
          </Text>
          <HelpTip text={tr('遊戲和工具裡的檔案不會被讀取或改動。')} />
        </Group>
      </div>
      <div className="ui-card-body">
        {confirmed ? (
          <>
            <Text size="xs">
              {tool
                ? tr('這個資料夾已設為工具資料夾，裡面的檔案受保護。')
                : tr('這個資料夾已確認為遊戲主資料夾，裡面的檔案受保護。')}
            </Text>
            {/* A tool becomes a game again by choosing the game type, so only the game offers the other way. */}
            <Group gap="xs" mt="xs">
              {!tool && toolButton}
              {notThis}
            </Group>
          </>
        ) : row.boundary ? (
          <>
            <Text size="xs">
              {row.boundary.engines.length
                ? tr('這個資料夾看起來是 {0} 遊戲。', row.boundary.engines.join('／'))
                : row.boundary.tool
                  ? tr('這個資料夾看起來是工具（程式），沒有遊戲引擎的線索。')
                  : tr('這個資料夾看起來像遊戲，但認不出是哪一種。')}
            </Text>
            <Text size="xs" c="dimmed" mt={2}>
              {row.boundary.tool ? tr('請確認它是工具還是遊戲：') : tr('請確認它是不是遊戲：')}
            </Text>
            <Group gap="xs" mt="xs">
              {row.boundary.tool && toolButton}
              <Tooltip
                multiline
                maw={240}
                withArrow
                label={tr('確定是遊戲：顯示遊戲頁，裡面的檔案不會被改動。')}
              >
                <Button
                  size="compact-xs"
                  variant={row.boundary.tool ? 'default' : 'filled'}
                  disabled={disabled}
                  onClick={() => boundary('root')}
                >
                  {tr('確認為遊戲')}
                </Button>
              </Tooltip>
              {!row.boundary.tool && toolButton}
              {notThis}
            </Group>
            {!!row.boundary.evidence.length && (
              <details className="boundary-evidence">
                <summary>{tr('判斷依據')}</summary>
                <ul>
                  {/* The evidence is stored as the detector's zh-TW sentence; shown in the window's language. */}
                  {row.boundary.evidence.map((item, index) => (
                    <li key={index}>{evidenceText(item)}</li>
                  ))}
                </ul>
              </details>
            )}
          </>
        ) : (
          <Group gap="xs">
            <Button size="compact-xs" disabled={disabled} onClick={() => boundary('root')}>
              {tr('標記為遊戲主資料夾')}
            </Button>
            {toolButton}
          </Group>
        )}
      </div>
    </section>
  )
}

// R-457: a folder nothing was detected in can still be made a tool by hand from its settings.
function ToolMark({
  disabled,
  boundary,
}: {
  disabled: boolean
  boundary: (state: 'root' | 'not-game' | 'candidate', tool?: boolean) => void
}) {
  return (
    <section className="ui-card">
      <div className="ui-card-header">
        <Text size="sm" fw={600}>
          {tr('工具資料夾')}
        </Text>
      </div>
      <div className="ui-card-body">
        <Button
          size="compact-xs"
          variant="default"
          disabled={disabled}
          onClick={() => boundary('root', true)}
        >
          {tr('設為工具資料夾')}
        </Button>
      </div>
    </section>
  )
}

// The folder settings "Advanced" tab (R-593): scan boundary, record recovery with inline confirm,
// collapsible raw JSON with copy, and calm cleanup preview with relative paths.
export function FolderAdvanced({
  row,
  disabled,
  busy,
  fieldDirty,
  showBoundary,
  showToolMark,
  boundary,
  act,
  setError,
}: {
  row: FolderRow
  disabled: boolean
  busy: boolean
  fieldDirty: boolean
  showBoundary: boolean
  // R-457: a folder with no boundary at all can be made a tool here.
  showToolMark?: boolean
  boundary: (state: 'root' | 'not-game' | 'candidate', tool?: boolean) => void
  act: (request: Request) => Promise<Response | undefined>
  error: string
  setError: (message: string) => void
}) {
  const [cleanup, setCleanup] = useState<CleanupPreview>()
  const [cleanupResult, setCleanupResult] = useState<CleanupResult>()
  const [restart, setRestart] = useState(false)
  const [confirmAction, setConfirmAction] = useState<'copyIdentity' | 'restore' | null>(null)
  const [rawOpen, setRawOpen] = useState(false)
  const [copiedJson, setCopiedJson] = useState(false)
  const { pending, spinning, runPending } = usePendingAction()

  useEffect(() => {
    setConfirmAction(null)
    setCleanup(undefined)
    setCleanupResult(undefined)
  }, [row.rowId])

  useEffect(() => {
    if (!copiedJson) return
    const timer = window.setTimeout(() => setCopiedJson(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedJson])

  const rawJson = JSON.stringify(row.record, null, 2) ?? tr('沒有資料夾資訊')
  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(rawJson)
      setCopiedJson(true)
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }
  const previewCleanup = async (scope: 'folder' | 'private' | 'tree') => {
    setCleanupResult(undefined)
    setRestart(false)
    await runPending('preview:' + scope, async () => {
      const result = await act({ action: 'cleanupPreview', rowId: row.rowId, scope })
      if (result?.preview) setCleanup(result.preview)
    })
  }

  return (
    <Tabs.Panel value="advanced" pt="sm">
      <Stack gap="sm">
        {showBoundary && <FolderBoundary row={row} disabled={disabled} boundary={boundary} />}
        {!showBoundary && showToolMark && <ToolMark disabled={disabled} boundary={boundary} />}
        {(row.stopped || row.duplicate || row.error) && (
          <section className="ui-card">
            <div className="ui-card-header">
              <Group gap={6} wrap="nowrap">
                <span className="ui-dot is-warning" aria-hidden="true" />
                <Text size="sm" fw={600}>
                  {tr('資料夾資訊復原')}
                </Text>
              </Group>
            </div>
            <div className="ui-card-body">
              <Stack gap="xs">
                <Group gap="xs" wrap="wrap">
                  {row.stopped && (
                    <Button
                      size="compact-xs"
                      variant="default"
                      loading={spinning === 'resume'}
                      disabled={busy && pending !== 'resume'}
                      onClick={() =>
                        void runPending('resume', () => act({ action: 'resume', rowId: row.rowId }))
                      }
                    >
                      {tr('重新啟用記錄')}
                    </Button>
                  )}
                  {row.duplicate && (
                    <Button
                      size="compact-xs"
                      variant="default"
                      loading={spinning === 'copyIdentity'}
                      disabled={busy && pending !== 'copyIdentity'}
                      onClick={() =>
                        setConfirmAction((current) =>
                          current === 'copyIdentity' ? null : 'copyIdentity'
                        )
                      }
                    >
                      {tr('另配新 ID')}
                    </Button>
                  )}
                  {row.error && !row.duplicate && !isNewerFormat(row.error) && (
                    <Button
                      size="compact-xs"
                      variant="default"
                      loading={spinning === 'restore'}
                      disabled={busy && pending !== 'restore'}
                      onClick={() =>
                        setConfirmAction((current) => (current === 'restore' ? null : 'restore'))
                      }
                    >
                      {tr('從備份恢復')}
                    </Button>
                  )}
                </Group>
                {isNewerFormat(row.error) && (
                  <Text size="xs" c="dimmed">
                    {tr(
                      '這些資料來自較新版本的 M:orph。在更新程式之前只能查看，不會寫入、復原或清除。'
                    )}
                  </Text>
                )}
                {confirmAction === 'copyIdentity' && (
                  <div className="ui-confirm-bar">
                    <Text size="xs">
                      {tr('確定這是複製出來的資料夾？兩邊的資料都保留，之後各自獨立。')}
                    </Text>
                    <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
                      <Button
                        size="compact-xs"
                        variant="default"
                        disabled={busy}
                        onClick={() => setConfirmAction(null)}
                      >
                        {tr('取消')}
                      </Button>
                      <Button
                        size="compact-xs"
                        color="orange"
                        disabled={busy}
                        onClick={() => {
                          setConfirmAction(null)
                          void runPending('copyIdentity', () =>
                            act({ action: 'copyIdentity', rowId: row.rowId })
                          )
                        }}
                      >
                        {tr('確定另配新 ID')}
                      </Button>
                    </Group>
                  </div>
                )}
                {confirmAction === 'restore' && (
                  <div className="ui-confirm-bar">
                    <Text size="xs">{tr('從上一個有效備份恢復？原檔會保留。')}</Text>
                    <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
                      <Button
                        size="compact-xs"
                        variant="default"
                        disabled={busy}
                        onClick={() => setConfirmAction(null)}
                      >
                        {tr('取消')}
                      </Button>
                      <Button
                        size="compact-xs"
                        color="orange"
                        disabled={busy}
                        onClick={() => {
                          setConfirmAction(null)
                          void runPending('restore', () =>
                            act({ action: 'restore', rowId: row.rowId })
                          )
                        }}
                      >
                        {tr('確定恢復')}
                      </Button>
                    </Group>
                  </div>
                )}
              </Stack>
            </div>
          </section>
        )}

        <section className="ui-card">
          <div className="ui-card-header folder-advanced-raw-header">
            <button
              type="button"
              className="folder-advanced-raw-toggle"
              aria-expanded={rawOpen}
              onClick={() => setRawOpen((open) => !open)}
            >
              <Icon name={rawOpen ? 'chevron-down' : 'chevron-right'} size={13} />
              <Text size="sm" fw={600}>
                {tr('技術細節（原始資料）')}
              </Text>
            </button>
            {rawOpen && (
              <TipIconButton
                label={copiedJson ? tr('已複製') : tr('複製')}
                size="xs"
                variant="subtle"
                color={copiedJson ? 'teal' : 'gray'}
                onClick={() => void copyJson()}
              >
                <Icon name={copiedJson ? 'check' : 'copy'} size={13} />
              </TipIconButton>
            )}
          </div>
          {rawOpen && (
            <div className="ui-card-body">
              <pre className="folder-advanced-raw-pre">{rawJson}</pre>
            </div>
          )}
        </section>

        <section className="ui-card cleanup-section">
          <div className="ui-card-header">
            <Group gap={6} wrap="nowrap">
              <span className="ui-dot is-danger" aria-hidden="true" />
              <Text size="sm" fw={600}>
                {tr('清除此資料夾的 M:orph 資訊')}
              </Text>
            </Group>
          </div>
          <div className="ui-card-body">
            {/* R-758: what goes and what stays, before the click. */}
            <Text size="xs" c="dimmed" mb="xs">
              {tr('清掉 M:orph 建立的資訊、圖片和字幕副本，你的原始檔案不受影響。')}
            </Text>
            <Group gap="xs" wrap="wrap">
              <Button
                size="compact-xs"
                variant="subtle"
                color="red"
                loading={spinning === 'preview:folder'}
                disabled={(busy && pending !== 'preview:folder') || fieldDirty || row.readonly}
                onClick={() => void previewCleanup('folder')}
              >
                {tr('清除此資料夾…')}
              </Button>
              {/* R-464: this folder and every folder below it (another project's root inside is left alone). */}
              <Button
                size="compact-xs"
                variant="subtle"
                color="red"
                loading={spinning === 'preview:tree'}
                disabled={(busy && pending !== 'preview:tree') || fieldDirty || row.readonly}
                onClick={() => void previewCleanup('tree')}
              >
                {tr('清除含子資料夾…')}
              </Button>
              {!!row.record?.projectOverrides[row.projectId]?.length && (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="red"
                  loading={spinning === 'preview:private'}
                  disabled={(busy && pending !== 'preview:private') || fieldDirty}
                  onClick={() => void previewCleanup('private')}
                >
                  {tr('只清此專案…')}
                </Button>
              )}
            </Group>
            {cleanup && (
              <Stack gap="xs" mt="sm">
                <div className="ui-banner is-safe">
                  <Icon name="shield" size={15} />
                  <Text size="xs" fw={500}>
                    {tr('你的檔案（漫畫、圖片、影片）不會被刪除。')}
                  </Text>
                </div>
                <div className="ui-banner is-warning">
                  <Stack gap={2}>
                    <Text size="xs" fw={600}>
                      {tr('清理預覽')}
                    </Text>
                    <Text size="xs">
                      {cleanup.scope === 'private'
                        ? tr('只移除目前專案的資訊')
                        : cleanup.scope === 'tree'
                          ? tr(
                              '移除此資料夾與底下所有資料夾的資訊與圖片（底下另一個專案的根目錄保留）'
                            )
                          : tr('移除此資料夾的資訊與圖片')}
                      {tr('；共')}
                      {cleanup.count} {tr('筆。認不得的檔案、沒接上的磁碟不會處理。')}
                    </Text>
                  </Stack>
                </div>
                <details className="project-settings-files">
                  <summary>{tr('查看檔案清單（{0}）', cleanup.paths.length)}</summary>
                  <div className="file-list">
                    {cleanup.paths.map((p) => (
                      <div key={p} title={p}>
                        {relativeToFolder(p, row.path)}
                      </div>
                    ))}
                  </div>
                  {cleanup.skipped.map((s, i) => (
                    <Text key={i} size="xs" c="dimmed" mt={4}>
                      {tr(s)}
                    </Text>
                  ))}
                </details>
                {(cleanup.scope === 'folder' || cleanup.scope === 'tree') && (
                  <Checkbox
                    size="xs"
                    label={tr('清除後繼續記錄這個資料夾')}
                    description={tr('不勾的話，之後掃描也不會再幫這個資料夾建立資訊。')}
                    checked={restart}
                    onChange={(e) => setRestart(e.currentTarget.checked)}
                  />
                )}
                <Group justify="flex-end" gap="xs">
                  <Button
                    size="compact-xs"
                    variant="default"
                    disabled={busy}
                    onClick={() => setCleanup(undefined)}
                  >
                    {tr('取消清理')}
                  </Button>
                  <Button
                    size="compact-xs"
                    color="red"
                    disabled={busy || fieldDirty}
                    onClick={async () => {
                      const result = await act({
                        action: 'cleanup',
                        token: cleanup.token,
                        restart,
                      })
                      if (result?.cleanup) {
                        setCleanupResult(result.cleanup)
                        setCleanup(undefined)
                      } else {
                        setCleanup(undefined)
                        setError(tr('清理未完成，請重新預覽範圍後重試。'))
                      }
                    }}
                  >
                    {tr('確認清除')}
                  </Button>
                </Group>
              </Stack>
            )}
            {cleanupResult && (
              <div
                className={`ui-banner ${cleanupResult.failed.length ? 'is-warning' : 'is-safe'}`}
                style={{ marginTop: 10 }}
              >
                <Stack gap={2}>
                  <Text size="xs" fw={600}>
                    {tr('已清理 ') + cleanupResult.removed + tr(' 筆')}
                  </Text>
                  <Text size="xs">{tr('你的檔案都還在。')}</Text>
                  {[...cleanupResult.failed, ...cleanupResult.skipped].map((s, i) => (
                    <Text size="xs" c="dimmed" key={i}>
                      {s}
                    </Text>
                  ))}
                </Stack>
              </div>
            )}
          </div>
        </section>
      </Stack>
    </Tabs.Panel>
  )
}
