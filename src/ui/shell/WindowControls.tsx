import { useEffect, useState } from 'react'

import { Icon } from '../common/icons'
import { t as tr, useLocale } from '../i18n'

export function WindowControls({ onError }: { onError?: (message: string) => void }) {
  useLocale()
  const [maximized, setMaximized] = useState(false)
  const fail = (error: unknown) => onError?.(String(error))
  useEffect(() => {
    let alive = true
    window.desktop
      .windowAction('state')
      .then((state) => {
        if (alive) setMaximized(state.maximized)
      })
      .catch(fail)
    const remove = window.desktop.onWindowState((state) => setMaximized(state.maximized))
    return () => {
      alive = false
      remove()
    }
  }, [])
  const act = (action: 'minimize' | 'toggleMaximize' | 'close') => {
    void window.desktop.windowAction(action).catch(fail)
  }
  return (
    <div className="window-controls">
      <button aria-label={tr('最小化視窗')} onClick={() => act('minimize')}>
        −
      </button>
      <button
        aria-label={maximized ? tr('還原視窗') : tr('最大化視窗')}
        onClick={() => act('toggleMaximize')}
      >
        <Icon name={maximized ? 'restore' : 'maximize'} size={15} />
      </button>
      <button className="window-close" aria-label={tr('關閉視窗')} onClick={() => act('close')}>
        <Icon name="close" size={16} />
      </button>
    </div>
  )
}
