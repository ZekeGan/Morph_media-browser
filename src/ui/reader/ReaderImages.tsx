import { useCallback, useRef, useState } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { type ImageSize, spreadGeometry } from '../../shared/reader'

import { releaseImageNode } from '../common/memoryTrim'

export interface Frame {
  key: string
  token: number
  indices: number[]
  sizes: ImageSize[]
  loaded: Set<number>
  committed?: boolean
  // R-270: the side a page turn slides this frame in from; none for loads, mode changes and jumps from the queue.
  enter?: 'left' | 'right'
  // R-669: true when this frame uses original full-res URLs (after zooming >100%); upgrade swaps silently in place.
  hd?: boolean
  upgrade?: boolean
  // R-738: reached by reading back, so it is shown from its end.
  fromEnd?: boolean
}

export interface CachedImage {
  image: HTMLImageElement
  promise: Promise<ImageSize>
  animated: boolean
  settled: boolean
  priority: 'high' | 'low'
}

// R-670: draws the instant thumbnail placeholder using the exact same spreadGeometry math and viewport origin as the
// active Frame so transitioning from low-res thumbnail to HD never shifts, clips, or distorts aspect ratio.
export function LoadingThumb({
  entry,
  knownSize,
  fit,
  box,
  zoom,
  fromEnd,
  rtl,
}: {
  entry: MediaEntry
  knownSize?: ImageSize
  fit: 'height' | 'width'
  box: ImageSize
  zoom: number
  fromEnd: boolean
  rtl: boolean
}) {
  const ref = useRef<HTMLImageElement | null>(null)
  const wanted = useRef(entry.thumb ?? '')
  wanted.current = entry.thumb ?? ''
  const [measured, setMeasured] = useState<ImageSize | undefined>(knownSize)
  const record = useCallback((node: HTMLImageElement) => {
    if (node.naturalWidth > 0) {
      setMeasured((prev) =>
        prev && prev.width === node.naturalWidth && prev.height === node.naturalHeight
          ? prev
          : { width: node.naturalWidth, height: node.naturalHeight }
      )
    }
  }, [])
  const bind = useCallback(
    (node: HTMLImageElement | null) => {
      const previous = ref.current
      ref.current = node
      if (previous && previous !== node) releaseImageNode(previous)
      if (node) {
        if (wanted.current && !node.getAttribute('src')) node.src = wanted.current
        if (node.complete && node.naturalWidth > 0) record(node)
      }
    },
    [record]
  )
  const size = knownSize ?? measured
  const geo = size ? spreadGeometry([size], fit, box, zoom) : undefined
  // Negative when the page is larger than the window: it is then shown from where the page itself will start.
  const spareWidth = geo ? box.width - geo.width : 0
  const spareHeight = geo ? box.height - geo.height : 0
  const left = spareWidth < 0 && rtl ? spareWidth : Math.max(0, spareWidth / 2)
  const top = spareHeight < 0 && fromEnd ? spareHeight : Math.max(0, spareHeight / 2)
  return (
    <img
      ref={bind}
      className="reader-loading-thumb"
      src={entry.thumb}
      alt={entry.name}
      draggable={false}
      style={
        geo
          ? { left, top, width: geo.width, height: geo.height }
          : { left: 0, top: 0, width: 1, height: 1, opacity: 0 }
      }
      onLoad={(event) => record(event.currentTarget)}
    />
  )
}

// R-634: detaches decoded image bitmaps as soon as a reader frame or peek unmounts (StrictMode-safe re-attach).
export function ReaderImg({
  src,
  alt,
  style,
  priority,
  onReady,
  onError,
}: {
  src: string
  alt: string
  style?: React.CSSProperties
  priority?: 'high' | 'low'
  onReady?: (node: HTMLImageElement) => void
  onError?: () => void
}) {
  const ref = useRef<HTMLImageElement | null>(null)
  const wanted = useRef(src)
  const readyRef = useRef(onReady)
  wanted.current = src
  readyRef.current = onReady
  const bind = useCallback((node: HTMLImageElement | null) => {
    const previous = ref.current
    ref.current = node
    if (previous && previous !== node) releaseImageNode(previous)
    if (node) {
      if (wanted.current && !node.getAttribute('src')) node.src = wanted.current
      if (node.complete && node.naturalWidth) readyRef.current?.(node)
    }
  }, [])
  return (
    <img
      ref={bind}
      src={src}
      alt={alt}
      decoding="async"
      fetchPriority={priority}
      draggable={false}
      style={style}
      onLoad={(event) => onReady?.(event.currentTarget)}
      onError={onError}
    />
  )
}
