import { Popover, SegmentedControl, Slider, Stack, Text, Tooltip } from '@mantine/core'
import type { Dispatch, SetStateAction } from 'react'

import type { NovelBook } from '../../shared/explorer'

import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import type { Settings } from './readingSettings'

// How the text is set: size, spacing, width, direction.
export function NovelSettings({
  settingsOpen,
  setSettingsOpen,
  vertical,
  setSettings,
  paged,
  settings,
  book,
}: {
  settingsOpen: boolean
  setSettingsOpen: Dispatch<SetStateAction<boolean>>
  vertical: boolean
  setSettings: (change: Partial<Settings>) => void
  paged: boolean
  settings: Settings
  book: NovelBook | undefined
}) {
  return (
    <Popover
      position="bottom-end"
      withinPortal={false}
      shadow="md"
      width={300}
      opened={settingsOpen}
      onChange={setSettingsOpen}
      transitionProps={{ transition: 'fade' }}
    >
      <Popover.Target>
        <TipIconButton
          label={tr('閱讀設定')}
          tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
          size="lg"
          variant={settingsOpen ? 'light' : 'subtle'}
          color="gray"
          onClick={() => setSettingsOpen((open) => !open)}
        >
          <Icon name="typography" />
        </TipIconButton>
      </Popover.Target>
      <Popover.Dropdown>
        <Stack gap="sm" className="novel-settings">
          <div className="novel-setting-row">
            <Text size="xs">{tr('排版')}</Text>
            <SegmentedControl
              size="xs"
              aria-label={tr('排版')}
              value={vertical ? 'vertical' : 'horizontal'}
              onChange={(value) => setSettings({ vertical: value === 'vertical' })}
              data={[
                { value: 'horizontal', label: tr('橫排') },
                { value: 'vertical', label: tr('直排') },
              ]}
            />
          </div>
          <div className="novel-setting-row">
            <Text size="xs">{tr('翻頁')}</Text>
            <SegmentedControl
              size="xs"
              aria-label={tr('翻頁')}
              value={paged ? 'paged' : 'scrolled'}
              onChange={(value) => setSettings({ paged: value === 'paged' })}
              data={[
                { value: 'paged', label: tr('分頁') },
                { value: 'scrolled', label: tr('捲動') },
              ]}
            />
          </div>
          <div className="novel-setting-row">
            <Text size="xs">{tr('字型')}</Text>
            <SegmentedControl
              size="xs"
              aria-label={tr('字型')}
              value={settings.font}
              onChange={(value) => setSettings({ font: value as Settings['font'] })}
              data={[
                { value: 'serif', label: tr('明體') },
                { value: 'sans', label: tr('黑體') },
              ]}
            />
          </div>
          <Text size="xs">{tr('字級 {0}', settings.size)}</Text>
          <Slider
            aria-label={tr('字級')}
            min={12}
            max={36}
            value={settings.size}
            onChange={(size) => setSettings({ size })}
          />
          <Text size="xs">{tr('行距 {0}', settings.lineHeight.toFixed(1))}</Text>
          <Slider
            aria-label={tr('行距')}
            min={1.2}
            max={2.6}
            step={0.1}
            label={null}
            value={settings.lineHeight}
            onChange={(lineHeight) => setSettings({ lineHeight })}
          />
          <Text size="xs">{tr('邊界 {0}%', settings.margin)}</Text>
          <Slider
            aria-label={tr('邊界')}
            min={0}
            max={20}
            value={settings.margin}
            onChange={(margin) => setSettings({ margin })}
          />
          <Text size="xs">
            {settings.chars ? tr('每行 {0} 字', settings.chars) : tr('每行字數：自動')}
          </Text>
          <Slider
            aria-label={tr('每行字數')}
            min={0}
            max={60}
            step={5}
            label={null}
            value={settings.chars}
            onChange={(chars) => setSettings({ chars })}
          />
          <div className="novel-setting-row">
            <Text size="xs">{tr('背景')}</Text>
            <div className="novel-swatches" role="radiogroup" aria-label={tr('背景')}>
              {(
                [
                  ['paper', tr('米色')],
                  ['light', tr('白色')],
                  ['dark', tr('深色')],
                ] as const
              ).map(([value, label]) => (
                <Tooltip key={value} zIndex="var(--layer-reader-menu)" label={label}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={settings.theme === value}
                    aria-label={label}
                    className={'novel-swatch novel-theme-' + value}
                    onClick={() => setSettings({ theme: value })}
                  />
                </Tooltip>
              ))}
            </div>
          </div>
          {book?.format === 'txt' && (
            <Text size="xs" c="dimmed">
              {tr('編碼：{0}', book.encoding.toUpperCase())}
            </Text>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  )
}
