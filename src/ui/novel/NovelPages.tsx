import { Button } from '@mantine/core'
import type { CSSProperties, RefObject } from 'react'

import type { NovelBook } from '../../shared/explorer'
import { bookPercent } from '../../shared/novel'

import { t as tr } from '../i18n'
import { MarkdownChapter } from './MarkdownChapter'
import { HtmlChapter, TextChapter } from './NovelContent'
import type { Settings } from './readingSettings'

// The text itself, or why there is none.
export function NovelPages({
  scroller,
  settings,
  vertical,
  paged,
  track,
  immersive,
  toggleBars,
  onPress,
  takeClick,
  autoFocus,
  turn,
  error,
  book,
  current,
  slow,
  contentStyle,
  chapter,
  laid,
  texts,
  plainText,
  chapterLabel,
  box,
  edge,
  inlinePad,
  goChapter,
  lengths,
  next,
  nextName,
}: {
  scroller: RefObject<HTMLDivElement | null>
  settings: Settings
  vertical: boolean
  paged: boolean
  track: () => void
  immersive: boolean
  toggleBars: () => void
  onPress: () => void
  // True when the click only closed the list or the settings.
  takeClick: () => boolean
  // R-784: a reader that opens with the list already out gives the keys to the text.
  autoFocus: boolean
  turn: (direction: 1 | -1) => void
  error: string
  book: NovelBook | undefined
  current: { title: string; text?: string; html?: string; path?: string } | undefined
  slow: boolean
  contentStyle: CSSProperties
  chapter: number
  laid: { from: number; to: number }
  texts: string[]
  plainText: boolean
  chapterLabel: (index: number) => string
  box: { width: number; height: number }
  edge: number
  inlinePad: number
  goChapter: (index: number, at?: number | 'end') => void
  lengths: number[]
  next:
    { id?: string; name: string; size?: number; modified?: number; open: () => void } | undefined
  nextName: string | undefined
}) {
  return (
    <div
      ref={scroller}
      tabIndex={0}
      data-autofocus={autoFocus || undefined}
      className={
        'novel-page reader-stage novel-theme-' +
        settings.theme +
        (vertical ? ' vertical' : ' horizontal') +
        (paged ? ' paged' : ' scrolled')
      }
      onScroll={track}
      onPointerDownCapture={onPress}
      // R-784, R-785: before anything in the text, so a click that closes the list or settings does nothing else.
      onClickCapture={(event) => {
        if (!takeClick()) return
        event.preventDefault()
        event.stopPropagation()
      }}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('a,button')) return
        const bounds = event.currentTarget.getBoundingClientRect()
        const middle =
          event.clientX > bounds.left + bounds.width / 3 &&
          event.clientX < bounds.right - bounds.width / 3
        // R-351: in immersive reading a click in the middle third (anywhere in scroll mode, but not the end of a
        // text selection) shows or hides the bars.
        if (immersive && (middle || !paged)) {
          if (!getSelection()?.toString()) toggleBars()
          return
        }
        if (!paged) return
        const left = event.clientX < bounds.left + bounds.width / 2
        // Vertical text reads right to left: the left half is the next page.
        turn(left === vertical ? 1 : -1)
      }}
    >
      {error ? (
        <p role="alert" className="novel-message">
          {error}
        </p>
      ) : !book || !current ? (
        // R-624: nothing for a quick load, lines standing in for the text once it takes longer.
        slow && (
          <div className="novel-skeleton" role="status" aria-label={tr('載入內容…')}>
            {[92, 100, 96, 100, 88, 100, 97, 64].map((width, index) => (
              <span key={index} style={{ width: width + '%' }} />
            ))}
          </div>
        )
      ) : (
        <div className={'novel-content novel-font-' + settings.font} style={contentStyle}>
          {(paged
            ? [chapter]
            : Array.from({ length: laid.to - laid.from + 1 }, (_, k) => laid.from + k)
          )
            .filter((index) => index >= 0 && index < book.chapters.length)
            .map((index) => {
              const part = book.chapters[index]
              return (
                <section
                  key={index}
                  data-chapter={index}
                  className="novel-section"
                  lang={/[぀-ヿ]/.test(texts[index]?.slice(0, 2000) ?? '') ? 'ja' : undefined}
                >
                  {part.html !== undefined ? (
                    <HtmlChapter
                      html={part.html}
                      path={part.path ?? ''}
                      images={book.images ?? {}}
                      vertical={vertical}
                    />
                  ) : book.markdown && !plainText ? (
                    <MarkdownChapter text={part.text ?? ''} />
                  ) : (
                    <TextChapter title={part.title} text={part.text ?? ''} vertical={vertical} />
                  )}
                  {!paged && index < book.chapters.length - 1 && (
                    <div className="novel-chapter-divider" role="separator">
                      {tr('{0} 完', chapterLabel(index))}
                    </div>
                  )}
                </section>
              )
            })}
          {/* R-342: in paged mode a chapter ends with a page of its own; turning it goes on. On the last chapter the
                    page says the book is done and offers the next book. In scroll mode a line marks the end. */}
          {paged ? (
            <div
              className="novel-end-page"
              style={{
                blockSize: Math.max(1, (vertical ? box.width : box.height) - 2 * edge),
                // R-428: the last column has no padding after it, so the scroll range ended a padding short of
                // a whole page and the end page stood off centre. Extending the page by that padding
                // (and keeping the card in the column) lets the view stop exactly on it.
                marginInlineEnd: -inlinePad,
                paddingInlineEnd: inlinePad,
              }}
            >
              {chapter < book.chapters.length - 1 ? (
                <button
                  type="button"
                  className="novel-end-card"
                  onClick={() => goChapter(chapter + 1)}
                >
                  <strong>{tr('{0} 完', chapterLabel(chapter))}</strong>
                  <span>{tr('下一章：{0}', chapterLabel(chapter + 1))}</span>
                  <small>
                    {tr(
                      '還有 {0} 章 · 全書 {1}%',
                      book.chapters.length - chapter - 1,
                      Math.round(bookPercent(lengths, chapter + 1, 0) * 100)
                    )}
                  </small>
                  <small className="novel-end-hint">{tr('翻頁繼續')}</small>
                </button>
              ) : (
                <div className="novel-end-card">
                  <strong>{tr('全書完')}</strong>
                  {next && (
                    <>
                      <span>{tr('下一本：{0}', nextName ?? '')}</span>
                      <Button variant="outline" onClick={() => next.open()}>
                        {tr('開啟下一本')}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            laid.to >= book.chapters.length - 1 && (
              <div className="novel-chapter-end" role="separator">
                {next ? (
                  <Button variant="outline" onClick={() => next.open()}>
                    {tr('下一本：{0}', nextName ?? '')}
                  </Button>
                ) : (
                  <span>{tr('全書完')}</span>
                )}
              </div>
            )
          )}
        </div>
      )}
    </div>
  )
}
