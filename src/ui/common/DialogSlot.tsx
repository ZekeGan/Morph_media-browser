import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { loadable } from './loadable'
import { MOTION } from './motion'

// R-798: a dialog that is only in the page while it is needed. It is put there closed and opened before the next frame,
// and taken out after it has closed, so it can grow out of its button and shrink back. With `keep` it stays once opened.
export function DialogSlot({
  open,
  keep = false,
  children,
}: {
  open: boolean
  keep?: boolean
  children: (opened: boolean) => ReactNode
}) {
  const [isThere, setThere] = useState(open)
  // The portal of a dialog takes its content one step after it was put in the page. Content that starts out open would
  // simply be there, without its transition.
  const [isFilled, setFilled] = useState(false)
  const [opened, setOpened] = useState(false)
  if (open && !isThere) setThere(true)
  useLayoutEffect(() => setFilled(isThere), [isThere])
  useLayoutEffect(() => setOpened(open && isFilled), [open, isFilled])
  useEffect(() => {
    if (open || keep || !isThere) return
    const timer = setTimeout(() => setThere(false), MOTION * 2)
    return () => clearTimeout(timer)
  }, [open, keep, isThere])
  return isThere ? children(opened) : null
}

// The same for a dialog whose code comes with its first opening: it opens once the code is there. Rendered always;
// nothing is loaded or in the page before `opened`.
export function loadableDialog<Props extends { opened: boolean }>(
  load: () => Promise<ComponentType<Props>>,
  { keep = false } = {}
) {
  const Slotted = (Part: ComponentType<Props>) =>
    function SlottedDialog(props: Props) {
      return (
        <DialogSlot open={props.opened} keep={keep}>
          {(opened) => <Part {...props} opened={opened} />}
        </DialogSlot>
      )
    }
  const Loaded = loadable(async () => Slotted(await load()))

  function LoadableDialog(props: Props) {
    const [isAsked, setAsked] = useState(props.opened)
    if (props.opened && !isAsked) setAsked(true)
    return isAsked ? <Loaded {...props} /> : null
  }

  return Object.assign(LoadableDialog, { preload: Loaded.preload })
}

/** What a dialog showed last stays in it while it closes, although what it was about is gone. */
export function KeepLast({ children }: { children: ReactNode }) {
  const last = useRef(children)
  if (children) last.current = children
  return last.current
}
