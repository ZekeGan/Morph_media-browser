import { type PointerEvent, useRef } from 'react'

// A width being dragged: the right panel ('panel') or a table column (its id). R-500: while dragging, the width is
// written straight to the page once per frame (the panel's --panel-drag, the table's --col-<id>); nothing renders
// again until the drag ends, when `keep` gets the final width once.
export interface WidthDrag {
  id: string
  start: number
  width: number
  // The width being dragged to, the element it is written to, and the frame waiting to write it.
  live?: number
  target?: HTMLElement | null
  frame?: number
  // The widest the panel may get: the 65% of the workspace its slot is limited to.
  max?: number
}

// R-243: the drag of the right panel's and the table columns' widths, apart from the browse view.
// R-579: while the right panel is dragged it lies over the center pane (its slot keeps its place), so the center is
// not laid out again until the drag ends; only the panel follows the pointer.
export function useWidthDrag(keep: (id: string, width: number) => void) {
  const resize = useRef<WidthDrag | undefined>(undefined)
  const moveWidth = (e: PointerEvent) => {
    const r = resize.current
    if (!r) return
    if (r.target === undefined) {
      r.target = (e.currentTarget as HTMLElement).closest<HTMLElement>(
        r.id === 'panel' ? '.content-panel-slot' : 'table'
      )
      if (r.target && r.id === 'panel') {
        r.max = (r.target.parentElement?.clientWidth ?? Infinity) * 0.65 - 5
        r.target.style.setProperty('--panel-drag', r.width + 'px')
        r.target.dataset.resizing = 'true'
      }
    }
    r.live =
      r.id === 'panel'
        ? Math.round(
            Math.max(280, Math.min(1000, r.max ?? Infinity, r.width + r.start - e.clientX))
          )
        : Math.round(Math.max(80, Math.min(1000, r.width + e.clientX - r.start)))
    r.frame ??= requestAnimationFrame(() => {
      r.frame = undefined
      if (r.live !== undefined) {
        r.target?.style.setProperty(
          r.id === 'panel' ? '--panel-drag' : '--col-' + r.id,
          r.live + 'px'
        )
      }
    })
  }
  const stopWidth = () => {
    const r = resize.current
    resize.current = undefined
    if (!r) return
    if (r.frame !== undefined) cancelAnimationFrame(r.frame)
    if (r.target) {
      if (r.id === 'panel') {
        // The slot takes the new width at once, while its width transition is still off (reading offsetWidth applies
        // it now); otherwise the slot would animate from the old width and cut the panel back to it meanwhile.
        if (r.live !== undefined) r.target.style.setProperty('--panel-width', r.live + 'px')
        void r.target.offsetWidth
        r.target.dataset.resizing = 'false'
      } else r.target.style.removeProperty('--col-' + r.id)
    }
    if (r.live !== undefined) keep(r.id, r.live)
  }
  return { resize, moveWidth, stopWidth }
}
