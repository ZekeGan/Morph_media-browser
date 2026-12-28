import { useLayoutEffect, useRef } from 'react'

import { EASE, MOTION_FAST } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'
import { t as tr } from '../i18n'

// How long .panel-skeleton waits before it can be seen.
const SEEN_AFTER = 250

// What the right panel shows while a folder's content is on its way: the shape of the page, not an empty line.
export function PanelSkeleton() {
  const skeleton = useRef<HTMLDivElement>(null)
  // R-796: what takes its place fades in, but only after a wait that was long enough to see.
  useLayoutEffect(() => {
    const place = skeleton.current?.parentElement
    const since = performance.now()
    return () => {
      if (!place?.matches('.panel-view, .folder-panel-dock-settings')) return
      if (performance.now() - since < SEEN_AFTER || isReducedMotion()) return
      place.animate({ opacity: [0, 1] }, { duration: MOTION_FAST, easing: EASE })
    }
  }, [])
  return (
    <div
      ref={skeleton}
      className="panel-skeleton"
      role="status"
      aria-busy="true"
      aria-label={tr('載入內容…')}
    >
      <i style={{ width: '38%' }} />
      <i style={{ width: '92%' }} />
      <i style={{ width: '78%' }} />
      <div>
        <i />
        <i />
        <i />
      </div>
    </div>
  )
}
