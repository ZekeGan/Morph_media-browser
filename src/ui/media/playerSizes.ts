// R-781: the size each player was last put in, kept in the local settings of this computer. Only what the user chose
// counts; the music that gives way to a video does not. A video is never remembered in the bar.
import type { PlayerSizeChoice } from '../../shared/requests'

import type { PlayerKind } from './soundDesk'

export type PlayerSize = PlayerSizeChoice

const known: Record<PlayerKind, readonly PlayerSize[]> = {
  audio: ['full', 'mini', 'bar'],
  video: ['full', 'mini'],
}
const sizes: Partial<Record<PlayerKind, PlayerSize>> = {}
let isLoaded = false

export function loadPlayerSizes() {
  if (isLoaded) return
  isLoaded = true
  void window.desktop
    ?.workspace()
    .then(({ prefs }) => {
      for (const kind of ['audio', 'video'] as const) {
        sizes[kind] ??= known[kind].find((size) => size === prefs.playerSizes?.[kind])
      }
    })
    .catch(() => {})
}

export const rememberedSize = (kind: PlayerKind) => sizes[kind]

export function rememberSize(kind: PlayerKind, size: PlayerSize) {
  if (sizes[kind] === size || !known[kind].includes(size)) return
  sizes[kind] = size
  // A failed save keeps the choice for this session.
  void window.desktop
    .updateWorkspace({ action: 'playerSize', player: kind, value: size })
    .catch(() => {})
}
