import { useEffect, useRef, useState } from 'react'

// R-680: one timing and one owner for every sign of waiting (UI_RULES, loading feedback). A wait shorter than the
// delay shows nothing; once shown, a sign stays long enough to be read instead of flashing.
export const FEEDBACK_DELAY = 250
export const FEEDBACK_MINIMUM = 300

// Work on the whole library or many folders: the top bar shows it, so the button that started it does not spin.
const globalTasks: ReadonlySet<string> = new Set([
  'scan',
  'create',
  'link',
  'createBackup',
  'restoreBackup',
  'cleanup',
  'removeProject',
  'fullRemoval',
  'folderKinds',
])
export const isGlobalTask = (action: string | null) => !!action && globalTasks.has(action)

// What to show next and in how many milliseconds; undefined when what is shown is already right. Another value never
// replaces a shown one directly: the shown one ends first, then the new one waits its own delay.
export function nextFeedback<T>(
  value: T | null,
  shown: T | null,
  shownAt: number,
  now: number
): { show: T | null; wait: number } | undefined {
  if (value === shown) return undefined
  if (shown === null) return { show: value, wait: FEEDBACK_DELAY }
  return { show: null, wait: Math.max(0, shownAt + FEEDBACK_MINIMUM - now) }
}

function useSteadyValue<T>(value: T | null): T | null {
  const [shown, setShown] = useState<T | null>(null)
  const shownAt = useRef(0)
  useEffect(() => {
    const next = nextFeedback(value, shown, shownAt.current, performance.now())
    if (!next) return
    const timer = window.setTimeout(() => {
      shownAt.current = performance.now()
      setShown(next.show)
    }, next.wait)
    return () => window.clearTimeout(timer)
  }, [value, shown])
  return shown
}

export const useSteadyLoading = (active: boolean) => useSteadyValue(active ? true : null) === true

// The one action a panel or dialog is waiting for. `pending` changes at once (for what is disabled), `spinning` is the
// steady one (for the button's spinner). While one runs, another call does nothing, so a second click before the
// spinner appears is harmless; what follows the request belongs inside `action`.
export function usePendingAction() {
  const [pending, setPending] = useState<string | null>(null)
  const running = useRef(false)
  const spinning = useSteadyValue(pending)
  const runPending = async (key: string, action: () => Promise<unknown>): Promise<void> => {
    if (running.current) return
    running.current = true
    setPending(key)
    try {
      await action()
    } finally {
      running.current = false
      setPending(null)
    }
  }
  return { pending, spinning, runPending }
}
