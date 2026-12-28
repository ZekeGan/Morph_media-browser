import { type RefObject, useLayoutEffect, useState } from 'react'

// R-576: measures which cells in the layout editor canvas overflow their frame (including heavily cropped cover images)
// and computes the floating copy/delete toolbar coordinates for the selected cell.
export function useOverflowMeasure(containerRef: RefObject<HTMLDivElement | null>) {
  const [overflowing, setOverflowing] = useState<string[]>([])
  const [floatAt, setFloatAt] = useState<{ left: number; top: number }>()

  useLayoutEffect(() => {
    const canvas = containerRef.current
    if (!canvas) return
    let frame = 0
    const check = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    const observer = new ResizeObserver(check)
    for (const cell of canvas.querySelectorAll<HTMLElement>('.editor-cell')) observer.observe(cell)
    const images = [...canvas.querySelectorAll<HTMLImageElement>('.editor-cell img')]
    for (const image of images) image.addEventListener('load', check)
    canvas.addEventListener('transitionend', check)
    check()
    return () => {
      canvas.removeEventListener('transitionend', check)
      observer.disconnect()
      for (const image of images) image.removeEventListener('load', check)
      cancelAnimationFrame(frame)
    }

    function measure() {
      if (!canvas) return
      const cropped = (node: HTMLElement) => {
        if (!(node instanceof HTMLImageElement) || getComputedStyle(node).objectFit !== 'cover') {
          return false
        }
        if (!node.naturalWidth || !node.naturalHeight || !node.clientWidth || !node.clientHeight) {
          return false
        }
        const ratio =
          node.naturalWidth / node.naturalHeight / (node.clientWidth / node.clientHeight)
        return Math.abs(Math.log(ratio)) > Math.log(1.2)
      }
      const cut = (node: HTMLElement) => {
        // Words for screen readers only are clipped on purpose (R-772).
        if (node.matches('.cell-blur, .cell-blur-bg, .mantine-VisuallyHidden-root')) return false
        const style = getComputedStyle(node)
        return (
          cropped(node) ||
          (node.scrollWidth > node.clientWidth + 1 && /hidden|clip/.test(style.overflowX)) ||
          (node.scrollHeight > node.clientHeight + 1 && /hidden|clip/.test(style.overflowY))
        )
      }
      const ids = [...canvas.querySelectorAll<HTMLElement>('.editor-cell[data-cell-id]')]
        .filter(
          (cell) =>
            !cell.querySelector('.cell-grow-body') &&
            [cell, ...cell.querySelectorAll<HTMLElement>('*')].some(cut)
        )
        .map((cell) => cell.dataset.cellId!)
      setOverflowing((now) => (now.join() === ids.join() ? now : ids))
      const chosen = canvas.querySelector<HTMLElement>('.editor-cell.selected')
      let at: { left: number; top: number } | undefined
      if (chosen) {
        const box = canvas.getBoundingClientRect()
        const rect = chosen.getBoundingClientRect()
        const top = rect.top - box.top
        const above = top >= 32
        at = {
          left: Math.max(64, Math.round(rect.right - box.left - (above ? 0 : 4))),
          top: Math.round(above ? top - 30 : top + 4),
        }
      }
      setFloatAt((now) => (now?.left === at?.left && now?.top === at?.top ? now : at))
    }
  })

  return { overflowing, floatAt }
}
