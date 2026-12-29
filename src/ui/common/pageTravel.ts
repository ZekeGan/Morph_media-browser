import { flushSync } from 'react-dom'

import { isReducedMotion } from './moveItems'

// Where the next page is: the home page lies under a project, a project opened from there comes from the right, and
// between projects the page goes like a lift to the one above or below in the sidebar.
export type Way = 'home' | 'open' | 'up' | 'down'

// What can lie over the page; without a layer of its own the travelling page would cover it.
const OVER = [
  '.global-playback',
  '.app-toasts',
  ".sidebar-slot[data-peek='true'] > .project-sidebar",
]

let latest = 0
const named = new Set<HTMLElement>()
let started: Promise<void> | undefined

/** While a page is on its way: resolved once it is seen moving. What takes long to draw waits for that (R-826). */
export const travelStarted = () => started

// R-821, R-822: the whole page (browser and details) travels to another one. The browser keeps a picture of the old page,
// so there is never a second one in the document. `change` runs a frame later.
export function travelPage(way: Way | undefined, change: () => void) {
  const page = document.querySelector<HTMLElement>('.desktop-body > .content')
  // Under a dialog nothing travels: closing it is what is seen.
  const isCovered = !!document.querySelector('.mantine-Modal-content')
  if (!way || !page || isCovered || isReducedMotion() || !document.startViewTransition) {
    change()
    return
  }
  const own = ++latest
  const over = OVER.flatMap((selector) => [...document.querySelectorAll<HTMLElement>(selector)])
  const name = (node: HTMLElement, as: string) => {
    node.style.viewTransitionName = as
    named.add(node)
  }
  // Those of a way that this one cuts short.
  for (const node of named) node.style.viewTransitionName = ''
  named.clear()
  name(page, 'page')
  over.forEach((node, index) => name(node, 'over-page-' + index))
  document.documentElement.dataset.travel = way
  const transition = document.startViewTransition(() => flushSync(change))
  // A window nobody sees skips the way, which is not an error.
  started = transition.ready.catch(() => {})
  void transition.finished.finally(() => {
    if (own !== latest) return
    for (const node of named) node.style.viewTransitionName = ''
    named.clear()
    delete document.documentElement.dataset.travel
    started = undefined
  })
}
