import { Popover, Select } from '@mantine/core'
import {
  type ReactElement,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from 'react'

import { Icon, type IconName } from '../common/icons'
import { type ShortcutId, withKey } from '../common/shortcuts'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { SwapIcon } from '../media/SwapIcon'

export const videoTime = (value: number) => {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
  const h = Math.floor(seconds / 3600)
  const m = Math.floor(seconds / 60) % 60
  const s = seconds % 60

  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0')
}

export type SettingsPage = 'main' | 'look'

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]
// What the panel holds besides the scrolling part: its heading and border.
const HEADING = 42

interface Props {
  controls: RefObject<HTMLDivElement | null>
  stage: RefObject<HTMLDivElement | null>
  panelHeight: number
  panelWidth: number
  // The look of the subtitles is a second page of the settings panel.
  page: SettingsPage
  changePage: (page: SettingsPage) => void
  // Drawn into the panel; lists that open over it are put in the element given.
  subtitleSettings: (panel: HTMLElement | null) => ReactNode
  visible: boolean
  paused: boolean
  time: number
  duration: number
  buffered: number

  volume: number
  muted: boolean
  rate: number
  audioReady: boolean

  fullscreen: boolean
  canPrevious: boolean
  canNext: boolean
  menuOpen: boolean

  menu: (open: boolean) => void
  play: () => void
  seek: (time: number) => void
  audio: (volume: number, muted: boolean) => void

  speed: (value: number) => void
  interacting: (value: boolean) => void
  previous: () => void
  next: () => void
  full: () => void
  // R-431: open the playing video in the external player (always offered, not only after a playback failure).
  external?: () => void
}

export function VideoControls(p: Props) {
  useLocale()

  const [hover, setHover] = useState<number>()
  const [dragging, setDragging] = useState<'time' | 'volume'>()
  const trigger = useRef<HTMLButtonElement>(null)
  const [panel, setPanel] = useState<HTMLDivElement | null>(null)
  // Drawn inside the player, so they are there in full screen too.
  const tip = { zIndex: 450, portalProps: { target: p.stage.current ?? undefined } }

  useEffect(() => {
    if (!dragging) return
    p.interacting(true)
    const stop = () => setDragging(undefined)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    return () => {
      p.interacting(false)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
    }
  }, [dragging, p.interacting])

  const tool = (
    label: string,
    icon: IconName | ReactElement,
    action: () => void,
    disabled = false,
    shortcut?: ShortcutId,
    extra = ''
  ) => (
    <TipIconButton
      label={shortcut ? withKey(label, shortcut) : label}
      ariaLabel={label}
      tooltipProps={tip}
      variant="transparent"
      className={'player-button ' + extra}
      disabled={disabled}
      onClick={action}
    >
      {typeof icon === 'string' ? <Icon name={icon} size={18} /> : icon}
    </TipIconButton>
  )
  const close = () => {
    p.menu(false)
    trigger.current?.focus()
  }

  const seekable = Number.isFinite(p.duration) && p.duration > 0
  const listed = p.canPrevious || p.canNext

  const percent = seekable ? Math.min(100, (p.time / p.duration) * 100) : 0

  return (
    <div
      ref={p.controls}
      className="video-controls"
      role="group"
      aria-label={tr('影片播放控制')}
      data-visible={p.visible}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="player-bar">
        <div
          className="player-timeline"
          style={
            {
              '--played': percent + '%',
              '--buffered': (seekable ? Math.min(100, (p.buffered / p.duration) * 100) : 0) + '%',
            } as React.CSSProperties
          }
        >
          <input
            type="range"
            aria-label={tr('播放進度')}
            aria-valuetext={videoTime(p.time) + ' / ' + videoTime(p.duration)}
            min={0}
            max={seekable ? p.duration : 1}
            step={0.1}
            value={seekable ? Math.min(p.time, p.duration) : 0}
            disabled={!seekable}
            onPointerDown={() => setDragging('time')}
            onChange={(event) => p.seek(Number(event.currentTarget.value))}
            onKeyDown={(event) => {
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                event.preventDefault()
                event.stopPropagation()
                p.seek(
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? p.duration
                      : p.time + (event.key === 'ArrowLeft' ? -5 : 5)
                )
              }
            }}
            onPointerMove={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect()
              setHover(
                Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)) * p.duration
              )
            }}
            onPointerLeave={() => setHover(undefined)}
            onBlur={() => setHover(undefined)}
          />
          {hover !== undefined && seekable && (
            <output
              className="timeline-hint"
              style={{ left: Math.max(5, Math.min(95, (hover / p.duration) * 100)) + '%' }}
            >
              {videoTime(hover)}
            </output>
          )}
        </div>
        <div className="player-control-row">
          <div className="player-transport">
            {listed && tool(tr('上一部'), 'previous', p.previous, !p.canPrevious, 'play.previous')}
            {tool(
              p.paused ? tr('播放') : tr('暫停'),
              <SwapIcon isOn={p.paused} on="play" off="pause" size={18} />,
              p.play,
              false,
              'play.toggle',
              'player-main'
            )}
            {listed && tool(tr('下一部'), 'next', p.next, !p.canNext, 'play.next')}
            <span className="player-audio" data-dragging={dragging === 'volume'}>
              {tool(
                p.muted || p.volume === 0 ? tr('取消靜音') : tr('靜音'),
                <SwapIcon isOn={p.muted || p.volume === 0} on="muted" off="volume" size={18} />,
                () => p.audio(p.volume || 0.5, p.volume === 0 ? false : !p.muted),
                !p.audioReady,
                'play.mute'
              )}
              <span className="player-volume-reveal">
                <input
                  className="player-volume"
                  type="range"
                  aria-label={tr('音量')}
                  aria-valuetext={Math.round((p.muted ? 0 : p.volume) * 100) + '%'}
                  min={0}
                  max={1}
                  step={0.01}
                  value={p.muted ? 0 : p.volume}
                  disabled={!p.audioReady}
                  onPointerDown={() => setDragging('volume')}
                  onChange={(event) => {
                    const value = Number(event.currentTarget.value)
                    p.audio(value, value === 0)
                  }}
                />
              </span>
            </span>
            <span className="player-time" aria-live="off">
              {videoTime(p.time)} / {videoTime(p.duration)}
            </span>
          </div>
          <div className="player-actions">
            <Popover
              opened={p.menuOpen}
              onChange={p.menu}
              position="top-end"
              withinPortal={false}
              // Clear of the bar and its timeline.
              offset={38}
              shadow="md"
              trapFocus
              returnFocus
              closeOnEscape={false}
              middlewares={{
                flip: false,
                shift: { boundary: p.stage.current ?? undefined, padding: 8 },
              }}
            >
              <Popover.Target>
                <TipIconButton
                  ref={trigger}
                  label={tr('更多播放設定')}
                  tooltipProps={{ ...tip, disabled: p.menuOpen }}
                  variant="transparent"
                  className="player-button"
                  aria-expanded={p.menuOpen}
                  aria-haspopup="dialog"
                  onClick={() => p.menu(!p.menuOpen)}
                >
                  <Icon name="settings" size={18} />
                </TipIconButton>
              </Popover.Target>
              <Popover.Dropdown
                ref={setPanel}
                className="player-settings"
                role="dialog"
                aria-label={tr('更多播放設定')}
                style={{ width: p.panelWidth }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !event.defaultPrevented) {
                    event.preventDefault()
                    event.stopPropagation()
                    close()
                  }
                }}
              >
                <div className="player-settings-heading">
                  {p.page === 'look' && (
                    <TipIconButton
                      label={tr('返回播放設定')}
                      tooltipProps={tip}
                      size="sm"
                      variant="subtle"
                      color="gray"
                      onClick={() => {
                        // The button goes away: the panel keeps the focus, so Escape still closes it.
                        panel?.focus()
                        p.changePage('main')
                      }}
                    >
                      <Icon name="chevron-left" size={15} />
                    </TipIconButton>
                  )}
                  <strong>{p.page === 'look' ? tr('字幕外觀') : tr('播放設定')}</strong>
                  <TipIconButton
                    label={tr('關閉播放設定')}
                    tooltipProps={tip}
                    size="sm"
                    variant="subtle"
                    color="gray"
                    onClick={close}
                  >
                    <Icon name="close" size={15} />
                  </TipIconButton>
                </div>
                <div
                  className="player-settings-body ui-list"
                  style={{ maxHeight: Math.max(60, p.panelHeight - HEADING) }}
                >
                  {p.page === 'main' && (
                    <div className="ui-list-row">
                      <span>{tr('播放速度')}</span>
                      <Select
                        size="xs"
                        w={110}
                        aria-label={tr('播放速度')}
                        allowDeselect={false}
                        comboboxProps={{ portalProps: { target: panel ?? undefined } }}
                        value={String(p.rate)}
                        data={RATES.map((rate) => ({
                          value: String(rate),
                          label: rate === 1 ? tr('正常速度') : rate + '×',
                        }))}
                        onChange={(value) => value && p.speed(Number(value))}
                      />
                    </div>
                  )}
                  {p.subtitleSettings(panel)}
                </div>
              </Popover.Dropdown>
            </Popover>
            {p.external && tool(tr('用外部播放器開啟'), 'external', p.external)}
            {tool(
              p.fullscreen ? tr('退出全螢幕') : tr('全螢幕'),
              p.fullscreen ? 'focus-exit' : 'focus',
              p.full,
              false,
              'play.fullscreen'
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
