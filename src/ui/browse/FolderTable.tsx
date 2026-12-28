import {
  type Dispatch,
  HTMLAttributes,
  MutableRefObject,
  SetStateAction,
  useLayoutEffect,
  useMemo,
  useRef,
} from 'react'

import { headerSort, type SortKey } from '../../shared/browse'
import type { BrowseState } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'

import { Icon } from '../common/icons'
import { EASE, MOTION } from '../common/motion'
import { isReducedMotion, ItemMoves } from '../common/moveItems'
import { yesNo } from '../editor/fieldTypes'
import { BoundaryFlag } from '../game/BoundaryFlag'
import { formatPlayValue } from '../game/playtime'
import { t as tr } from '../i18n'
import { KindIcon } from './folderKind'

// A header's sort mark: the arrow, numbered when there is more than one key (1↓, 2↑).
const sortMark = (keys: SortKey[], id: string) => {
  const at = keys.findIndex((k) => k.field === id)
  if (at < 0) return ''
  return ' ' + (keys.length > 1 ? at + 1 : '') + (keys[at].asc ? '↑' : '↓')
}

// R-761: 層級 and number fields (ratings) line up on the right. A column counts when every value it has is a number.
function isNumberColumn(
  id: string,
  rows: FolderRow[],
  valueOf: (row: FolderRow, columnId: string) => unknown
) {
  if (id === 'depth') return true
  if (id === 'name' || id === 'path' || id.startsWith('@')) return false
  const values = rows.map((row) => valueOf(row, id)).filter((value) => (value ?? '') !== '')
  return values.length > 0 && values.every((value) => typeof value === 'number')
}

// The folders TABLE view: sortable, draggable and resizable columns, one row per folder.
export function FolderTable({
  columns,
  rows,
  location,
  sort,
  setSort,
  browse,
  busy,
  dragColumn,
  draggingColumn,
  valueOf,
  labelsOf,
  setDragColumn,
  columnDrop,
  setColumnDrop,
  droppedColumn,
  reorderColumn,
  endColumnDrag,
  persist,
  state,
  resize,
  moveWidth,
  stopWidth,
  highlight,
  marked,
  gestures,
  panelOpen,
  showPanelFor,
}: {
  columns: { id: string; label: string }[]
  rows: FolderRow[]
  // The folder the rows are of.
  location: string
  // R-467: the sort keys shared with the toolbar's sort button.
  sort: SortKey[]
  setSort: (keys: SortKey[]) => void
  browse: BrowseState
  busy: boolean
  dragColumn: string
  // The column being dragged, read at once (state may lag one render behind dragover).
  draggingColumn: () => string
  // A row's value in a column (a field, or a card component's fallback chain).
  valueOf: (row: FolderRow, columnId: string) => unknown
  // A yes/no column's own wording (R-234).
  labelsOf: (columnId: string) => { trueLabel?: string; falseLabel?: string } | undefined
  setDragColumn: (id: string) => void
  columnDrop?: { id: string; after: boolean }
  setColumnDrop: Dispatch<SetStateAction<{ id: string; after: boolean } | undefined>>
  droppedColumn: string
  reorderColumn: (source: string, target: string, after: boolean) => void
  endColumnDrag: () => void
  persist: (next: BrowseState) => void
  state: MutableRefObject<BrowseState>
  resize: MutableRefObject<{ id: string; start: number; width: number } | undefined>
  moveWidth: (event: React.PointerEvent) => void
  stopWidth: () => void
  highlight?: string
  marked: string[]
  gestures: (id: string) => HTMLAttributes<HTMLElement>
  panelOpen: boolean
  showPanelFor: (id: string) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const table = useRef<HTMLTableElement>(null)
  const rowOrder = useMemo(() => rows.map((row) => row.rowId), [rows])
  const seen = useRef({ order: '', lefts: new Map<string, number>() })
  const order = columns.map((c) => c.id).join('|')
  const numberColumns = new Set(
    columns.filter((c) => isNumberColumn(c.id, rows, valueOf)).map((c) => c.id)
  )
  // When the column order changes, slide each moved column from where it was to where it now is.
  useLayoutEffect(() => {
    const head = table.current?.tHead?.rows[0]
    if (!head || !table.current) return
    const lefts = new Map(
      Array.from(head.cells).map((cell) => [cell.dataset.columnId ?? '', cell.offsetLeft])
    )
    const previous = seen.current
    seen.current = { order, lefts }
    if (!previous.order || previous.order === order || isReducedMotion()) return
    const rows = [head, ...Array.from(table.current.tBodies[0]?.rows ?? [])]
    Array.from(head.cells).forEach((cell, index) => {
      const id = cell.dataset.columnId ?? ''
      const shift = (previous.lefts.get(id) ?? lefts.get(id)!) - lefts.get(id)!
      if (!shift) return
      for (const row of rows) {
        row.cells[index]?.animate(
          [{ transform: `translateX(${shift}px)` }, { transform: 'none' }],
          { duration: MOTION, easing: EASE }
        )
      }
    })
  })
  return (
    <div className="table-scroll" ref={box}>
      <ItemMoves list={box} order={rowOrder} of={location} selector="tbody tr" />
      <table className="folder-table" ref={table}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.id}
                data-column-id={c.id}
                className={[
                  columnDrop?.id === c.id
                    ? columnDrop.after
                      ? 'column-insert-after'
                      : 'column-insert-before'
                    : '',
                  dragColumn === c.id ? 'column-dragging' : '',
                  droppedColumn === c.id ? 'column-dropped' : '',
                  numberColumns.has(c.id) ? 'numeric' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-sort={
                  sort[0]?.field === c.id ? (sort[0].asc ? 'ascending' : 'descending') : 'none'
                }
                // R-500: --col-<id> on the table holds the width while its resizer is dragged.
                style={{
                  width: `var(--col-${c.id}, ${browse.widths[c.id] ?? 180}px)`,
                  minWidth: `var(--col-${c.id}, ${browse.widths[c.id] ?? 180}px)`,
                }}
                onDragOver={(e) => {
                  if (!busy && draggingColumn() && draggingColumn() !== c.id) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    const rect = e.currentTarget.getBoundingClientRect()
                    const after = e.clientX >= rect.left + rect.width / 2
                    setColumnDrop((previous) =>
                      previous?.id === c.id && previous.after === after
                        ? previous
                        : { id: c.id, after }
                    )
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  const rect = e.currentTarget.getBoundingClientRect()
                  reorderColumn(
                    e.dataTransfer.getData('application/x-media-viewer-column'),
                    c.id,
                    e.clientX >= rect.left + rect.width / 2
                  )
                  endColumnDrag()
                }}
              >
                <button
                  className="column-head"
                  disabled={busy}
                  draggable={!busy}
                  title={tr(
                    '點擊只依此欄排序，Shift+點擊加入排序條件；拖曳調整欄位順序（Alt+←／→）'
                  )}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-media-viewer-column', c.id)
                    e.dataTransfer.effectAllowed = 'move'
                    setDragColumn(c.id)
                  }}
                  onDragEnd={endColumnDrag}
                  data-alt-arrows
                  onKeyDown={(e) => {
                    if (e.altKey && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                      e.preventDefault()
                      const index = columns.findIndex((column) => column.id === c.id)
                      const next = columns[index + (e.key === 'ArrowLeft' ? -1 : 1)]
                      if (next) reorderColumn(c.id, next.id, e.key === 'ArrowRight')
                    }
                  }}
                  onClick={(e) => setSort(headerSort(sort, c.id, e.shiftKey))}
                >
                  {c.label}
                  {sortMark(sort, c.id)}
                </button>
                {c.id !== 'name' && (
                  <button
                    type="button"
                    className="column-hide"
                    disabled={busy}
                    aria-label={tr('隱藏此欄')}
                    title={tr('隱藏此欄')}
                    onClick={() =>
                      persist({
                        ...state.current,
                        hiddenColumns: [...new Set([...(state.current.hiddenColumns ?? []), c.id])],
                      })
                    }
                  >
                    <Icon name="eye-off" size={13} />
                  </button>
                )}
                <span
                  className="column-resizer"
                  role="separator"
                  aria-label={tr('調整 ') + c.label + tr(' 欄寬')}
                  onPointerDown={(e) => {
                    e.preventDefault()
                    resize.current = {
                      id: c.id,
                      start: e.clientX,
                      width: browse.widths[c.id] ?? 180,
                    }
                    e.currentTarget.setPointerCapture(e.pointerId)
                  }}
                  onPointerMove={moveWidth}
                  onPointerUp={stopWidth}
                  onPointerCancel={stopWidth}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.rowId}
              data-row-id={r.rowId}
              className={
                (highlight === r.rowId ? 'selected ' : '') +
                (marked.includes(r.rowId) ? 'marked' : '')
              }
              tabIndex={0}
              {...gestures(r.rowId)}
            >
              {columns.map((c) => (
                <td
                  key={c.id}
                  style={{ maxWidth: `var(--col-${c.id}, ${browse.widths[c.id] ?? 180}px)` }}
                  title={c.id === 'path' ? r.path : undefined}
                  className={
                    c.id === 'path' ? 'table-path' : numberColumns.has(c.id) ? 'numeric' : undefined
                  }
                >
                  {c.id === 'name' ? (
                    <>
                      <KindIcon row={r} size={15} />
                      {r.name}
                      {!r.record ? ' ⚠' : r.boundary ? <BoundaryFlag /> : null}
                      {!panelOpen && (
                        <button
                          type="button"
                          className="row-info"
                          aria-label={tr('顯示資料夾內容')}
                          title={tr('顯示資料夾內容')}
                          onClick={(e) => {
                            e.stopPropagation()
                            showPanelFor(r.rowId)
                          }}
                        >
                          <Icon name="panel-right" size={14} />
                        </button>
                      )}
                    </>
                  ) : c.id === 'path' ? (
                    // R-761: the cell cuts at the start (CSS) so the end, where rows differ, stays readable.
                    <bdi dir="ltr">{r.path}</bdi>
                  ) : c.id === 'depth' ? (
                    r.depth
                  ) : c.id.startsWith('@') ? (
                    formatPlayValue(c.id, valueOf(r, c.id))
                  ) : Array.isArray(valueOf(r, c.id)) ? (
                    (valueOf(r, c.id) as unknown[]).join(', ')
                  ) : typeof valueOf(r, c.id) === 'boolean' ? (
                    yesNo(valueOf(r, c.id) as boolean, labelsOf(c.id))
                  ) : (
                    String(valueOf(r, c.id) ?? '')
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
