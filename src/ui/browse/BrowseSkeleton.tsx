import { useState } from 'react'

import { FEEDBACK_DELAY } from '../common/loadingFeedback'
import { t as tr } from '../i18n'

// Fixed when it is first drawn: a later value would move the animation that already runs.
const useDelay = (since: number) =>
  useState(() => FEEDBACK_DELAY - (performance.now() - since) + 'ms')[0]

// R-718: the shape of a project's folders while they are on their way, in place of a line of text. It stands in twice
// while a project opens (its page, then its settings), so the delay counts from `since`, when the opening began.
export function CardsSkeleton({ since }: { since: number }) {
  const animationDelay = useDelay(since)
  return (
    <div
      className="cards-skeleton"
      role="status"
      aria-busy="true"
      aria-label={tr('載入內容…')}
      style={{ animationDelay }}
    >
      {Array.from({ length: 18 }, (_, card) => (
        <div key={card}>
          <i />
          <i />
          <i />
        </div>
      ))}
    </div>
  )
}

export function BrowseSkeleton({ openedAt }: { openedAt: number }) {
  const animationDelay = useDelay(openedAt)
  return (
    <div className="project-workspace">
      <section className="center-pane">
        <div className="workspace-toolbar">
          <div className="toolbar-skeleton" aria-hidden style={{ animationDelay }}>
            <i />
            <i />
            <i />
          </div>
        </div>
        <div className="browse-main">
          <CardsSkeleton since={openedAt} />
        </div>
      </section>
    </div>
  )
}
