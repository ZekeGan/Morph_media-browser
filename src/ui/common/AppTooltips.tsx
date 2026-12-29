// How every tooltip in the window waits and goes away (R-749). Labels and looks stay with each tooltip.
// Invariant: inside this group a tooltip's own openDelay is ignored.
import { Tooltip } from '@mantine/core'
import { type ReactNode, useEffect, useState } from 'react'
import { flushSync } from 'react-dom'

// Closes the open or still waiting tooltip on a press and on Escape, and puts the delay back.
function TooltipDismisser() {
  const [isDismissing, setDismissing] = useState(false)

  useEffect(() => {
    // Opening a tooltip makes the group close all others; closing it restores the delay. Without this, a button
    // that its own click removes leaves the group thinking a tooltip is open, so the next one would not wait.
    const dismiss = () => {
      flushSync(() => setDismissing(true))
      flushSync(() => setDismissing(false))
    }
    // detail 0: a press from the keyboard, which has no pointerdown.
    const pressByKey = (event: MouseEvent) => event.isTrusted && event.detail === 0 && dismiss()
    // An open tooltip would keep Escape to itself; closed first, the viewer or dialog gets it too.
    // On the document, after the window: drawing at once lets an open dialog renew its own listener on the window, and
    // one that is renewed while the key is on its way there never hears it (R-827).
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && dismiss()
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('click', pressByKey, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('click', pressByKey, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [])

  return (
    <Tooltip label="" opened={isDismissing} disabled>
      <span hidden />
    </Tooltip>
  )
}

export function AppTooltips({ children }: { children: ReactNode }) {
  return (
    // The close delay is what lets the neighbour's tooltip show at once: the pointer crosses the gap first.
    <Tooltip.Group openDelay={500} closeDelay={120}>
      {children}
      <TooltipDismisser />
    </Tooltip.Group>
  )
}
