import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

import { EASE, MOTION } from '../common/motion'
import { endSlide, isReducedMotion, moveItems, slidePane } from '../common/moveItems'
import { matchCenterGap } from './useWidthDrag'

// Where the full-width panel lies: over the whole workspace, with only its place at the side in view, or out of the
// window. The header is as wide as what is in view, so its buttons stay at the edge of the window.
const PLACES = {
  full: { transform: 'translateX(0px)', width: 'calc(100% + 1px)' },
  side: {
    transform: 'translateX(calc(100% - var(--panel-rest)))',
    width: 'calc(var(--panel-rest) + 1px)',
  },
  away: { transform: 'translateX(100%)', width: 'calc(100% + 1px)' },
}

interface Unfold {
  animations: Animation[]
  timer: number
}

const unfolds = new WeakMap<HTMLElement, Unfold>()

const stopUnfold = (slot: HTMLElement, { animations, timer }: Unfold) => {
  unfolds.delete(slot)
  window.clearTimeout(timer)
  for (const animation of animations) animation.cancel()
  delete slot.dataset.unfolding
}

function endUnfold(slot: HTMLElement) {
  const run = unfolds.get(slot)
  if (run) stopUnfold(slot, run)
}

// R-819: the panel grows from the side over the whole workspace, or goes back from there. All the way it is laid out
// at full width (`data-unfolding`) and only travels; its content is laid out for the side once, at the end.
function unfoldPane(
  slot: HTMLElement,
  pane: HTMLElement,
  start: keyof typeof PLACES,
  end: keyof typeof PLACES,
  done?: () => void
) {
  const header = pane.querySelector<HTMLElement>(':scope > .folder-panel-header')
  const previous = unfolds.get(slot)
  // Turned round half way: on from where it is.
  const from = previous
    ? {
        transform: getComputedStyle(pane).transform,
        width: header ? getComputedStyle(header).width : '',
      }
    : PLACES[start]
  if (previous) stopUnfold(slot, previous)
  slot.dataset.unfolding = 'true'
  const timing = { duration: MOTION, easing: EASE, fill: 'forwards' } as const
  const animations = [
    pane.animate({ transform: [from.transform, PLACES[end].transform] }, timing),
    ...(header ? [header.animate({ width: [from.width, PLACES[end].width] }, timing)] : []),
  ]
  const settle = () => {
    if (unfolds.get(slot) !== run) return
    if (end === 'side') moveItems(pane, () => stopUnfold(slot, run))
    else stopUnfold(slot, run)
    done?.()
  }
  // The timer is for a window nobody sees, where animations do not end.
  const run: Unfold = { animations, timer: window.setTimeout(settle, MOTION * 3) }
  unfolds.set(slot, run)
  animations[0].onfinish = settle
}

// Puts the details panel where it belongs at once. Its ways never draw the workspace again (R-778).
export function usePanelMotion(panelSlot: RefObject<HTMLDivElement | null>) {
  const instantFrame = useRef<number | undefined>(undefined)
  const clearSlide = () => {
    if (!panelSlot.current) return
    endSlide(panelSlot.current)
    endUnfold(panelSlot.current)
  }
  const instantPanel = () => {
    const slot = panelSlot.current
    if (!slot) return
    slot.dataset.instant = 'true'
    if (instantFrame.current !== undefined) cancelAnimationFrame(instantFrame.current)
    instantFrame.current = requestAnimationFrame(() => {
      instantFrame.current = requestAnimationFrame(() => {
        instantFrame.current = undefined
        delete panelSlot.current?.dataset.instant
      })
    })
  }
  useEffect(
    () => () => {
      if (instantFrame.current !== undefined) cancelAnimationFrame(instantFrame.current)
    },
    []
  )
  return { clearSlide, instantPanel }
}

// Slides the panel when it is opened, closed, enlarged or put back, and keeps the focus out of a closed one.
export function usePanelSlide({
  panelSlot,
  panelToggle,
  centerPane,
  panelGone,
  panelOpen,
  expanded,
  ready,
}: {
  panelSlot: RefObject<HTMLDivElement | null>
  panelToggle: RefObject<HTMLButtonElement | null>
  centerPane: RefObject<HTMLElement | null>
  // Takes the content of a closed panel away.
  panelGone: RefObject<() => void>
  panelOpen: boolean
  expanded: boolean
  ready: boolean
}) {
  const prevPanelOpen = useRef(panelOpen)
  const prevExpanded = useRef(expanded)
  const goneTimer = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    const slot = panelSlot.current
    if (!slot) return
    const wasOpen = prevPanelOpen.current
    const wasExpanded = prevExpanded.current
    if (wasOpen !== panelOpen || wasExpanded !== expanded) {
      prevPanelOpen.current = panelOpen
      prevExpanded.current = expanded
      window.clearTimeout(goneTimer.current)
      const pane = slot.querySelector<HTMLElement>(':scope > .folder-panel')
      const middle = centerPane.current
      const isFull = expanded || wasExpanded || unfolds.has(slot)
      if (isFull && pane && !slot.dataset.instant && !isReducedMotion()) {
        endSlide(slot)
        const start = wasExpanded ? 'full' : wasOpen ? 'side' : 'away'
        const end = expanded ? 'full' : panelOpen ? 'side' : 'away'
        unfoldPane(slot, pane, start, end, () => {
          if (!panelOpen) goneTimer.current = window.setTimeout(() => panelGone.current(), 32)
        })
      }
      // R-602, R-778: the panel slides over the center pane or away from its place; the center is laid out once,
      // when the panel has stopped, and its items move to their new places.
      else if (pane && middle && !slot.dataset.instant && !isFull && !isReducedMotion()) {
        slidePane({
          slot,
          pane,
          side: 'right',
          open: panelOpen,
          middle,
          // Taking the content away can take a while; by then the items are already moving.
          done: () => {
            if (!panelOpen) goneTimer.current = window.setTimeout(() => panelGone.current(), 32)
          },
        })
        if (slot.dataset.sliding === 'docked') matchCenterGap(slot)
      } else {
        endSlide(slot)
        endUnfold(slot)
        if (!panelOpen) panelGone.current()
      }
    }
    if (!panelOpen && slot.contains(document.activeElement)) panelToggle.current?.focus()
    slot.inert = !panelOpen
  }, [panelOpen, expanded])
  useLayoutEffect(() => {
    const slot = panelSlot.current
    return () => {
      if (slot) {
        endSlide(slot)
        endUnfold(slot)
      }
      window.clearTimeout(goneTimer.current)
    }
  }, [])
  // R-379: the panel a project opens with is simply there. The workspace is built anew for each project and its
  // saved folder arrives a moment later, so the panel used to slide shut and open again on every project change.
  // Only opening or closing it afterwards slides.
  useLayoutEffect(() => {
    if (panelSlot.current) panelSlot.current.dataset.instant = 'true'
  }, [])
  useEffect(() => {
    if (!ready) return
    const timer = setTimeout(() => delete panelSlot.current?.dataset.instant, 600)
    return () => clearTimeout(timer)
  }, [ready])
}
