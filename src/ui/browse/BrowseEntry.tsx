import { type ComponentProps, useState } from 'react'

import { loadable } from '../common/loadable'
import { BrowseSkeleton } from './BrowseSkeleton'

const Workspace = loadable(
  async () => (await import('./BrowseWorkspace')).BrowseWorkspace,
  BrowseSkeleton
)
export const loadBrowseWorkspace = Workspace.preload

// R-718: the browser of a project, loaded apart from the start screen.
export function BrowseEntry(props: Omit<ComponentProps<typeof Workspace>, 'openedAt'>) {
  const [openedAt] = useState(() => performance.now())
  return <Workspace {...props} openedAt={openedAt} />
}
