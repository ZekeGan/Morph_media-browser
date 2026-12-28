import { type ReactNode, useEffect, useRef, useState } from 'react'

import { MOTION_FAST } from '../common/motion'
import { isReducedMotion } from '../common/moveItems'

// R-791: a notice over a reader fades in and out. It can be used at once; while it leaves it keeps what it said and
// takes no input. `children` is only asked while the notice is open.
export function ReaderNotice({
  open,
  className,
  children,
}: {
  open: boolean
  className?: string
  children: () => ReactNode
}) {
  const last = useRef<{ className?: string; content: ReactNode }>({ content: null })
  if (open) last.current = { className, content: children() }
  const [mounted, setMounted] = useState(open)
  if (open && !mounted) setMounted(true)
  useEffect(() => {
    if (open || !mounted) return
    const timer = setTimeout(() => setMounted(false), isReducedMotion() ? 0 : MOTION_FAST)
    return () => clearTimeout(timer)
  }, [open, mounted])
  if (!open && !mounted) return null
  return (
    <div
      className={'reader-notice' + (last.current.className ? ' ' + last.current.className : '')}
      role="status"
      data-leaving={!open || undefined}
      inert={!open}
      aria-hidden={!open || undefined}
    >
      {last.current.content}
    </div>
  )
}
