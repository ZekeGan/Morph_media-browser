import { Component, type RefObject } from 'react'

import type { GalleryMode } from '../../shared/gallery'

import { EASE, MOTION, MOTION_FAST } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'

// R-817: the gallery's ways of showing its files slide like the views under a row of tabs. There is only one gallery:
// what slides out is a still copy of the tiles that were in view, which nothing else in the page can find or use.

// In the order of their buttons.
const ORDER: readonly GalleryMode[] = ['masonry', 'manga', 'list']
// With more than this in view a copy costs too much; the new view only fades in.
const LIMIT = 150

interface Old {
  copy?: HTMLElement
  // Where the copy starts in the window.
  top: number
}

const itemsInView = (grid: HTMLElement, view: DOMRect) =>
  [
    ...grid.querySelectorAll<HTMLElement>(
      ':scope > :is(.gallery-tile, .gallery-source-header):not([inert])'
    ),
  ].filter((item) => {
    const box = item.getBoundingClientRect()
    return box.bottom > view.top && box.top < view.bottom
  })

// A copied picture shows what the first one shows now, or nothing yet; a moving one stands still.
function copyPicture(picture: HTMLImageElement, copy: HTMLImageElement) {
  copy.decoding = 'sync'
  if (!picture.complete || !picture.naturalWidth) {
    copy.removeAttribute('src')
    copy.alt = ''
    return
  }
  if (!picture.dataset.animated) return
  const { clientWidth, clientHeight, naturalWidth, naturalHeight } = picture
  const scale = Math.min(1, (clientWidth * devicePixelRatio) / naturalWidth)
  const still = document.createElement('canvas')
  still.width = Math.max(1, Math.round(naturalWidth * scale))
  still.height = Math.max(1, Math.round(naturalHeight * scale))
  still.getContext('2d')?.drawImage(picture, 0, 0, still.width, still.height)
  Object.assign(still.style, {
    display: 'block',
    width: `${clientWidth}px`,
    height: `${clientHeight}px`,
    objectFit: getComputedStyle(picture).objectFit,
  })
  copy.replaceWith(still)
}

function copyItem(item: HTMLElement, inside: number) {
  const copy = item.cloneNode(true) as HTMLElement
  // Not found by what looks for tiles (thumbMotion, moveItems); the styles know both names.
  copy.classList.replace('gallery-tile', 'gallery-copy-tile')
  copy.classList.replace('gallery-source-header', 'gallery-copy-header')
  for (const name of ['data-index', 'data-media']) copy.removeAttribute(name)
  for (const part of copy.querySelectorAll('[id]')) part.removeAttribute('id')
  copy.style.top = `${parseFloat(item.style.top) - inside}px`
  const copies = copy.querySelectorAll('img')
  item.querySelectorAll('img').forEach((picture, index) => copyPicture(picture, copies[index]))
  return copy
}

function copyView(grid: HTMLElement): Old | null {
  const view = grid.closest('.folder-panel-body')?.getBoundingClientRect()
  if (!view) return null
  const frame = grid.getBoundingClientRect()
  const top = Math.max(frame.top, view.top)
  const items = itemsInView(grid, view)
  if (!items.length || items.length > LIMIT) return { top }
  const copy = grid.cloneNode(false) as HTMLElement
  copy.classList.add('gallery-copy')
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  copy.style.height = `${Math.min(frame.bottom, view.bottom) - top}px`
  copy.append(...items.map((item) => copyItem(item, top - frame.top)))
  return { copy, top }
}

interface PresentationSlideProps {
  grid: RefObject<HTMLElement | null>
  mode: GalleryMode
  // Called right before the page changes, on what showed the files until now.
  leave: () => void
}

// A class, as only a class can read the page just before React changes it.
export class PresentationSlide extends Component<PresentationSlideProps> {
  private stop?: () => void

  override getSnapshotBeforeUpdate(previous: PresentationSlideProps): Old | null {
    const { grid, mode } = this.props
    if (previous.mode === mode || !grid.current) return null
    previous.leave()
    return isReducedMotion() ? null : copyView(grid.current)
  }

  override componentDidUpdate(previous: PresentationSlideProps, _state: unknown, old?: Old | null) {
    const { grid, mode } = this.props
    if (previous.mode === mode) return
    // Quick clicks: the view left last slides out, the one before it is gone.
    this.stop?.()
    if (!old) return
    const way = ORDER.indexOf(mode) > ORDER.indexOf(previous.mode) ? 1 : -1
    // The gallery still scrolls to the picture looked at and draws what is in view there, before the next frame.
    queueMicrotask(() => {
      if (grid.current?.isConnected) this.start(grid.current, old, way)
    })
  }

  override componentWillUnmount() {
    this.stop?.()
  }

  private start(grid: HTMLElement, { copy, top }: Old, way: 1 | -1) {
    this.stop?.()
    const gallery = grid.parentElement
    const view = grid.closest('.folder-panel-body')?.getBoundingClientRect()
    if (!gallery || !view) return
    const count = itemsInView(grid, view).length
    if (!copy || !count || count > LIMIT) {
      const fade = grid.animate({ opacity: [0, 1] }, { duration: MOTION_FAST, easing: EASE })
      this.stop = () => fade.cancel()
      return
    }
    const timing = { duration: MOTION, easing: EASE }
    copy.style.top = `${top - gallery.getBoundingClientRect().top}px`
    gallery.dataset.sliding = 'true'
    gallery.append(copy)
    const entering = grid.animate({ transform: [`translateX(${way * 100}%)`, 'none'] }, timing)
    const leaving = copy.animate(
      { transform: ['none', `translateX(${way * -100}%)`] },
      { ...timing, fill: 'forwards' }
    )
    const stop = () => {
      if (this.stop !== stop) return
      this.stop = undefined
      window.clearTimeout(timer)
      entering.cancel()
      leaving.cancel()
      copy.remove()
      delete gallery.dataset.sliding
    }
    this.stop = stop
    leaving.onfinish = stop
    // For a window nobody sees, where animations do not end.
    const timer = window.setTimeout(stop, MOTION + 100)
  }

  override render() {
    return null
  }
}
