import { Button, Group, Popover, Select, Slider, Tooltip } from '@mantine/core'
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react'

import type { MediaEntry } from '../../shared/explorer'

import { Icon, type IconName } from '../common/icons'
import { withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { WEBTOON_MAX, WEBTOON_MIN } from './Webtoon'

export type ReaderTool = {
  label: string
  key: string
  icon: IconName
  action: () => void
  disabled?: boolean
  pressed?: boolean
}

// The reader's buttons above the pages.
export function ReaderToolbar({
  toolbar,
  webtoon,
  iconTool,
  rtl,
  step,
  canForward,
  groupIndex,
  manga,
  select,
  pageDropdown,
  setPageDropdown,
  groups,
  pageLabel,
  goToGroup,
  focusStage,
  images,
  group,
  primaryModeTools,
  toolButton,
  webtoonWidth,
  setWebtoonWidth,
  zoomOut,
  zoom,
  zoomIn,
  zoomReset,
  immersiveTool,
  extraTools,
  secondaryModeTools,
}: {
  toolbar: boolean
  webtoon: boolean
  iconTool: (
    label: string,
    key: string,
    kind: 'prev' | 'next',
    action: () => void,
    disabled?: boolean
  ) => ReactNode
  rtl: boolean
  step: (delta: number) => void
  canForward: boolean
  groupIndex: number
  manga: boolean
  select: RefObject<HTMLInputElement | null>
  pageDropdown: boolean
  setPageDropdown: Dispatch<SetStateAction<boolean>>
  groups: number[][]
  pageLabel: (indices: number[]) => string
  goToGroup: (index: number) => void
  focusStage: () => number
  images: MediaEntry[]
  group: number[]
  primaryModeTools: ReaderTool[]
  toolButton: (tool: ReaderTool, position?: 'right') => ReactNode
  webtoonWidth: number
  setWebtoonWidth: (value: number) => void
  zoomOut: ReaderTool
  zoom: number
  zoomIn: ReaderTool
  zoomReset: ReaderTool
  immersiveTool: ReaderTool
  extraTools: ReactNode
  secondaryModeTools: ReaderTool[]
}) {
  return (
    <>
      {toolbar && (
        <div className="reader-toolbar">
          <Group className="reader-tool-group" gap={3} wrap="nowrap">
            {!webtoon &&
              iconTool(
                rtl ? tr('下一頁') : tr('上一頁'),
                '←',
                'prev',
                () => step(rtl ? 1 : -1),
                rtl ? !canForward : groupIndex === 0
              )}
            {manga ? (
              <>
                <Tooltip
                  zIndex="var(--layer-reader-menu)"
                  label={withKey(tr('跳至頁碼'), 'read.page')}
                >
                  <div className="reader-page-select">
                    <Select
                      ref={select}
                      size="xs"
                      aria-label={tr('頁碼')}
                      comboboxProps={{ zIndex: 'var(--layer-reader-menu)' }}
                      classNames={{ dropdown: 'reader-page-options' }}
                      searchable
                      allowDeselect={false}
                      dropdownOpened={pageDropdown}
                      onDropdownOpen={() => setPageDropdown(true)}
                      onDropdownClose={() => setPageDropdown(false)}
                      rightSectionPointerEvents="none"
                      value={String(groupIndex)}
                      data={groups.map((indices, index) => ({
                        value: String(index),
                        label: pageLabel(indices),
                      }))}
                      onChange={(value) => value !== null && goToGroup(Number(value))}
                      onOptionSubmit={() => {
                        setPageDropdown(false)
                        focusStage()
                      }}
                      w={85}
                    />
                  </div>
                </Tooltip>
                <span className="reader-page-total">/ {images.length}</span>
              </>
            ) : (
              <span className="reader-page-total">
                {pageLabel(group)} / {images.length}
              </span>
            )}
            {!webtoon &&
              iconTool(
                rtl ? tr('上一頁') : tr('下一頁'),
                '→',
                'next',
                () => step(rtl ? -1 : 1),
                rtl ? groupIndex === 0 : !canForward
              )}
          </Group>
          <Group className="reader-tool-group" gap={3} wrap="nowrap">
            {primaryModeTools.map((tool) => toolButton(tool))}
          </Group>
          <Group className="reader-tool-group reader-zoom-tools" gap={3} wrap="nowrap">
            {webtoon ? (
              // The column width replaces fitting and zoom in webtoon mode (Ctrl + wheel changes it too).
              <Tooltip zIndex="var(--layer-reader-menu)" label={tr('條漫寬度 · Ctrl＋滾輪')}>
                <div className="reader-webtoon-width">
                  <Slider
                    aria-label={tr('條漫寬度')}
                    min={WEBTOON_MIN}
                    max={WEBTOON_MAX}
                    step={5}
                    label={null}
                    value={webtoonWidth}
                    onChange={setWebtoonWidth}
                  />
                  <span className="reader-zoom-value">{webtoonWidth}%</span>
                </div>
              </Tooltip>
            ) : (
              <>
                {toolButton(zoomOut)}
                <span
                  className="reader-zoom-value"
                  title={manga ? tr('100%＝貼合可視區高度；可繼續放大查看細節') : undefined}
                >
                  {Math.round(zoom * 100)}%
                </span>
                {toolButton(zoomIn)}
                {toolButton(zoomReset)}
              </>
            )}
            {toolButton(immersiveTool)}
            {extraTools}
            {secondaryModeTools.length > 0 && (
              <Popover
                position="bottom-end"
                withArrow
                shadow="md"
                zIndex="var(--layer-reader-menu)"
                width={220}
              >
                <Popover.Target>
                  <TipIconButton
                    label={tr('閱讀設定')}
                    tooltipProps={{ zIndex: 'var(--layer-reader-menu)' }}
                    size="lg"
                    variant="subtle"
                    color="gray"
                  >
                    <Icon name="settings" />
                  </TipIconButton>
                </Popover.Target>
                <Popover.Dropdown className="reader-settings-popover">
                  <div className="reader-settings-list">
                    {secondaryModeTools.map((tool) => (
                      <Button
                        key={tool.icon}
                        size="xs"
                        fullWidth
                        // R-761: the name stays beside its icon; only the key goes to the right.
                        justify="flex-start"
                        styles={{ label: { flex: 1 } }}
                        variant={tool.pressed ? 'light' : 'subtle'}
                        color={tool.pressed ? undefined : 'gray'}
                        aria-pressed={tool.pressed}
                        disabled={tool.disabled}
                        leftSection={<Icon name={tool.icon} size={15} />}
                        rightSection={
                          tool.key ? (
                            <span className="reader-setting-key">{tool.key}</span>
                          ) : undefined
                        }
                        onClick={tool.action}
                      >
                        {tool.label}
                      </Button>
                    ))}
                  </div>
                </Popover.Dropdown>
              </Popover>
            )}
          </Group>
        </div>
      )}
    </>
  )
}
