import { useSyncExternalStore } from 'react'

import { isPlayOrder, type PlayOrder, playOrders } from '../../shared/workspace'

import { Icon, type IconName } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'

// What happens when a track or video ends, shared by every player in the window (R-268) and kept in the local
// workspace settings. A failed save keeps the choice for this session. Until the user picks one, the next track
// follows (R-390); a stored choice, including "stop", is kept.
let order: PlayOrder = 'next'
let loaded = false
let chosen = false
const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}

export function setPlayOrder(value: PlayOrder) {
  order = value
  chosen = true
  notify()
  void window.desktop.updateWorkspace({ action: 'playOrder', value }).catch(() => {})
}

function load() {
  if (loaded) return
  loaded = true
  void window.desktop
    .workspace()
    .then((state) => {
      const saved = state.prefs.playOrder
      if (!chosen && isPlayOrder(saved) && saved !== order) {
        order = saved
        notify()
      }
    })
    .catch(() => {})
}

export function usePlayOrder() {
  return useSyncExternalStore(
    (listener) => {
      load()
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => order
  )
}

const icons: Record<PlayOrder, IconName> = {
  stop: 'play-once',
  next: 'auto-next',
  all: 'repeat',
  one: 'repeat-one',
}

export const playOrderLabel = (value: PlayOrder) =>
  value === 'next'
    ? tr('播放順序：接續下一首')
    : value === 'all'
      ? tr('播放順序：全部循環')
      : value === 'one'
        ? tr('播放順序：單曲循環')
        : tr('播放順序：播完停止')

const orderName = (value: PlayOrder) =>
  value === 'next'
    ? tr('接續下一首')
    : value === 'all'
      ? tr('全部循環')
      : value === 'one'
        ? tr('單曲循環')
        : tr('播完停止')

// One button, one click per step: stop → next → loop all → loop one → stop. The tooltip names the current order and
// the one a click switches to; it sits above the player overlays (R-273). Lit only while something repeats (R-748).
export function PlayOrderButton({
  size = 'md',
  iconSize = 16,
}: {
  size?: string | number
  iconSize?: number
}) {
  const value = usePlayOrder()
  const label = playOrderLabel(value)
  const following = playOrders[(playOrders.indexOf(value) + 1) % playOrders.length]
  return (
    <TipIconButton
      label={tr('{0}（按一下改為{1}）', label, orderName(following))}
      tooltipProps={{ zIndex: 'var(--layer-viewer-menu)' }}
      keepOnPress
      className="playback-switch play-order"
      size={size}
      variant="subtle"
      aria-label={label}
      aria-pressed={value === 'all' || value === 'one'}
      onClick={() => setPlayOrder(following)}
    >
      <Icon name={icons[value]} size={iconSize} />
    </TipIconButton>
  )
}
