import { Button, Modal, Text, TextInput } from '@mantine/core'
import { Fragment, useEffect, useRef, useState } from 'react'

import { ConfirmBar } from '../common/ConfirmBar'
import { EmptyState } from '../common/EmptyState'
import { FoldIn } from '../common/Fold'
import { Icon, type IconName } from '../common/icons'
import {
  giveKey,
  isShortcut,
  keyOwner,
  keyParts,
  keysOf,
  keyText,
  partName,
  pressedKey,
  refusedKey,
  resetKeys,
  saveChanged,
  setHelpOpen,
  type ShortcutChapter,
  type ShortcutId,
  type ShortcutKey,
  shortcuts,
  useChangedKeys,
} from '../common/shortcuts'
import { SlideViews } from '../common/SlideViews'
import { useSlidingMark } from '../common/slidingMark'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'

const chapters: { id: ShortcutChapter; name: string; icon: IconName }[] = [
  { id: 'browse', name: '瀏覽', icon: 'folder' },
  { id: 'play', name: '播放', icon: 'play' },
  { id: 'read', name: '閱讀', icon: 'book' },
  { id: 'edit', name: '版面編輯', icon: 'layout' },
]
const chapterIds = chapters.map((item) => item.id)

// The keys of a shortcut, drawn as on a keyboard.
function KeyCaps({ keys, either }: { keys: readonly ShortcutKey[]; either: boolean }) {
  return (
    <span className="key-caps">
      {keys.map((key, index) => (
        <Fragment key={key}>
          {either && index > 0 && <span className="key-caps-word">{tr('或')}</span>}
          <span className="key-caps-group">
            {keyParts(key).map((part, place) => (
              <Fragment key={part}>
                {place > 0 && <span className="key-caps-word">＋</span>}
                <kbd className={'key-cap' + (part === 'Space' ? ' is-space' : '')}>
                  {partName(part)}
                </kbd>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  )
}

// R-712: every shortcut with its keys drawn, like a manual; the keys that may change are changed here by pressing the
// new ones.
export function ShortcutsWindow({
  opened,
  close,
  start,
}: {
  opened: boolean
  close: () => void
  start: ShortcutChapter
}) {
  useLocale()
  const changed = useChangedKeys()
  const [chapter, setChapter] = useState(start)
  const [query, setQuery] = useState('')
  // The shortcut waiting for its new key, why the last one was refused, and a key another shortcut has.
  const [waiting, setWaiting] = useState<ShortcutId>()
  const [refused, setRefused] = useState('')
  const [taken, setTaken] = useState<{ id: ShortcutId; key: ShortcutKey }>()
  const [confirmReset, setConfirmReset] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const nav = useRef<HTMLElement>(null)
  // R-815: the chapter is set before the window is drawn, or it would slide over from the one looked at last time.
  const [wasOpened, setWasOpened] = useState(opened)
  if (wasOpened !== opened) {
    setWasOpened(opened)
    if (opened) setChapter(start)
  }

  const ask = (id?: ShortcutId) => {
    setWaiting(id)
    setRefused('')
    setTaken(undefined)
  }
  useEffect(() => {
    setHelpOpen(opened)
    if (opened) {
      setChapter(start)
      setQuery('')
      setConfirmReset(false)
      ask()
    }
    return () => setHelpOpen(false)
  }, [opened, start])
  useEffect(() => {
    // In braces: newer WebView2 answers scrollTo with a promise, which React would take for a clean-up function.
    list.current?.scrollTo(0, 0)
  }, [chapter, query])

  const finish = (id: ShortcutId, key: ShortcutKey) => {
    saveChanged(giveKey(changed, id, key))
    ask()
    // The button that was pressed comes back; the keyboard stays there.
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-change="${id}"]`)?.focus()
    )
  }
  useEffect(() => {
    if (!waiting) return
    const press = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.repeat || event.isComposing) return
      if (event.key === 'Escape') {
        ask()
        return
      }
      const key = pressedKey(event)
      if (!key) return
      const owner = keyOwner(waiting, key, changed)
      const reason = refusedKey(waiting, key)
      if (reason) setRefused(tr(reason))
      else if (owner?.fixed) {
        setRefused(tr('「{0}」固定用這個按鍵，請換一個', tr(owner.name)))
      } else if (owner) {
        setTaken({ id: waiting, key })
        setWaiting(undefined)
        setRefused('')
      } else finish(waiting, key)
    }
    const stop = () => ask()
    window.addEventListener('keydown', press, true)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keydown', press, true)
      window.removeEventListener('blur', stop)
    }
  }, [waiting, changed])

  // The key that opened the window closes it again, but not while a new key is asked for.
  useEffect(() => {
    if (!opened || waiting) return
    const press = (event: KeyboardEvent) => {
      if (event.isComposing || !isShortcut(event, 'app.help')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) close()
    }
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  }, [opened, waiting, close])

  const wanted = query.trim().toLocaleLowerCase()
  const found = wanted
    ? shortcuts.filter((shortcut) =>
        [tr(shortcut.name), tr(shortcut.about), ...keysOf(shortcut.id, changed).map(keyText)].some(
          (text) => text.toLocaleLowerCase().includes(wanted)
        )
      )
    : []
  const owner = taken && keyOwner(taken.id, taken.key, changed)
  // Nothing is chosen while searching or closed, so nothing travels from or to there.
  useSlidingMark(nav, opened && !wanted ? chapter : '')
  // The chapters lie one under the other, and in a row in a narrow window (style.css): the slide goes the same way.
  const axis = matchMedia('(max-width: 640px)').matches ? 'x' : 'y'

  const drawRow = ({ id, name, about, fixed }: (typeof shortcuts)[number]) => {
    const own = taken?.id === id ? [taken.key] : keysOf(id, changed)
    return (
      <div key={id} className="shortcuts-row" role="group" aria-label={tr(name)}>
        <span className="shortcuts-name">{tr(name)}</span>
        {waiting === id ? (
          <span className="shortcuts-waiting" role="status">
            {tr('請按下新的按鍵…')}
          </span>
        ) : own.length ? (
          <KeyCaps keys={own} either={!fixed} />
        ) : (
          <Text component="span" size="sm" c="dimmed">
            {tr('沒有按鍵')}
          </Text>
        )}
        <Text component="span" size="xs" c={waiting === id && refused ? 'red' : 'dimmed'}>
          {waiting === id ? refused || tr('按 Esc 取消') : tr(about)}
        </Text>
        <span className="shortcuts-actions">
          {fixed ? (
            <Text component="span" size="xs" c="dimmed">
              {tr('固定')}
            </Text>
          ) : (
            <>
              {changed[id] && waiting !== id && taken?.id !== id && (
                <TipIconButton
                  label={tr('恢復預設')}
                  tooltipProps={{ zIndex: 'var(--layer-top-menu)' }}
                  size={24}
                  variant="subtle"
                  color="gray"
                  onClick={() => {
                    saveChanged(resetKeys(changed, id))
                    ask()
                  }}
                >
                  <Icon name="undo" size={13} />
                </TipIconButton>
              )}
              <Button
                size="compact-sm"
                variant="default"
                data-change={id}
                aria-label={(waiting === id ? tr('取消') : tr('更換')) + ' ' + tr(name)}
                onClick={() => ask(waiting === id ? undefined : id)}
              >
                {waiting === id ? tr('取消') : tr('更換')}
              </Button>
            </>
          )}
        </span>
        <FoldIn className="shortcuts-taken-fold">
          {taken?.id === id && owner && (
            <ConfirmBar
              className="shortcuts-taken"
              role="alert"
              size="xs"
              question={
                <>
                  {tr('「{0}」正在用這個按鍵。', tr(owner.name))}
                  {keysOf(owner.id, changed).length === 1 && tr('改用後，它就沒有按鍵了。')}
                </>
              }
              cancel={tr('換一個')}
              action={tr('改用在這裡')}
              onCancel={() => ask(id)}
              onConfirm={() => finish(id, taken.key)}
            />
          )}
        </FoldIn>
      </div>
    )
  }

  return (
    <Modal
      opened={opened}
      onClose={close}
      title={tr('快捷鍵')}
      size={780}
      // Over the readers and the players, which open it with its own key.
      zIndex="var(--layer-top)"
      className="shortcuts-window"
      closeButtonProps={{ 'aria-label': tr('關閉快捷鍵') }}
      closeOnEscape={!waiting}
    >
      <div className="shortcuts-tools">
        <TextInput
          data-autofocus
          size="sm"
          aria-label={tr('尋找操作或按鍵')}
          placeholder={tr('尋找操作或按鍵')}
          leftSection={<Icon name="search" size={14} />}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value)
            ask()
          }}
        />
        <Button
          size="sm"
          variant="default"
          disabled={!Object.keys(changed).length}
          onClick={() => setConfirmReset(true)}
        >
          {tr('全部恢復預設')}
        </Button>
      </div>
      <FoldIn>
        {confirmReset && (
          <ConfirmBar
            role="region"
            aria-label={tr('全部恢復預設')}
            mb="sm"
            size="xs"
            question={tr('你改過的按鍵都會變回原本的，要繼續嗎？')}
            action={tr('恢復預設')}
            onCancel={() => setConfirmReset(false)}
            onConfirm={() => {
              saveChanged({})
              setConfirmReset(false)
              ask()
            }}
          />
        )}
      </FoldIn>
      <div className="shortcuts-body">
        <nav ref={nav} className="shortcuts-chapters" aria-label={tr('快捷鍵分類')}>
          {chapters.map((item) => {
            const isChosen = !wanted && item.id === chapter
            return (
              <button
                key={item.id}
                type="button"
                data-value={item.id}
                aria-current={isChosen ? 'true' : undefined}
                onClick={() => {
                  // R-815: every chapter starts at its top; the one leaving stays as far as it was scrolled.
                  if (item.id !== chapter) {
                    const box = list.current!
                    box.style.setProperty('--slide-scrolled', box.scrollTop + 'px')
                    box.scrollTop = 0
                  }
                  setQuery('')
                  setChapter(item.id)
                  ask()
                }}
              >
                {isChosen && <span className="ui-mark" aria-hidden="true" />}
                <Icon name={item.icon} size={15} />
                {tr(item.name)}
              </button>
            )
          })}
        </nav>
        <div className="ui-card shortcuts-list" ref={list}>
          <div className="shortcuts-row is-head" aria-hidden="true">
            <span>{tr('操作')}</span>
            <span>{tr('按鍵')}</span>
            <span>{tr('說明')}</span>
          </div>
          {wanted ? (
            <>
              {!found.length && (
                <EmptyState isCompact icon="search" text={tr('沒有符合的快捷鍵')} />
              )}
              {found.map(drawRow)}
            </>
          ) : (
            <SlideViews
              value={chapter}
              order={chapterIds}
              axis={axis}
              className="shortcuts-views"
              viewClassName="shortcuts-view"
              view={(one) => shortcuts.filter((shortcut) => shortcut.chapter === one).map(drawRow)}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}
