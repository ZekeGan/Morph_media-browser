import type { BackupEntry, BackupPreview } from '../../shared/backup'

// The way back from the last settings restore survives the reload that applies it.
const UNDO_KEY = 'morph.settingsUndo'
const readUndo = (): { id: string; at: string } | undefined => {
  try {
    const value = JSON.parse(localStorage.getItem(UNDO_KEY) ?? 'null')
    return value && typeof value.id === 'string' && typeof value.at === 'string' ? value : undefined
  } catch {
    return undefined
  }
}
const writeUndo = (value?: { id: string; at: string }) => {
  try {
    if (value) localStorage.setItem(UNDO_KEY, JSON.stringify(value))
    else localStorage.removeItem(UNDO_KEY)
  } catch {
    // Without storage the way back is simply not offered.
  }
}
import { Box, Button, Checkbox, Group, Modal, Select, Stack, Text } from '@mantine/core'
import { useEffect, useState } from 'react'
import { flushSync } from 'react-dom'

import { type LocaleId, localeOptions } from '../../shared/locales'
import type { Request, Response } from '../../shared/model'
import type { ThemeId } from '../../shared/themes'

import { Banner } from '../common/Banner'
import { ConfirmBar } from '../common/ConfirmBar'
import { FoldIn } from '../common/Fold'
import { Icon } from '../common/icons'
import { usePendingAction } from '../common/loadingFeedback'
import { SlidingTabs } from '../common/SlidingTabs'
import { t as tr, useLocale } from '../i18n'
import { themes, useAppTheme } from '../themes/ThemeProvider'
import { ExternalProgramSetting } from './ExternalProgramSetting'
import { SiteKeys } from './SiteKeys'
import { SourceLanguageSetting } from './SourceLanguageSetting'

export function ApplicationSettings({
  opened,
  close,
  onDirty,
  act,
  busy,
  start,
}: {
  opened: boolean
  close: () => void
  onDirty: (value: boolean) => void
  act: (request: Request) => Promise<Response | undefined>
  busy: boolean
  // Open on a given tab, e.g. the website keys with one site in view (R-285).
  start?: { tab: string; site?: string }
}) {
  const [tab, setTab] = useState('general')
  // Set while rendering: the window opens on its tab and does not slide there.
  const [asked, setAsked] = useState<{ opened: boolean; start?: typeof start }>({ opened: false })
  if (asked.opened !== opened || asked.start !== start) {
    setAsked({ opened, start })
    if (opened) setTab(start?.tab ?? 'general')
  }
  useLocale()

  const appearance = useAppTheme()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [restorePreview, setRestorePreview] = useState<BackupPreview>()
  const [restoreSettings, setRestoreSettings] = useState(true)
  const [restoreProjects, setRestoreProjects] = useState<string[]>([])
  const [backups, setBackups] = useState<BackupEntry[]>([])
  const { pending, spinning, runPending } = usePendingAction()
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [undo, setUndo] = useState(readUndo)
  const [applied, setApplied] = useState(false)
  const [hasNoErrors, setHasNoErrors] = useState(false)
  const showErrorLog = async () =>
    setHasNoErrors((await window.desktop?.showErrorLog?.()) === false)
  // Its own, so that a slow answer does not hold up the backup buttons.
  const updating = usePendingAction()
  const [update, setUpdate] = useState<{ latest?: string; newer?: boolean }>()
  const checkUpdate = async () => {
    setUpdate(undefined)
    setUpdate((await window.desktop?.checkUpdate?.().catch(() => undefined)) ?? {})
  }
  useEffect(() => {
    onDirty(opened && !!restorePreview)
    return () => onDirty(false)
  }, [opened, restorePreview, onDirty])
  useEffect(() => {
    if (opened) {
      setError('')
      setHasNoErrors(false)
      setRestorePreview(undefined)
      setConfirmDeleteId(null)
      void act({ action: 'listBackups' }).then((result) => setBackups(result?.backups ?? []))
      setUndo(readUndo())
      setApplied(false)
    }
  }, [opened])
  const requestClose = () => {
    if (!saving && (!restorePreview || window.confirm(tr('放棄尚未完成的還原？')))) close()
  }
  // Language and theme apply as soon as they are chosen; a failed save puts the saved choice back.
  const apply = async (theme: ThemeId, locale: LocaleId) => {
    setSaving(true)
    setError('')
    setApplied(false)
    appearance.preview(theme)
    appearance.previewLocale(locale)
    try {
      await appearance.save(theme, locale)
      setApplied(true)
    } catch (reason) {
      appearance.preview(appearance.saved)
      appearance.previewLocale(appearance.savedLocale)
      setError(String(reason))
    } finally {
      setSaving(false)
    }
  }
  const showRestore = (preview: BackupPreview) => {
    setRestorePreview(preview)
    setRestoreSettings(preview.settings !== undefined)
    setRestoreProjects(preview.projects.filter((p) => p.state === 'ready').map((p) => p.projectId))
  }
  // Without an id the user picks a backup folder (one made on another computer, or exported).
  const chooseBackup = async (id?: string) => {
    setError('')
    await runPending(id ? 'preview:' + id : 'choose', async () => {
      const result = await act({ action: 'previewBackup', id })
      if (result?.backup) showRestore(result.backup)
    })
  }
  const createBackup = async () => {
    const result = await act({ action: 'createBackup' })
    if (result?.backups) setBackups(result.backups)
  }
  const removeBackup = async (entry: BackupEntry) => {
    setConfirmDeleteId(null)
    await runPending('delete:' + entry.id, async () => {
      const result = await act({ action: 'deleteBackup', id: entry.id })
      if (result?.backups) setBackups(result.backups)
    })
  }
  const exportBackup = async (entry: BackupEntry) => {
    await runPending('export:' + entry.id, () => act({ action: 'exportBackup', id: entry.id }))
  }
  const when = (date: string) =>
    new Date(date).toLocaleString(appearance.locale, { dateStyle: 'medium', timeStyle: 'short' })
  const size = (bytes: number) =>
    bytes >= 1024 * 1024
      ? (bytes / 1024 / 1024).toFixed(1) + ' MB'
      : Math.max(1, Math.round(bytes / 1024)) + ' KB'
  const locate = async (projectId: string) => {
    if (!restorePreview) return
    const result = await act({ action: 'locateBackup', token: restorePreview.token, projectId })
    if (!result?.backup) return
    setRestorePreview(result.backup)
    if (result.backup.projects.find((p) => p.projectId === projectId)?.state === 'ready') {
      setRestoreProjects((list) => [...new Set([...list, projectId])])
    }
  }
  const applyRestore = async () => {
    if (!restorePreview) return
    const result = await act({
      action: 'restoreBackup',
      token: restorePreview.token,
      settings: restoreSettings && restorePreview.settings !== undefined,
      projects: restoreProjects,
    })
    if (!result?.restored) return
    // Restored settings change groups, theme and language: reload so every part of the window reads them again.
    flushSync(() => {
      setRestorePreview(undefined)
      if (result.backups) setBackups(result.backups)
      onDirty(false)
    })
    if (result.restored.settingsUndo) {
      writeUndo({ id: result.restored.settingsUndo, at: restorePreview.createdAt })
      window.location.reload()
    }
  }
  // Puts back the settings saved just before the last restore (the restore of projects only fills in).
  const undoRestore = async () => {
    if (!undo) return
    setSaving(true)
    setError('')
    try {
      await window.desktop.updateWorkspace({ action: 'restorePackage', backupId: undo.id })
      writeUndo()
      window.location.reload()
    } catch (reason) {
      setError(String(reason))
      setSaving(false)
    }
  }
  return (
    <Modal
      opened={opened}
      onClose={requestClose}
      title={tr('應用程式設定')}
      size={720}
      className="application-settings"
      closeButtonProps={{ 'aria-label': tr('關閉應用程式設定') }}
      closeOnClickOutside={!saving}
      closeOnEscape={!saving}
    >
      {/* R-552: four focused pages. All stay in the page, so what was typed in one is still there. */}
      <SlidingTabs
        value={tab}
        onChange={setTab}
        label={tr('應用程式設定')}
        keep={['general', 'tools', 'keys', 'data']}
        keepFromStart
        tabs={[
          {
            value: 'general',
            label: tr('外觀與語言'),
            panel: () => (
              <Box pt="md">
                <Stack gap="sm">
                  <section className="ui-card">
                    <div className="ui-card-header">
                      <Text size="sm" fw={600}>
                        {tr('外觀與語言')}
                      </Text>
                      <Text size="xs" c="dimmed" role="status">
                        {applied ? tr('已套用') : ''}
                      </Text>
                    </div>
                    <div className="ui-card-body">
                      <Stack gap="md">
                        <Select
                          size="sm"
                          label={tr('介面語言')}
                          data={localeOptions}
                          value={appearance.locale}
                          allowDeselect={false}
                          disabled={!appearance.ready || saving || !!appearance.error}
                          onChange={(value) =>
                            value && void apply(appearance.theme, value as LocaleId)
                          }
                        />
                        <div>
                          <Text fw={600} size="sm" mb="xs">
                            {tr('介面風格')}
                          </Text>
                          <div className="theme-options" role="group" aria-label={tr('介面主題')}>
                            {themes.map((theme) => (
                              <button
                                type="button"
                                key={theme.id}
                                className={
                                  'theme-option' +
                                  (appearance.theme === theme.id ? ' selected' : '')
                                }
                                aria-label={tr(theme.name) + ' ' + tr('主題')}
                                aria-pressed={appearance.theme === theme.id}
                                disabled={!appearance.ready || saving || !!appearance.error}
                                onClick={() => void apply(theme.id, appearance.locale)}
                              >
                                <span
                                  className="theme-sample"
                                  data-preview={theme.id}
                                  aria-hidden="true"
                                >
                                  <span className="sample-title">
                                    <Icon name="book" size={12} />
                                    <i />
                                    <Icon name="settings" size={11} />
                                  </span>
                                  <span className="sample-body">
                                    <span className="sample-sidebar">
                                      <i />
                                      <i />
                                      <i />
                                    </span>
                                    <span className="sample-cards">
                                      <i />
                                      <i />
                                      <i />
                                      <i />
                                    </span>
                                    <span className="sample-panel">
                                      <i />
                                      <i />
                                      <i />
                                    </span>
                                  </span>
                                </span>
                                <span className="theme-option-heading">
                                  <strong>{tr(theme.name)}</strong>
                                  <span className="theme-choice">
                                    {appearance.theme === theme.id && (
                                      <Icon name="check" size={15} />
                                    )}
                                  </span>
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                        <FoldIn>
                          {(error || appearance.error) && (
                            <Banner kind="danger">
                              <Stack gap={2}>
                                <Text size="xs" fw={600}>
                                  {tr('無法套用')}
                                </Text>
                                <Text size="xs">{error || appearance.error}</Text>
                              </Stack>
                            </Banner>
                          )}
                        </FoldIn>
                      </Stack>
                    </div>
                  </section>
                  <SourceLanguageSetting opened={opened} locale={appearance.savedLocale} />
                  <section className="ui-card">
                    <div className="ui-card-header">
                      <Text size="sm" fw={600}>
                        {tr('版本')}
                      </Text>
                      <Button
                        size="xs"
                        variant="default"
                        loading={!!updating.spinning}
                        onClick={() => void updating.runPending('update', checkUpdate)}
                      >
                        {tr('檢查新版本')}
                      </Button>
                    </div>
                    <div className="ui-card-body">
                      <Text size="xs" c="dimmed">
                        {tr('按下時才會連到 GitHub 查詢，不會自動下載或安裝。')}
                      </Text>
                      <div role="status">
                        {update && (
                          <Group gap="xs" mt={6}>
                            <Text size="xs">
                              {!update.latest
                                ? tr('查不到版本，請確認網路後再試一次。')
                                : update.newer
                                  ? tr('有新版本 {0}。', update.latest)
                                  : tr('已經是最新版本。')}
                            </Text>
                            {update.newer && (
                              <Button
                                size="compact-xs"
                                onClick={() => void window.desktop?.openReleasesPage?.()}
                              >
                                {tr('開啟下載頁')}
                              </Button>
                            )}
                          </Group>
                        )}
                      </div>
                    </div>
                  </section>
                </Stack>
              </Box>
            ),
          },
          {
            value: 'tools',
            label: tr('外部工具'),
            panel: () => (
              <Box pt="lg">
                <Stack gap="sm">
                  <ExternalProgramSetting
                    opened={opened}
                    title="Locale Emulator"
                    help={tr('選好後，遊戲可以用日文等語系啟動，避免亂碼。')}
                    chooseLabel={tr('選擇 LEProc.exe')}
                    action="chooseLocaleEmulator"
                    prefKey="localeEmulator"
                  />
                  <ExternalProgramSetting
                    opened={opened}
                    title={tr('Flash 播放器')}
                    help={tr('選好後就能開 .swf 遊戲。')}
                    chooseLabel={tr('選擇播放程式')}
                    action="chooseFlashPlayer"
                    prefKey="flashPlayer"
                  />
                  <ExternalProgramSetting
                    opened={opened}
                    title={tr('外部影片播放器')}
                    help={tr('「用外部播放器開啟」會用這個程式。')}
                    chooseLabel={tr('選擇播放程式')}
                    action="chooseVideoPlayer"
                    prefKey="videoPlayer"
                  />
                </Stack>
              </Box>
            ),
          },
          {
            value: 'keys',
            label: tr('網站金鑰'),
            panel: () => (
              <Box pt="lg">
                <Text size="xs" c="dimmed" mb="md">
                  {tr('選填：僅查詢需要金鑰的網站（如 TMDB）時才需設定，只存在本機。')}
                </Text>
                <SiteKeys opened={opened && tab === 'keys'} focus={start?.site} />
              </Box>
            ),
          },
          {
            value: 'data',
            label: tr('備份與還原'),
            panel: () => (
              <Box pt="md">
                <Stack gap="sm">
                  <Banner kind="safe" icon="shield">
                    {tr('僅備份應用程式設定、專案配置與記錄，不會複製你的原始檔案。')}
                  </Banner>
                  <section className="ui-card">
                    <div className="ui-card-header">
                      <Text size="sm" fw={600}>
                        {tr('備份與還原')}
                      </Text>
                      <Group gap="xs" wrap="wrap">
                        <Button
                          size="xs"
                          disabled={busy || !!restorePreview}
                          onClick={() => void createBackup()}
                        >
                          {tr('建立備份')}
                        </Button>
                        <Button
                          size="xs"
                          variant="default"
                          loading={spinning === 'choose'}
                          disabled={(busy && pending !== 'choose') || !!restorePreview}
                          onClick={() => void chooseBackup()}
                        >
                          {tr('從檔案還原')}
                        </Button>
                      </Group>
                    </div>
                    <div className="ui-card-body">
                      <FoldIn>
                        {undo && !restorePreview && (
                          <Banner
                            kind="info"
                            mb="sm"
                            action={
                              <>
                                <Button
                                  size="compact-xs"
                                  variant="subtle"
                                  disabled={saving}
                                  onClick={() => {
                                    writeUndo()
                                    setUndo(undefined)
                                  }}
                                >
                                  {tr('知道了')}
                                </Button>
                                <Button
                                  size="compact-xs"
                                  loading={spinning === 'undo'}
                                  disabled={busy || (saving && pending !== 'undo')}
                                  onClick={() => void runPending('undo', undoRestore)}
                                >
                                  {tr('回到還原之前')}
                                </Button>
                              </>
                            }
                          >
                            {tr('已從 {0} 的備份還原設定。', when(undo.at))}
                          </Banner>
                        )}
                      </FoldIn>
                      {restorePreview ? (
                        <Stack gap="sm" className="restore-preview">
                          <Text size="sm" fw={600}>
                            {tr('從 {0} 的備份還原', when(restorePreview.createdAt))}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {tr(
                              '勾選要還原的項目。已經有資訊的資料夾會保留現在的內容，不會被覆蓋。'
                            )}
                          </Text>
                          {restorePreview.settings && (
                            <Checkbox
                              size="xs"
                              label={tr('設定（群組、最愛、主題、語言）')}
                              description={tr(
                                '會取代目前的設定；還原後可以按「回到還原之前」退回。'
                              )}
                              checked={restoreSettings}
                              disabled={busy}
                              onChange={(event) => setRestoreSettings(event.currentTarget.checked)}
                            />
                          )}
                          {restorePreview.projects.map((item) => (
                            <Group
                              key={item.projectId}
                              justify="space-between"
                              wrap="wrap"
                              align="flex-start"
                              gap="xs"
                            >
                              <Checkbox
                                size="xs"
                                label={item.name}
                                description={
                                  <>
                                    <span className="path">{item.root}</span>
                                    <br />
                                    {item.state === 'ready'
                                      ? tr('找到資料夾')
                                      : item.state === 'missing'
                                        ? tr('找不到這個資料夾，請選擇它現在的位置或略過。')
                                        : item.message}
                                  </>
                                }
                                checked={restoreProjects.includes(item.projectId)}
                                disabled={busy || item.state !== 'ready'}
                                onChange={(event) => {
                                  const on = event.currentTarget.checked
                                  setRestoreProjects((list) =>
                                    on
                                      ? [...list, item.projectId]
                                      : list.filter((id) => id !== item.projectId)
                                  )
                                }}
                              />
                              {item.state !== 'ready' && (
                                <Button
                                  size="compact-xs"
                                  variant="default"
                                  disabled={busy}
                                  onClick={() => void locate(item.projectId)}
                                >
                                  {tr('選擇新位置')}
                                </Button>
                              )}
                            </Group>
                          ))}
                          <Group justify="flex-end" gap="xs">
                            <Button
                              size="xs"
                              variant="default"
                              disabled={busy}
                              onClick={() => setRestorePreview(undefined)}
                            >
                              {tr('取消')}
                            </Button>
                            <Button
                              size="xs"
                              disabled={
                                busy ||
                                (!restoreProjects.length &&
                                  !(restoreSettings && restorePreview.settings !== undefined))
                              }
                              onClick={() => void applyRestore()}
                            >
                              {tr('還原勾選的項目')}
                            </Button>
                          </Group>
                        </Stack>
                      ) : backups.length ? (
                        <ul className="backup-list" aria-label={tr('備份清單')}>
                          {backups.map((entry) => (
                            <li key={entry.id} className="backup-row">
                              <div className="backup-row-main">
                                <div className="backup-row-text">
                                  <Text size="sm">{when(entry.createdAt)}</Text>
                                  <Text size="xs" c="dimmed">
                                    {entry.label === 'auto' ? tr('還原前自動備份') : tr('手動備份')}{' '}
                                    · {tr('{0} 個專案', entry.projects)} · {size(entry.size)}
                                  </Text>
                                </div>
                                <Group gap={4} wrap="wrap">
                                  <Button
                                    size="compact-xs"
                                    variant="default"
                                    aria-label={tr('還原 {0} 的備份', when(entry.createdAt))}
                                    loading={spinning === 'preview:' + entry.id}
                                    disabled={busy && pending !== 'preview:' + entry.id}
                                    onClick={() => void chooseBackup(entry.id)}
                                  >
                                    {tr('還原')}
                                  </Button>
                                  <Button
                                    size="compact-xs"
                                    variant="subtle"
                                    aria-label={tr('匯出 {0} 的備份', when(entry.createdAt))}
                                    loading={spinning === 'export:' + entry.id}
                                    disabled={busy && pending !== 'export:' + entry.id}
                                    onClick={() => void exportBackup(entry)}
                                  >
                                    {tr('匯出')}
                                  </Button>
                                  <Button
                                    size="compact-xs"
                                    variant="subtle"
                                    color="red"
                                    aria-label={tr('刪除 {0} 的備份', when(entry.createdAt))}
                                    loading={spinning === 'delete:' + entry.id}
                                    disabled={busy && pending !== 'delete:' + entry.id}
                                    onClick={() =>
                                      setConfirmDeleteId((current) =>
                                        current === entry.id ? null : entry.id
                                      )
                                    }
                                  >
                                    {tr('刪除')}
                                  </Button>
                                </Group>
                              </div>
                              <FoldIn>
                                {confirmDeleteId === entry.id && (
                                  <ConfirmBar
                                    question={tr(
                                      '刪除 {0} 的備份？刪除後無法復原。',
                                      when(entry.createdAt)
                                    )}
                                    action={tr('刪除')}
                                    color="red"
                                    isBusy={busy}
                                    onCancel={() => setConfirmDeleteId(null)}
                                    onConfirm={() => void removeBackup(entry)}
                                  />
                                )}
                              </FoldIn>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <Text size="xs" c="dimmed">
                          {tr('還沒有備份。')}
                        </Text>
                      )}
                      <FoldIn>
                        {error && (
                          <Banner kind="danger" mt="xs">
                            {error}
                          </Banner>
                        )}
                      </FoldIn>
                    </div>
                  </section>
                  <section className="ui-card">
                    <div className="ui-card-header">
                      <Text size="sm" fw={600}>
                        {tr('錯誤紀錄')}
                      </Text>
                      <Button size="xs" variant="default" onClick={() => void showErrorLog()}>
                        {tr('開啟紀錄位置')}
                      </Button>
                    </div>
                    <div className="ui-card-body">
                      <Text size="xs" c="dimmed">
                        {tr('回報問題時可以附上這個檔案。它只存在這台電腦，可能含有資料夾名稱。')}
                      </Text>
                      {hasNoErrors && (
                        <Text size="xs" mt={6} role="status">
                          {tr('目前沒有錯誤紀錄。')}
                        </Text>
                      )}
                    </div>
                  </section>
                </Stack>
              </Box>
            ),
          },
        ]}
      />
      <Text size="xs" c="dimmed" mt="md" ta="right" className="app-version">
        M:orph {__APP_VERSION__}
      </Text>
    </Modal>
  )
}
