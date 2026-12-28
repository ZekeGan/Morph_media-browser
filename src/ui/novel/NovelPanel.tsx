import { SegmentedControl, Text, TextInput } from '@mantine/core'
import {
  type Dispatch,
  Fragment,
  type RefObject,
  type SetStateAction,
  type TransitionEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import type { MediaEntry, NovelBook } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'

import { EmptyState } from '../common/EmptyState'
import { Icon } from '../common/icons'
import { MOTION } from '../common/motion'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { markdownHeadings } from './novelBooks'

type Tab = 'toc' | 'marks' | 'search'

const tabOrder: Tab[] = ['toc', 'marks', 'search']

// The end of a slide normally removes what slid out; this does when that end never comes (nothing moved, or the
// page was hidden).
const slideLimit = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : MOTION + 100)
const isOwnSlide = (event: TransitionEvent) =>
  event.target === event.currentTarget && event.propertyName === 'transform'

// Contents, bookmarks and search beside the text. R-766: it stays while it slides out (`open` is false then), and so
// does the list of the tab just left.
export function NovelPanel({
  tab,
  open,
  docked,
  onClosed,
  floating,
  immersive,
  barSpace,
  setPanel,
  panelList,
  shelf,
  books,
  file,
  openBook,
  headings,
  book,
  row,
  title,
  chapter,
  goChapter,
  chapterLabel,
  bookmarks,
  setBookmarks,
  query,
  setQuery,
  search,
  hits,
  openHit,
}: {
  tab: Tab
  open: boolean
  docked: boolean
  onClosed: () => void
  floating: boolean
  immersive: boolean
  barSpace: { top: number; bottom: number }
  setPanel: Dispatch<SetStateAction<Tab | undefined>>
  panelList: RefObject<HTMLElement | null>
  shelf: boolean
  books:
    { id: string; name: string; size?: number; modified?: number; open: () => void }[] | undefined
  file: MediaEntry
  openBook: (target: { name: string; open: () => void }) => void
  headings: Record<string, string>
  book: NovelBook | undefined
  row: FolderRow
  title: string
  chapter: number
  goChapter: (index: number, at?: number | 'end') => void
  chapterLabel: (index: number) => string
  bookmarks: { chapter: number; position: number; label: string }[]
  setBookmarks: Dispatch<SetStateAction<{ chapter: number; position: number; label: string }[]>>
  query: string
  setQuery: Dispatch<SetStateAction<string>>
  search: () => void
  hits: { chapter: number; at: number; before: string; match: string; after: string }[] | undefined
  openHit: (hit: { chapter: number; at: number }) => void
}) {
  // A panel that came along from the last book (R-624) already has its place beside the text and does not slide in.
  const [carried] = useState(docked)
  // Only the tab left last slides out, so quick clicks go straight to the last one chosen.
  const [slide, setSlide] = useState<{ tab: Tab; leaving?: Tab; way?: 'forward' | 'back' }>({ tab })
  if (slide.tab !== tab) {
    const forward = tabOrder.indexOf(tab) > tabOrder.indexOf(slide.tab)
    setSlide({ tab, leaving: slide.tab, way: forward ? 'forward' : 'back' })
  }
  const settle = () => setSlide(({ tab }) => ({ tab }))
  useEffect(() => {
    if (!slide.leaving) return
    const timer = setTimeout(settle, slideLimit())
    return () => clearTimeout(timer)
  }, [slide])
  useEffect(() => {
    if (open) return
    const timer = setTimeout(onClosed, slideLimit())
    return () => clearTimeout(timer)
  }, [open])
  const searchBox = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    // The box is still outside the panel here: scrolling it into view would break the slide.
    if (open && tab === 'search') searchBox.current?.focus({ preventScroll: true })
  }, [open, tab])
  const shows = (value: Tab) => value === tab || value === slide.leaving
  const listProps = (value: Tab) => ({
    className: 'novel-list' + (value === tab ? '' : ' leaving'),
    inert: value !== tab,
    'aria-hidden': value !== tab || undefined,
    onTransitionEnd: (event: TransitionEvent) =>
      value !== tab && isOwnSlide(event) ? settle() : undefined,
  })
  return (
    <aside
      className={
        'novel-panel' +
        (floating ? ' floating' : '') +
        (open ? ' open' : '') +
        (carried ? ' carried' : '')
      }
      style={immersive ? barSpace : undefined}
      aria-label={tr('目錄、書籤與搜尋')}
      inert={!open}
      aria-hidden={!open || undefined}
      onTransitionEnd={(event) => !open && isOwnSlide(event) && onClosed()}
    >
      <SegmentedControl
        size="xs"
        fullWidth
        value={tab}
        onChange={(value) => setPanel(value as Tab)}
        data={[
          { value: 'toc', label: tr('目錄') },
          { value: 'marks', label: tr('書籤') },
          { value: 'search', label: tr('搜尋') },
        ]}
      />
      <div className={'novel-lists' + (slide.way ? ' ' + slide.way : '')}>
        {shows('toc') && (
          <nav {...listProps('toc')} aria-label={tr('目錄')} ref={panelList}>
            {(shelf ? books! : [undefined]).map((other) =>
              other && other.id !== file.id ? (
                <button
                  key={other.id}
                  type="button"
                  className="novel-book"
                  onClick={() => openBook(other)}
                >
                  {headings[other.id] || other.name.replace(/\.(txt|epub|md)$/i, '')}
                </button>
              ) : (
                <Fragment key={file.id}>
                  {/* R-624: this book's own name above its chapters, unless it is a single chapter
                          (a Markdown book's file), which stands in the list as that chapter. */}
                  {/* R-624: until this book loads, its entry keeps its place in the list under the name
                          already known, so the entries after it do not move up and back. */}
                  {shelf && !book && (
                    <button type="button" aria-current="true">
                      {markdownHeadings.get(row.rowId + '/' + file.id) ||
                        file.name.replace(/\.(txt|epub|md)$/i, '')}
                    </button>
                  )}
                  {shelf && (book?.chapters.length ?? 0) > 1 && (
                    <div className="novel-book is-current">{title}</div>
                  )}
                  {book?.chapters.map((_, index) => (
                    <button
                      key={index}
                      type="button"
                      className={shelf && book.chapters.length > 1 ? 'novel-chapter' : undefined}
                      aria-current={index === chapter ? 'true' : undefined}
                      onClick={() => {
                        goChapter(index)
                        if (floating) setPanel(undefined)
                      }}
                    >
                      {shelf && book.chapters.length === 1 && !book.chapters[0].title
                        ? file.name.replace(/\.(txt|epub|md)$/i, '')
                        : chapterLabel(index)}
                    </button>
                  ))}
                </Fragment>
              )
            )}
          </nav>
        )}
        {shows('marks') && (
          <div {...listProps('marks')}>
            {!bookmarks.length && <EmptyState isCompact icon="bookmark" text={tr('還沒有書籤')} />}
            {bookmarks.map((mark, index) => (
              <div key={index} className="novel-mark">
                <button type="button" onClick={() => goChapter(mark.chapter, mark.position)}>
                  {mark.label}
                </button>
                <TipIconButton
                  label={tr('刪除書籤 {0}', mark.label)}
                  tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
                  size="sm"
                  variant="subtle"
                  color="gray"
                  onClick={() => setBookmarks((list) => list.filter((_, i) => i !== index))}
                >
                  <Icon name="trash" size={14} />
                </TipIconButton>
              </div>
            ))}
          </div>
        )}
        {shows('search') && (
          <div {...listProps('search')}>
            <TextInput
              size="xs"
              ref={searchBox}
              data-autofocus
              aria-label={tr('搜尋全文')}
              placeholder={tr('搜尋全文')}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => event.key === 'Enter' && search()}
              rightSection={
                <TipIconButton
                  label={tr('搜尋')}
                  tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
                  size="sm"
                  variant="subtle"
                  onClick={search}
                >
                  <Icon name="search" size={14} />
                </TipIconButton>
              }
            />
            {hits && (
              <Text size="xs" c="dimmed">
                {tr('找到 {0} 處', hits.length)}
              </Text>
            )}
            {hits?.map((hit, index) => (
              <button key={index} type="button" onClick={() => openHit(hit)}>
                <small>{chapterLabel(hit.chapter)}</small>
                <span>
                  {hit.before}
                  <mark className="novel-hit">{hit.match}</mark>
                  {hit.after}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
