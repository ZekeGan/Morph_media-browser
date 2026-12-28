import { useEffect, useRef, useState } from 'react'

import { t as tr } from '../i18n'

type AudioPrefs = {
  volume: number
  muted: boolean
}

// The music and the video player can be open together (R-780): they have one volume.
const players = new Set<(value: AudioPrefs) => void>()
// Chosen but not saved yet: a player that opens meanwhile, such as the one of the next song, starts with it.
let unsaved: AudioPrefs | undefined

export function useVideoAudio() {
  const [value, setValue] = useState<AudioPrefs>({ volume: 1, muted: false })
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')

  const current = useRef(value)
  const mounted = useRef(false)
  const blocked = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const persist = () => {
    timer.current = undefined

    if (blocked.current) return

    const saved = current.current
    void window.desktop
      .updateWorkspace({ action: 'videoAudio', value: saved })
      .then(() => {
        if (unsaved === saved) unsaved = undefined
      })
      .catch((reason) => {
        if (mounted.current) setError(tr('音量偏好尚未保存：') + String(reason))
      })
  }

  useEffect(() => {
    mounted.current = true

    let alive = true

    window.desktop
      .workspace()
      .then((state) => {
        if (!alive) return

        blocked.current = !!state.error

        current.current = unsaved ?? state.prefs.videoAudio ?? { volume: 1, muted: false }
        setValue(current.current)

        if (state.error) setError(tr('音量偏好無法讀取，暫用本次設定。'))
      })
      .catch(() => {
        if (alive) {
          blocked.current = true
          setError(tr('音量偏好無法讀取，暫用本次設定。'))
        }
      })
      .finally(() => {
        if (alive) setReady(true)
      })

    return () => {
      alive = false
      mounted.current = false
      if (timer.current) {
        clearTimeout(timer.current)
        persist()
      }
    }
  }, [])

  const take = useRef((next: AudioPrefs) => {
    current.current = next
    setValue(next)
  }).current
  useEffect(() => {
    players.add(take)
    return () => void players.delete(take)
  }, [])

  const change = (next: AudioPrefs) => {
    unsaved = next
    take(next)
    for (const tell of players) if (tell !== take) tell(next)
    setError('')

    if (timer.current) clearTimeout(timer.current)

    if (!blocked.current) timer.current = setTimeout(persist, 250)
  }

  return { ...value, ready, error, change }
}
