import { type ComponentProps, startTransition, useEffect, useState } from 'react'

import { loadable } from '../common/loadable'
import { travelStarted } from '../common/pageTravel'
import { BrowseSkeleton } from './BrowseSkeleton'

const Workspace = loadable(
  async () => (await import('./BrowseWorkspace')).BrowseWorkspace,
  BrowseSkeleton
)
export const loadBrowseWorkspace = Workspace.preload

// R-718: the browser of a project, loaded apart from the start screen.
export function BrowseEntry(props: Omit<ComponentProps<typeof Workspace>, 'openedAt'>) {
  const [openedAt] = useState(() => performance.now())
  // R-826: the page moves at once, and the folders of a large project are drawn while it does.
  const [isWaiting, setWaiting] = useState(() => !!travelStarted())
  useEffect(() => {
    let isHere = true
    void (travelStarted() ?? Promise.resolve()).then(() => {
      if (isHere) startTransition(() => setWaiting(false))
    })
    return () => {
      isHere = false
    }
  }, [])
  if (isWaiting) return <BrowseSkeleton openedAt={openedAt} />
  return <Workspace {...props} openedAt={openedAt} />
}
