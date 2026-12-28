import { type RefObject, useEffect, useRef } from 'react'

import { keyboardNavigation } from '../common/inputModality'
import { consume } from '../common/readerInput'
import {
  isHelpOpen,
  isTyping,
  overlayShown,
  pressedKey,
  type ShortcutId,
  shortcutIn,
} from '../common/shortcuts'

// The video player's settings are left out: the player says itself, with `paused`, when they are open.
const menus =
  '.mantine-Menu-dropdown,.mantine-Select-dropdown,.mantine-Popover-dropdown:not(.player-settings),.mantine-Drawer-content,.mantine-Modal-content'
const pagesOver =
  '.reader,.document-viewer,.media-viewer-shell:not(.global-playback),[role="dialog"]:not(.global-playback)'
// What a key means on its own: Space presses a button, arrows move a slider or change the tab.
const pressable = 'button,a[href],summary,label,input,[role="button"],[role="tab"]'
const arrowed = '[role="slider"],[role="tab"],input'
const held: ShortcutId[] = [
  'play.back5',
  'play.forward5',
  'play.back10',
  'play.forward10',
  'play.louder',
  'play.quieter',
]

// The keys of the music and the video player. They work anywhere in the big player and the media viewer, and in a
// small player or one on a folder page while it has the focus. What the queue plays also answers play / pause from
// everywhere else (R-709): a button that was only clicked does not keep Space, one reached with Tab does. Of the music
// and the video player in their small sizes, that is the one that sounded last (`isLast`, R-780).
export function usePlayerKeys(
  root: RefObject<HTMLElement | null>,
  actions: Partial<Record<ShortcutId, (() => unknown) | undefined>>,
  { paused = false, isLast }: { paused?: boolean; isLast?: () => boolean } = {}
) {
  const latest = useRef({ actions, paused, isLast })
  latest.current = { actions, paused, isLast }
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const own = root.current
      if (!own || latest.current.paused || event.defaultPrevented) return
      const id = shortcutIn(event, 'player')
      const action = id && latest.current.actions[id]
      if (!action || isHelpOpen() || isTyping(event)) return
      const target = event.target as HTMLElement
      const shell = own.closest<HTMLElement>('.global-playback,.media-viewer-shell')
      const big = !!shell?.matches('.media-viewer-shell')
      const queue = !!shell?.matches('.global-playback')
      if (id === 'play.toggle' && queue && !big) {
        if (!latest.current.isLast?.() || document.querySelector('.playback-full')) return
      }
      const inside = (shell ?? own).contains(target) || (big && target === document.body)
      if (!inside) {
        if (id !== 'play.toggle' || !queue) return
        // A player on a folder page answers for itself.
        if (target.closest('.video-viewer,.audio-viewer') && !target.closest('.global-playback')) {
          return
        }
        if (overlayShown(pagesOver)) return
      }
      if (overlayShown(menus)) return
      const key = pressedKey(event)
      if (key === 'Space' && keyboardNavigation() && target.closest(pressable)) return
      if (key?.startsWith('Arrow') && target.closest(arrowed)) return
      consume(event)
      if (!event.repeat || held.includes(id)) action()
    }
    // Before anything under it: Space on a clicked button would press it again.
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  }, [root])
}
