import { Component, type RefObject, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'

import { EASE, MOTION, MOTION_FAST } from './motion'

export const isReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

// R-778, R-768: what lies in the middle of the window travels from its old place to its new one. The page is laid out
// once; after that only `transform` moves.
const ITEMS = [
  '.workspace-toolbar > *',
  '.cards .folder-card',
  '.table-scroll',
  '.tree-canvas .react-flow__viewport',
  '.file-overview-item',
  '.file-overview-group',
  '.gallery-source-header',
  '.gallery-tile',
].join(',')
// With more than this in view everything simply appears in its place.
const LIMIT = 150

interface Places {
  view: DOMRect
  items: Map<unknown, { item: HTMLElement; box: DOMRect; isDropped?: boolean }>
}

function readPlaces(root: HTMLElement, selector: string): Places {
  const items: Places['items'] = new Map()
  for (const item of root.querySelectorAll<HTMLElement>(selector)) {
    if (item.closest('[inert]')) continue
    // The tree's canvas may be dragged far away; its frame tells how much the page moved it.
    const frame = item.matches('.react-flow__viewport') ? item.parentElement! : item
    const box = frame.getBoundingClientRect()
    if (!box.width) continue
    // A list may draw an item anew in its new place, so it is known by its folder or file rather than its element.
    const { rowId, move, media } = item.dataset
    items.set(rowId ?? move ?? media ?? item, { item, box })
  }
  return { view: root.getBoundingClientRect(), items }
}

const isIn = (view: DOMRect, box: DOMRect) =>
  box.bottom > Math.max(0, view.top) &&
  box.top < Math.min(innerHeight, view.bottom) &&
  box.right > view.left &&
  box.left < view.right

const running = new Map<HTMLElement, () => void>()

function stopMoves(root: HTMLElement) {
  for (const [other, stop] of running) {
    if (root.contains(other) || other.contains(root)) stop()
  }
}

// R-810: about as opaque as the browser draws what is being dragged; the dropped row starts like that.
const DRAGGED_OPACITY = 0.75

type Pointer = Pick<MouseEvent, 'clientX' | 'clientY'>

// How far from the left and the top edge of a row the pointer picked it up.
export type Grabbed = { x: number; y: number }

export const grabbedAt = (row: Element, { clientX, clientY }: Pointer): Grabbed => {
  const { left, top } = row.getBoundingClientRect()
  return { x: clientX - left, y: clientY - top }
}

// R-788: where the pointer let go of a row, until the new order is on the page.
let dropped: { key: string; pointer: Pointer; grabbed?: Grabbed; at: number } | undefined

// With the change a drop makes, in the same event: the row (its `data-move`) then travels from the drag picture to its
// new place, and with it the rows that belong to it (`data-move-with`: the projects of a group). Without `grabbed` the
// picture had its middle under the pointer.
export function dropFrom(key: string, { clientX, clientY }: Pointer, grabbed?: Grabbed) {
  dropped = { key, pointer: { clientX, clientY }, grabbed, at: performance.now() }
}

function takeDrop(before: Places, after: Places) {
  if (!dropped) return
  const { key, pointer, grabbed, at } = dropped
  // A row that is new in the list (a project put among the favorites) comes from the pointer as well.
  const row = before.items.get(key) ?? after.items.get(key)
  if (!row) return
  dropped = undefined
  if (performance.now() - at > 1000) return
  before.items.set(key, { ...row })
  const x = pointer.clientX - (grabbed?.x ?? row.box.width / 2) - row.box.left
  const y = pointer.clientY - (grabbed?.y ?? row.box.height / 2) - row.box.top
  for (const [other, place] of before.items) {
    if (other !== key && place.item.dataset.moveWith !== key) continue
    const { left, top, width, height } = place.box
    place.box = new DOMRect(left + x, top + y, width, height)
    place.isDropped = true
  }
}

// R-792: a row that was taken out fades away in its old place, over the ones moving up.
function fadeOut(root: HTMLElement, { item, box }: { item: HTMLElement; box: DOMRect }) {
  if (item.isConnected || getComputedStyle(root).position === 'static') return
  const frame = root.getBoundingClientRect()
  const ghost = item.cloneNode(true) as HTMLElement
  ghost.inert = true
  ghost.setAttribute('aria-hidden', 'true')
  ghost.removeAttribute('data-move')
  Object.assign(ghost.style, {
    position: 'absolute',
    margin: '0',
    pointerEvents: 'none',
    top: `${box.top - frame.top - root.clientTop + root.scrollTop}px`,
    left: `${box.left - frame.left - root.clientLeft + root.scrollLeft}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  })
  root.append(ghost)
  ghost.animate({ opacity: [1, 0] }, { duration: MOTION_FAST, easing: EASE, fill: 'forwards' })
  setTimeout(() => ghost.remove(), MOTION_FAST)
}

function fadeChanges(root: HTMLElement, before: Places, after: Places) {
  const added = [...after.items].filter(([key]) => !before.items.has(key))
  const removed = [...before.items].filter(([key]) => !after.items.has(key))
  // Another list altogether.
  if (added.length + removed.length > LIMIT || added.length === after.items.size) return
  for (const [, { item }] of added) {
    item.animate({ opacity: [0, 1] }, { duration: MOTION, easing: EASE })
  }
  for (const [, place] of removed) if (isIn(before.view, place.box)) fadeOut(root, place)
}

function play(root: HTMLElement, before: Places, after: Places) {
  const moves: { item: HTMLElement; from: Keyframe }[] = []
  const screen = Math.min(innerHeight, after.view.height)
  let shown = 0
  let known = 0
  for (const [key, { item, box }] of after.items) {
    const { box: old, isDropped } = before.items.get(key) ?? {}
    const wasIn = !!old && isIn(before.view, old)
    const isInNow = isIn(after.view, box)
    if (isInNow) shown++
    if (isInNow && wasIn) known++
    if (!old || !(wasIn || isInNow)) continue
    const x = old.left - box.left
    const y = old.top - box.top
    // From further away than one screen it would only flash past.
    if (Math.max(Math.abs(x), Math.abs(y)) < 1 || Math.abs(y) > screen) continue
    const transform = `translate(${x}px, ${y}px) ${item.style.transform}`.trim()
    moves.push({
      item,
      from: { transform, offset: 0, ...(isDropped && { opacity: DRAGGED_OPACITY }) },
    })
  }
  // Nearly everything is new (another folder, a search): nothing travels.
  if (!moves.length || moves.length > LIMIT || known * 3 < shown) return
  // No end place is given: it is whatever the item has itself (the tree's canvas can be dragged meanwhile).
  const animations = moves.map(({ item, from }) =>
    item.animate([from], { duration: MOTION, easing: EASE })
  )
  root.dataset.moving = 'true'
  const stop = () => {
    if (running.get(root) !== stop) return
    running.delete(root)
    delete root.dataset.moving
    for (const animation of animations) animation.cancel()
  }
  running.set(root, stop)
  void Promise.allSettled(animations.map((animation) => animation.finished)).then(stop)
}

// Lists that work out their layout from their measured width. They are measured in the same step as the change, so the
// new places are final before anything moves.
const measures = new Set<() => void>()

export function useMeasureOnMove(measure: () => void) {
  const latest = useRef(measure)
  latest.current = measure
  useLayoutEffect(() => {
    const run = () => latest.current()
    measures.add(run)
    return () => void measures.delete(run)
  }, [])
}

let isMoving = false

// Makes a change that lays the middle (`root`) out again and lets what is in view travel to its new place. Not for use
// inside React's own effects.
export function moveItems(root: HTMLElement, change: () => void) {
  let selector = ITEMS
  let before: Places | undefined
  if (!isReducedMotion() && root.isConnected) {
    before = readPlaces(root, selector)
    // The start page and the layout editor have no list: they move as a whole.
    if (!before.items.size) {
      selector = ':scope > *'
      before = readPlaces(root, selector)
    }
  }
  stopMoves(root)
  isMoving = true
  try {
    change()
    // Twice: new columns can change the heights of cards packed in columns.
    for (let round = 0; round < 2; round++) {
      flushSync(() => {
        for (const measure of measures) measure()
      })
    }
  } finally {
    isMoving = false
  }
  if (before) play(root, before, readPlaces(root, selector))
}

interface ItemMovesProps {
  list: RefObject<HTMLElement | null>
  // The items in the order shown.
  order: readonly string[]
  // What the list is of; the items of another folder do not travel.
  of?: string
  selector?: string
  // R-792: rows that are added fade in, rows taken out fade away. The list must be positioned (not `static`).
  fades?: boolean
}

// R-768: put inside a list, moves its items to their new places when one is added or removed or the order changes.
// A class, as only a class can read the page just before React changes it.
export class ItemMoves extends Component<ItemMovesProps> {
  override getSnapshotBeforeUpdate(previous: ItemMovesProps): Places | null {
    const { list, order, of, selector = ITEMS } = this.props
    const isSame =
      previous.order === order ||
      (previous.order.length === order.length && previous.order.every((id, i) => id === order[i]))
    if (isSame || previous.of !== of || isMoving || !list.current || isReducedMotion()) return null
    return readPlaces(list.current, selector)
  }

  override componentDidUpdate(_props: ItemMovesProps, _state: unknown, before?: Places | null) {
    const { list, selector = ITEMS, fades } = this.props
    if (!before || !list.current) return
    stopMoves(list.current)
    const after = readPlaces(list.current, selector)
    takeDrop(before, after)
    if (fades) fadeChanges(list.current, before, after)
    play(list.current, before, after)
  }

  override render() {
    return null
  }
}

interface Slide {
  animation?: Animation
  timer: number
}

const slides = new WeakMap<HTMLElement, Slide>()

// Drops a slide on its way: the side is at once where its `data-open` puts it.
export function endSlide(slot: HTMLElement) {
  const slide = slides.get(slot)
  if (!slide) return
  slides.delete(slot)
  window.clearTimeout(slide.timer)
  slide.animation?.cancel()
  delete slot.dataset.sliding
}

// R-778: opens or closes a side of the window. While it slides nothing else is laid out: an opening side lies over the
// middle (`data-sliding="over"`), a closing one leaves its place free (`"docked"`). Then the middle changes once.
export function slidePane({
  slot,
  pane,
  side,
  open,
  isShown = false,
  middle,
  done,
}: {
  slot: HTMLElement
  pane: HTMLElement
  side: 'left' | 'right'
  open: boolean
  // Already in view over the page (the peeking sidebar): only the middle still has to make room.
  isShown?: boolean
  middle: HTMLElement
  done?: () => void
}) {
  const away = side === 'left' ? 'translateX(-100%)' : 'translateX(100%)'
  let from = open && !isShown ? away : 'none'
  const previous = slides.get(slot)
  if (previous) {
    // Turned round half way: back from where it is, and the middle, not changed yet, stays as it is.
    from = getComputedStyle(pane).transform
    window.clearTimeout(previous.timer)
  } else slot.dataset.sliding = open ? 'over' : 'docked'
  const settle = () => {
    if (slides.get(slot) !== slide) return
    slides.delete(slot)
    window.clearTimeout(slide.timer)
    moveItems(middle, () => delete slot.dataset.sliding)
    slide.animation?.cancel()
    done?.()
  }
  const animation =
    isShown && !previous
      ? undefined
      : pane.animate([{ transform: from }, { transform: open ? 'none' : away }], {
          duration: MOTION,
          easing: EASE,
          fill: 'forwards',
        })
  previous?.animation?.cancel()
  // The timer is for a window nobody sees, where animations do not end.
  const slide: Slide = { animation, timer: window.setTimeout(settle, animation ? MOTION * 3 : 0) }
  slides.set(slot, slide)
  if (animation) animation.onfinish = settle
}
