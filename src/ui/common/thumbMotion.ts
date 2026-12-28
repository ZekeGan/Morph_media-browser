import { type RefObject, useLayoutEffect, useRef } from 'react'

import { EASE, MOTION, MOTION_FAST } from './motion'

const isReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

// R-767: pictures that were on screen before. One that comes back (scrolled away, drawn again) appears at once.
const seen = new Set<string>()
const SEEN_LIMIT = 5000

// For a picture's onLoad: fades it in the first time. `key` is the same for every form of one picture (a thumbnail
// and its moving GIF); `shown` is what fades when it is more than the picture itself.
export function fadeInPicture(picture: HTMLImageElement, key: string, shown: Element = picture) {
  if (seen.has(key)) return
  seen.add(key)
  if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value!)
  if (isReduced()) return
  const fade = shown.animate({ opacity: [0, 1] }, { duration: MOTION_FAST, easing: EASE })
  // Loaded is not decoded yet: the time only runs once there is something to see.
  fade.pause()
  void picture
    .decode()
    .catch(() => {})
    .then(() => fade.play())
}

// R-767: a viewer grows out of the thumbnail that was pressed and shrinks back into it. Only a copy of the thumbnail
// moves, over the viewer, which is there and works from its first frame.
type Box = { left: number; top: number; width: number; height: number }

// Opening a video first asks the disk; a press older than this has nothing to do with what opens now.
const PRESS_LIFE = 3000
let pressed: { picture: HTMLImageElement; at: number } | undefined
// The copy and the background that are on their way.
let flying: HTMLImageElement | undefined
let fading: HTMLElement | undefined
// A viewer that closes and one that opens in the same moment: the next book takes the place of the last one.
let isReplacing = false
const known = new WeakSet<HTMLElement>()

// Called for every file opened from the list; without a picture (none loaded, or opened by keyboard) the viewer fades.
export function pressThumb(picture?: HTMLImageElement | null) {
  pressed = picture ? { picture, at: performance.now() } : undefined
}

const takePressed = () => {
  const last = pressed
  pressed = undefined
  if (!last || performance.now() - last.at > PRESS_LIFE) return undefined
  return last.picture.isConnected && last.picture.naturalWidth ? last.picture : undefined
}

// The place a picture of this shape takes inside a box when all of it is shown.
const contain = (box: Box, picture: HTMLImageElement): Box => {
  const scale = Math.min(box.width / picture.naturalWidth, box.height / picture.naturalHeight)
  const width = picture.naturalWidth * scale
  const height = picture.naturalHeight * scale
  return {
    left: box.left + (box.width - width) / 2,
    top: box.top + (box.height - height) / 2,
    width,
    height,
  }
}

const stageOf = (frame: HTMLElement): Box =>
  (
    frame.querySelector('.reader-stage, .video-stage') ??
    // The player's, while its video part is still on its way.
    frame.querySelector('.media-viewer-content, .playback-media') ??
    frame
  ).getBoundingClientRect()

const clear = () => {
  flying?.remove()
  fading?.remove()
  flying = undefined
  fading = undefined
}

// Moves a copy of the picture between a small and a large place; it is laid out once, at the large one.
function fly(picture: HTMLImageElement, small: Box, large: Box, isOpening: boolean) {
  const copy = new Image()
  copy.decoding = 'sync'
  copy.src = picture.currentSrc || picture.src
  copy.alt = ''
  copy.className = 'thumb-flight'
  copy.setAttribute('aria-hidden', 'true')
  for (const side of ['left', 'top', 'width', 'height'] as const) {
    copy.style[side] = large[side] + 'px'
  }
  const away = `translate(${small.left - large.left}px, ${small.top - large.top}px) scale(${small.width / large.width})`
  document.body.append(copy)
  flying = copy
  const animation = isOpening
    ? copy.animate(
        [
          { transform: away, opacity: 1, easing: EASE },
          { transform: 'none', opacity: 1, offset: MOTION / (MOTION + MOTION_FAST) },
          { transform: 'none', opacity: 0 },
        ],
        { duration: MOTION + MOTION_FAST }
      )
    : copy.animate({ transform: ['none', away] }, { duration: MOTION, easing: EASE })
  animation.onfinish = animation.oncancel = () => {
    copy.remove()
    if (flying === copy) flying = undefined
  }
}

function playOpening(frame: HTMLElement) {
  const isOld = known.has(frame)
  known.add(frame)
  if (!frame.matches('.overlay-frame')) return
  const picture = takePressed()
  if (isOld || isReplacing) return
  clear()
  if (isReduced() || document.fullscreenElement) return
  frame.animate({ opacity: [0, 1] }, { duration: MOTION_FAST, easing: EASE })
  if (!picture) return
  const large = contain(stageOf(frame), picture)
  const small = contain(picture.getBoundingClientRect(), picture)
  if (large.width && small.width) fly(picture, small, large, true)
}

// Runs while the viewer is taken away; what lies under it can be asked for only after that.
function playClosing(frame: HTMLElement, media: string | undefined) {
  if (!frame.matches('.overlay-frame')) return
  const isFullscreen = !!document.fullscreenElement
  // Closed while it was still opening: back from where the copy is now.
  const from = flying?.getBoundingClientRect()
  const stage = stageOf(frame)
  isReplacing = true
  queueMicrotask(() => {
    isReplacing = false
    // Still there: another video in the same player, or React's development mode mounting everything twice.
    if (frame.isConnected) return
    clear()
    if (isReduced() || isFullscreen || document.querySelector('.overlay-frame')) return
    const picture =
      media === undefined
        ? null
        : document.querySelector<HTMLImageElement>(
            `.gallery-tile[data-media="${CSS.escape(media)}"] .thumbnail-image > img`
          )
    const place = picture?.getBoundingClientRect()
    const isShown =
      !!picture?.naturalWidth &&
      !!place &&
      document.elementFromPoint(place.left + place.width / 2, place.top + place.height / 2) ===
        picture
    const pane = document.createElement('div')
    pane.className = 'viewer-leaving'
    pane.setAttribute('aria-hidden', 'true')
    document.body.append(pane)
    fading = pane
    const fade = pane.animate({ opacity: [1, 0] }, { duration: MOTION_FAST, easing: EASE })
    fade.onfinish = fade.oncancel = () => {
      pane.remove()
      if (fading === pane) fading = undefined
    }
    if (isShown) fly(picture, contain(place, picture), from ?? contain(stage, picture), false)
  })
}

// For a viewer that covers the window. `media` is the file it shows now, as the list names it (mediaIdentity).
export function useThumbMotion(
  root: RefObject<HTMLElement | null>,
  media: string | undefined,
  // The window around it, when the viewer is only a part of that.
  frameSelector?: string
) {
  const shown = useRef(media)
  shown.current = media
  useLayoutEffect(() => {
    const frame = frameSelector ? root.current?.closest<HTMLElement>(frameSelector) : root.current
    if (!frame) return
    playOpening(frame)
    return () => playClosing(frame, shown.current)
  }, [])
}
