// The queue inside the small sizes of the player (R-763): the bar grows upward with it, the small window downward. The
// tray is laid out once at its full height and slides out from under the player's edge; whatever has to give way
// follows --queue-height on the player and slides along.
import { useLayoutEffect, useRef, useState } from 'react'

import { EmptyState } from '../common/EmptyState'
import { Icon } from '../common/icons'
import { consume } from '../common/readerInput'
import { isHelpOpen, isTyping, overlayShown } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { MediaThumb } from './MediaThumb'
import {
  type Item,
  PlaybackQueue,
  type PlaybackQueueProps,
  rowFallbackCover,
  rowPriorityCover,
  tip,
} from './PlaybackQueue'
import { glide } from './playerMotion'

// Five rows and a hint of the next; the edges and the border of the tray, its title row (R-779) and the cover in the bar
// are as high in media-workspace.css.
const MOST = 296
const EDGES = 17
const HEAD = 32
const THUMB = 28
// What has to stay on screen beside the tray: the small window with a gap, or the bar and the title bar.
const SMALL_WINDOW = 316
const BAR = 92

interface PlaybackTrayProps extends PlaybackQueueProps {
  isOpen: boolean
  isBar: boolean
  current: Item
  close: () => void
  openLarge: () => void
}

// How far the open queue lifts the small window (see .playback-mini).
const liftOf = (shell: Element) => {
  const style = getComputedStyle(shell)
  return parseFloat(style.marginBottom) - parseFloat(style.marginTop)
}

export function PlaybackTray({
  isOpen,
  isBar,
  current,
  close,
  openLarge,
  ...queue
}: PlaybackTrayProps) {
  const tray = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  // It stays until it has slid back in.
  const [isShown, setShown] = useState(isOpen)
  if (isOpen && !isShown) setShown(true)
  // The height it is laid out with, and the one the player makes room for: none while it closes.
  const laid = useRef(0)
  const open = useRef(0)

  const fit = (height: number) => {
    const node = tray.current!
    const shell = node.closest<HTMLElement>('.global-playback')!
    const wasLaid = laid.current
    const wasOpen = open.current
    if (height === wasOpen && height) return
    const wasLifted = liftOf(shell)
    open.current = height
    shell.style.setProperty('--queue-height', height + 'px')
    if (height) {
      laid.current = height
      node.style.setProperty('--queue-list', height - EDGES + 'px')
    }
    const grown = laid.current - wasLaid
    const away = laid.current
    const isClosing = !height
    const sheet = node.querySelector('.playback-tray-sheet')!
    const done = isClosing ? () => setShown(false) : undefined
    if (isBar) {
      glide(sheet, { y: grown }, isClosing ? { y: away } : undefined, done)
      glide(shell.querySelector('.playback-progress')!, { y: height - wasOpen })
      const side = laid.current - EDGES
      const wasSide = wasLaid ? wasLaid - EDGES : THUMB
      glide(
        node.querySelector('.playback-tray-cover')!,
        { scale: wasSide / side },
        isClosing ? { scale: THUMB / side } : undefined
      )
    } else {
      glide(shell, { y: liftOf(shell) - wasLifted })
      // Only the lower edge moves: the title and the rows go the other way and so stand still.
      glide(sheet, { y: -grown }, isClosing ? { y: -away } : undefined, done)
      glide(body.current!, { y: grown }, isClosing ? { y: away } : undefined)
    }
  }

  useLayoutEffect(() => {
    if (!isShown) return
    const shell = tray.current!.closest<HTMLElement>('.global-playback')!
    return () => {
      shell.style.removeProperty('--queue-height')
      laid.current = 0
      open.current = 0
    }
  }, [isShown])

  useLayoutEffect(() => {
    if (!isShown) return
    if (!isOpen) {
      fit(0)
      return
    }
    const box = scroll.current!
    const content = box.firstElementChild as HTMLElement
    const measure = () => {
      const room = window.innerHeight - (isBar ? BAR : SMALL_WINDOW) - EDGES - HEAD
      // One more, as the height is rounded and a part of a pixel would bring up a scrollbar.
      fit(Math.min(content.offsetHeight + 1, MOST, room) + EDGES + HEAD)
    }
    measure()
    const playing = box.querySelector<HTMLElement>('.playback-item.playing')
    if (playing) {
      box.scrollTop = playing.offsetTop - (box.clientHeight - playing.offsetHeight) / 2
    }
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [isOpen, isShown])

  // Only the queue is folded away; what had the focus in it gives it back to the queue button.
  const fold = () => {
    if (tray.current?.contains(document.activeElement)) {
      const shell = tray.current.closest('.global-playback')
      shell?.querySelector<HTMLElement>('[data-queue-button]')?.focus({ preventScroll: true })
    }
    close()
  }

  // Esc closes the queue before anything else on the page answers it, but not before what lies over the page.
  const latestFold = useRef(fold)
  latestFold.current = fold
  useLayoutEffect(() => {
    if (!isOpen) return
    const press = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isHelpOpen() || isTyping(event) || overlayShown()) return
      // With both queues open the one of the player in front goes first (R-780).
      const front = document.querySelector('[data-front] > .playback-tray:not([inert])')
      if (front && front !== tray.current) return
      consume(event)
      latestFold.current()
    }
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  }, [isOpen])

  if (!isShown) return null
  const isVideo = current.file.kind === 'video'
  return (
    <div
      ref={tray}
      className="playback-tray"
      role="group"
      aria-label={tr('媒體佇列')}
      inert={!isOpen}
    >
      <div className="playback-tray-sheet">
        {isBar && (
          // The name in the bar does the same for the keyboard.
          <button
            type="button"
            className="playback-tray-cover"
            tabIndex={-1}
            aria-hidden="true"
            onClick={openLarge}
          >
            <MediaThumb
              entry={current.file}
              size={64}
              priorityCover={rowPriorityCover(current.row)}
              fallbackCover={rowFallbackCover(current.row, true)}
            />
          </button>
        )}
        <div ref={body} className="playback-tray-body">
          <div className="playback-tray-head">
            <strong>
              {tr(isVideo ? '佇列 · {0} 部' : '佇列 · {0} 首', String(queue.items.length))}
            </strong>
            <TipIconButton
              label={tr('收起佇列')}
              tooltipProps={tip}
              size="sm"
              variant="subtle"
              color="gray"
              onClick={fold}
            >
              <span className="playback-tray-arrow" data-up={!isBar || undefined}>
                <Icon name="chevron-down" size={14} />
              </span>
            </TipIconButton>
          </div>
          <div ref={scroll} className="playback-tray-list">
            <div>
              {queue.items.length ? (
                <PlaybackQueue {...queue} />
              ) : (
                <EmptyState
                  isCompact
                  icon={isVideo ? 'video' : 'music'}
                  text={tr('佇列是空的，在檔案上按右鍵可加入')}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
