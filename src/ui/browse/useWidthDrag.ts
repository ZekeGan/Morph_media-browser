import { type PointerEvent, useRef } from 'react'

import { moveItems } from '../common/moveItems'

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

const NO_COLOUR = 'rgba(0, 0, 0, 0)' // fixed: how the browser says there is none

// R-580: when a dragged pane gets narrower, the strip it leaves (its slot keeps its place until the drag ends) looks
// like more of the center pane: the center's background, with its toolbar line carried across.
export function matchCenterGap(slot: HTMLElement) {
  const center = document.querySelector<HTMLElement>('.center-pane')
  if (!center) return
  const top = slot.getBoundingClientRect().top
  const toolbar = center.querySelector<HTMLElement>(':scope > .workspace-toolbar')
  let background = 'transparent'
  for (let node: HTMLElement | null = center; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor
    if (color && color !== 'transparent' && color !== NO_COLOUR) {
      background = color
      break
    }
  }
  slot.style.setProperty('--gap-background', background)
  // Like the toolbar's own line, the top one is the bottom border of a box ending where the toolbar ends.
  slot.style.setProperty(
    '--gap-toolbar-bottom',
    toolbar ? toolbar.getBoundingClientRect().bottom - top + 'px' : '0px'
  )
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
        matchCenterGap(r.target)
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
    const slot = r.id === 'panel' ? r.target : undefined
    const finish = () => {
      if (slot) {
        // The slot takes the new width at once, while its width transition is still off (reading offsetWidth applies
        // it now); otherwise the slot would animate from the old width and cut the panel back to it meanwhile.
        if (r.live !== undefined) slot.style.setProperty('--panel-width', r.live + 'px')
        void slot.offsetWidth
        slot.dataset.resizing = 'false'
      } else r.target?.style.removeProperty('--col-' + r.id)
      if (r.live !== undefined) keep(r.id, r.live)
    }
    // R-782: the center is laid out once, here, and its items travel to their new places.
    const middle = slot?.parentElement?.querySelector<HTMLElement>(':scope > .center-pane')
    if (middle) moveItems(middle, finish)
    else finish()
  }
  return { resize, moveWidth, stopWidth }
}
