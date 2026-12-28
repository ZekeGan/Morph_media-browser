import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  Pagination,
  Popover,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

import type { SearchHit, SearchResult } from '../../shared/explorer'
import type { LinkedProject, Snapshot } from '../../shared/model'
import { stabilizeQuery, type StableQuery } from '../../shared/query'

import { EmptyState } from '../common/EmptyState'
import { Icon } from '../common/icons'
import { useSteadyLoading } from '../common/loadingFeedback'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'

import './search-dialog.css'

export function SearchDialog({
  opened,
  close,
  selected,
  projects,
  onSelect,
  onSnapshot,
  dirty,
}: {
  opened: boolean
  close: () => void
  selected: string
  projects: LinkedProject[]
  onSelect: (projectId: string, rowId?: string) => boolean
  onSnapshot: (s: Snapshot) => void
  dirty: boolean
}) {
  useLocale()

  const [scope, setScope] = useState('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<SearchResult>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [hit, setHit] = useState<SearchHit>()
  const [queryAst, setQueryAst] = useState<StableQuery>()
  const [savedOpen, setSavedOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const searchSpinning = useSteadyLoading(opened && busy)
  const saveSpinning = useSteadyLoading(saving)
  const [saveError, setSaveError] = useState('')
  const queryInput = useRef<HTMLInputElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const project = projects.find((p) => p.projectId === selected)?.project
  const savedSearches = project?.savedSearches ?? []
  const match = query.trim().toLocaleLowerCase()
  const savedMatches = savedSearches.filter(
    (s) =>
      !match ||
      s.name.toLocaleLowerCase().includes(match) ||
      s.query.toLocaleLowerCase().includes(match)
  )
  const canSave =
    !!project &&
    !dirty &&
    !busy &&
    !saving &&
    !error &&
    !!query.trim() &&
    savedSearches.length < 100
  useEffect(() => {
    setScope(selected ? 'current' : 'all')
  }, [selected])
  useEffect(() => {
    setPage(1)
  }, [query, scope])
  useEffect(() => {
    setSavedOpen(false)
    setSaveOpen(false)
    setSaveName('')
    setSaveError('')
  }, [opened, selected])
  useEffect(() => {
    if (saveOpen) nameInput.current?.focus()
  }, [saveOpen])
  useEffect(() => {
    if (!opened || (!savedOpen && !saveOpen)) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      if (savedOpen) setSavedOpen(false)
      else if (!saving) {
        setSaveOpen(false)
        setSaveName('')
        setSaveError('')
      }
      queryInput.current?.focus()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [opened, savedOpen, saveOpen, saving])
  useEffect(() => {
    if (!opened) return
    let alive = true
    setBusy(true)
    setError('')
    setHit(undefined)
    setResult(undefined)
    const timer = setTimeout(() => {
      window.explorer
        .request({
          action: 'search',
          query,
          queryAst,
          projectId: scope === 'current' ? selected : undefined,
          offset: (page - 1) * 100,
          limit: 100,
        })
        .then((r) => {
          if (alive) {
            setResult(r.search)
            if (queryAst && r.search?.resolvedQuery) setQuery(r.search.resolvedQuery)
            setHit(r.search?.hits[0])
          }
        })
        .catch((e) => {
          if (alive) {
            setResult(undefined)
            setError(String(e))
          }
        })
        .finally(() => {
          if (alive) setBusy(false)
        })
    }, 150)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [opened, query, queryAst, scope, selected, page, projects])
  const changeQuery = (value: string) => {
    setQueryAst(undefined)
    setQuery(value)
    setHit(undefined)
    setResult(undefined)
    setBusy(true)
    setError('')
    setSaveError('')
    setSavedOpen(!!value.trim() && !!savedSearches.length)
  }
  const open = (target = hit) => {
    // A folder that sits in several projects opens in the current one when it is among them.
    const place = target?.projects.find((p) => p.projectId === selected) ?? target?.projects[0]
    if (target && place && !busy && !saving && !error && onSelect(place.projectId, place.rowId)) {
      close()
    }
  }
  const cancelSave = () => {
    setSaveOpen(false)
    setSaveName('')
    setSaveError('')
    queryInput.current?.focus()
  }
  const save = async () => {
    if (!project || !canSave) return
    const name = saveName.trim() || query.trim().slice(0, 60)
    setSaving(true)
    setSaveError('')
    try {
      const response = await window.media.request({
        action: 'saveProject',
        project: {
          ...project,
          savedSearches: [
            ...savedSearches,
            {
              id: crypto.randomUUID(),
              name,
              query,
              queryAst: queryAst ?? stabilizeQuery(query, result?.fields ?? []),
            },
          ],
        },
      })
      onSnapshot(response.snapshot)
      cancelSave()
    } catch (e) {
      setSaveError(String(e))
    } finally {
      setSaving(false)
    }
  }
  const removeSaved = async (id: string) => {
    if (!project || dirty || saving) return
    setSaving(true)
    setSaveError('')
    try {
      const response = await window.media.request({
        action: 'saveProject',
        project: { ...project, savedSearches: savedSearches.filter((s) => s.id !== id) },
      })
      onSnapshot(response.snapshot)
    } catch (e) {
      setSaveError(String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      opened={opened}
      onClose={close}
      closeOnEscape={!savedOpen && !saveOpen}
      title={tr('搜尋資料夾')}
      size="xl"
      classNames={{ body: 'folder-search-dialog' }}
    >
      <Stack gap="md">
        <Stack gap="xs" className="search-keyword-block">
          <div className="folder-search-inputs">
            <Group gap="xs" wrap="nowrap">
              <TextInput
                ref={queryInput}
                className="search-query"
                aria-label={tr('資料夾名稱、路徑或欄位值')}
                placeholder={tr('搜尋資料夾名稱、路徑或欄位值…')}
                data-autofocus
                value={query}
                maxLength={2000}
                onChange={(e) => changeQuery(e.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return
                  const hits = result?.hits ?? []
                  if (event.key === 'ArrowDown' && hits.length) {
                    event.preventDefault()
                    const index = hits.findIndex((item) => item.rowId === hit?.rowId)
                    const next = hits[(index + 1) % hits.length]
                    setHit(next)
                    document
                      .querySelector(`.search-results [data-hit-id="${next.rowId}"]`)
                      ?.scrollIntoView({ block: 'nearest' })
                    return
                  }
                  if (event.key === 'ArrowUp' && hits.length) {
                    event.preventDefault()
                    const index = hits.findIndex((item) => item.rowId === hit?.rowId)
                    const next = hits[index <= 0 ? hits.length - 1 : index - 1]
                    setHit(next)
                    document
                      .querySelector(`.search-results [data-hit-id="${next.rowId}"]`)
                      ?.scrollIntoView({ block: 'nearest' })
                    return
                  }
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    open()
                  }
                }}
                leftSection={<Icon name="search" size={17} />}
                rightSection={
                  query ? (
                    <TipIconButton
                      label={tr('清除搜尋')}
                      variant="subtle"
                      color="gray"
                      onClick={() => {
                        changeQuery('')
                        queryInput.current?.focus()
                      }}
                    >
                      <Icon name="close" size={15} />
                    </TipIconButton>
                  ) : null
                }
              />
              {/* R-551: concise syntax help tucked behind a ? popover. */}
              <Popover position="bottom-end" withArrow shadow="md" width={280}>
                <Popover.Target>
                  <TipIconButton label={tr('搜尋語法說明')} size={36} variant="subtle" color="gray">
                    <Icon name="help" size={16} />
                  </TipIconButton>
                </Popover.Target>
                <Popover.Dropdown>
                  <Text size="xs">
                    {tr('可用欄位名稱（如 tag:RPG、score>=8）、引號精確詞組或 -詞 排除。')}
                  </Text>
                </Popover.Dropdown>
              </Popover>
              {/* A disabled button says why in its title; the tooltip would only repeat the name. */}
              <TipIconButton
                label={tr('保存目前條件')}
                tooltipProps={{ disabled: !canSave }}
                size={36}
                variant={canSave ? 'light' : 'default'}
                title={canSave ? undefined : tr('先輸入搜尋條件，才能保存為常用搜尋')}
                disabled={!canSave}
                onClick={() => {
                  setSavedOpen(false)
                  setSaveOpen(true)
                  setSaveError('')
                }}
              >
                <Icon name="plus" size={17} />
              </TipIconButton>
            </Group>
            <Select
              aria-label={tr('搜尋範圍')}
              placeholder={tr('搜尋範圍')}
              data={[
                {
                  value: 'current',
                  label: project ? tr('目前專案 · ') + project.name : tr('目前專案'),
                  disabled: !selected,
                },
                { value: 'all', label: tr('全部已連結專案') },
              ]}
              value={scope}
              allowDeselect={false}
              onChange={(v) => {
                const next = v ?? 'all'
                if (next === scope) return
                setScope(next)
                setHit(undefined)
                setResult(undefined)
                setBusy(true)
              }}
            />
          </div>
          {saveOpen && (
            <form
              className="search-save-form"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <TextInput
                ref={nameInput}
                className="search-query"
                label={tr('常用搜尋名稱')}
                value={saveName}
                maxLength={100}
                placeholder={tr('輸入名稱（留空使用搜尋文字）')}
                disabled={saving}
                onChange={(e) => setSaveName(e.currentTarget.value)}
              />
              <Group gap="xs">
                <Button size="sm" variant="default" disabled={saving} onClick={cancelSave}>
                  {tr('取消保存')}
                </Button>
                <Button size="sm" type="submit" disabled={!canSave} loading={saveSpinning}>
                  {tr('保存到目前專案')}
                </Button>
              </Group>
            </form>
          )}
          {/* R-551: hide saved-searches toggle when the project has none yet. */}
          {savedSearches.length > 0 && (
            <Popover
              opened={savedOpen}
              onChange={setSavedOpen}
              position="bottom-start"
              width="target"
              withinPortal={false}
            >
              <Popover.Target>
                <Button
                  className="saved-search-toggle"
                  variant="subtle"
                  color="gray"
                  fullWidth
                  aria-label={tr('常用搜尋')}
                  onClick={() => setSavedOpen((v) => !v)}
                  rightSection={<span aria-hidden="true">{savedMatches.length} ▾</span>}
                >
                  {query.trim() ? tr('符合的常用搜尋') : tr('常用搜尋')}
                  {savedMatches.length === 0 && !query.trim() ? ' · ' + tr('尚無') : ''}
                </Button>
              </Popover.Target>
              <Popover.Dropdown className="saved-search-dropdown">
                <Stack gap="xs">
                  <Text size="xs" c="dimmed">
                    {tr('選擇條件以套用；按垃圾桶可刪除。')}
                  </Text>
                  <div className="saved-search-list">
                    {savedMatches.map((s) => (
                      <div className="saved-search-row" key={s.id}>
                        <button
                          className="saved-search-apply"
                          disabled={saving}
                          title={s.query}
                          onClick={() => {
                            setQueryAst(s.queryAst)
                            setQuery(s.query)
                            setPage(1)
                            if (query !== s.query || queryAst !== s.queryAst || page !== 1) {
                              setHit(undefined)
                              setResult(undefined)
                              setBusy(true)
                            }
                            setSavedOpen(false)
                            queryInput.current?.focus()
                          }}
                        >
                          <strong>{s.name}</strong>
                          <small>{s.query}</small>
                        </button>
                        <TipIconButton
                          label={tr('刪除')}
                          aria-label={tr('刪除常用搜尋 {0}', s.name)}
                          size={24}
                          variant="subtle"
                          color="gray"
                          disabled={saving || dirty}
                          onClick={() => void removeSaved(s.id)}
                        >
                          <Icon name="trash" size={15} />
                        </TipIconButton>
                      </div>
                    ))}
                    {!savedMatches.length && (
                      <EmptyState
                        isCompact
                        icon="search"
                        text={
                          !project
                            ? tr('開啟專案後可保存常用搜尋。')
                            : savedSearches.length
                              ? tr('沒有符合的常用搜尋')
                              : tr('尚未保存常用搜尋')
                        }
                      />
                    )}
                  </div>
                </Stack>
              </Popover.Dropdown>
            </Popover>
          )}
          {error && (
            <Alert color="red" title={tr('搜尋未完成')}>
              {error}
            </Alert>
          )}
          {saveError && (
            <Alert color="red" title={tr('常用搜尋未更新')}>
              {saveError}
            </Alert>
          )}
          {!!result?.incomplete.length && (
            <Alert color="orange" title={tr('部分結果無法取得')}>
              {tr('以下專案離線或不完整：')}
              {result.incomplete.join('、')}
            </Alert>
          )}
        </Stack>
        <Group justify="space-between" gap="xs">
          <Text size="sm" c="dimmed">
            {query.trim() ? tr('搜尋結果') : tr('可搜尋的資料夾')}
          </Text>
          <Group gap="xs">
            {searchSpinning && <Loader size="xs" />}
            <Badge color="gray" variant="light">
              {busy ? tr('搜尋中…') : tr('{0} 個資料夾', result?.total ?? 0)}
            </Badge>
          </Group>
        </Group>
        <div className="search-results" aria-label={tr('搜尋結果')} aria-busy={busy}>
          {!error &&
            result?.hits.map((r) => (
              <button
                key={r.rowId}
                data-hit-id={r.rowId}
                className={hit?.rowId === r.rowId ? 'selected' : ''}
                aria-pressed={hit?.rowId === r.rowId}
                disabled={busy || saving}
                onMouseEnter={() => setHit(r)}
                onClick={() => open(r)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    open(r)
                  }
                }}
              >
                <strong>{r.name}</strong>
                <span className="search-projects">
                  {r.projects.map((p) => (
                    <em key={p.projectId}>
                      {projects.find((item) => item.projectId === p.projectId)?.project?.name}
                    </em>
                  ))}
                </span>
                <small>{r.path}</small>
                {!!r.matched.length && (
                  <small>
                    {tr('符合：')}
                    {r.matched
                      .map((key) =>
                        key === 'folder_name' ? tr('資料夾名稱') : key === 'path' ? tr('路徑') : key
                      )
                      .join('、')}
                  </small>
                )}
              </button>
            ))}
          {!busy && !error && !result?.hits.length && (
            <EmptyState
              icon="search"
              text={query.trim() ? tr('找不到符合的資料夾') : tr('目前沒有可搜尋的資料夾')}
              note={
                query.trim()
                  ? tr('試試較短的關鍵字，或切換搜尋範圍。')
                  : tr('先建立／連結專案，並確認資料夾已完成掃描。')
              }
            />
          )}
        </div>
        {(result?.total ?? 0) > 100 && (
          <Pagination
            total={Math.ceil(result!.total / 100)}
            value={page}
            onChange={setPage}
            disabled={busy}
            size="sm"
          />
        )}
        <div className="search-hint-bar">
          <Text size="xs" c="dimmed">
            {tr('↑↓ 選擇 · Enter／單擊 開啟 · Esc 關閉')}
          </Text>
        </div>
      </Stack>
    </Modal>
  )
}
