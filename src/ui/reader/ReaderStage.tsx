import type { Dispatch, RefObject, SetStateAction } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { mediaIdentity } from '../../shared/media'
import { type ImageSize, readerArrowStep, spreadGeometry } from '../../shared/reader'

import { t as tr } from '../i18n'
import { type Frame, LoadingThumb, ReaderImg } from './ReaderImages'

// R-742: when this window last came to the front. The click that brought it there does nothing else, so coming back
// from another program does not turn the page.
let frontSince = -Infinity
window.addEventListener('focus', () => (frontSince = performance.now()))

// The pages themselves: turning, dragging and zooming them.
export function ReaderStage({
  viewport,
  geometry,
  box,
  drag,
  manga,
  turnMotion,
  followDrag,
  releaseDrag,
  step,
  stopGlide,
  rtl,
  toggleChrome,
  surface,
  peeks,
  frames,
  fit,
  zoom,
  activeKey,
  active,
  pageLabel,
  images,
  frameSrc,
  frameReady,
  sequence,
  setPendingThumb,
  setLoading,
  setError,
  fitSrc,
  pendingThumb,
  pendingFromEnd,
  group,
  page,
  sizes,
}: {
  viewport: RefObject<HTMLDivElement | null>
  geometry: { width: number; height: number; widths: number[] }
  box: ImageSize
  drag: RefObject<
    | {
        x: number
        y: number
        left: number
        top: number
        pan: boolean
        moved: boolean
        time: number
        edge: boolean
      }
    | undefined
  >
  manga: boolean
  turnMotion: boolean
  followDrag: (dx: number) => void
  releaseDrag: (turnedBy: number) => void
  step: (delta: number) => void
  stopGlide: () => void
  rtl: boolean
  toggleChrome: () => void
  surface: { width: number; height: number }
  peeks: {
    side: 'left' | 'right'
    indices: number[]
    size: { width: number; height: number; widths: number[] } | undefined
    offset: number
  }[]
  frames: Frame[]
  fit: 'width' | 'height'
  zoom: number
  activeKey: string
  active: Frame | undefined
  pageLabel: (indices: number[]) => string
  images: MediaEntry[]
  frameSrc: (entry: MediaEntry, hd?: boolean) => string
  frameReady: (image: HTMLImageElement, frame: Frame, index: number) => Promise<void>
  sequence: RefObject<number>
  setPendingThumb: Dispatch<SetStateAction<MediaEntry | undefined>>
  setLoading: Dispatch<SetStateAction<boolean>>
  setError: Dispatch<SetStateAction<string>>
  fitSrc: (entry: MediaEntry) => string
  pendingThumb: MediaEntry | undefined
  pendingFromEnd: RefObject<boolean>
  group: number[]
  page: number
  sizes: RefObject<Map<string, ImageSize>>
}) {
  return (
    <div
      ref={viewport}
      className={
        'reader-viewport reader-stage' +
        (geometry.width > box.width || geometry.height > box.height ? ' can-pan' : '')
      }
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        stopGlide()
        const element = event.currentTarget
        const bounds = element.getBoundingClientRect()
        const pan = geometry.width > box.width || geometry.height > box.height
        if (pan) event.preventDefault()
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          left: element.scrollLeft,
          top: element.scrollTop,
          pan,
          moved: false,
          time: performance.now(),
          edge:
            event.clientX - bounds.left < 24 ||
            bounds.right - event.clientX < 24 ||
            bounds.bottom - event.clientY < 24,
        }
        element.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (!start) return
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
          start.moved = true
        }
        if (start.pan && start.moved) {
          event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
          event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
        }
        // R-392: a page that fits follows the pointer sideways while it is dragged. With the page-turn
        // transition off (or the system asking for less motion) it stays still: the swipe still turns the page
        // on release, and the new page simply appears, as it does for keys and clicks.
        // R-742: only a finger does this; the mouse turns pages with a click.
        if (
          manga &&
          event.pointerType !== 'mouse' &&
          !start.pan &&
          start.moved &&
          !start.edge &&
          turnMotion &&
          !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
          followDrag(
            Math.abs(event.clientX - start.x) > Math.abs(event.clientY - start.y)
              ? event.clientX - start.x
              : 0
          )
        }
      }}
      onPointerUp={(event) => {
        const start = drag.current
        drag.current = undefined
        // R-264: a sideways drag on a page that fits turns it, like a swipe. Short drags stay clicks, a zoomed
        // page keeps panning, and drags starting at the left, right or bottom edge belong to the edge panels.
        const mouse = event.pointerType === 'mouse'
        if (manga && !mouse && start && !start.pan && start.moved) {
          const bounds = event.currentTarget.getBoundingClientRect()
          const dx = event.clientX - start.x
          const dy = event.clientY - start.y
          const fast = Math.abs(dx) > 40 && performance.now() - start.time < 250
          if (
            !start.edge &&
            Math.abs(dx) > Math.abs(dy) &&
            (Math.abs(dx) > bounds.width * 0.15 || fast)
          ) {
            releaseDrag(dx)
            step(readerArrowStep(dx < 0 ? 'ArrowRight' : 'ArrowLeft', rtl))
          } else releaseDrag(0)
          return
        }
        // R-559, R-742: a click turns the page by the half it lands on, in both the manga reader and the image viewer.
        // For a finger a small area in the very middle (a fifth of the width, a third of the height) shows or hides
        // the immersive panels, which the mouse does with its right button.
        if (
          start &&
          !start.moved &&
          frontSince < start.time - 150 &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 5
        ) {
          const bounds = event.currentTarget.getBoundingClientRect()
          const across = (event.clientX - bounds.left) / bounds.width
          const down = (event.clientY - bounds.top) / bounds.height
          if (!mouse && Math.abs(across - 0.5) <= 1 / 10 && Math.abs(down - 0.5) <= 1 / 6) {
            toggleChrome()
          } else {
            step(readerArrowStep(across < 0.5 ? 'ArrowLeft' : 'ArrowRight', manga ? rtl : false))
          }
        }
      }}
      onPointerCancel={() => {
        drag.current = undefined
        releaseDrag(0)
      }}
    >
      <div
        className="reader-surface"
        style={
          {
            width: surface.width,
            height: surface.height,
            '--peek-left': (peeks.find((p) => p.side === 'left')?.offset ?? box.width) + 'px',
            '--peek-right': (peeks.find((p) => p.side === 'right')?.offset ?? box.width) + 'px',
          } as React.CSSProperties
        }
      >
        {frames.map((frame) => {
          const size = spreadGeometry(frame.sizes, fit, box, zoom)
          const isActive = frame.key === activeKey
          const isPrevious = !!active && frame.token < active.token
          return (
            <div
              key={frame.key}
              className={
                'reader-frame-layer ' +
                (isActive ? 'is-active' : isPrevious ? 'is-previous' : 'is-pending') +
                (isActive && frame.enter ? ' enter-' + frame.enter : '') +
                (isPrevious && active?.enter
                  ? ' leave-' + (active.enter === 'right' ? 'left' : 'right')
                  : '')
              }
              aria-hidden={!isActive}
              data-pages={pageLabel(frame.indices)}
              style={{ zIndex: isActive ? 2 : isPrevious ? 1 : 3 }}
            >
              <div
                className={'reader-spread' + (rtl ? ' rtl' : '')}
                style={{
                  left: Math.max(0, (surface.width - size.width) / 2),
                  top: Math.max(0, (surface.height - size.height) / 2),
                  width: size.width,
                  height: size.height,
                }}
              >
                {frame.indices.map((index, position) => (
                  <ReaderImg
                    key={mediaIdentity(images[index])}
                    src={frameSrc(images[index], frame.hd)}
                    alt={images[index].name}
                    priority="high"
                    style={{ width: size.widths[position], height: size.height }}
                    onReady={(node) => void frameReady(node, frame, index)}
                    onError={() => {
                      if (frame.token === sequence.current) {
                        setPendingThumb(undefined)
                        setLoading(false)
                        setError(tr('無法載入 ') + images[index].name)
                      }
                    }}
                  />
                ))}
              </div>
            </div>
          )
        })}
        {peeks.map(({ side, indices, size }) => (
          <div
            key={side + indices.join('-')}
            className={'reader-peek reader-peek-' + side}
            aria-hidden="true"
          >
            <div className={'reader-peek-spread' + (rtl ? ' rtl' : '') + (size ? ' sized' : '')}>
              {indices.map((index, position) => (
                <ReaderImg
                  key={mediaIdentity(images[index])}
                  src={fitSrc(images[index])}
                  alt=""
                  priority="low"
                  style={size ? { width: size.widths[position], height: size.height } : undefined}
                />
              ))}
            </div>
          </div>
        ))}
        {(!active || pendingThumb) && (
          <div
            className="reader-loading"
            style={{
              left: viewport.current?.scrollLeft ?? 0,
              top: viewport.current?.scrollTop ?? 0,
              width: box.width,
              height: box.height,
              ...(pendingThumb ? { zIndex: 3, background: 'var(--viewer-bg)' } : {}),
            }}
          >
            {(() => {
              const thumbEntry = pendingThumb ?? (group.length === 1 ? images[page] : undefined)
              if (thumbEntry?.thumb) {
                return (
                  <LoadingThumb
                    key={mediaIdentity(thumbEntry)}
                    entry={thumbEntry}
                    knownSize={sizes.current.get(thumbEntry.url)}
                    fit={fit}
                    box={box}
                    zoom={zoom}
                    fromEnd={pendingFromEnd.current}
                    rtl={rtl}
                  />
                )
              }
              return images.length ? tr('載入圖片…') : tr('沒有圖片')
            })()}
          </div>
        )}
      </div>
    </div>
  )
}
