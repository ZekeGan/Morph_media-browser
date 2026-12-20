import { useEffect } from 'react'

// R-634: coordinates WebView2's memory usage target level across heavy media viewers.
// While a viewer (image reader or video player) is actively mounted we stay at NORMAL for peak responsiveness;
// after leaving viewers or folder pages (or when a background video finishes and releases its decoder) we nudge
// WebView2 to LOW so Chromium purges freed image/video/GPU caches and returns allocator pages to Windows.
let activeViewers = 0
let trimTimer: ReturnType<typeof setTimeout> | undefined

export function requestMemoryTrim(delayMs = 450, force = false) {
  if (trimTimer !== undefined) clearTimeout(trimTimer)
  trimTimer = setTimeout(() => {
    trimTimer = undefined
    if (force || activeViewers === 0) {
      window.desktop?.memoryLevel?.('low')
    }
  }, delayMs)
}

export function useActiveMedia() {
  useEffect(() => {
    activeViewers++
    if (trimTimer !== undefined) {
      clearTimeout(trimTimer)
      trimTimer = undefined
    }
    window.desktop?.memoryLevel?.('normal')
    return () => {
      activeViewers = Math.max(0, activeViewers - 1)
      if (activeViewers === 0) requestMemoryTrim(450)
    }
  }, [])
}

export function releaseImageNode(node: HTMLImageElement | null) {
  if (!node) return
  node.removeAttribute('src')
  node.src = ''
}
