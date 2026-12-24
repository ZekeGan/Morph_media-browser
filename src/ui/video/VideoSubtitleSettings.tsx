import { Button, ColorInput, NumberInput, Progress, Select, Switch } from '@mantine/core'
import { type Dispatch, type ReactNode, type SetStateAction, useState } from 'react'

import type {
  EmbeddedSubtitleInfo,
  ExplorerResponse,
  MediaEntry,
  SubtitlePrefs,
} from '../../shared/explorer'
import { matchingSubtitles } from '../../shared/subtitleMatch'

import { HelpTip } from '../common/HelpTip'
import { Icon } from '../common/icons'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr, useLocale } from '../i18n'
import { embeddedLabel } from './embeddedLabel'
import type { SettingsPage } from './VideoControls'

// R-412: what is known about the subtitle tracks inside the playing video.
export interface EmbeddedState {
  fileId: string
  status: 'loading' | 'done' | 'error'
  progress: number
  tracks: EmbeddedSubtitleInfo[]
  error?: string
}

interface Props {
  // Where lists that open over the panel are drawn: inside it, so that using them does not close it.
  panel: HTMLElement | null
  page: SettingsPage
  openLook: () => void
  video: string
  captions: boolean
  toggleCaptions: () => void
  error: string
  subtitle: ExplorerResponse['subtitle']
  // R-421: the chosen subtitle is a picture track: there is no text to size or colour.
  picture?: boolean
  files: File[]
  subtitles: MediaEntry[]
  embedded?: EmbeddedState
  loadEmbedded: (track: EmbeddedSubtitleInfo) => Promise<void>
  settings: SubtitlePrefs
  // Something to save, and settings that are not the usual ones.
  changed: boolean
  customized: boolean
  readonly?: boolean
  load: (entry?: MediaEntry, external?: File) => Promise<void>
  save: () => Promise<void>
  reset: () => void
  importSubtitle: () => Promise<void>
  changeEncoding: (encoding: string | null) => Promise<void>
  setSettings: Dispatch<SetStateAction<SubtitlePrefs>>
}

// More subtitles than this are folded: a season's folder has one for every episode.
const SHOWN = 5

const encodings: { value: SubtitlePrefs['encoding']; label: string }[] = [
  { value: 'big5', label: 'Big5' },
  { value: 'gbk', label: 'GBK' },
  { value: 'shift_jis', label: 'Shift_JIS' },
]

const tenth = (value: number) => Math.round(value * 10) / 10

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-list-row">
      <span className="player-row-label">{label}</span>
      {children}
    </div>
  )
}

// Controlled view: playback state, file access and persistence stay in VideoViewer.
export function VideoSubtitleSettings(p: Props) {
  useLocale()
  const [all, setAll] = useState(false)
  const { subtitle, settings, setSettings } = p
  const inside = { portalProps: { target: p.panel ?? undefined } }
  const tip = { zIndex: 450, ...inside }

  // For buttons that go away or are disabled once pressed: the panel keeps the focus, so Escape still closes it.
  const leaving = (action: () => void) => () => {
    p.panel?.focus()
    action()
  }

  const footer = (p.changed || p.customized) && (
    <div className="ui-list-row player-settings-footer">
      <Button
        size="compact-xs"
        variant="default"
        disabled={!p.customized}
        onClick={leaving(p.reset)}
      >
        {tr('重設')}
      </Button>
      <Button
        size="compact-xs"
        disabled={p.readonly || !p.changed}
        aria-label={tr('保存字幕設定')}
        onClick={leaving(() => void p.save())}
      >
        {tr('保存')}
      </Button>
    </div>
  )

  if (p.page === 'look') {
    const number = (label: string, key: 'size' | 'bottom', min: number) => (
      <Row label={label}>
        <NumberInput
          size="xs"
          w={80}
          aria-label={label}
          min={min}
          max={80}
          value={settings[key]}
          onChange={(v) => typeof v === 'number' && setSettings((s) => ({ ...s, [key]: v }))}
        />
      </Row>
    )
    const color = (label: string, key: 'color' | 'background') => (
      <Row label={label}>
        <ColorInput
          size="xs"
          w={120}
          aria-label={label}
          popoverProps={inside}
          value={settings[key]}
          onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && setSettings((s) => ({ ...s, [key]: v }))}
        />
      </Row>
    )
    return (
      <>
        {p.picture ? (
          <p className="ui-list-row player-note">
            {tr('圖形字幕是影片附的圖片，無法調整大小、位置與顏色。')}
          </p>
        ) : (
          <>
            {number(tr('字幕大小'), 'size', 10)}
            {number(tr('距畫面底部 %'), 'bottom', 0)}
            {color(tr('字幕顏色'), 'color')}
            {color(tr('字幕背景'), 'background')}
          </>
        )}
        {footer}
      </>
    )
  }

  // A track from inside the video has no file of its own: no encoding to choose, nothing to import.
  const fromVideo = !!subtitle?.token.startsWith('emb-')
  const outside = !!subtitle && !fromVideo && !subtitle.portable
  const tracks = p.embedded?.tracks ?? []

  // This video's own subtitles first, then the tracks inside it, then the folder's others.
  const own = matchingSubtitles(p.video, p.subtitles, [])
  const fileSource = (entry: MediaEntry) => ({
    id: entry.id,
    name: entry.name,
    note: '',
    hint: entry.name,
    draggable: true,
    pick: () => void p.load(entry),
  })
  const sources = [
    ...own.map(fileSource),
    ...tracks
      .filter((track) => !track.graphic || track.picture)
      .map((track) => ({
        id: 'emb-' + track.number,
        name: embeddedLabel(track),
        note: track.truncated ? tr('只讀到一部分') : tr('影片內嵌'),
        hint: track.truncated ? tr('這個字幕軌太大，只讀到一部分') : embeddedLabel(track),
        draggable: false,
        pick: () => void p.loadEmbedded(track),
      })),
    ...p.subtitles.filter((entry) => !own.includes(entry)).map(fileSource),
  ]
  const shown =
    all || sources.length <= SHOWN
      ? sources
      : sources.filter((source, index) => index < SHOWN || source.id === subtitle?.token)

  return (
    <>
      <div className="ui-list-row player-section">
        <strong>{tr('字幕')}</strong>
        <Switch
          size="xs"
          aria-label={tr('顯示／隱藏字幕')}
          checked={!!subtitle && p.captions}
          disabled={!subtitle}
          onChange={p.toggleCaptions}
        />
      </div>
      {p.error && (
        <p className="ui-list-row player-note" role="alert">
          {p.error}
        </p>
      )}
      {p.files.length > 1 && (
        <Row label={tr('選擇拖入的字幕')}>
          <Select
            size="xs"
            w={150}
            aria-label={tr('選擇拖入的字幕')}
            comboboxProps={inside}
            data={p.files.map((f, i) => ({ value: String(i), label: f.name }))}
            onChange={(v) => v !== null && void p.load(undefined, p.files[Number(v)])}
          />
        </Row>
      )}
      {outside && (
        <div className="ui-list-row player-source" data-active>
          <span title={subtitle.name}>{subtitle.name}</span>
          <Button
            size="compact-xs"
            variant="default"
            disabled={p.readonly}
            title={tr('匯入字幕（存一份在資料夾資訊裡）')}
            onClick={leaving(() => void p.importSubtitle())}
          >
            {tr('匯入字幕')}
          </Button>
        </div>
      )}
      <div role="group" aria-label={tr('字幕來源')} className="player-sources">
        {shown.map((source) => {
          const active = subtitle?.token === source.id
          return (
            <button
              key={source.id}
              type="button"
              className="ui-list-row player-source"
              title={source.hint}
              data-active={active || undefined}
              aria-pressed={active}
              draggable={source.draggable}
              onDragStart={(e) => e.dataTransfer.setData('application/x-media-subtitle', source.id)}
              onClick={source.pick}
            >
              <span>{source.name}</span>
              {source.note && <small>{source.note}</small>}
              {active && <Icon name="check" size={13} />}
            </button>
          )
        })}
        {sources.length > SHOWN && (
          <button
            type="button"
            className="ui-list-row player-source player-more"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? tr('收合') : tr('顯示全部 {0} 個字幕', sources.length)}
          </button>
        )}
      </div>
      {tracks
        .filter((track) => track.graphic && !track.picture)
        .map((track) => (
          <p key={track.number} className="ui-list-row player-note">
            {embeddedLabel(track)} · {tr('有圖形字幕，目前無法顯示')}
          </p>
        ))}
      {p.embedded?.status === 'loading' && (
        <div className="ui-list-row player-note">
          <span role="status">
            {tr('正在讀取內嵌字幕… {0}%', Math.round(p.embedded.progress * 100))}
          </span>
          <Progress
            size="xs"
            w="100%"
            value={Math.round(p.embedded.progress * 100)}
            aria-label={tr('讀取內嵌字幕的進度')}
          />
        </div>
      )}
      {p.embedded?.status === 'error' && (
        <p className="ui-list-row player-note" role="alert">
          {p.embedded.error}
        </p>
      )}
      <button type="button" className="ui-list-row player-source" onClick={() => void p.load()}>
        <Icon name="plus" size={13} />
        <span>{tr('載入字幕檔')}</span>
      </button>
      {subtitle && (
        <>
          <Row
            label={
              <>
                {tr('字幕時間')}
                <HelpTip
                  text={tr('正的秒數會晚一點出現。越播越不同步時，請換和影片同版本的字幕。')}
                  tooltipProps={tip}
                />
              </>
            }
          >
            <span className="player-stepper">
              <TipIconButton
                label={tr('提早 0.1 秒')}
                tooltipProps={tip}
                size="md"
                variant="default"
                onClick={() => setSettings((s) => ({ ...s, offset: tenth(s.offset - 0.1) }))}
              >
                <Icon name="minus" size={12} />
              </TipIconButton>
              <NumberInput
                size="xs"
                w={72}
                hideControls
                aria-label={tr('延後秒數（正值＝晚出現）')}
                decimalScale={1}
                fixedDecimalScale
                step={0.1}
                min={-86400}
                max={86400}
                value={settings.offset}
                onChange={(v) => typeof v === 'number' && setSettings((s) => ({ ...s, offset: v }))}
              />
              <TipIconButton
                label={tr('延後 0.1 秒')}
                tooltipProps={tip}
                size="md"
                variant="default"
                onClick={() => setSettings((s) => ({ ...s, offset: tenth(s.offset + 0.1) }))}
              >
                <Icon name="plus" size={12} />
              </TipIconButton>
            </span>
          </Row>
          {!fromVideo && (
            <Row label={tr('文字編碼')}>
              <Select
                size="xs"
                w={110}
                aria-label={tr('文字編碼')}
                allowDeselect={false}
                comboboxProps={inside}
                value={settings.encoding}
                data={[{ value: 'utf-8', label: tr('自動') }, ...encodings]}
                onChange={(value) => void p.changeEncoding(value)}
              />
            </Row>
          )}
          <button type="button" className="ui-list-row player-source" onClick={leaving(p.openLook)}>
            <span>{tr('字幕外觀')}</span>
            <Icon name="chevron-right" size={13} />
          </button>
        </>
      )}
      {footer}
    </>
  )
}
