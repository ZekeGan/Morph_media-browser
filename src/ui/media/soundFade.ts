// The fades between the music and the video player (R-780). A fade only turns down what the element gives out: the
// volume the user chose is kept beside it, and is what the element has again whenever no fade is running.
const STEP_MS = 20

interface Level {
  volume: number
  // 0..1 of the chosen volume.
  part: number
  timer?: ReturnType<typeof setInterval>
  settle?: (isDone: boolean) => void
}

const levels = new WeakMap<HTMLMediaElement, Level>()

function levelOf(node: HTMLMediaElement) {
  let level = levels.get(node)
  if (!level) levels.set(node, (level = { volume: node.volume, part: 1 }))
  return level
}

function apply(node: HTMLMediaElement, level: Level) {
  node.volume = level.volume * level.part
}

function endFade(level: Level, isDone: boolean) {
  clearInterval(level.timer)
  const { settle } = level
  level.settle = undefined
  settle?.(isDone)
}

// The volume the user chose; a running fade goes on below it.
export function setVolume(node: HTMLMediaElement, volume: number) {
  const level = levelOf(node)
  level.volume = volume
  apply(node, level)
}

// At once, ending any fade.
export function setSoundPart(node: HTMLMediaElement, part: number) {
  const level = levelOf(node)
  endFade(level, false)
  level.part = part
  apply(node, level)
}

// From what is heard now; `ms` is the time for the whole way. False when another fade took its place. It counts real
// time, not frames, as it also runs while the window is minimized.
export function fadeSound(node: HTMLMediaElement, to: number, ms: number): Promise<boolean> {
  const level = levelOf(node)
  endFade(level, false)
  const from = level.part
  const duration = ms * Math.abs(to - from)
  if (!duration) return Promise.resolve(true)
  const start = performance.now()
  return new Promise((resolve) => {
    level.settle = resolve
    level.timer = setInterval(() => {
      const way = Math.min(1, (performance.now() - start) / duration)
      level.part = way === 1 ? to : from + (to - from) * way
      apply(node, level)
      if (way === 1) endFade(level, true)
    }, STEP_MS)
  })
}
