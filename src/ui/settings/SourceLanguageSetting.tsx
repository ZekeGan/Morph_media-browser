import { Checkbox, Group, Text, Tooltip } from '@mantine/core'
import { useEffect, useState } from 'react'

import { type LocaleId, localeIds, localeOptions } from '../../shared/locales'

import { Banner } from '../common/Banner'
import { FoldIn } from '../common/Fold'
import { HelpTip } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { ItemMoves } from '../common/moveItems'
import { useListDrag } from '../common/useListDrag'
import { t as tr } from '../i18n'
import { describeError } from '../notices/errors'

// Application settings (R-381): the languages an external source's title and description are taken in, first
// choice first. By default it is the interface language alone; the order is kept on this computer only.
const nameOf = (id: LocaleId) => localeOptions.find((option) => option.value === id)?.label ?? id

export function SourceLanguageSetting({ opened, locale }: { opened: boolean; locale: LocaleId }) {
  const [saved, setSaved] = useState<LocaleId[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useEffect(() => {
    if (!opened) return
    void window.desktop
      .workspace()
      .then((state) => setSaved(state.prefs.sourceLanguages ?? []))
      .catch(() => {})
  }, [opened])
  const custom = saved.length > 0
  // A saved list that leaves some languages out still shows all five; the rest follow in the usual order.
  const order = [...saved, ...localeIds.filter((id) => !saved.includes(id))]
  const save = async (value: LocaleId[]) => {
    // R-810: the new order shows at once and goes back when saving it fails.
    setSaved(value)
    setPending(true)
    setError('')
    try {
      const state = await window.desktop.updateWorkspace({ action: 'sourceLanguages', value })
      setSaved(state.prefs.sourceLanguages ?? [])
    } catch (reason) {
      setSaved(saved)
      setError(describeError(reason).message)
    } finally {
      setPending(false)
    }
  }
  const move = (from: number, to: number) => {
    if (pending || to < 0 || to >= order.length || from === to) return
    const next = [...order]
    next.splice(to, 0, ...next.splice(from, 1))
    void save(next)
  }
  const dnd = useListDrag(move, pending)
  return (
    <section className="ui-card" aria-label={tr('外部來源語言')}>
      <div className="ui-card-header">
        <Group gap={6} wrap="nowrap">
          <Text size="sm" fw={600}>
            {tr('外部來源語言')}
          </Text>
          <HelpTip text={tr('從網站抓資料時，優先用哪種語言。')} />
        </Group>
      </div>
      <div className="ui-card-body">
        <Checkbox
          size="xs"
          label={tr('跟著介面語言')}
          checked={!custom}
          disabled={pending}
          onChange={(event) =>
            void save(
              event.currentTarget.checked
                ? []
                : [locale, ...localeIds.filter((id) => id !== locale)]
            )
          }
        />
        <ItemMoves list={dnd.ref} order={order} selector="[data-move]" />
        {custom && (
          <ol className="sort-keys source-language-list" aria-label={tr('語言順序')} {...dnd.list}>
            {order.map((id, index) => (
              <li
                key={id}
                {...dnd.row(index)}
                className={'sort-key' + dnd.row(index).className}
                data-move={id}
              >
                <Tooltip
                  label={tr('拖曳或 Alt+↑／↓ 調整順序')}
                  events={{ hover: true, focus: false, touch: false }}
                >
                  <button
                    type="button"
                    className="sort-key-grip"
                    aria-disabled={pending || undefined}
                    aria-label={tr('移動語言順序 {0}', nameOf(id))}
                    {...dnd.grip(index)}
                    onKeyDown={(e) => {
                      if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
                      e.preventDefault()
                      move(index, index + (e.key === 'ArrowUp' ? -1 : 1))
                    }}
                  >
                    <Icon name="grip" size={15} />
                  </button>
                </Tooltip>
                <Text size="xs" c="dimmed" w={16} ta="right">
                  {index + 1}
                </Text>
                <Text size="xs" ml="xs" style={{ flex: 1 }}>
                  {nameOf(id)}
                </Text>
              </li>
            ))}
          </ol>
        )}
        <FoldIn>
          {error && (
            <Banner kind="warning" mt="xs">
              {error}
            </Banner>
          )}
        </FoldIn>
      </div>
    </section>
  )
}
