import type { RefObject } from 'react'

// The player's keys.
export function useVideoKeys({
  menuOpen,
  video,
  showControls,
  togglePlay,
  changeAudio,
  audio,
  toggleFullscreen,
  toggleCaptions,
  seek,
}: {
  menuOpen: boolean
  video: RefObject<HTMLVideoElement | null>
  showControls: () => void
  togglePlay: () => void
  changeAudio: (volume: number, muted: boolean) => void
  audio: { volume: number; muted: boolean }
  toggleFullscreen: () => Promise<void>
  toggleCaptions: () => void
  seek: (value: number) => void
}) {
  const keyboard = (event: React.KeyboardEvent) => {
    if (
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing ||
      menuOpen
    ) {
      return
    }

    const target = event.target as HTMLElement

    if (target.closest('input,select,textarea,[contenteditable="true"]')) return

    const key = event.key.toLowerCase()
    const node = video.current
    if (!node) return

    if (event.repeat && ['k', ' ', 'm', 'f', 'c'].includes(key)) return

    if (key === ' ' && target.closest('button')) return

    if (
      [
        'k',
        ' ',
        'm',
        'f',
        'c',
        'j',
        'l',
        'arrowleft',
        'arrowright',
        'arrowup',
        'arrowdown',
      ].includes(key)
    ) {
      event.preventDefault()
      event.stopPropagation()
      showControls()

      if (key === 'k' || key === ' ') togglePlay()
      else if (key === 'm') {
        changeAudio(audio.volume || 0.5, audio.volume === 0 ? false : !audio.muted)
      } else if (key === 'f') void toggleFullscreen()
      else if (key === 'c') toggleCaptions()
      else if (['j', 'l', 'arrowleft', 'arrowright'].includes(key)) {
        seek(
          node.currentTime +
            (['j', 'arrowleft'].includes(key) ? -1 : 1) * (['j', 'l'].includes(key) ? 10 : 5)
        )
      } else {
        changeAudio(
          Math.max(0, Math.min(1, audio.volume + (key === 'arrowup' ? 0.05 : -0.05))),
          false
        )
      }
    }
  }
  return { keyboard }
}
