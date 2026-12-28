import { Alert, Button, Group, Loader, Popover, Select, Text, Tooltip } from '@mantine/core'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type { OverviewEntry } from '../../shared/explorer'
import { visibleFile } from '../../shared/media'
import type { FolderRow, Project } from '../../shared/model'

import { useRefreshNonce } from '../browse/refresh'
import { EmptyState } from '../common/EmptyState'
import { Details } from '../common/Fold'
import { Icon } from '../common/icons'
import { useSteadyLoading } from '../common/loadingFeedback'
import { ItemMoves, useMeasureOnMove } from '../common/moveItems'
import { Segments } from '../common/Segments'
import { t as tr, useLocale } from '../i18n'
import { FileMenu } from '../media/FileMenu'
import { usePlayback } from '../media/Playback'

type Presentation = 'tiles' | 'groups' | 'list'

// The first files are on screen soon; the rest come in larger parts (the backend gives no more than 200 at a time) and
// are added to the list together, as every change lays the whole list out again (R-801).
const FIRST_FILES = 96
const MORE_FILES = 200
const ADD_EVERY_MS = 250

const fileKey = (entry: OverviewEntry) => entry.rowId + '/' + entry.id

const presentations = [
  { value: 'tiles', icon: 'image', label: '縮圖' },
  { value: 'groups', icon: 'layers', label: '分組' },
  { value: 'list', icon: 'list', label: '清單' },
] as const

export function FileOverview({
  toolbarTarget,
  scopeTarget,
  root,
  scope,
  presentation,
  busy,
  change,
  open,
  chooseRoot,
  rows,
  project,
}: {
  toolbarTarget: HTMLDivElement | null
  scopeTarget: HTMLDivElement | null
  root: FolderRow
  scope: 'current' | 'descendants'
  presentation: Presentation
  busy: boolean
  change: (scope: 'current' | 'descendants', presentation: Presentation) => void
  open: (entry: OverviewEntry) => void
  chooseRoot: (id: string) => void
  // Folders the listed files come from, to add music and videos to the play queue (R-295).
  rows: FolderRow[]
  project: Project
}) {
  const locale = useLocale()
  const [entries, setEntries] = useState<OverviewEntry[]>([])
  const [notices, setNotices] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const listSpinning = useSteadyLoading(loading)
  const reload = useRefreshNonce()
  const [filter, setFilter] = useState('all')
  const [view, setView] = useState({ top: 0, height: 500, width: 600 })
  const viewport = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let alive = true
    setEntries([])
    setNotices([])
    setLoading(true)
    viewport.current?.scrollTo(0, 0)
    let waiting: OverviewEntry[] = []
    let waitingNotices: string[] = []
    let timer: number | undefined
    const showWaiting = () => {
      window.clearTimeout(timer)
      timer = undefined
      const added = waiting
      const addedNotices = waitingNotices
      waiting = []
      waitingNotices = []
      if (added.length) setEntries((previous) => [...previous, ...added])
      if (addedNotices.length) {
        setNotices((previous) => [...new Set([...previous, ...addedNotices])].slice(0, 100))
      }
    }
    void (async () => {
      let cursor: string | undefined
      do {
        const response = await window.explorer.request({
          action: 'overview',
          rowId: root.rowId,
          scope,
          limit: cursor ? MORE_FILES : FIRST_FILES,
          cursor,
        })
        if (!alive) return
        if (!response.overview) throw new Error(tr('無法取得檔案總覽'))
        const result = response.overview
        waiting.push(...result.entries)
        waitingNotices.push(...result.notices)
        if (cursor) timer ??= window.setTimeout(showWaiting, ADD_EVERY_MS)
        else showWaiting()
        cursor = result.nextCursor
      } while (alive && cursor)
    })()
      .catch((reason) => {
        if (!alive) return
        showWaiting()
        setNotices((previous) => [...previous, String(reason)])
      })
      .finally(() => {
        if (!alive) return
        showWaiting()
        setLoading(false)
      })
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [root.rowId, root.path, scope, reload])
  const measure = () => {
    const element = viewport.current
    if (!element) return
    const { scrollTop: top, clientHeight: height, clientWidth: width } = element
    setView((previous) =>
      previous.top === top && previous.height === height && previous.width === width
        ? previous
        : { top, height, width }
    )
  }
  useMeasureOnMove(measure)
  useLayoutEffect(() => {
    if (!viewport.current) return
    const observer = new ResizeObserver(measure)
    observer.observe(viewport.current)
    measure()
    return () => observer.disconnect()
  }, [])
  const visibleEntries = useMemo(
    () =>
      entries.filter(
        (entry) =>
          visibleFile(entry) &&
          (filter === 'all' ||
            (filter === 'other'
              ? !['image', 'video', 'audio'].includes(entry.kind)
              : entry.kind === filter))
      ),
    [entries, filter]
  )
  // Ctrl/Shift+click marks music and videos; right-click adds the marked ones to the play queue in list order,
  // without interrupting what is playing (R-295). Escape clears the marks.
  const playback = usePlayback()
  const playable = (entry: OverviewEntry) => ['audio', 'video'].includes(entry.kind)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const pickAnchor = useRef<string | undefined>(undefined)
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  useEffect(() => setPicked(new Set()), [root.rowId, scope, filter])
  const pick = (entry: OverviewEntry, range: boolean) => {
    const id = fileKey(entry)
    const from = visibleEntries.findIndex((item) => fileKey(item) === pickAnchor.current)
    const to = visibleEntries.indexOf(entry)
    if (range && from >= 0) {
      setPicked(
        new Set(
          visibleEntries
            .slice(Math.min(from, to), Math.max(from, to) + 1)
            .filter(playable)
            .map(fileKey)
        )
      )
      return
    }
    pickAnchor.current = id
    setPicked((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const pickedFiles = visibleEntries.filter(
    (entry) => playable(entry) && picked.has(fileKey(entry))
  )
  const enqueue = () => {
    if (!playback) return
    for (const row of rows) {
      const group = pickedFiles.filter((entry) => entry.rowId === row.rowId)
      if (group.length) {
        playback.add(
          { row, project, entries: entries.filter((entry) => entry.rowId === row.rowId) },
          group
        )
      }
    }
    setPicked(new Set())
    setMenu(undefined)
  }
  const columns = presentation === 'list' ? 1 : Math.max(1, Math.floor((view.width - 20) / 160))
  const layout = useMemo(() => {
    const rows: {
      top: number
      height: number
      label?: string
      rowId?: string
      entries: OverviewEntry[]
    }[] = []
    let top = 0
    const append = (items: OverviewEntry[]) => {
      for (let index = 0; index < items.length; index += columns) {
        const height = presentation === 'list' ? 60 : 166
        rows.push({ top, height, entries: items.slice(index, index + columns) })
        top += height
      }
    }
    if (presentation === 'groups') {
      const groups = new Map<string, OverviewEntry[]>()
      for (const entry of visibleEntries) {
        const group = groups.get(entry.sourcePath) ?? []
        group.push(entry)
        groups.set(entry.sourcePath, group)
      }
      for (const [label, group] of groups) {
        rows.push({
          top,
          height: 58,
          label: label + ' · ' + tr('{0} 個檔案', group.length),
          rowId: group[0].rowId,
          entries: [],
        })
        top += 58
        append(group)
      }
    } else append(visibleEntries)
    return { rows, height: top, columns }
  }, [visibleEntries, columns, presentation, locale])
  // R-778: with another number of columns the file looked at keeps its place. The same file is held until the user
  // scrolls, so opening and closing a side comes back to the same spot.
  const shownLayout = useRef(layout)
  const held = useRef<{ key: string; top: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const last = shownLayout.current
    shownLayout.current = layout
    const element = viewport.current
    if (!element || last.columns === layout.columns || !view.top) return
    const first = last.rows.find(
      (row) => row.entries.length && row.top + row.height / 2 >= view.top
    )
    const key =
      held.current && Math.abs(held.current.top - view.top) < 2
        ? held.current.key
        : first && fileKey(first.entries[0])
    const rowOf = (rows: typeof layout.rows) =>
      rows.find((row) => row.entries.some((entry) => fileKey(entry) === key))
    const from = rowOf(last.rows)
    const to = rowOf(layout.rows)
    if (!key || !from || !to) return
    element.scrollTop = view.top + to.top - from.top
    held.current = { key, top: element.scrollTop }
    measure()
  }, [layout])
  const order = useMemo(() => visibleEntries.map(fileKey), [visibleEntries])
  const rendered = layout.rows.filter(
    (row) => row.top + row.height >= view.top - 250 && row.top <= view.top + view.height + 250
  )
  return (
    <div className="file-overview">
      {toolbarTarget &&
        createPortal(
          <>
            <Segments
              label={tr('檔案總覽展示方式')}
              show="icon"
              value={presentation}
              disabled={busy}
              onChange={(value) => change(scope, value)}
              options={presentations.map(({ value, icon, label }) => ({
                value,
                icon,
                label: tr(label),
              }))}
            />
            <Select
              size="xs"
              aria-label={tr('檔案類型')}
              value={filter}
              allowDeselect={false}
              onChange={(value) => setFilter(value ?? 'all')}
              data={[
                { value: 'all', label: tr('全部') },
                { value: 'image', label: tr('圖片') },
                { value: 'video', label: tr('影片') },
                { value: 'audio', label: tr('音樂') },
                { value: 'other', label: tr('其他') },
              ]}
            />
          </>,
          toolbarTarget
        )}
      {scopeTarget &&
        createPortal(
          <Popover position="bottom-end" withArrow shadow="md" width={240}>
            <Popover.Target>
              {/* R-578: on a narrow pane only the icon shows, so the scope is also a tooltip. */}
              <Tooltip label={scope === 'current' ? tr('目前資料夾') : tr('含子資料夾')} withArrow>
                <Button
                  className="scope-button"
                  size="xs"
                  variant="default"
                  aria-label={tr('檔案總覽範圍設定')}
                  leftSection={<Icon name="sliders" size={14} />}
                >
                  {scope === 'current' ? tr('目前資料夾') : tr('含子資料夾')}
                </Button>
              </Tooltip>
            </Popover.Target>
            <Popover.Dropdown>
              <Text size="xs" c="dimmed" mb={4}>
                {tr('列出哪些資料夾的檔案')}
              </Text>
              <Segments
                fullWidth
                label={tr('檔案總覽範圍')}
                value={scope}
                disabled={busy}
                onChange={(value) => change(value, presentation)}
                options={[
                  { value: 'current', label: tr('目前資料夾') },
                  { value: 'descendants', label: tr('包含子資料夾') },
                ]}
              />
            </Popover.Dropdown>
          </Popover>,
          scopeTarget
        )}
      <Group gap="xs" px="sm" py={4}>
        <Text size="xs" c="dimmed">
          {tr('已找到 {0} 個檔案', entries.length)} · {tr('目前已納入且允許瀏覽的範圍')}
        </Text>
        {listSpinning && <Loader size="xs" />}
      </Group>
      {!!notices.length && (
        <Alert color="orange" className="file-overview-notices">
          <Details summary={tr('部分內容未能列出')}>
            {notices.map((notice, index) => (
              <div key={index}>{tr(notice)}</div>
            ))}
          </Details>
        </Alert>
      )}
      <div
        className="file-overview-scroll"
        ref={viewport}
        onScroll={(event) => {
          // React may run the updater after the scroll handler has returned.
          const top = event.currentTarget.scrollTop
          setView((previous) => (previous.top === top ? previous : { ...previous, top }))
        }}
        role="region"
        aria-label={tr('檔案總覽')}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && picked.size) setPicked(new Set())
        }}
      >
        {!loading && !visibleEntries.length && !notices.length && (
          <EmptyState icon="file" text={tr('此範圍沒有可顯示的檔案')} />
        )}
        <div
          className="file-overview-canvas"
          ref={canvas}
          style={{ height: layout.height, position: 'relative' }}
        >
          {/* While the list is still arriving, files find their places without travelling. */}
          <ItemMoves
            list={canvas}
            order={order}
            of={root.rowId + scope + (loading ? entries.length : '')}
          />
          {rendered.map((row) => (
            <div
              key={row.top}
              className={
                'file-overview-row ' + (presentation === 'list' ? 'file-overview-list' : '')
              }
              style={{
                position: 'absolute',
                top: row.top,
                left: 0,
                right: 0,
                height: row.height,
                display: 'grid',
                gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                gap: 8,
              }}
            >
              {row.label ? (
                <button
                  type="button"
                  className="file-overview-group path"
                  data-move={'group/' + row.label}
                  title={tr('進入此資料夾')}
                  disabled={busy || !row.rowId || row.rowId === root.rowId}
                  onClick={() => row.rowId && chooseRoot(row.rowId)}
                >
                  {row.label}
                </button>
              ) : (
                row.entries.map((entry) => (
                  <button
                    type="button"
                    key={entry.rowId + '/' + entry.id}
                    data-move={fileKey(entry)}
                    className={'file-overview-item' + (picked.has(fileKey(entry)) ? ' picked' : '')}
                    title={entry.sourcePath + '/' + entry.name}
                    disabled={busy}
                    aria-pressed={
                      playback && playable(entry) ? picked.has(fileKey(entry)) : undefined
                    }
                    onClick={(event) => {
                      if (playback && playable(entry) && (event.ctrlKey || event.metaKey)) {
                        pick(entry, false)
                      } else if (playback && playable(entry) && event.shiftKey) pick(entry, true)
                      else open(entry)
                    }}
                    onContextMenu={(event) => {
                      if (!playback || !playable(entry)) return
                      event.preventDefault()
                      if (!picked.has(fileKey(entry))) {
                        pickAnchor.current = fileKey(entry)
                        setPicked(new Set([fileKey(entry)]))
                      }
                      const box = event.currentTarget.getBoundingClientRect()
                      setMenu({ x: event.clientX || box.left + 8, y: event.clientY || box.top + 8 })
                    }}
                  >
                    <span className="file-overview-thumb">
                      {entry.thumb ? (
                        <img
                          src={entry.thumb}
                          alt=""
                          loading="lazy"
                          onError={(event) => {
                            event.currentTarget.style.visibility = 'hidden'
                          }}
                        />
                      ) : (
                        <Icon
                          name={
                            entry.kind === 'video'
                              ? 'play'
                              : entry.kind === 'image'
                                ? 'image'
                                : entry.kind === 'audio'
                                  ? 'music'
                                  : 'file'
                          }
                          size={28}
                        />
                      )}
                    </span>
                    <span className="file-overview-name">{entry.name}</span>
                    <small className="path">{entry.sourcePath}</small>
                  </button>
                ))
              )}
            </div>
          ))}
        </div>
      </div>
      {menu && (
        <FileMenu
          x={menu.x}
          y={menu.y}
          count={pickedFiles.length}
          onClose={() => setMenu(undefined)}
          onAdd={pickedFiles.length ? enqueue : undefined}
        />
      )}
    </div>
  )
}
