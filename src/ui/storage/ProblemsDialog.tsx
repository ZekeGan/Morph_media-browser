import { Badge, Button, Group, Modal, Stack, Text } from '@mantine/core'
import { type ReactNode, useEffect, useState } from 'react'

import type { ExplorerRequest, ExplorerResponse } from '../../shared/explorer'
import type { FolderRow, LinkedProject, Request, Response, Snapshot } from '../../shared/model'
import { isNewerFormat } from '../../shared/upgrade'

import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'

type Overview = Pick<Snapshot, 'projects' | 'rows' | 'problems'>
type ProblemsFilter = 'all' | 'issues' | 'pending' | 'notes'
type SeverityTone = 'warning' | 'info' | 'neutral'

const GROUP_COLLAPSE_LIMIT = 5

// What needs attention, grouped by what can be done about it.
export const problemItems = (snapshot: Overview) => ({
  roots: snapshot.projects.filter((p) => p.error && !isNewerFormat(p.error)),
  // Written by a newer version: only updating the app helps, so nothing is offered here.
  newerProjects: snapshot.projects.filter((p) => isNewerFormat(p.error)),
  newer: snapshot.rows.filter((r) => isNewerFormat(r.error)),
  duplicates: snapshot.rows.filter((r) => r.duplicate),
  broken: snapshot.rows.filter((r) => r.error && !r.duplicate && !isNewerFormat(r.error)),
  stopped: snapshot.rows.filter((r) => r.stopped && !r.error && !r.duplicate),
  // Looks like a game but nobody has said so yet.
  candidates: snapshot.rows.filter(
    (r) => r.boundary && r.boundary.state !== 'root' && r.boundary.state !== 'not-game' && r.record
  ),
})

// Scan messages that only say a game folder is being protected are notes, not problems.
const isNote = (text: string) => /內部不寫入|唯讀且不深入/.test(text)

export const splitMessages = (messages: string[]) => ({
  notes: messages.filter(isNote),
  others: messages.filter((text) => !isNote(text)),
})

export const problemCount = (snapshot: Overview) => {
  const { roots, duplicates, broken, stopped } = problemItems(snapshot)
  const structured = roots.length + duplicates.length + broken.length + stopped.length
  return structured || splitMessages(snapshot.problems).others.length
}

// R-543: pending game confirmations are counted separately from real errors/problems.
export const pendingCount = (snapshot: Overview) => problemItems(snapshot).candidates.length

const shortPath = (path: string) => {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  const separator = path.includes('\\') ? '\\' : '/'
  return (parts.length > 2 ? '…' + separator : '') + parts.slice(-2).join(separator)
}

interface InlineConfirm {
  prompt: string
  confirmLabel: string
  color?: string
  onConfirm: () => void
}

// R-591: compact problems & recovery modal with adaptive filter pills, calm severity-coded cards,
// inline two-step confirmation, engine evidence for game candidates, and a pinned rescan footer.
export function ProblemsDialog({
  opened,
  close,
  initialFilter = 'all',
  snapshot,
  busy,
  act,
  run,
  openFolder,
  relink,
}: {
  opened: boolean
  close: () => void
  initialFilter?: 'all' | 'pending'
  snapshot: Snapshot
  busy: boolean
  act: (request: Request) => Promise<Response | undefined>
  run: (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>
  openFolder: (row: FolderRow) => void
  relink: () => void
}) {
  useLocale()
  const { roots, newerProjects, newer, duplicates, broken, stopped, candidates } =
    problemItems(snapshot)
  const { notes, others } = splitMessages(snapshot.problems)

  const issueCount =
    roots.length +
    newerProjects.length +
    newer.length +
    duplicates.length +
    broken.length +
    stopped.length
  const pendingTotal = candidates.length
  const noteCount = others.length + notes.length
  const count = issueCount + pendingTotal
  const trackedFolders = snapshot.rows.filter((r) => !r.stopped && !!r.record).length

  const [filter, setFilter] = useState<ProblemsFilter>('all')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [expandedDetails, setExpandedDetails] = useState<Record<string, boolean>>({})
  const [openNotes, setOpenNotes] = useState<Record<string, boolean>>({})
  const [confirmKey, setConfirmKey] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const runPending = async <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    setPending(key)
    try {
      return await fn()
    } finally {
      setPending((current) => (current === key ? null : current))
    }
  }
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  useEffect(() => {
    if (!opened) return
    setFilter(initialFilter === 'pending' && pendingTotal > 0 ? 'pending' : 'all')
    setConfirmKey(null)
    setExpandedDetails({})
    setExpandedGroups({})
    setOpenNotes({})
  }, [opened, initialFilter])

  useEffect(() => {
    if (!copiedKey) return
    const timer = window.setTimeout(() => setCopiedKey(null), 1500)
    return () => window.clearTimeout(timer)
  }, [copiedKey])

  const activeFilter: ProblemsFilter =
    (filter === 'pending' && pendingTotal === 0) ||
    (filter === 'issues' && issueCount === 0) ||
    (filter === 'notes' && noteCount === 0)
      ? 'all'
      : filter

  const activeBuckets = [issueCount > 0, pendingTotal > 0, noteCount > 0].filter(Boolean).length
  const showFilters = activeBuckets >= 2
  const showIssues = activeFilter === 'all' || activeFilter === 'issues'
  const showPending = activeFilter === 'all' || activeFilter === 'pending'
  const showNotes = activeFilter === 'all' || activeFilter === 'notes'

  const showProjectTag = snapshot.projects.length > 1
  const projectNames = new Map(
    snapshot.projects.map((p) => [p.projectId, p.project?.name || shortPath(p.root)])
  )

  const copyDetail = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  const toggleDetail = (key: string) =>
    setExpandedDetails((current) => ({ ...current, [key]: !current[key] }))

  const entry = ({
    key,
    title,
    where,
    projectName,
    detail,
    engines,
    evidence,
    actions,
    jump,
    confirm,
  }: {
    key: string
    title: string
    where: string
    projectName?: string
    detail?: string
    engines?: string[]
    evidence?: string[]
    actions: ReactNode
    jump?: () => void
    confirm?: InlineConfirm
  }) => {
    const detailText = detail ? tr(detail) : undefined
    const detailOpen = !!expandedDetails[key]
    const evidenceKey = `${key}:evidence`
    const evidenceOpen = !!expandedDetails[evidenceKey]
    const confirming = confirmKey === key && !!confirm
    return (
      <div className="problems-row" key={key}>
        <div className="problems-row-main">
          <div className="problems-row-info">
            <div className="problems-row-title">
              {jump ? (
                <button type="button" className="source-link" onClick={jump} title={where}>
                  {title}
                </button>
              ) : (
                <Text fw={600} size="sm">
                  {title}
                </Text>
              )}
            </div>
            <div className="problems-row-meta">
              {projectName && <span className="problems-project-tag">{projectName}</span>}
              {!!engines?.length &&
                engines.map((engine) => (
                  <Badge
                    key={engine}
                    size="xs"
                    variant="light"
                    color="gray"
                    style={{ flexShrink: 0 }}
                  >
                    {engine}
                  </Badge>
                ))}
              <Text size="xs" c="dimmed" className="path problems-path-text" title={where}>
                {shortPath(where)}
              </Text>
            </div>
            {detailText && (
              <div className="problems-detail-wrap">
                <button
                  type="button"
                  className="problems-detail-toggle"
                  aria-expanded={detailOpen}
                  onClick={() => toggleDetail(key)}
                >
                  <Icon name={detailOpen ? 'chevron-down' : 'chevron-right'} size={13} />
                  <span>{tr('技術細節')}</span>
                </button>
                {detailOpen && (
                  <div className="problems-detail-box">
                    <div className="path problems-detail-text">{detailText}</div>
                    <TipIconButton
                      label={copiedKey === key ? tr('已複製') : tr('複製錯誤訊息')}
                      size="xs"
                      variant="subtle"
                      color={copiedKey === key ? 'teal' : 'gray'}
                      onClick={() => void copyDetail(key, detailText)}
                    >
                      <Icon name={copiedKey === key ? 'check' : 'copy'} size={13} />
                    </TipIconButton>
                  </div>
                )}
              </div>
            )}
            {!!evidence?.length && (
              <div className="problems-detail-wrap">
                <button
                  type="button"
                  className="problems-detail-toggle"
                  aria-expanded={evidenceOpen}
                  onClick={() => toggleDetail(evidenceKey)}
                >
                  <Icon name={evidenceOpen ? 'chevron-down' : 'chevron-right'} size={13} />
                  <span>{tr('偵測依據（{0}）', evidence.length)}</span>
                </button>
                {evidenceOpen && (
                  <div className="problems-detail-box">
                    <div className="path problems-detail-text">{evidence.join('\n')}</div>
                  </div>
                )}
              </div>
            )}
          </div>
          {actions && (
            <Group gap="xs" wrap="wrap" className="problems-row-actions">
              {actions}
            </Group>
          )}
        </div>
        {confirming && confirm && (
          <div className="problems-confirm-bar">
            <Text size="xs">{confirm.prompt}</Text>
            <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
              <Button
                size="compact-xs"
                variant="default"
                disabled={busy}
                onClick={() => setConfirmKey(null)}
              >
                {tr('取消')}
              </Button>
              <Button
                size="compact-xs"
                color={confirm.color}
                loading={pending === 'confirm:' + key}
                disabled={busy && pending !== 'confirm:' + key}
                onClick={() => {
                  setConfirmKey(null)
                  confirm.onConfirm()
                }}
              >
                {confirm.confirmLabel}
              </Button>
            </Group>
          </div>
        )}
      </div>
    )
  }

  const rowEntry = (row: FolderRow, actions: ReactNode, confirm?: InlineConfirm) =>
    entry({
      key: row.rowId,
      title: row.name,
      where: row.path,
      projectName: showProjectTag ? projectNames.get(row.projectId) : undefined,
      detail: row.error,
      actions,
      jump: () => openFolder(row),
      confirm,
    })

  const badgeColor = (tone: SeverityTone) =>
    tone === 'warning' ? 'orange' : tone === 'info' ? 'blue' : 'gray'

  const group = (
    id: string,
    title: string,
    hint: string,
    tone: SeverityTone,
    items: ReactNode[]
  ) => {
    if (!items.length) return null
    const expanded = !!expandedGroups[id]
    const hiddenCount = items.length - GROUP_COLLAPSE_LIMIT
    const visibleItems = expanded || hiddenCount <= 0 ? items : items.slice(0, GROUP_COLLAPSE_LIMIT)
    return (
      <section className="problems-group" key={id}>
        <div className="problems-group-header">
          <Group gap={8} align="center">
            <span className={`problems-dot is-${tone}`} aria-hidden="true" />
            <Text fw={600} size="sm">
              {title}
            </Text>
            <Badge size="sm" color={badgeColor(tone)} variant="light">
              {items.length}
            </Badge>
          </Group>
          <Text size="xs" c="dimmed" mt={2}>
            {hint}
          </Text>
        </div>
        <div className="problems-list">{visibleItems}</div>
        {hiddenCount > 0 && (
          <button
            type="button"
            className="problems-more-btn"
            onClick={() => setExpandedGroups((current) => ({ ...current, [id]: !current[id] }))}
          >
            {expanded ? tr('收合清單') : tr('顯示其餘 {0} 項', hiddenCount)}
          </button>
        )}
      </section>
    )
  }

  const collapsibleNoteCard = (
    id: string,
    title: string,
    tone: SeverityTone,
    total: number,
    content: ReactNode
  ) => {
    const isOpen = !!openNotes[id]
    return (
      <section className="problems-group" key={id}>
        <button
          type="button"
          className="problems-collapsible-header"
          aria-expanded={isOpen}
          onClick={() => setOpenNotes((current) => ({ ...current, [id]: !current[id] }))}
        >
          <Group gap={8} align="center">
            <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} />
            <span className={`problems-dot is-${tone}`} aria-hidden="true" />
            <Text fw={600} size="sm">
              {title}
            </Text>
            <Badge size="sm" color={badgeColor(tone)} variant="light">
              {total}
            </Badge>
          </Group>
        </button>
        {isOpen && <div className="problems-collapsible-body">{content}</div>}
      </section>
    )
  }

  return (
    <Modal
      opened={opened}
      onClose={close}
      title={tr('問題與復原')}
      size="lg"
      classNames={{ body: 'problems-modal-body' }}
    >
      <div className="problems-layout">
        {showFilters && (
          <div className="problems-filters" role="group" aria-label={tr('問題與復原')}>
            <button
              type="button"
              className={`problems-filter-pill${activeFilter === 'all' ? ' is-active' : ''}`}
              aria-pressed={activeFilter === 'all'}
              onClick={() => setFilter('all')}
            >
              <span>{tr('全部')}</span>
              <span className="problems-filter-count">{issueCount + pendingTotal + noteCount}</span>
            </button>
            {issueCount > 0 && (
              <button
                type="button"
                className={`problems-filter-pill${activeFilter === 'issues' ? ' is-active' : ''}`}
                aria-pressed={activeFilter === 'issues'}
                onClick={() => setFilter('issues')}
              >
                <span>{tr('問題')}</span>
                <span className="problems-filter-count">{issueCount}</span>
              </button>
            )}
            {pendingTotal > 0 && (
              <button
                type="button"
                className={`problems-filter-pill${activeFilter === 'pending' ? ' is-active' : ''}`}
                aria-pressed={activeFilter === 'pending'}
                onClick={() => setFilter('pending')}
              >
                <span>{tr('待確認')}</span>
                <span className="problems-filter-count">{pendingTotal}</span>
              </button>
            )}
            {noteCount > 0 && (
              <button
                type="button"
                className={`problems-filter-pill${activeFilter === 'notes' ? ' is-active' : ''}`}
                aria-pressed={activeFilter === 'notes'}
                onClick={() => setFilter('notes')}
              >
                <span>{tr('提示')}</span>
                <span className="problems-filter-count">{noteCount}</span>
              </button>
            )}
          </div>
        )}

        <div className="problems-scroll">
          <Stack gap="sm">
            {!count && !others.length && activeFilter === 'all' && (
              <div className="problems-healthy">
                <span className="problems-healthy-icon" aria-hidden="true">
                  <Icon name="check" size={16} />
                </span>
                <div>
                  <Text fw={600} size="sm">
                    {tr('目前沒有需要處理的問題。')}
                  </Text>
                  <Text size="xs" c="dimmed" mt={2}>
                    {tr(
                      '已連結 {0} 個專案，共收錄 {1} 個資料夾。',
                      snapshot.projects.length,
                      trackedFolders
                    )}
                  </Text>
                </div>
              </div>
            )}

            {showIssues && (
              <>
                {group(
                  'roots',
                  tr('找不到專案位置'),
                  tr('資料夾被移動或刪除，專案找不到它。指回新的位置即可，原有設定與資料都在。'),
                  'warning',
                  roots.map((p: LinkedProject) =>
                    entry({
                      key: p.projectId,
                      title: p.project?.name ?? tr('待重新連結'),
                      detail: p.error,
                      where: p.root,
                      actions: (
                        <Button size="compact-sm" disabled={busy} onClick={relink}>
                          {tr('重新連結專案')}
                        </Button>
                      ),
                    })
                  )
                )}
                {group(
                  'newer',
                  tr('需要更新程式'),
                  tr(
                    '這些資料來自較新版本的 M:orph。在更新程式之前只能查看，不會寫入、復原或清除。'
                  ),
                  'info',
                  [
                    ...newerProjects.map((p: LinkedProject) =>
                      entry({
                        key: p.projectId,
                        title: p.project?.name ?? p.root,
                        detail: p.error,
                        where: p.root,
                        actions: null,
                      })
                    ),
                    ...newer.map((row) => rowEntry(row, null)),
                  ]
                )}
                {group(
                  'duplicates',
                  tr('重複的資料夾 ID'),
                  tr('這些資料夾看起來是複製出來的，被當成和另一個是同一個。分開後兩者各自獨立。'),
                  'warning',
                  duplicates.map((row) =>
                    rowEntry(
                      row,
                      <Button
                        size="compact-sm"
                        color="orange"
                        variant="light"
                        loading={pending === 'confirm:' + row.rowId}
                        disabled={busy && pending !== 'confirm:' + row.rowId}
                        onClick={() =>
                          setConfirmKey((current) => (current === row.rowId ? null : row.rowId))
                        }
                      >
                        {tr('另配新 ID')}
                      </Button>,
                      {
                        prompt: tr('確定這是複製出來的資料夾？兩邊的資料都保留，之後各自獨立。'),
                        confirmLabel: tr('確定另配新 ID'),
                        color: 'orange',
                        onConfirm: () =>
                          void runPending('confirm:' + row.rowId, () =>
                            act({ action: 'copyIdentity', rowId: row.rowId })
                          ),
                      }
                    )
                  )
                )}
                {group(
                  'broken',
                  tr('資料夾資訊損壞'),
                  tr('資料夾資訊讀不出來。可以從上一個有效的備份恢復，原檔會保留。'),
                  'warning',
                  broken.map((row) =>
                    rowEntry(
                      row,
                      <Button
                        size="compact-sm"
                        variant="default"
                        loading={pending === 'confirm:' + row.rowId}
                        disabled={busy && pending !== 'confirm:' + row.rowId}
                        onClick={() =>
                          setConfirmKey((current) => (current === row.rowId ? null : row.rowId))
                        }
                      >
                        {tr('從備份恢復')}
                      </Button>,
                      {
                        prompt: tr('從上一個有效備份恢復？原檔會保留。'),
                        confirmLabel: tr('確定恢復'),
                        color: 'orange',
                        onConfirm: () =>
                          void runPending('confirm:' + row.rowId, () =>
                            act({ action: 'restore', rowId: row.rowId })
                          ),
                      }
                    )
                  )
                )}
                {group(
                  'stopped',
                  tr('已停止記錄'),
                  tr('這些資料夾的記錄已暫停，不會更新。重新啟用後恢復記錄。'),
                  'neutral',
                  stopped.map((row) =>
                    rowEntry(
                      row,
                      <Button
                        size="compact-sm"
                        variant="default"
                        loading={pending === 'resume:' + row.rowId}
                        disabled={busy && pending !== 'resume:' + row.rowId}
                        onClick={() =>
                          void runPending('resume:' + row.rowId, () =>
                            act({ action: 'resume', rowId: row.rowId })
                          )
                        }
                      >
                        {tr('重新啟用記錄')}
                      </Button>
                    )
                  )
                )}
              </>
            )}

            {showPending &&
              group(
                'candidates',
                tr('待確認的遊戲'),
                tr('不確定該資料夾是不是遊戲。'),
                'neutral',
                candidates.map((row) =>
                  entry({
                    key: row.rowId,
                    title: row.name,
                    where: row.path,
                    projectName: showProjectTag ? projectNames.get(row.projectId) : undefined,
                    engines: row.boundary?.engines,
                    evidence: row.boundary?.evidence,
                    actions: (
                      <>
                        <Button
                          size="compact-sm"
                          loading={pending === 'root:' + row.rowId}
                          disabled={busy && pending !== 'root:' + row.rowId}
                          onClick={() =>
                            void runPending('root:' + row.rowId, () =>
                              run({
                                action: 'boundary',
                                rowId: row.rowId,
                                revision: row.record!.revision,
                                state: 'root',
                              })
                            )
                          }
                        >
                          {tr('確認為遊戲')}
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="default"
                          loading={pending === 'not-game:' + row.rowId}
                          disabled={busy && pending !== 'not-game:' + row.rowId}
                          onClick={() =>
                            void runPending('not-game:' + row.rowId, () =>
                              run({
                                action: 'boundary',
                                rowId: row.rowId,
                                revision: row.record!.revision,
                                state: 'not-game',
                              })
                            )
                          }
                        >
                          {tr('不是遊戲')}
                        </Button>
                      </>
                    ),
                    jump: () => openFolder(row),
                  })
                )
              )}

            {showNotes &&
              !!others.length &&
              collapsibleNoteCard(
                'messages',
                tr('其他訊息'),
                'warning',
                others.length,
                <div className="problems-list">
                  {others.map((text, index) => (
                    <div className="problems-note-row" key={index}>
                      <Text size="xs" className="path">
                        {tr(text)}
                      </Text>
                    </div>
                  ))}
                </div>
              )}

            {showNotes &&
              !!notes.length &&
              collapsibleNoteCard(
                'notes',
                tr('遊戲資料夾的保護提示'),
                'neutral',
                notes.length,
                <>
                  <Text size="xs" c="dimmed" className="problems-note-hint">
                    {tr('這些是遊戲資料夾，資料夾內部不寫入。')}
                  </Text>
                  <div className="problems-list">
                    {notes.map((text, index) => {
                      const decoded = tr(text)
                      const match = /^(.+?)(?:: |：)(.+)$/.exec(decoded)
                      return (
                        <div className="problems-note-row" key={index}>
                          <Text size="xs" className="path" title={match?.[1] ?? decoded}>
                            {shortPath(match?.[1] ?? decoded)}
                          </Text>
                          {match && (
                            <Text size="xs" c="dimmed">
                              {match[2]}
                            </Text>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </>
              )}
          </Stack>
        </div>

        <div className="problems-footer">
          <Text size="xs" c="dimmed">
            {tr('重新掃描只更新列表，不會改動原始檔案。')}
          </Text>
          <Button
            size="xs"
            variant="default"
            leftSection={<Icon name="refresh" size={14} />}
            loading={pending === 'scan'}
            disabled={busy && pending !== 'scan'}
            onClick={() => void runPending('scan', () => act({ action: 'scan' }))}
          >
            {tr('重新掃描')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
