// How the players move (R-763, R-768): between their three sizes, when the queue opens, when the small window is
// dropped, from one song to the next (R-793), and when the other player takes the bar (R-780). The page is laid out once, at the new place; a transform then carries things there from where they were.
// Each part has one movement at a time: a new one starts where the last one is now.
import { type RefObject, useLayoutEffect, useRef } from 'react'

import { EASE, MOTION } from '../common/motion'

interface Shift {
  x?: number
  y?: number
  scale?: number
}

const running = new WeakMap<Element, Animation>()

const isReduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

const stay = (node: Element) => {
  running.get(node)?.cancel()
  running.delete(node)
}

// Carries a part from `from`, counted from where it is seen now, to its place. With `to` it ends away from its place
// and stays there until it is moved again or taken away.
export function glide(node: Element, from: Shift, to?: Shift, done?: () => void) {
  const now = new DOMMatrix(getComputedStyle(node).transform)
  stay(node)
  const start = {
    x: now.e + (from.x ?? 0),
    y: now.f + (from.y ?? 0),
    scale: now.a * (from.scale ?? 1),
  }
  const end = { x: to?.x ?? 0, y: to?.y ?? 0, scale: to?.scale ?? 1 }
  const isThere =
    Math.abs(start.x - end.x) < 0.5 &&
    Math.abs(start.y - end.y) < 0.5 &&
    Math.abs(start.scale - end.scale) < 0.001
  if (isReduced() || (isThere && !to)) {
    done?.()
    return
  }
  const css = ({ x, y, scale }: typeof end) => `translate(${x}px, ${y}px) scale(${scale})`
  const animation = node.animate(
    { transform: [css(start), css(end)] },
    { duration: MOTION, easing: EASE, fill: to ? 'forwards' : 'none' }
  )
  running.set(node, animation)
  animation.onfinish = () => done?.()
}

// From a place it had on screen to the one it has now.
export function glideFrom(node: Element, place: DOMRect) {
  stay(node)
  const box = node.getBoundingClientRect()
  glide(node, { x: place.left - box.left, y: place.top - box.top })
}

const isBar = (shell: Element) => shell.matches('.playback-background')

const pictureOf = (shell: Element) =>
  isBar(shell)
    ? (shell.querySelector('.playback-tray-cover') ?? shell.querySelector('.playback-bg-thumb'))
    : shell.querySelector('.playback-media :is(video, .album-cover)')

const placeOf = (shell: Element) => {
  const box = pictureOf(shell)?.getBoundingClientRect()
  const isOnScreen =
    !!box?.width &&
    box.right > 0 &&
    box.bottom > 0 &&
    box.left < window.innerWidth &&
    box.top < window.innerHeight
  return isOnScreen ? box : undefined
}

const middle = (box: DOMRect) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 })

const fadeIn = (node: Element) =>
  node.animate({ opacity: [0, 1] }, { duration: MOTION, easing: EASE })

// The large and the small window grow or shrink as one piece, evenly, from where their picture was. The bar is too
// long and low for that: only its cover flies there. What is new around the picture fades in.
function changeSize(shell: Element, from: DOMRect | undefined) {
  stay(shell)
  if (isReduced()) return
  const to = placeOf(shell)
  if (!from || !to) {
    fadeIn(shell)
    return
  }
  const moving = isBar(shell) ? pictureOf(shell)! : shell
  const scale = from.width / to.width
  const [start, end, box] = [from, to, moving.getBoundingClientRect()].map(middle)
  glide(moving, {
    x: start.x - box.x - scale * (end.x - box.x),
    y: start.y - box.y - scale * (end.y - box.y),
    scale,
  })
  shell
    .querySelectorAll(
      isBar(shell)
        ? '.playback-bg-meta, .playback-bg-bar > :not(.playback-bg-song)'
        : ':scope > header, :scope > footer'
    )
    .forEach(fadeIn)
}

// How far a song slides while it fades in or out.
const SONG_WAY = 40

// The cover and the name, wherever this size has them.
const songParts = (shell: Element) => [
  pictureOf(shell),
  shell.querySelector(
    isBar(shell)
      ? '.playback-bg-meta'
      : shell.matches('.playback-mini')
        ? '.playback-names'
        : '.audio-names'
  ),
]

const slides = new WeakMap<Element, Animation[]>()

// Added to the place a part has anyway, which its own styles may move.
function slideSong(part: Element, from: number, to: number) {
  slides.get(part)?.forEach((animation) => animation.cancel())
  const isLeaving = part.hasAttribute('data-song-leaving')
  const timing = { duration: MOTION, easing: EASE, fill: isLeaving ? 'forwards' : 'none' } as const
  const animations = [
    part.animate(
      { transform: [`translateX(${from}px)`, `translateX(${to}px)`] },
      { ...timing, composite: 'add' }
    ),
  ]
  // A cover that is hidden stays hidden.
  if (isLeaving || getComputedStyle(part).opacity === '1') {
    animations.push(part.animate({ opacity: isLeaving ? [1, 0] : [0, 1] }, timing))
  }
  slides.set(part, animations)
}

// R-793: the next song comes in from the right, one before it from the left. `way` is 1 or -1, or 0 where the two have
// no order: then they only fade. A copy of the old one leaves; the new one is there and works at once.
export function useSongMotion(
  inside: RefObject<HTMLElement | null>,
  song: string | undefined,
  way: RefObject<number>
) {
  const last = useRef<{ song?: string; parts: (Element | undefined)[] }>({ song, parts: [] })
  const shellOf = () => inside.current?.closest('.global-playback')
  // Copied while drawing, because the page still shows the last song now.
  if (last.current.song !== song) {
    const shell = shellOf()
    last.current.parts =
      shell && song && !isReduced()
        ? songParts(shell).map((part) => part?.cloneNode(true) as Element | undefined)
        : []
  }

  useLayoutEffect(() => {
    if (last.current.song === song) return
    const { parts } = last.current
    last.current = { song, parts: [] }
    const shell = shellOf()
    if (!shell) return
    shell.querySelectorAll('[data-song-leaving]').forEach((part) => part.remove())
    if (!parts.length) return
    const by = way.current * SONG_WAY
    songParts(shell).forEach((part, index) => {
      if (!(part instanceof HTMLElement)) return
      // Read before the slide, which starts at 0.
      const isHidden = getComputedStyle(part).opacity === '0'
      slideSong(part, by, 0)
      const old = parts[index]
      if (!(old instanceof HTMLElement) || isHidden) return
      old.inert = true
      old.setAttribute('aria-hidden', 'true')
      old.dataset.songLeaving = 'true'
      Object.assign(old.style, {
        position: 'absolute',
        margin: '0',
        left: part.offsetLeft + 'px',
        top: part.offsetTop + 'px',
        width: part.offsetWidth + 'px',
        height: part.offsetHeight + 'px',
        pointerEvents: 'none',
      })
      part.parentElement!.append(old)
      slideSong(old, 0, -by)
      setTimeout(() => old.remove(), MOTION)
    })
  }, [song])
}

// R-780: like changing the front one of two cards. The bar from behind rises out from under the other, then comes down in
// front of it. Two movements one after the other, so it takes twice the time of one.
export function swapBars(front: Element, back: Element) {
  stay(front)
  stay(back)
  if (isReduced()) return
  const layer = Number(getComputedStyle(front).zIndex)
  const up = `translateY(-${front.getBoundingClientRect().height}px)`
  const timing = { duration: 2 * MOTION } // fixed: two movements, one after the other
  running.set(
    front,
    front.animate(
      [
        { transform: 'none', zIndex: layer - 1, easing: EASE },
        { transform: up, zIndex: layer - 1, offset: 0.5 },
        { transform: up, zIndex: layer + 1, offset: 0.5, easing: EASE },
        { transform: 'none', zIndex: layer + 1 },
      ],
      timing
    )
  )
  running.set(
    back,
    back.animate({ visibility: ['visible', 'visible'], zIndex: [layer, layer] }, timing)
  )
}

// `inside` is any part of the player that stays while its size changes.
export function usePlayerSizeMotion(inside: RefObject<HTMLElement | null>, size: string) {
  const last = useRef<{ size: string; place?: DOMRect }>({ size })
  const shellOf = () => inside.current?.closest('.global-playback')
  // Read while drawing, because the page still shows the last size now.
  if (last.current.size !== size) {
    const shell = shellOf()
    last.current.place = shell ? placeOf(shell) : undefined
  }

  useLayoutEffect(() => {
    if (last.current.size === size) return
    const { place } = last.current
    last.current = { size }
    const shell = shellOf()
    if (shell) changeSize(shell, place)
  }, [size])
}
