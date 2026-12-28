// How the player moves (R-763, R-768): between its three sizes, when its queue opens, and when the small window is
// dropped. The page is laid out once, at the new place; a transform then carries things there from where they were.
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
