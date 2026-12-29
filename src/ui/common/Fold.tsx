import {
  type DetailsHTMLAttributes,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { playFold } from './foldMotion'
import { Icon } from './icons'
import { isReducedMotion } from './moveItems'

// R-790: content that unfolds downwards and folds upwards; what follows makes room.
export function Fold({
  open,
  keepMounted = false,
  onFolded,
  id,
  className = '',
  children,
}: {
  open: boolean
  keepMounted?: boolean
  /** The content is out of sight. */
  onFolded?: () => void
  id?: string
  className?: string
  children: ReactNode
}) {
  const fold = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(open)
  // In the page: open, or still folding away.
  const [isShown, setShown] = useState(open)
  if (open && !isShown) setShown(true)
  const latest = useRef(onFolded)
  latest.current = onFolded
  // How much a fold that was stopped on its way showed, for the next one to go on from (R-809).
  const reached = useRef<number | undefined>(undefined)

  useLayoutEffect(() => {
    if (wasOpen.current === open) return
    wasOpen.current = open
    const from = reached.current
    reached.current = undefined
    const done = () => {
      if (open) return
      setShown(false)
      latest.current?.()
    }
    if (isReducedMotion() || !fold.current) return done()
    const stop = playFold(fold.current, open, done, from)
    return () => {
      reached.current = stop()
    }
  }, [open])

  if (!isShown && !open && !keepMounted) return null
  return (
    <div
      ref={fold}
      id={id}
      className={'ui-fold ' + className}
      data-folding={(isShown && !open) || undefined}
      hidden={!isShown && !open}
      inert={!open}
    >
      <div className="ui-fold-body">{children}</div>
    </div>
  )
}

// R-791: the same for something that comes and goes, such as a question asked in place. What it said last stays while
// it folds away.
export function FoldIn({ children, className }: { children: ReactNode; className?: string }) {
  const isThere = !!children
  const last = useRef(children)
  if (isThere) last.current = children
  return (
    <Fold open={isThere} className={className}>
      {last.current}
    </Fold>
  )
}

// Points right while closed and turns down.
export function FoldArrow({ open, size = 12 }: { open: boolean; size?: number }) {
  return (
    <span className="ui-fold-arrow" data-open={open || undefined}>
      <Icon name="chevron-right" size={size} />
    </span>
  )
}

// A native <details> that folds the same way.
export function Details({
  summary,
  defaultOpen = false,
  open: controlled,
  onToggle,
  children,
  ...rest
}: Omit<DetailsHTMLAttributes<HTMLDetailsElement>, 'open' | 'onToggle'> & {
  summary: ReactNode
  defaultOpen?: boolean
  open?: boolean
  onToggle?: (open: boolean) => void
}) {
  const [own, setOwn] = useState(defaultOpen)
  const open = controlled ?? own
  // The browser hides the content as soon as `open` goes, so it stays until the content has folded away.
  const [isShown, setShown] = useState(open)
  if (open && !isShown) setShown(true)
  return (
    <details {...rest} open={open || isShown}>
      <summary
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault()
          setOwn(!open)
          onToggle?.(!open)
        }}
      >
        {summary}
      </summary>
      <Fold open={open} keepMounted onFolded={() => setShown(false)}>
        {children}
      </Fold>
    </details>
  )
}
