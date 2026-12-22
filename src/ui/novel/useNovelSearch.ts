import type { Dispatch, RefObject, SetStateAction } from 'react'

// Finding words in the whole book.
export function useNovelSearch({
  query,
  setHits,
  texts,
  scroller,
  chapter,
  extent,
  paged,
  vertical,
  scrollTo,
  track,
}: {
  query: string
  setHits: Dispatch<
    SetStateAction<
      { chapter: number; at: number; before: string; match: string; after: string }[] | undefined
    >
  >
  texts: string[]
  scroller: RefObject<HTMLDivElement | null>
  chapter: number
  extent: () => { at: number; max: number; page: number }
  paged: boolean
  vertical: boolean
  scrollTo: (value: number) => void
  track: () => void
}) {
  const search = () => {
    const needle = query.trim().toLowerCase()
    if (!needle) return setHits(undefined)
    const found: { chapter: number; at: number; before: string; match: string; after: string }[] =
      []
    texts.forEach((text, index) => {
      const lower = text.toLowerCase()
      let at = lower.indexOf(needle)
      let nth = 0
      while (at >= 0 && found.length < 500) {
        found.push({
          chapter: index,
          at: nth++,
          // R-323: the snippet keeps the match apart so the list can mark it.
          before: text.slice(Math.max(0, at - 20), at).replace(/\s+/g, ' '),
          match: text.slice(at, at + needle.length),
          after: text.slice(at + needle.length, at + needle.length + 30).replace(/\s+/g, ' '),
        })
        at = lower.indexOf(needle, at + needle.length)
      }
    })
    setHits(found)
  }
  const showMatch = (text: string, nth: number) => {
    const root = scroller.current?.querySelector(`[data-chapter="${chapter}"]`)
    if (!root) return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest('rt,rp') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    })
    const needle = text.toLowerCase()
    let seen = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node.textContent ?? '').toLowerCase()
      let at = value.indexOf(needle)
      while (at >= 0) {
        if (seen++ === nth) {
          const range = document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + needle.length)
          const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
          const Highlight = (window as unknown as { Highlight?: new (range: Range) => unknown })
            .Highlight
          if (highlights && Highlight) highlights.set('novel-search', new Highlight(range))
          const rect = range.getBoundingClientRect()
          const element = scroller.current!
          const frame = element.getBoundingClientRect()
          const { page, max } = extent()
          const offset = paged
            ? vertical
              ? element.scrollTop + rect.top - frame.top
              : element.scrollLeft + rect.left - frame.left
            : vertical
              ? Math.abs(element.scrollLeft) + (frame.right - rect.right) - frame.width / 3
              : element.scrollTop + rect.top - frame.top - frame.height / 3
          scrollTo(Math.min(max, Math.max(0, paged ? Math.floor(offset / page) * page : offset)))
          track()
          return
        }
        at = value.indexOf(needle, at + needle.length)
      }
    }
  }
  return { showMatch, search }
}
