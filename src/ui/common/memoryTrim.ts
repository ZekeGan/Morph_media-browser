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

// R-681: someone who works in another program, or has left the computer, gets the memory back as well.
const AWAY_MS = 15_000
const IDLE_MS = 120_000
const ACTIVITY = ['pointermove', 'pointerdown', 'wheel', 'keydown'] as const

const playing = () =>
  [...document.querySelectorAll<HTMLMediaElement>('audio,video')].some(
    (media) => !media.paused && !media.ended
  )

// What happens inside a frame (a PDF) never reaches this page, so while one has the focus it counts as in use.
const inFrame = () => document.hasFocus() && document.activeElement instanceof HTMLIFrameElement

export function useIdleTrim() {
  useEffect(() => {
    let last = performance.now()
    let released = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      const left = last + (document.hasFocus() ? IDLE_MS : AWAY_MS) - performance.now()
      if (left > 0) {
        timer = setTimeout(check, left)
      } else if (activeViewers > 0 || playing() || inFrame()) {
        timer = setTimeout(check, AWAY_MS)
      } else {
        timer = undefined
        released = true
        window.desktop?.memoryLevel?.('low')
      }
    }
    const restart = () => {
      clearTimeout(timer)
      last = performance.now()
      check()
    }
    // Moving the pointer only notes the time; the timer that is running looks at it.
    const active = () => {
      last = performance.now()
      if (!released) return
      released = false
      window.desktop?.memoryLevel?.('normal')
      check()
    }
    const focus = () => {
      active()
      restart()
    }
    restart()
    window.addEventListener('blur', restart)
    window.addEventListener('focus', focus)
    for (const name of ACTIVITY) window.addEventListener(name, active, { passive: true })
    return () => {
      clearTimeout(timer)
      window.removeEventListener('blur', restart)
      window.removeEventListener('focus', focus)
      for (const name of ACTIVITY) window.removeEventListener(name, active)
    }
  }, [])
}

export function releaseImageNode(node: HTMLImageElement | null) {
  if (!node) return
  node.removeAttribute('src')
  node.src = ''
}
