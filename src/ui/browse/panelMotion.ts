import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'

// How the details panel moves: sliding in and out, closing up from full width, or simply being there.
export function usePanelMotion(panelSlot: RefObject<HTMLDivElement | null>) {
  const [collapsing, setCollapsing] = useState(false)
  const [panelSlide, setPanelSlide] = useState<'in' | 'out'>()
  const instantFrame = useRef<number | undefined>(undefined)
  const collapseTimer = useRef<number | undefined>(undefined)
  const slideTimer = useRef<number | undefined>(undefined)
  const clearSlide = () => {
    if (slideTimer.current !== undefined) {
      window.clearTimeout(slideTimer.current)
      slideTimer.current = undefined
    }
    setPanelSlide(undefined)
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
      if (slideTimer.current !== undefined) window.clearTimeout(slideTimer.current)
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
  return {
    collapsing,
    panelSlide,
    setPanelSlide,
    slideTimer,
    clearSlide,
    clearCollapse,
    startCollapse,
    instantPanel,
  }
}

// Slides the panel when it is opened or closed, and keeps the focus out of a closed one.
export function usePanelSlide({
  motion,
  panelSlot,
  panelToggle,
  panelOpen,
  expanded,
  ready,
}: {
  motion: ReturnType<typeof usePanelMotion>
  panelSlot: RefObject<HTMLDivElement | null>
  panelToggle: RefObject<HTMLButtonElement | null>
  panelOpen: boolean
  expanded: boolean
  ready: boolean
}) {
  const { setPanelSlide, slideTimer } = motion
  const prevPanelOpen = useRef(panelOpen)
  useLayoutEffect(() => {
    const slot = panelSlot.current
    if (!slot) return
    if (!panelOpen && slot.contains(document.activeElement)) panelToggle.current?.focus()
    slot.inert = !panelOpen
    if (prevPanelOpen.current !== panelOpen) {
      prevPanelOpen.current = panelOpen
      if (slideTimer.current !== undefined) {
        window.clearTimeout(slideTimer.current)
        slideTimer.current = undefined
      }
      // R-602: slide the panel as a GPU-composited overlay during open/close, then dock side-by-side once settled
      // so the center card grid reflows at most once instead of every frame.
      if (
        !slot.dataset.instant &&
        !expanded &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        setPanelSlide(panelOpen ? 'in' : 'out')
        slideTimer.current = window.setTimeout(() => {
          slideTimer.current = undefined
          setPanelSlide(undefined)
        }, 200)
      } else {
        setPanelSlide(undefined)
      }
    }
  }, [panelOpen, expanded])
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
