import { type RefObject, useRef } from 'react'

// R-744, R-746: the keys that move an enlarged page or a webtoon slide it instead of jumping, so the line being read
// can be followed.
interface Stride {
  // How far one press moves the page.
  press: number
  // While a key is held the page keeps chasing a point this far ahead of it.
  held: number
  // How quickly the page closes in on where it is going, per second.
  pace: number
}

// An enlarged page: held down, about 600 pixels a second.
const pageStride: Stride = { press: 100, held: 50, pace: 12 }

// A webtoon: a press goes on by most of the window, leaving the last lines on screen to read on from. The way is
// longer, so it takes a little more time; held down, about one and a half windows a second.
export const webtoonStride = (height: number): Stride => ({
  press: height * 0.9,
  held: height * 0.2,
  pace: 8,
})

// How long the page has to rest at its end before a key may turn it.
const restBeforeTurn = 500

export function useGlide(viewport: RefObject<HTMLElement | null>) {
  const slide = useRef<
    | {
        at: number
        target: number
        pace: number
        // Where the page really was after the last step.
        shown: number
        last: number
        frame: number
      }
    | undefined
  >(undefined)
  const movedAt = useRef(-Infinity)
  const stop = () => {
    if (slide.current) cancelAnimationFrame(slide.current.frame)
    slide.current = undefined
  }
  // Another page is on screen, or the same one in another size: nothing has moved yet.
  const reset = () => {
    stop()
    movedAt.current = -Infinity
  }
  const next = (now: number) => {
    const state = slide.current
    const element = viewport.current
    if (!state || !element) return
    const seconds = Math.min(50, Math.max(0, now - state.last)) / 1000
    state.last = now
    // A picture above that has just loaded moves everything, and the browser scrolls along with it: so does the slide.
    const drift = element.scrollTop - state.shown
    if (Math.abs(drift) > 1) {
      state.at += drift
      state.target += drift
    }
    state.at += (state.target - state.at) * (1 - Math.exp(-state.pace * seconds))
    const arrived = Math.abs(state.target - state.at) < 0.5
    element.scrollTop = arrived ? state.target : state.at
    state.shown = element.scrollTop
    movedAt.current = performance.now()
    if (arrived) slide.current = undefined
    else state.frame = requestAnimationFrame(next)
  }
  // Moves the page and says whether it moved; false once there is nothing further that way.
  const move = (direction: 1 | -1, held: boolean, stride = pageStride) => {
    const element = viewport.current
    if (!element) return false
    const max = Math.max(0, element.scrollHeight - element.clientHeight)
    const at = slide.current?.at ?? element.scrollTop
    const from = held ? at : (slide.current?.target ?? at)
    const target = Math.min(
      max,
      Math.max(0, from + direction * (held ? stride.held : stride.press))
    )
    if (Math.abs(target - at) < 1) return !!slide.current
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      element.scrollTop = target
      movedAt.current = performance.now()
      return true
    }
    if (slide.current) slide.current.target = target
    else {
      slide.current = {
        at,
        target,
        pace: stride.pace,
        shown: at,
        last: performance.now(),
        frame: requestAnimationFrame(next),
      }
    }
    return true
  }
  const rested = () => performance.now() - movedAt.current >= restBeforeTurn
  return { move, stop, reset, rested }
}
