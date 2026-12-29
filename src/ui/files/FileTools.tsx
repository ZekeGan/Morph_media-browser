import { Button, Popover, Select, Text, Tooltip } from '@mantine/core'

import type { BrowseState } from '../../shared/explorer'

import { Icon } from '../common/icons'
import { Segments } from '../common/Segments'
import { t as tr } from '../i18n'

export type FileScope = NonNullable<BrowseState['fileScope']>
export type FilePresentation = NonNullable<BrowseState['filePresentation']>
export type FileFilter = 'all' | 'image' | 'video' | 'audio' | 'other'

export const filePresentations = [
  { value: 'tiles', icon: 'image', label: '縮圖' },
  { value: 'groups', icon: 'layers', label: '分組' },
  { value: 'list', icon: 'list', label: '清單' },
] as const

interface FileToolsProps {
  scope: FileScope
  presentation: FilePresentation
  filter: FileFilter
  disabled: boolean
  change: (scope: FileScope, presentation: FilePresentation) => void
  setFilter: (filter: FileFilter) => void
}

// The toolbar's controls of the files view: how files are shown, of which kind and from which folders.
export function FileTools({
  scope,
  presentation,
  filter,
  disabled,
  change,
  setFilter,
}: FileToolsProps) {
  const shownScope = scope === 'current' ? tr('目前資料夾') : tr('含子資料夾')
  return (
    <>
      <Segments
        className="file-presentation"
        label={tr('檔案總覽展示方式')}
        show="icon"
        value={presentation}
        disabled={disabled}
        onChange={(value) => change(scope, value)}
        options={filePresentations.map(({ value, icon, label }) => ({
          value,
          icon,
          label: tr(label),
        }))}
      />
      <Select
        size="xs"
        aria-label={tr('檔案類型')}
        value={filter}
        allowDeselect={false}
        onChange={(value) => setFilter((value as FileFilter | null) ?? 'all')}
        data={[
          { value: 'all', label: tr('全部') },
          { value: 'image', label: tr('圖片') },
          { value: 'video', label: tr('影片') },
          { value: 'audio', label: tr('音樂') },
          { value: 'other', label: tr('其他') },
        ]}
      />
      <div className="workspace-file-scope">
        <Popover position="bottom-end" withArrow shadow="md" width={240}>
          <Popover.Target>
            {/* R-578: on a narrow pane only the icon shows, so the scope is also a tooltip. */}
            <Tooltip label={shownScope} withArrow>
              <Button
                className="scope-button"
                size="xs"
                variant="default"
                aria-label={tr('檔案總覽範圍設定')}
                leftSection={<Icon name="sliders" size={14} />}
              >
                {shownScope}
              </Button>
            </Tooltip>
          </Popover.Target>
          <Popover.Dropdown>
            <Text size="xs" c="dimmed" mb={4}>
              {tr('列出哪些資料夾的檔案')}
            </Text>
            <Segments
              fullWidth
              label={tr('檔案總覽範圍')}
              value={scope}
              disabled={disabled}
              onChange={(value) => change(value, presentation)}
              options={[
                { value: 'current', label: tr('目前資料夾') },
                { value: 'descendants', label: tr('包含子資料夾') },
              ]}
            />
          </Popover.Dropdown>
        </Popover>
      </div>
    </>
  )
}
