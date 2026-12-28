import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { endSlide, isReducedMotion, slidePane } from '../common/moveItems'
import { matchCenterGap } from './useWidthDrag'

// How the details panel moves: closing up from full width, or simply being there. Its sliding in and out never draws
// the workspace again (R-778).
export function usePanelMotion(panelSlot: RefObject<HTMLDivElement | null>) {
  const [collapsing, setCollapsing] = useState(false)
  const instantFrame = useRef<number | undefined>(undefined)
  const collapseTimer = useRef<number | undefined>(undefined)
  const clearSlide = () => {
    if (panelSlot.current) endSlide(panelSlot.current)
  }
  const clearCollapse = () => {
    if (collapseTimer.current !== undefined) {
      window.clearTimeout(collapseTimer.current)
      collapseTimer.current = undefined
    }
    setCollapsing(false)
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
      if (collapseTimer.current !== undefined) window.clearTimeout(collapseTimer.current)
    },
    []
  )
  const startCollapse = () => {
    setCollapsing(true)
    if (collapseTimer.current !== undefined) window.clearTimeout(collapseTimer.current)
    collapseTimer.current = window.setTimeout(() => {
      collapseTimer.current = undefined
      setCollapsing(false)
    }, 240)
  }
  return { collapsing, clearSlide, clearCollapse, startCollapse, instantPanel }
}

// Slides the panel when it is opened or closed, and keeps the focus out of a closed one.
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
  const goneTimer = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    const slot = panelSlot.current
    if (!slot) return
    if (prevPanelOpen.current !== panelOpen) {
      prevPanelOpen.current = panelOpen
      window.clearTimeout(goneTimer.current)
      const pane = slot.querySelector<HTMLElement>(':scope > .folder-panel')
      const middle = centerPane.current
      // R-602, R-778: the panel slides over the center pane or away from its place; the center is laid out once,
      // when the panel has stopped, and its items move to their new places.
      if (pane && middle && !slot.dataset.instant && !expanded && !isReducedMotion()) {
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
        if (!panelOpen) panelGone.current()
      }
    }
    if (!panelOpen && slot.contains(document.activeElement)) panelToggle.current?.focus()
    slot.inert = !panelOpen
  }, [panelOpen, expanded])
  useLayoutEffect(() => {
    const slot = panelSlot.current
    return () => {
      if (slot) endSlide(slot)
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
