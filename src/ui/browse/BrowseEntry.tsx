import { type ComponentProps, useEffect, useState } from 'react'

import { BrowseSkeleton } from './BrowseSkeleton'

type Workspace = typeof import('./BrowseWorkspace').BrowseWorkspace

let loaded: Workspace | undefined

export const loadBrowseWorkspace = async () => {
  loaded = (await import('./BrowseWorkspace')).BrowseWorkspace
  return loaded
}

// R-718: the browser of a project, loaded apart from the start screen. Not with `lazy`: React shows its fallback even
// when the code is already there, and then keeps it for 300 ms.
export function BrowseEntry(props: Omit<ComponentProps<Workspace>, 'openedAt'>) {
  const [openedAt] = useState(() => performance.now())
  const [state, setState] = useState<{ Workspace?: Workspace; error?: unknown }>({
    Workspace: loaded,
  })
  useEffect(() => {
    if (state.Workspace) return
    let alive = true
    loadBrowseWorkspace().then(
      (Workspace) => alive && setState({ Workspace }),
      (error: unknown) => alive && setState({ error })
    )
    return () => {
      alive = false
    }
  }, [])
  if (state.error) throw state.error
  const { Workspace } = state
  return Workspace ? (
    <Workspace {...props} openedAt={openedAt} />
  ) : (
    <BrowseSkeleton since={openedAt} />
  )
}
