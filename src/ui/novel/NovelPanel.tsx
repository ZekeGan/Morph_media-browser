import { Text, TextInput } from '@mantine/core'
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
import { Segments } from '../common/Segments'
import { SlideViews } from '../common/SlideViews'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { markdownHeadings } from './novelBooks'

export type Tab = 'toc' | 'marks' | 'search'

// R-784, R-785: what stays as it is when another book of the folder opens in a new reader.
export interface ReaderKept {
  panel?: Tab
  places?: Partial<Record<Tab, number>>
  // How far below the top of the contents the book just chosen stood.
  chosenAt?: number
  pinned?: boolean
}

const tabOrder: Tab[] = ['toc', 'marks', 'search']

// The end of the slide out normally removes the panel; this does when that end never comes (nothing moved, or the
// page was hidden).
const slideLimit = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : MOTION + 100)
const isOwnSlide = (event: TransitionEvent) =>
  event.target === event.currentTarget && event.propertyName === 'transform'

// Contents, bookmarks and search, always over the text (R-776). R-766: it stays while it slides out (`open` is false
// then). R-784: it stays open when an entry is chosen.
export function NovelPanel({
  tab,
  open,
  onClosed,
  immersive,
  barSpace,
  setPanel,
  focusText,
  isRestored,
  chosenAt,
  onChooseBook,
  listPlaces,
  shelf,
  books,
  file,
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
  onClosed: () => void
  immersive: boolean
  barSpace: { top: number; bottom: number }
  setPanel: Dispatch<SetStateAction<Tab | undefined>>
  // The keys go back to the text after an entry is chosen.
  focusText: () => void
  // Already open in the reader before this one: it is there at once.
  isRestored: boolean
  chosenAt: number | undefined
  onChooseBook: (at: number) => void
  listPlaces: RefObject<Partial<Record<Tab, number>>>
  shelf: boolean
  books:
    { id: string; name: string; size?: number; modified?: number; open: () => void }[] | undefined
  file: MediaEntry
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
  const aside = useRef<HTMLElement>(null)
  const shownList = () =>
    aside.current?.querySelector<HTMLElement>('.novel-list:not([data-leaving])')
  // The bookmark or search result just chosen (the chapter chosen is the current one).
  const [chosen, setChosen] = useState<object>()
  // R-775: a tab comes back where it was scrolled to. Opened afresh, only the search results do, and the contents
  // show the chapter being read.
  const fresh = useRef(!isRestored)
  // R-784: until this book is there, its entry is kept where the one clicked in the reader before stood.
  const keptAt = useRef(chosenAt)
  useLayoutEffect(() => {
    if (!open) {
      fresh.current = true
      return
    }
    if (fresh.current) listPlaces.current = { search: listPlaces.current.search }
    fresh.current = false
    const list = shownList()
    if (!list) return
    const own = tab === 'toc' ? list.querySelector('[data-own]') : null
    if (own && keptAt.current !== undefined) {
      list.scrollTop +=
        own.getBoundingClientRect().top - list.getBoundingClientRect().top - keptAt.current
      if (book) {
        keptAt.current = undefined
        listPlaces.current.toc = list.scrollTop
      }
      return
    }
    const place = listPlaces.current[tab]
    if (place !== undefined) {
      list.scrollTop = place
      return
    }
    const item = tab === 'toc' ? list.querySelector('[aria-current="true"]') : undefined
    // R-346: moving the list itself keeps the tabs above it in place (scrollIntoView also scrolled the panel).
    if (item) {
      const box = list.getBoundingClientRect()
      const at = item.getBoundingClientRect()
      list.scrollTop += at.top - box.top - (list.clientHeight - at.height) / 2
    }
  }, [open, tab, book])
  const newSearch = () => {
    listPlaces.current.search = 0
    shownList()?.scrollTo(0, 0)
    search()
  }
  const toc = () =>
    (shelf ? books! : [undefined]).map((other) =>
      other && other.id !== file.id ? (
        <button
          key={other.id}
          type="button"
          className="novel-book"
          onClick={(event) => {
            const list = shownList()!.getBoundingClientRect()
            onChooseBook(event.currentTarget.getBoundingClientRect().top - list.top)
            other.open()
          }}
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
            <button type="button" data-own aria-current="true">
              {markdownHeadings.get(row.rowId + '/' + file.id) ||
                file.name.replace(/\.(txt|epub|md)$/i, '')}
            </button>
          )}
          {shelf && (book?.chapters.length ?? 0) > 1 && (
            <div className="novel-book is-current" data-own>
              {title}
            </div>
          )}
          {book?.chapters.map((_, index) => (
            <button
              key={index}
              type="button"
              data-own={book.chapters.length === 1 || undefined}
              className={shelf && book.chapters.length > 1 ? 'novel-chapter' : undefined}
              aria-current={index === chapter ? 'true' : undefined}
              onClick={() => {
                goChapter(index)
                focusText()
              }}
            >
              {shelf && book.chapters.length === 1 && !book.chapters[0].title
                ? file.name.replace(/\.(txt|epub|md)$/i, '')
                : chapterLabel(index)}
            </button>
          ))}
        </Fragment>
      )
    )
  const marks = () => (
    <>
      {!bookmarks.length && <EmptyState isCompact icon="bookmark" text={tr('還沒有書籤')} />}
      {bookmarks.map((mark, index) => (
        <div key={index} className="novel-mark">
          <button
            type="button"
            aria-current={chosen === mark ? 'true' : undefined}
            onClick={() => {
              setChosen(mark)
              goChapter(mark.chapter, mark.position)
              focusText()
            }}
          >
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
    </>
  )
  const found = () => (
    <>
      <TextInput
        size="xs"
        ref={searchBox}
        data-autofocus
        aria-label={tr('搜尋全文')}
        placeholder={tr('搜尋全文')}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => event.key === 'Enter' && newSearch()}
        rightSection={
          <TipIconButton
            label={tr('搜尋')}
            tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
            size="sm"
            variant="subtle"
            onClick={newSearch}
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
        <button
          key={index}
          type="button"
          aria-current={chosen === hit ? 'true' : undefined}
          onClick={() => {
            setChosen(hit)
            openHit(hit)
            focusText()
          }}
        >
          <small>{chapterLabel(hit.chapter)}</small>
          <span>
            {hit.before}
            <mark className="novel-hit">{hit.match}</mark>
            {hit.after}
          </span>
        </button>
      ))}
    </>
  )
  return (
    <aside
      ref={aside}
      className={'novel-panel' + (open ? ' open' : '') + (isRestored ? ' restored' : '')}
      style={immersive ? barSpace : undefined}
      aria-label={tr('目錄、書籤與搜尋')}
      inert={!open}
      aria-hidden={!open || undefined}
      onTransitionEnd={(event) => !open && isOwnSlide(event) && onClosed()}
    >
      <Segments
        label={tr('目錄、書籤與搜尋')}
        fullWidth
        value={tab}
        onChange={setPanel}
        options={[
          { value: 'toc', label: tr('目錄') },
          { value: 'marks', label: tr('書籤') },
          { value: 'search', label: tr('搜尋') },
        ]}
      />
      <SlideViews
        value={tab}
        order={tabOrder}
        className="novel-lists"
        viewClassName="novel-list"
        viewProps={(value) => ({
          ...(value === 'toc' ? { role: 'navigation', 'aria-label': tr('目錄') } : {}),
          onScroll: (event) => {
            // Until the book is there the contents have no chapters to be scrolled to.
            if (book) listPlaces.current[value] = event.currentTarget.scrollTop
          },
        })}
        view={(value) => (value === 'toc' ? toc() : value === 'marks' ? marks() : found())}
      />
    </aside>
  )
}
