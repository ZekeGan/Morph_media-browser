import { Button, FocusTrap, Group, TextInput } from '@mantine/core'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type { MediaEntry } from '../../shared/explorer'

import { Icon, type IconName } from '../common/icons'
import { LoadingMark } from '../common/LoadingMark'
import { isHelpOpen, shortcutIn } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { describeError } from '../notices/errors'
import { MarkdownChapter } from '../novel/MarkdownChapter'

import '../novel/novel.css'

// R-622: a Markdown note shown as a document, not a book: always horizontal, in the app's own theme, with no novel
// settings, chapters or reading progress. Embedded in the media viewer it adds no title bar of its own (the viewer's is
// the only one); opened on its own it has the file name and Close. The toolbar has the typeset/plain switch and a find
// box whose hits are marked with CSS highlights, so the rendered Markdown itself is never rewritten. The rendering
// rules (no HTML run, no picture loaded, only http/https links) are MarkdownChapter's (R-399).
export function MarkdownDocument({
  rowId,
  file,
  close,
  embedded = false,
}: {
  rowId: string
  file: MediaEntry
  close: () => void
  embedded?: boolean
}) {
  useLocale()
  const [text, setText] = useState<string>()
  const [error, setError] = useState('')
  const [plain, setPlain] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Range[]>([])
  const [current, setCurrent] = useState(0)
  const content = useRef<HTMLDivElement>(null)
  const find = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let alive = true
    void window.explorer
      .request({ action: 'novel', rowId, fileId: file.id })
      .then((result) => {
        if (!alive) return
        setText(result.novel?.chapters.map((chapter) => chapter.text ?? '').join('\n') ?? '')
      })
      .catch((reason) => alive && setError(describeError(reason).message))
    return () => {
      alive = false
    }
  }, [rowId, file.id])
  // Every match of the query in the shown text (typeset or plain), case-insensitive.
  useEffect(() => {
    const root = content.current
    const needle = query.trim().toLocaleLowerCase()
    if (!root || !needle || text === undefined) {
      setHits([])
      return
    }
    const ranges: Range[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = (node.nodeValue ?? '').toLocaleLowerCase()
      for (
        let at = value.indexOf(needle);
        at >= 0;
        at = value.indexOf(needle, at + needle.length)
      ) {
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + needle.length)
        ranges.push(range)
      }
    }
    setHits(ranges)
    setCurrent(0)
  }, [query, text, plain])
  useEffect(() => {
    if (!('highlights' in CSS)) return
    CSS.highlights.set('markdown-hit', new Highlight(...hits))
    const shown = hits[current]
    if (shown) {
      CSS.highlights.set('markdown-hit-current', new Highlight(shown))
      shown.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    } else CSS.highlights.delete('markdown-hit-current')
    return () => {
      CSS.highlights.delete('markdown-hit')
      CSS.highlights.delete('markdown-hit-current')
    }
  }, [hits, current])
  const step = (by: number) =>
    hits.length && setCurrent((at) => (at + by + hits.length) % hits.length)
  // Ctrl+F goes to the find box; Esc closes (once the find box is empty).
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (isHelpOpen()) return
      if (shortcutIn(event, 'novel') === 'read.search') {
        event.preventDefault()
        find.current?.focus()
        find.current?.select()
      } else if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        if (query && document.activeElement === find.current) setQuery('')
        else close()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [query, close])
  const body = useMemo(
    () =>
      text === undefined ? null : plain ? (
        <pre className="markdown-plain">{text}</pre>
      ) : (
        <MarkdownChapter text={text} />
      ),
    [text, plain]
  )
  const tool = (
    label: string,
    icon: IconName,
    action: () => void,
    pressed?: boolean,
    disabled?: boolean
  ) => (
    <TipIconButton
      label={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      variant={pressed ? 'light' : 'subtle'}
      color={pressed ? undefined : 'gray'}
      onClick={action}
    >
      <Icon name={icon} />
    </TipIconButton>
  )
  const view = (
    <FocusTrap active={!embedded}>
      <div
        className={
          'document-viewer markdown-document' + (embedded ? ' document-embedded' : ' overlay-frame')
        }
        role="dialog"
        aria-modal="true"
        aria-label={file.name}
      >
        {!embedded && (
          <Group justify="space-between">
            <strong>{file.name}</strong>
            <Button variant="default" onClick={close}>
              {tr('關閉')}
            </Button>
          </Group>
        )}
        <div className="markdown-toolbar">
          {tool(tr('Markdown 排版'), 'eye', () => setPlain((value) => !value), !plain)}
          <span className="markdown-tool-gap" />
          <TextInput
            ref={find}
            size="xs"
            aria-label={tr('搜尋全文')}
            placeholder={tr('搜尋全文')}
            leftSection={<Icon name="search" size={14} />}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              step(event.shiftKey ? -1 : 1)
            }}
          />
          <span className="markdown-hit-count" aria-live="polite">
            {query.trim() ? `${hits.length ? current + 1 : 0} / ${hits.length}` : ''}
          </span>
          {tool(tr('上一個結果'), 'arrow-up', () => step(-1), undefined, !hits.length)}
          {tool(tr('下一個結果'), 'arrow-down', () => step(1), undefined, !hits.length)}
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : text === undefined ? (
          <LoadingMark />
        ) : (
          <div className="markdown-scroll">
            <div className="markdown-body" ref={content}>
              {body}
            </div>
          </div>
        )}
      </div>
    </FocusTrap>
  )
  return embedded ? view : createPortal(view, document.body)
}
