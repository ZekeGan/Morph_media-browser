import { Badge, Button, Group, PasswordInput, Stack, Text } from '@mantine/core'
import { useEffect, useRef, useState } from 'react'

import { type KeySite, keySites, type KeyStatus } from '../../shared/keys'

import { Banner } from '../common/Banner'
import { Fold, FoldIn } from '../common/Fold'
import { t as tr } from '../i18n'
import { describeError } from '../notices/errors'

// R-285: one row per website that needs (or can use) the user's own key. Keys go to main once and are never shown
// back; the row only knows whether one is saved and how its last test went.
export function SiteKeys({ opened, focus }: { opened: boolean; focus?: string }) {
  const [status, setStatus] = useState<Record<string, KeyStatus>>({})
  const [error, setError] = useState('')
  useEffect(() => {
    if (!opened) return
    void window.explorer
      .request({ action: 'keyStatus' })
      .then((result) => setStatus(result.keys ?? {}))
      .catch((reason) => setError(describeError(reason).message))
  }, [opened])
  return (
    <Stack gap="sm">
      <FoldIn>{error && <Banner kind="warning">{error}</Banner>}</FoldIn>
      {keySites.map((site) => (
        <KeyRow
          key={site.id}
          site={site}
          status={status[site.id]}
          focused={focus === site.id}
          onStatus={setStatus}
        />
      ))}
    </Stack>
  )
}

function KeyRow({
  site,
  status,
  focused,
  onStatus,
}: {
  site: KeySite
  status?: KeyStatus
  focused: boolean
  onStatus: (status: Record<string, KeyStatus>) => void
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const [help, setHelp] = useState(false)
  const row = useRef<HTMLElement>(null)
  useEffect(() => {
    if (focused) row.current?.scrollIntoView({ block: 'center' })
  }, [focused])
  const call = async (request: Parameters<typeof window.explorer.request>[0]) => {
    setPending(true)
    setMessage('')
    try {
      const result = await window.explorer.request(request)
      if (result.keys) onStatus(result.keys)
      return result
    } catch (reason) {
      setMessage(describeError(reason).message)
    } finally {
      setPending(false)
    }
  }
  const filled = site.fields.every((field) => field.optional || values[field.id]?.trim())
  const state = !status?.set
    ? { label: tr('未設定'), color: 'gray' }
    : status.test === 'ok'
      ? { label: tr('可用'), color: 'teal' }
      : status.test === 'failed'
        ? { label: tr('無法驗證'), color: 'red' }
        : { label: tr('已設定'), color: 'blue' }
  return (
    <section
      ref={row}
      className={'ui-card site-key' + (focused ? ' focused' : '')}
      aria-label={site.name}
    >
      <div className="ui-card-header">
        <Group gap={6} wrap="wrap">
          <Text size="sm" fw={600}>
            {site.name}
          </Text>
          {/* R-759: nothing is wrong, so no warning colour; the key only matters when looking that site up. */}
          <Badge size="xs" variant="light" color="gray">
            {site.need === 'required' ? tr('查詢時需要') : tr('選填')}
          </Badge>
        </Group>
        <Badge size="xs" variant="light" color={state.color}>
          {state.label}
        </Badge>
      </div>
      <div className="ui-card-body">
        <Text size="xs" c="dimmed">
          {tr(site.purpose)}
        </Text>
        <Stack gap={6} mt="xs">
          {site.fields.map((field) => (
            <PasswordInput
              key={field.id}
              size="xs"
              label={tr(field.label) + (field.optional ? ' ' + tr('（選填）') : '')}
              placeholder={status?.set ? tr('已保存；輸入新的值會取代') : ''}
              value={values[field.id] ?? ''}
              disabled={pending}
              autoComplete="off"
              onChange={(event) => {
                const value = event.currentTarget.value
                setValues((previous) => ({ ...previous, [field.id]: value }))
              }}
            />
          ))}
        </Stack>
        <Group gap="xs" mt="xs" wrap="wrap">
          <Button
            size="compact-xs"
            disabled={pending || !filled}
            onClick={async () => {
              if (await call({ action: 'setKey', site: site.id, values })) {
                setValues({})
                await call({ action: 'testKey', site: site.id })
              }
            }}
          >
            {tr('保存並測試')}
          </Button>
          <Button
            size="compact-xs"
            variant="default"
            disabled={pending || !status?.set}
            onClick={() => void call({ action: 'testKey', site: site.id })}
          >
            {tr('測試')}
          </Button>
          <Button
            size="compact-xs"
            variant="subtle"
            disabled={pending || !status?.set}
            onClick={() => void call({ action: 'clearKey', site: site.id })}
          >
            {tr('清除')}
          </Button>
          <Button size="compact-xs" variant="subtle" onClick={() => setHelp((value) => !value)}>
            {tr('怎麼申請')}
          </Button>
        </Group>
        <Fold open={help}>
          <Text size="xs" c="dimmed" mt="xs">
            {tr(site.steps)}
          </Text>
        </Fold>
        <FoldIn>
          {message && (
            <Banner kind="warning" mt="xs">
              {message}
            </Banner>
          )}
        </FoldIn>
      </div>
    </section>
  )
}
