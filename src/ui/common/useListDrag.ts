import { type DragEvent, useRef, useState } from 'react'

import { dropFrom, type Grabbed, grabbedAt } from './moveItems'

// R-480: drag a row by its grip to reorder a list. The row under the pointer shows a line on its top or bottom edge
// (whichever half the pointer is in) where the dragged row will land; nothing shows where dropping changes nothing.
// Used by the sort menu, the source language list and the play queue; the keyboard moves rows with Alt+↑／↓ on the
// grip instead (in the play queue on the row itself).
// R-788: while dragging nothing else moves. After the drop the rows travel to their new places, the dropped one from the
// pointer: the list spreads `list` (or takes `ref`), holds an <ItemMoves selector="[data-move]">, and every row has a
// `data-move` of its own. R-810: `onMove` has to show the new order at once and save it afterwards; otherwise the row is
// seen at its old place in between.
export function useListDrag<List extends HTMLElement = HTMLOListElement>(
  onMove: (from: number, to: number) => void,
  disabled = false
) {
  const ref = useRef<List>(null)
  // The row picked up: its `data-move` and where the pointer took it.
  const picked = useRef<{ key?: string; grabbed?: Grabbed }>({})
  const [drag, setDrag] = useState<number>()
  const [over, setOver] = useState<{ index: number; after: boolean }>()
  const reset = () => {
    setDrag(undefined)
    setOver(undefined)
  }
  // The slot the row would be inserted at (0 = before the first row), and the index it ends up at after the move.
  const slot = over ? over.index + (over.after ? 1 : 0) : undefined
  const target =
    slot === undefined || drag === undefined ? undefined : slot > drag ? slot - 1 : slot
  const mark = (index: number) =>
    over?.index === index && drag !== undefined && target !== drag
      ? over.after
        ? ' drop-after'
        : ' drop-before'
      : ''
  return {
    ref,
    // Spread on the <ol>: leaving the list clears the line.
    list: {
      ref,
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined)
      },
    },
    // Spread on each <li>; `className` is the extra classes the row needs.
    row: (index: number) => ({
      className: (drag === index ? ' dragging' : '') + mark(index),
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (drag === undefined) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const box = e.currentTarget.getBoundingClientRect()
        const after = e.clientY > box.top + box.height / 2
        if (over?.index !== index || over.after !== after) setOver({ index, after })
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        e.preventDefault()
        if (drag !== undefined && target !== undefined && target !== drag) {
          const { key, grabbed } = picked.current
          if (key) dropFrom(key, e, grabbed)
          onMove(drag, target)
        }
        reset()
      },
    }),
    // Spread on the grip button (inside the row, or the row itself). `isCentered`: the drag picture is not the
    // browser's but has its middle under the pointer, as in the layout editor's left panel.
    grip: (index: number, isCentered = false) => ({
      draggable: !disabled,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        e.dataTransfer.setData('text/plain', String(index))
        e.dataTransfer.effectAllowed = 'move'
        const row = e.currentTarget.closest<HTMLElement>('[data-move]')
        const grabbed = row && !isCentered ? grabbedAt(row, e) : undefined
        picked.current = { key: row?.dataset.move, grabbed }
        setDrag(index)
      },
      onDragEnd: reset,
    }),
  }
}
