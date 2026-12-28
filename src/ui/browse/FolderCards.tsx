import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type MouseEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import type { FolderRow, Project, Request, Response } from '../../shared/model'

import { Card } from '../cells/Card'
import { ItemMoves, useMeasureOnMove } from '../common/moveItems'
import { t as tr, useLocale } from '../i18n'
import { KindBadge } from './folderKind'

type Act = (request: Request) => Promise<Response | undefined>

export type Gestures = (id: string) => {
  onClick: (e: MouseEvent) => void
  onDoubleClick: () => void
  onContextMenu: (e: MouseEvent) => void
  onKeyDown: (e: KeyboardEvent) => void
}

// R-501: a card draws again only when its folder, the project or `act` change; selecting, hovering or scrolling
// used to draw every card on the page several times. What a card reads on its own (play time, folder stats) still
// updates it through its own hooks.
const CardBody = memo(function CardBody({
  project,
  row,
  act,
}: {
  project: Project
  row: FolderRow
  act: Act
}) {
  return (
    <Card project={project} row={row} open={() => void act({ action: 'open', rowId: row.rowId })} />
  )
})

// R-778: the frame of a card too draws again only when something of its own changes.
const FolderCard = memo(function FolderCard({
  row,
  project,
  isSelected,
  isMarked,
  gestures,
  showPanelFor,
  act,
}: {
  row: FolderRow
  project: Project
  isSelected: boolean
  isMarked: boolean
  gestures: Gestures
  showPanelFor: (id: string) => void
  act: Act
}) {
  useLocale()
  return (
    <article
      data-row-id={row.rowId}
      className={'folder-card ' + (isSelected ? 'selected ' : '') + (isMarked ? 'marked' : '')}
      tabIndex={0}
      {...gestures(row.rowId)}
    >
      <KindBadge row={row} show={() => showPanelFor(row.rowId)} />
      <CardBody project={project} row={row} act={act} />
      {(row.error || !row.record || row.readonly) && (
        <small className="folder-state">
          {row.error ? tr('需要處理') : row.readonly ? tr('受保護') : tr('尚未建立資料')}
        </small>
      )}
    </article>
  )
})

const CARD_GAP = 18
const MIN_CARD_WIDTH = 150

// Keep the user's itemsPerRow target while space allows, stepping down one column at a time
// instead of jumping abruptly when the browse pane narrows.
export function fitCardColumns(width: number, itemsPerRow: number): number {
  const target = Math.max(1, Math.floor(itemsPerRow))
  if (width <= 0) return target
  const fit = Math.floor((width + CARD_GAP) / (MIN_CARD_WIDTH + CARD_GAP))
  return Math.max(1, Math.min(target, fit))
}

// The CARD grid: one card per folder, with its selection and multi-select marks, and a small state note.
// R-565: optional lightweight masonry packs cards into the shortest column left-to-right without changing card heights.
// Drawn again only when its props change: `gestures`, `showPanelFor` and `act` must stay the same functions (R-778).
export const FolderCards = memo(function FolderCards({
  rows,
  location,
  project,
  itemsPerRow,
  masonry = false,
  highlight,
  marked,
  gestures,
  showPanelFor,
  act,
}: {
  rows: FolderRow[]
  // The folder the cards are of.
  location: string
  project: Project
  itemsPerRow: number
  masonry?: boolean
  highlight?: string
  marked: string[]
  gestures: Gestures
  showPanelFor: (id: string) => void
  act: Act
}) {
  const container = useRef<HTMLDivElement>(null)
  const heights = useRef(new Map<string, number>())
  const [cols, setCols] = useState(() => Math.max(1, Math.floor(itemsPerRow)))
  const [layoutTick, setLayoutTick] = useState(0)
  const order = useMemo(() => rows.map((row) => row.rowId), [rows])

  // R-778: when the columns change, the card looked at keeps its place in the window: the selected one, else the
  // topmost. The same card is held until the user scrolls, so opening and closing a side comes back to the same spot.
  const held = useRef<{ id: string; scrollTop: number } | undefined>(undefined)
  const kept = useRef<{ id: string; top: number } | undefined>(undefined)
  const keepPlace = () => {
    const port = container.current?.closest<HTMLElement>('.browse-main')
    if (!port?.scrollTop) return
    const view = port.getBoundingClientRect()
    const heldId =
      held.current && Math.abs(held.current.scrollTop - port.scrollTop) < 2
        ? held.current.id
        : undefined
    const inView = Array.from(
      port.querySelectorAll<HTMLElement>('.folder-card[data-row-id]'),
      (node) => {
        const { top, height } = node.getBoundingClientRect()
        return { id: node.dataset.rowId!, top, middle: top + height / 2 }
      }
    ).filter((card) => card.middle >= view.top && card.middle <= view.bottom)
    kept.current =
      inView.find((card) => card.id === highlight) ??
      inView.find((card) => card.id === heldId) ??
      inView.sort((a, b) => a.top - b.top)[0]
    // The browser's own way of keeping a place may pick another card and pull against this one.
    port.style.overflowAnchor = 'none'
    window.setTimeout(() => port.style.removeProperty('overflow-anchor'), 100)
  }
  useLayoutEffect(() => {
    const { id, top } = kept.current ?? {}
    kept.current = undefined
    const node = id && container.current?.querySelector(`[data-row-id="${CSS.escape(id)}"]`)
    const port = container.current?.closest<HTMLElement>('.browse-main')
    if (!id || !node || !port) return
    port.scrollTop += node.getBoundingClientRect().top - top!
    held.current = { id, scrollTop: port.scrollTop }
  }, [cols, layoutTick])

  const measure = () => {
    const host = container.current
    if (!host) return
    const nextCols = fitCardColumns(host.clientWidth, itemsPerRow)
    let changed = false
    if (masonry) {
      for (const node of host.querySelectorAll<HTMLElement>('.folder-card[data-row-id]')) {
        const id = node.dataset.rowId!
        const h = node.offsetHeight
        if (h > 0 && Math.abs((heights.current.get(id) ?? 0) - h) > 2) {
          heights.current.set(id, h)
          changed = true
        }
      }
    }
    if (nextCols === cols && !changed) return
    keepPlace()
    setCols(nextCols)
    if (changed) setLayoutTick((n) => n + 1)
  }
  const latestMeasure = useRef(measure)
  latestMeasure.current = measure
  useMeasureOnMove(measure)

  useLayoutEffect(() => {
    const host = container.current
    if (!host) return
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        latestMeasure.current()
      })
    }
    latestMeasure.current()
    const observer = new ResizeObserver(schedule)
    observer.observe(host)
    if (masonry) {
      for (const node of host.querySelectorAll<HTMLElement>('.folder-card[data-row-id]')) {
        observer.observe(node)
      }
    }
    return () => {
      observer.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [masonry, itemsPerRow, rows])

  const columns = useMemo(() => {
    if (!masonry || cols <= 1) return null
    const buckets: FolderRow[][] = Array.from({ length: cols }, () => [])
    const colHeights = new Array<number>(cols).fill(0)
    for (const row of rows) {
      let best = 0
      for (let i = 1; i < cols; i++) {
        if (colHeights[i] < colHeights[best]) best = i
      }
      buckets[best].push(row)
      colHeights[best] += (heights.current.get(row.rowId) ?? 200) + 18
    }
    return buckets
  }, [masonry, cols, rows, layoutTick])

  const renderCard = (row: FolderRow) => (
    <FolderCard
      key={row.rowId}
      row={row}
      project={project}
      isSelected={highlight === row.rowId}
      isMarked={marked.includes(row.rowId)}
      gestures={gestures}
      showPanelFor={showPanelFor}
      act={act}
    />
  )
  const moves = <ItemMoves list={container} order={order} of={location} />

  if (columns) {
    return (
      <div
        ref={container}
        className="cards cards-masonry"
        style={{ '--columns': cols } as CSSProperties}
      >
        {moves}
        {columns.map((bucket, index) => (
          <div key={index} className="cards-masonry-col">
            {bucket.map(renderCard)}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div ref={container} className="cards" style={{ '--columns': cols } as CSSProperties}>
      {moves}
      {rows.map(renderCard)}
    </div>
  )
})
