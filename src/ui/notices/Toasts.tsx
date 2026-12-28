import { Notification, Portal } from '@mantine/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import type { Notice } from '../../shared/notifications'

import { Details } from '../common/Fold'
import { MOTION } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'
import { t as tr, useLocale } from '../i18n'

// R-791: what is taken away stays for the length of its slide out.
function useLinger<T>(value: T) {
  const last = useRef(value)
  const [, setGone] = useState(0)
  if (value || isReducedMotion()) last.current = value
  useEffect(() => {
    if (value || !last.current) return
    const timer = setTimeout(() => {
      last.current = value
      setGone((count) => count + 1)
    }, MOTION)
    return () => clearTimeout(timer)
  }, [!value])
  return last.current
}

export function Toasts({
  notice,
  version,
  close,
  progress,
}: {
  notice?: Notice
  version: number
  close: () => void
  progress: ReactNode
}) {
  useLocale()
  useEffect(() => {
    if (!notice || notice.level !== 'success') return
    const timer = setTimeout(close, 5000)
    return () => clearTimeout(timer)
  }, [notice, version, close])
  const shownProgress = useLinger(progress)
  // A notice that replaces another takes its place at once; only the last one slides out.
  const shown = useLinger(notice)

  return (
    <Portal>
      <div className="app-toasts" aria-live="polite">
        {shownProgress && (
          <Notification
            className="app-toast"
            withCloseButton={false}
            title={tr('處理進度')}
            data-leaving={!progress || undefined}
            inert={!progress}
          >
            {shownProgress}
          </Notification>
        )}
        {shown && (
          <Notification
            className="app-toast"
            color={shown.level === 'error' ? 'red' : shown.level === 'warning' ? 'orange' : 'teal'}
            title={
              shown.level === 'error'
                ? tr('操作未完成')
                : shown.level === 'warning'
                  ? tr('需要注意')
                  : tr('提示')
            }
            onClose={close}
            role={shown.level === 'success' ? 'status' : 'alert'}
            data-level={shown.level}
            data-leaving={!notice || undefined}
            inert={!notice}
          >
            <div className="message">{tr(shown.message)}</div>
            {shown.hint && <div className="notice-hint">{shown.hint}</div>}
            {shown.detail && (
              <Details key={shown.detail} className="notice-detail" summary={tr('技術細節')}>
                <code>{shown.detail}</code>
              </Details>
            )}
          </Notification>
        )}
      </div>
    </Portal>
  )
}
