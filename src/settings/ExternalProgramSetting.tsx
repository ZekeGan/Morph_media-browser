import { Alert, Button, Group, Text } from '@mantine/core'
import { useEffect, useState } from 'react'

import { HelpTip } from '../common/HelpTip'
import { t as tr } from '../i18n'
import { describeError } from '../notices/errors'

type ExternalProgramAction = 'chooseFlashPlayer' | 'chooseLocaleEmulator' | 'chooseVideoPlayer'
type ExternalProgramPref = 'flashPlayer' | 'localeEmulator' | 'videoPlayer'

// Application settings (R-309, R-320, R-431, R-586): external programs picked in a main-process dialog; the window
// only displays the saved path and lets the user replace or clear it.
export function ExternalProgramSetting({
  opened,
  title,
  help,
  chooseLabel,
  action,
  prefKey,
}: {
  opened: boolean
  title: string
  help: string
  chooseLabel: string
  action: ExternalProgramAction
  prefKey: ExternalProgramPref
}) {
  const [file, setFile] = useState<string>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  useEffect(() => {
    if (!opened) return
    void window.desktop
      .workspace()
      .then((state) => setFile(state.prefs[prefKey]))
      .catch(() => {})
  }, [opened, prefKey])
  const change = async (clear: boolean) => {
    setPending(true)
    setError('')
    try {
      const result = await window.explorer.request({ action, clear })
      if (clear) setFile(undefined)
      else if (result[prefKey]) setFile(result[prefKey])
    } catch (reason) {
      setError(describeError(reason).message)
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="settings-section" aria-label={title}>
      <Group gap={4} wrap="nowrap" mb="xs">
        <Text fw={600}>{title}</Text>
        <HelpTip text={help} />
      </Group>
      <Text size="sm" className="path" title={file}>
        {file ?? tr('尚未指定')}
      </Text>
      <Group gap="xs" mt="xs">
        <Button size="xs" variant="default" disabled={pending} onClick={() => void change(false)}>
          {chooseLabel}
        </Button>
        {file && (
          <Button size="xs" variant="subtle" disabled={pending} onClick={() => void change(true)}>
            {tr('清除')}
          </Button>
        )}
      </Group>
      {error && (
        <Alert color="orange" mt="xs">
          {error}
        </Alert>
      )}
    </section>
  )
}
