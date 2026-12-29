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

// R-767, R-818: a viewer comes out of the thumbnail that was pressed and goes back into it. A copy of the thumbnail and
// the viewer's background grow together; the viewer itself is there and works from its first frame, only transparent, and
// lies over them. When they have arrived it fades in on top, so its picture takes the place of the copy without a gap.
type Box = { left: number; top: number; width: number; height: number }

interface Part {
  node: HTMLElement
  // Its place without a transform: it is laid out once.
  base: Box
}

interface Flight {
  // From back to front: the background, the black around a video, the copy. Only the first when the viewer just fades.
  parts: Part[]
  // Animations of the viewer itself, which hold it back meanwhile.
  held: Animation[]
  timer: ReturnType<typeof setTimeout>
}

// Opening a video first asks the disk; a press older than this has nothing to do with what opens now.
const PRESS_LIFE = 3000
// How long the copy stands in for a picture that is still loading.
const WAIT_LIMIT = 1000
// A video's first picture takes longer, above all from a hard disk, and without the copy there is only black.
const VIDEO_WAIT_LIMIT = 4000
// A thumbnail is rounded to whole pixels, so its shape is only nearly that of the picture.
const SHAPE_SLIP = 0.05
let pressed: { picture: HTMLImageElement; at: number } | undefined
// What is on its way.
let flight: Flight | undefined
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

const ratioOf = (picture: HTMLImageElement) => picture.naturalWidth / picture.naturalHeight

// The place a picture of this shape takes inside a box when all of it is shown.
const contain = (box: Box, ratio: number): Box => {
  const width = Math.min(box.width, box.height * ratio)
  const height = width / ratio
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

const OTHER_CONTENT = [
  '.reader-webtoon',
  // Two pages that are still loading.
  '.reader-loading:not(:has(img))',
  // A document, or a message.
  '.media-viewer-content > :not(.reader, .video-viewer, .loading-mark)',
  '.video-error',
].join()

const isSameShape = (box: Box, ratio: number) =>
  Math.abs(box.width / box.height / ratio - 1) <= SHAPE_SLIP

// What the viewer has of its picture so far. `isOther`: a copy of one picture cannot stand in for that.
function readShown(frame: HTMLElement) {
  const pages = frame.querySelectorAll('.reader-frame-layer.is-active .reader-spread img')
  const video = frame.querySelector<HTMLVideoElement>('.video-stage video')
  const picture = pages[0] ?? frame.querySelector('.reader-loading-thumb')
  const place = video?.videoWidth
    ? contain(stageOf(frame), video.videoWidth / video.videoHeight)
    : picture?.getBoundingClientRect()
  // The reader's thumbnail is one pixel large until its size is known.
  const box = place && place.width > 1 ? place : undefined
  const isOther = pages.length > 1 || !!frame.querySelector(OTHER_CONTENT)
  return { box, isOther, hasPage: pages.length > 0 }
}

const placeAt = ({ base }: Part, box: Box) =>
  `translate(${box.left - base.left}px, ${box.top - base.top}px) ` +
  `scale(${box.width / base.width}, ${box.height / base.height})`

// Cuts off what is outside the stage: a page can be larger than the window.
const cutTo = (stage: Box, { base }: Part, box: Box) => {
  const x = base.width / box.width
  const y = base.height / box.height
  const sides = [
    (stage.top - box.top) * y,
    (box.left + box.width - stage.left - stage.width) * x,
    (box.top + box.height - stage.top - stage.height) * y,
    (stage.left - box.left) * x,
  ]
  return `inset(${sides.map((side) => Math.max(0, side) + 'px').join(' ')})`
}

const makePart = (node: HTMLElement, name: string, base: Box, layer: string): Part => {
  node.className = name
  node.setAttribute('aria-hidden', 'true')
  node.style.zIndex = layer
  for (const side of ['left', 'top', 'width', 'height'] as const) {
    node.style[side] = base[side] + 'px'
  }
  return { node, base }
}

const makePane = (layer: string) => {
  const base = { left: 0, top: 0, width: innerWidth, height: innerHeight }
  return makePart(document.createElement('div'), 'viewer-pane', base, layer)
}

// With the picture at `box`. A video has black around it in every theme.
function makeParts(
  picture: HTMLImageElement,
  stage: Box,
  box: Box,
  layer: string,
  isVideo: boolean
) {
  const image = new Image()
  image.decoding = 'sync'
  image.src = picture.currentSrc || picture.src
  image.alt = ''
  // Laid out as large as it fits, also for a page that is zoomed far in.
  const copy = makePart(image, 'thumb-flight', contain(stage, ratioOf(picture)), layer)
  image.style.transform = placeAt(copy, box)
  image.style.clipPath = cutTo(stage, copy, box)
  if (!isVideo) return [makePane(layer), copy]
  const black = document.createElement('div')
  return [makePane(layer), makePart(black, 'viewer-pane viewer-pane-video', stage, layer), copy]
}

// The timer is for a window nobody sees, where animations do not end.
function startFlight(next: Omit<Flight, 'timer'>, limit: number) {
  clearTimeout(flight?.timer)
  flight = { ...next, timer: setTimeout(clear, limit) }
  return flight
}

function clear() {
  if (!flight) return
  clearTimeout(flight.timer)
  for (const animation of flight.held) animation.cancel()
  for (const { node } of flight.parts) node.remove()
  flight = undefined
}

const TRAVEL = { duration: MOTION, easing: EASE, fill: 'forwards' } as const

const seeThrough = (node: Element) =>
  node.animate(
    { backgroundColor: ['transparent', 'transparent'] },
    { duration: 0, fill: 'forwards' }
  )

function flyOut(frame: HTMLElement, picture: HTMLImageElement) {
  const ratio = ratioOf(picture)
  const small = contain(picture.getBoundingClientRect(), ratio)
  let stage = stageOf(frame)
  const large = contain(stage, ratio)
  if (!small.width || !large.width) return false

  const isPlayer = frame.matches('.global-playback')
  const layer = getComputedStyle(frame).zIndex
  const parts = makeParts(picture, stage, large, layer, isPlayer)
  const copy = parts.at(-1)!
  // On the viewer's own layer and before it, so right under it.
  frame.before(...parts.map(({ node }) => node))
  const travels = parts.map((part) =>
    part.node.animate({ transform: [placeAt(part, small), 'none'] }, TRAVEL)
  )
  const fade = frame.animate(
    [
      { opacity: 0 },
      { opacity: 0, offset: MOTION / (MOTION + MOTION_FAST), easing: EASE },
      { opacity: 1 },
    ],
    { duration: MOTION + MOTION_FAST }
  )
  const held = [fade, seeThrough(frame)]
  const limit = isPlayer ? VIDEO_WAIT_LIMIT : WAIT_LIMIT
  const own = startFlight({ parts, held }, MOTION + MOTION_FAST + limit)

  // The viewer's parts come with their code and the picture with its size, so where to go is asked in every frame.
  const aim = (part: Part, box: Box) => {
    const keyframes = {
      transform: [placeAt(part, small), placeAt(part, box)],
      clipPath: ['inset(0px)', cutTo(stage, part, box)],
    }
    const effect = travels[parts.indexOf(part)].effect as KeyframeEffect
    effect.setKeyframes(keyframes)
  }
  let aimedAt = ''
  let watched: HTMLVideoElement | undefined
  let hasFrame = false
  let wasReady = false
  let leaving: Animation | undefined
  const follow = () => {
    if (flight !== own) return
    // Gone, or made small.
    if (!frame.isConnected || !frame.matches('.overlay-frame') || document.fullscreenElement) {
      clear()
      return
    }
    const video = frame.querySelector<HTMLVideoElement>('.video-stage video')
    if (video && video !== watched) {
      watched = video
      hasFrame = false
      video.requestVideoFrameCallback(() => {
        hasFrame = video === watched
      })
      if (isPlayer) held.push(seeThrough(video.closest('.video-stage')!))
    }
    const shown = readShown(frame)
    if (shown.isOther || (shown.box && !isSameShape(shown.box, ratio))) {
      // What cannot take the place of the copy lets it go while the viewer comes. Loaded pages just cover it.
      if (!shown.hasPage && Number(fade.currentTime) >= MOTION) {
        leaving ??= copy.node.animate({ opacity: [1, 0] }, { ...TRAVEL, duration: MOTION_FAST })
      }
    } else {
      stage = stageOf(frame)
      const box = shown.box ?? contain(stage, ratio)
      const target = [stage, box].map((at) => [at.left, at.top, at.width, at.height]).join()
      if (target !== aimedAt) {
        aimedAt = target
        aim(copy, box)
        if (isPlayer) aim(parts[1], stage)
      }
    }
    const isReady = shown.hasPage || (leaving ? leaving.playState === 'finished' : hasFrame)
    // Ready since the last frame, so it has been drawn by now.
    if (isReady && wasReady && fade.playState === 'finished') {
      clear()
      return
    }
    wasReady = isReady
    requestAnimationFrame(follow)
  }
  requestAnimationFrame(follow)
  return true
}

function playOpening(frame: HTMLElement) {
  const isOld = known.has(frame)
  known.add(frame)
  if (!frame.matches('.overlay-frame')) return
  const picture = takePressed()
  if (isOld || isReplacing) return
  clear()
  if (isReduced() || document.fullscreenElement) return
  if (picture && flyOut(frame, picture)) return
  frame.animate({ opacity: [0, 1] }, { duration: MOTION_FAST, easing: EASE })
}

// The thumbnail of this file, when it can be seen.
function findThumb(media: string | undefined) {
  if (media === undefined) return undefined
  const picture = document.querySelector<HTMLImageElement>(
    `.gallery-tile[data-media="${CSS.escape(media)}"] .thumbnail-image > img`
  )
  if (!picture?.naturalWidth) return undefined
  const { left, top, width, height } = picture.getBoundingClientRect()
  const front = document.elementFromPoint(left + width / 2, top + height / 2)
  return front === picture ? picture : undefined
}

// Runs while the viewer is taken away; what lies under it can be asked for only after that.
function playClosing(frame: HTMLElement, media: string | undefined) {
  if (!frame.matches('.overlay-frame')) return
  const isFullscreen = !!document.fullscreenElement
  const isPlayer = frame.matches('.global-playback')
  const layer = getComputedStyle(frame).zIndex
  const stage = stageOf(frame)
  const { box, isOther } = readShown(frame)
  isReplacing = true
  queueMicrotask(() => {
    isReplacing = false
    // Still there: another video in the same player, or React's development mode mounting everything twice.
    if (frame.isConnected) return
    if (isReduced() || isFullscreen || document.querySelector('.overlay-frame')) {
      clear()
      return
    }
    const picture = findThumb(media)
    // Closed while it was still opening: the same copy and backgrounds go back from where they are now.
    let parts = flight?.parts
    if (!parts) {
      if (picture) {
        const ratio = ratioOf(picture)
        const from = !isOther && box && isSameShape(box, ratio) ? box : contain(stage, ratio)
        parts = makeParts(picture, stage, from, layer, isPlayer)
      } else parts = [makePane(layer)]
      document.body.append(...parts.map(({ node }) => node))
    }
    const own = startFlight({ parts, held: [] }, MOTION + 100)
    if (!picture) {
      for (const { node } of parts) {
        const fade = node.animate({ opacity: [1, 0] }, { ...TRAVEL, duration: MOTION_FAST })
        fade.onfinish = () => flight === own && clear()
      }
      return
    }

    const copy = parts.at(-1)!.node as HTMLImageElement
    const source = picture.currentSrc || picture.src
    // A page may have been turned on the way.
    if (copy.src !== source) copy.src = source
    const small = contain(picture.getBoundingClientRect(), ratioOf(picture))
    for (const part of parts) {
      const now = getComputedStyle(part.node)
      const travel = part.node.animate(
        {
          transform: [now.transform, placeAt(part, small)],
          clipPath: [now.clipPath, 'inset(0px)'],
          opacity: [now.opacity, '1'],
        },
        TRAVEL
      )
      travel.onfinish = () => flight === own && clear()
    }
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
