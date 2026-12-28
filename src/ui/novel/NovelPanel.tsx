import { SegmentedControl, Text, TextInput } from '@mantine/core'
import { type Dispatch, Fragment, type RefObject, type SetStateAction } from 'react'

import type { MediaEntry, NovelBook } from '../../shared/explorer'
import type { FolderRow } from '../../shared/model'

import { EmptyState } from '../common/EmptyState'
import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { markdownHeadings } from './novelBooks'

// Contents, bookmarks and search beside the text.
export function NovelPanel({
  panel,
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
  panel: 'toc' | 'marks' | 'search' | undefined
  floating: boolean
  immersive: boolean
  barSpace: { top: number; bottom: number }
  setPanel: Dispatch<SetStateAction<'toc' | 'marks' | 'search' | undefined>>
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
  return (
    <>
      {panel && (
        <aside
          className={'novel-panel' + (floating ? ' floating' : '')}
          style={immersive ? barSpace : undefined}
          aria-label={tr('目錄、書籤與搜尋')}
        >
          <SegmentedControl
            size="xs"
            fullWidth
            value={panel}
            onChange={(value) => setPanel(value as typeof panel)}
            data={[
              { value: 'toc', label: tr('目錄') },
              { value: 'marks', label: tr('書籤') },
              { value: 'search', label: tr('搜尋') },
            ]}
          />
          {panel === 'toc' && (
            <nav className="novel-list" aria-label={tr('目錄')} ref={panelList}>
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
          {panel === 'marks' && (
            <div className="novel-list">
              {!bookmarks.length && (
                <EmptyState isCompact icon="bookmark" text={tr('還沒有書籤')} />
              )}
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
          {panel === 'search' && (
            <div className="novel-list">
              <TextInput
                size="xs"
                data-autofocus
                autoFocus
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
        </aside>
      )}
    </>
  )
}
