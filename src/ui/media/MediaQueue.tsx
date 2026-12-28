import { Tooltip } from '@mantine/core'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { mediaIdentity } from '../../shared/media'
import { queueRows, type ShownPages } from '../../shared/reader'

import { t as tr } from '../i18n'
import { MediaThumb } from './MediaThumb'
import { QueueViewSwitch } from './QueueViewSwitch'

// Row heights of the virtual list; media-workspace.css draws the rows to fit them.
const GRID_ROW = 188
const PAGE_ROW = 30
const FILE_ROW = 64

// R-747: pictures and manga pages are a grid of two columns with their page numbers, or one line each (number and
// name). Pages the reader shows together stand in one frame. Other files are a plain list.
export function MediaQueue({
  entries,
  selected,
  choose,
  loading,
  pages,
  shown,
  view,
  changeView,
  priorityCover,
  fallbackCover,
}: {
  entries: MediaEntry[]
  selected: string
  choose: (file: MediaEntry) => void
  loading: boolean
  // Pictures and manga pages: page numbers, and the switch between grid and list.
  pages: boolean
  // How the reader puts the pages on screen: which ones together, and from which side.
  shown?: ShownPages
  view: 'list' | 'images'
  changeView: (view: 'list' | 'images') => void
  priorityCover?: string
  fallbackCover?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ top: 0, height: 600 })
  const grid = pages && view === 'images'
  const height = grid ? GRID_ROW : pages ? PAGE_ROW : FILE_ROW
  const rows = useMemo(
    () => queueRows(entries.length, grid ? 2 : 1, grid ? shown?.groups : undefined),
    [entries.length, grid, shown?.groups]
  )
  const position = entries.findIndex((entry) => mediaIdentity(entry) === selected)
  // Both pages of a spread are on screen, whichever of them is the selected one.
  const onScreen = shown?.groups?.find((group) => group.includes(position)) ?? [position]
  const currentRow = rows.findIndex((row) => row.includes(position))
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    const observer = new ResizeObserver(() =>
      setViewport((value) => ({ ...value, height: node.clientHeight }))
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const node = root.current
    if (!node || currentRow < 0) return
    const top = currentRow * height
    if (top < node.scrollTop || top + height > node.scrollTop + node.clientHeight) {
      node.scrollTop = Math.max(0, top - node.clientHeight / 2)
    }
    setViewport((value) => ({ ...value, top: node.scrollTop }))
  }, [currentRow, height, rows.length])
  const first = Math.max(0, Math.floor(viewport.top / height) - 3)
  const last = Math.min(rows.length, Math.ceil((viewport.top + viewport.height) / height) + 3)
  const place = onScreen.map((index) => index + 1).join('–')
  return (
    <aside
      className={'media-queue' + (grid ? ' media-queue-grid' : pages ? ' media-queue-pages' : '')}
      aria-label={tr('媒體佇列')}
    >
      <header>
        <strong>
          {position < 0
            ? tr('共 {0} 項', entries.length)
            : pages
              ? tr('第 {0} 頁 / 共 {1} 頁', place, entries.length)
              : tr('第 {0} 個 / 共 {1} 個', place, entries.length)}
          {loading ? '…' : ''}
        </strong>
        {pages && <QueueViewSwitch view={view} change={changeView} />}
      </header>
      <div
        ref={root}
        className="media-queue-scroll"
        onScroll={(event) => {
          const top = event.currentTarget.scrollTop
          setViewport((value) => ({ ...value, top }))
        }}
      >
        <div style={{ height: rows.length * height, position: 'relative' }}>
          {rows.slice(first, last).map((row, offset) => (
            <div
              key={row[0]}
              className={
                'media-queue-row' +
                (grid && shown?.groups ? ' together' : '') +
                (grid && shown?.rtl ? ' rtl' : '') +
                (row.some((index) => onScreen.includes(index)) ? ' current' : '')
              }
              style={{ top: (first + offset) * height, height }}
            >
              {row.map((index) => {
                const entry = entries[index]
                const id = mediaIdentity(entry)
                return (
                  <Tooltip
                    key={id}
                    zIndex="var(--layer-viewer-menu)"
                    label={entry.name}
                    disabled={!grid}
                    events={{ hover: true, focus: true, touch: false }}
                  >
                    <button
                      className={onScreen.includes(index) ? 'active' : ''}
                      title={grid ? undefined : entry.name}
                      aria-label={entry.name}
                      aria-current={id === selected ? 'true' : undefined}
                      onClick={() => choose(entry)}
                    >
                      {(grid || !pages) && (
                        <div className="media-queue-preview">
                          <MediaThumb
                            entry={entry}
                            priorityCover={priorityCover}
                            fallbackCover={fallbackCover}
                          />
                        </div>
                      )}
                      {pages && <small>{index + 1}</small>}
                      {!grid && <span>{entry.name}</span>}
                    </button>
                  </Tooltip>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </aside>
  )
}
