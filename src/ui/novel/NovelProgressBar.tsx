import { DirectionProvider, Slider } from '@mantine/core'
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react'

import type { NovelBook } from '../../shared/explorer'
import { bookPercent } from '../../shared/novel'

import type { IconName } from '../common/icons'
import type { ShortcutId } from '../common/shortcuts'
import { t as tr } from '../i18n'

// The place in the book, and the slider that changes it.
export function NovelProgressBar({
  vertical,
  progress,
  tool,
  goChapter,
  chapter,
  dragging,
  lengths,
  position,
  placeAt,
  chapterLabel,
  starts,
  total,
  setDragging,
  book,
  narrow,
  percent,
  paged,
  left,
}: {
  vertical: boolean
  progress: RefObject<HTMLDivElement | null>
  tool: (
    label: string,
    icon: IconName,
    action: () => void,
    pressed?: boolean,
    key?: ShortcutId
  ) => ReactNode
  goChapter: (index: number, at?: number | 'end') => void
  chapter: number
  dragging: number | undefined
  lengths: number[]
  position: number
  placeAt: (permille: number) => { chapter: number; position: number }
  chapterLabel: (index: number) => string
  starts: number[]
  total: number
  setDragging: Dispatch<SetStateAction<number | undefined>>
  book: NovelBook | undefined
  narrow: boolean
  percent: number
  paged: boolean
  left: number | undefined
}) {
  return (
    <div className={'novel-progress' + (vertical ? ' rtl' : '')} ref={progress}>
      {tool(tr('上一章'), vertical ? 'chevron-right' : 'chevron-left', () =>
        goChapter(chapter - 1)
      )}
      {/* Vertical text reads right to left, so the slider runs that way too. */}
      <DirectionProvider
        key={String(vertical)}
        initialDirection={vertical ? 'rtl' : 'ltr'}
        detectDirection={false}
      >
        <div className="novel-progress-slider" dir={vertical ? 'rtl' : 'ltr'}>
          <Slider
            aria-label={tr('全書進度')}
            min={0}
            max={1000}
            value={dragging ?? Math.round(bookPercent(lengths, chapter, position) * 1000)}
            label={(value) => {
              const place = placeAt(value)
              return chapterLabel(place.chapter) + ' · ' + Math.round(value / 10) + '%'
            }}
            marks={
              lengths.length > 1 && lengths.length <= 200
                ? starts.slice(1).map((start) => ({ value: Math.round((start / total) * 1000) }))
                : undefined
            }
            onChange={setDragging}
            onChangeEnd={(value) => {
              setDragging(undefined)
              const place = placeAt(value)
              goChapter(place.chapter, place.position)
            }}
          />
        </div>
      </DirectionProvider>
      {tool(tr('下一章'), vertical ? 'chevron-left' : 'chevron-right', () =>
        goChapter(chapter + 1)
      )}
      <div className="reader-info novel-info" aria-live="polite">
        <strong>
          {book
            ? narrow
              ? `${chapter + 1}/${book.chapters.length} · ${percent}%`
              : tr('第 {0} / {1} 章 · {2}%', chapter + 1, book.chapters.length, percent)
            : ''}
        </strong>
        {!narrow && paged && left !== undefined && <span>{tr('本章剩 {0} 頁', left)}</span>}
      </div>
    </div>
  )
}
