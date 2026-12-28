import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { viewerImageUrl } from '../../shared/mediaUrl'

import { releaseImageNode } from '../common/memoryTrim'
import { EASE, MOTION } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'
import { useWheel } from '../common/readerInput'
import { t as tr } from '../i18n'
import { useGlide, webtoonStride } from './ReaderGlide'

// R-256: webtoon reading. Every page in one column without gaps, as wide as the chosen share of the window; the page
// number is the page under the middle of the window. Pages around the current one load ahead of the reader (R-375),
// the rest as they come near (the browser's lazy loading); pages keep their place while pages above them load
// (scroll anchoring).
export interface WebtoonHandle {
  // Scroll so this page starts at the top of the window.
  toPage(index: number): void
  // Slides most of a window down (1) or up (-1); false once it has rested at that end and the key is pressed again.
  screen(direction: 1 | -1, held: boolean): boolean
  edge(end: boolean): void
  // R-794: the next change of width (from a button or a key) travels instead of jumping.
  travel(): void
}

export const WEBTOON_MIN = 10
export const WEBTOON_MAX = 100

export const clampWidth = (value: number) =>
  Math.round(Math.min(WEBTOON_MAX, Math.max(WEBTOON_MIN, value)))

// The width used for a book that has none of its own: the last one chosen on this computer.
const widthKey = 'morph.webtoonWidth'

export function lastWebtoonWidth() {
  try {
    const value = Number(localStorage.getItem(widthKey))
    return value ? clampWidth(value) : 60
  } catch {
    return 60
  }
}

export function rememberWebtoonWidth(value: number) {
  try {
    localStorage.setItem(widthKey, String(clampWidth(value)))
  } catch {}
}

// A book probably is a webtoon when one of its first pages is much taller than wide.
export const looksLikeWebtoon = (sizes: { width: number; height: number }[]) =>
  sizes.some((size) => size.width > 0 && size.height > size.width * 2.5)

export const Webtoon = forwardRef<
  WebtoonHandle,
  {
    images: MediaEntry[]
    start: number
    width: number
    onPage: (index: number) => void
    onWidth: (value: number) => void
    // R-414: the window reached (true) or left (false) the bottom of the last page.
    onEnd?: (atEnd: boolean) => void
  }
>(function Webtoon({ images, start, width, onPage, onWidth, onEnd }, handle) {
  const scroller = useRef<HTMLDivElement>(null)
  const glide = useGlide(scroller)
  const pages = useRef<(HTMLImageElement | null)[]>([])
  const current = useRef(start)
  const frame = useRef(0)
  const atEnd = useRef(false)
  const stickBottom = useRef(false)
  const lastTop = useRef(0)
  const anchor = useRef<{ index: number; ratio: number } | undefined>(undefined)
  const toPage = (index: number) => {
    const element = scroller.current
    const page = pages.current[index]
    if (!element || !page) return
    stickBottom.current = false
    glide.reset()
    element.scrollTop = page.offsetTop
    current.current = index
    onPage(index)
  }
  const travelling = useRef(false)
  // How wide a page looked before the new width was laid out, while a travel is wanted.
  const seen = useRef<number | undefined>(undefined)
  const travels = useRef<Animation[]>([])
  useImperativeHandle(handle, () => ({
    toPage,
    travel() {
      travelling.current = !isReducedMotion()
    },
    screen(direction, held) {
      const element = scroller.current
      if (!element) return false
      stickBottom.current = false
      return (
        glide.move(direction, held, webtoonStride(element.clientHeight)) || held || !glide.rested()
      )
    },
    edge(end) {
      const element = scroller.current
      glide.reset()
      stickBottom.current = end
      if (element) {
        element.scrollTop = end ? element.scrollHeight : 0
        lastTop.current = element.scrollTop
      }
    },
  }))
  // Open at the saved page once the column is laid out.
  useLayoutEffect(() => {
    if (start > 0) toPage(Math.min(start, images.length - 1))
  }, [])
  // The page under the middle of the window, and how far down that page the middle is.
  const middleOf = (element: HTMLDivElement) => {
    const middle = element.scrollTop + element.clientHeight / 2
    let low = 0
    let high = pages.current.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      const top = pages.current[mid]?.offsetTop ?? 0
      if (top <= middle) low = mid
      else high = mid - 1
    }
    const page = pages.current[low]
    return {
      index: low,
      ratio: page && page.offsetHeight ? (middle - page.offsetTop) / page.offsetHeight : 0,
    }
  }
  // R-414: a new width resizes every page; the page under the middle of the window stays under it. The place is
  // taken while the old layout is still on screen (during render), and put back once the new one is laid out.
  const shownWidth = useRef(width)
  if (shownWidth.current !== width) {
    shownWidth.current = width
    if (scroller.current) {
      anchor.current = middleOf(scroller.current)
      seen.current = travelling.current
        ? pages.current[anchor.current.index]?.getBoundingClientRect().width
        : undefined
      travelling.current = false
    }
  }
  // R-794: the pages in view grow or shrink about the middle of the window, which shows the same place throughout.
  // Only they move; the column is laid out once.
  const playWidth = (element: HTMLDivElement, index: number) => {
    const from = seen.current
    seen.current = undefined
    for (const animation of travels.current) animation.cancel()
    travels.current = []
    const width = pages.current[index]?.getBoundingClientRect().width
    if (!from || !width) return
    const scale = from / width
    const frame = element.getBoundingClientRect()
    const x = frame.left + element.clientWidth / 2
    const y = frame.top + element.clientHeight / 2
    // Smaller at the start, more of the column is in the window than at the end.
    const reach = element.clientHeight / 2 / Math.min(1, scale)
    for (const page of pages.current) {
      if (!page) continue
      const box = page.getBoundingClientRect()
      if (box.bottom < y - reach || box.top > y + reach) continue
      const transformOrigin = `${x - box.left}px ${y - box.top}px`
      travels.current.push(
        page.animate(
          [
            { transformOrigin, transform: `scale(${scale})` },
            { transformOrigin, transform: 'none' },
          ],
          { duration: MOTION, easing: EASE }
        )
      )
    }
  }
  useLayoutEffect(() => {
    const element = scroller.current
    const held = anchor.current
    anchor.current = undefined
    if (!element || !held) return
    glide.stop()
    const page = pages.current[held.index]
    if (page) {
      element.scrollTop = page.offsetTop + held.ratio * page.offsetHeight - element.clientHeight / 2
    }
    playWidth(element, held.index)
  }, [width])
  // The page under the middle of the window is the current page.
  const track = () => {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      const element = scroller.current
      if (!element) return
      if (element.scrollTop < lastTop.current - 2) stickBottom.current = false
      lastTop.current = element.scrollTop
      const { index: low } = middleOf(element)
      const end = element.scrollTop + element.clientHeight >= element.scrollHeight - 2
      if (end !== atEnd.current) {
        atEnd.current = end
        onEnd?.(end)
      }
      if (low !== current.current) {
        current.current = low
        onPage(low)
      }
    })
  }
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current)
      for (const node of pages.current) releaseImageNode(node)
      pages.current.length = 0
    },
    []
  )
  // R-634: cap webtoon images at viewport width * DPR (rounded to 320 px so slider drags never refetch).
  const maxW =
    typeof window !== 'undefined'
      ? Math.max(window.innerWidth, scroller.current?.clientWidth || 0) *
        (window.devicePixelRatio || 1)
      : undefined
  // Ctrl + wheel changes the column width; the plain wheel scrolls.
  const latestWidth = useRef(width)
  latestWidth.current = width
  useWheel(
    scroller,
    (event) => {
      glide.stop()
      if (!event.ctrlKey) {
        if (event.deltaY < 0) stickBottom.current = false
        return
      }
      event.preventDefault()
      onWidth(clampWidth(latestWidth.current + (event.deltaY < 0 ? 5 : -5)))
    },
    [onWidth]
  )
  return (
    <div
      ref={scroller}
      className="reader-viewport reader-stage reader-webtoon"
      tabIndex={0}
      onPointerDown={glide.stop}
      onScroll={track}
      aria-label={tr('條漫')}
    >
      <div className="reader-webtoon-column" style={{ width: width + '%' }}>
        {images.map((image, index) => (
          <img
            key={image.id}
            ref={(node) => {
              pages.current[index] = node
            }}
            className="reader-webtoon-page pending"
            src={viewerImageUrl(image.url, image.mime, maxW ? { w: maxW } : undefined, 320)}
            alt={image.name}
            // R-375: the pages just ahead (and the two behind) load before they are scrolled to and are decoded
            // as soon as they arrive, so reading down does not pass through empty pages that fill in late; the
            // rest wait. Decoding stays off the scrolling itself, which stuttered when drawing waited for it.
            loading={index >= start - 2 && index <= start + 6 ? 'eager' : 'lazy'}
            decoding="async"
            draggable={false}
            data-page={index + 1}
            onLoad={(event) => {
              event.currentTarget.classList.remove('pending')
              void event.currentTarget.decode().catch(() => {})
              if (stickBottom.current && scroller.current) {
                scroller.current.scrollTop = scroller.current.scrollHeight
                lastTop.current = scroller.current.scrollTop
                track()
              }
            }}
          />
        ))}
      </div>
    </div>
  )
})
