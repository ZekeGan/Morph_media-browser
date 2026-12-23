import { useEffect, useRef } from 'react'

type Keys = {
  play: () => unknown
  pause: () => unknown
  previous?: () => unknown
  next?: () => unknown
}

// R-706: the media keys of headphones and keyboards work the playback queue, also while the window is in the
// background. Without `keys` (nothing is open in the queue) they are the browser's own again; without a previous or a
// next one that key does nothing, as the player greys out its button. The title and the cover are not given: WebView2
// does not pass navigator.mediaSession.metadata on to Windows (checked with version 159).
export function useMediaKeys(keys: Keys | undefined) {
  const latest = useRef(keys)
  latest.current = keys
  const active = !!keys
  const hasPrevious = !!keys?.previous
  const hasNext = !!keys?.next
  useEffect(() => {
    if (!active) return
    const session = navigator.mediaSession
    session.setActionHandler('play', () => latest.current?.play())
    session.setActionHandler('pause', () => latest.current?.pause())
    session.setActionHandler(
      'previoustrack',
      hasPrevious ? () => latest.current?.previous?.() : null
    )
    session.setActionHandler('nexttrack', hasNext ? () => latest.current?.next?.() : null)
    return () => {
      for (const action of ['play', 'pause', 'previoustrack', 'nexttrack'] as const) {
        session.setActionHandler(action, null)
      }
    }
  }, [active, hasPrevious, hasNext])
}
