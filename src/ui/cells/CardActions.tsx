import { Button, Tooltip } from '@mantine/core'
import { type CSSProperties, useState } from 'react'

import { launchChoice } from '../../shared/explorer'
import { effectiveKind } from '../../shared/kind'
import type { Cell, FolderRow, Project } from '../../shared/model'
import { latestNovel } from '../../shared/novel'

import { Icon, type IconName } from '../common/icons'
import { useSteadyLoading } from '../common/loadingFeedback'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { hasSavedVideoPlace, playCardAlbum, playCardVideo } from '../media/cardPlay'
import { usePlayback } from '../media/Playback'
import { VideoPlayButton } from '../media/VideoHeader'
import { useVideoPlaces } from '../media/videoPlace'
import { describeError } from '../notices/errors'
import { GameExtraCell } from './GameExtraCell'
import { usePanelContent } from './panelContext'

// R-571, R-572, R-575: shared action button for card cells, supporting custom text, icon-only mode,
// tooltip, loading, and event isolation from card click selection.
export function CardActionButton({
  label,
  icon,
  iconOnly,
  tooltip,
  disabled,
  loading,
  color,
  variant = 'default',
  inheritColor,
  preview,
  onTrigger,
}: {
  label: string
  icon?: IconName
  iconOnly?: boolean
  tooltip?: string
  disabled?: boolean
  loading?: boolean
  color?: string
  variant?: 'filled' | 'light' | 'default' | 'subtle'
  inheritColor?: boolean
  preview?: boolean
  onTrigger: () => void | Promise<void>
}) {
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  const button =
    iconOnly && icon ? (
      <TipIconButton
        label={label}
        // The wrapping tooltip below takes over when there is more to say than the name (R-756).
        tooltipProps={{ disabled: preview || !!tooltip }}
        size="sm"
        variant={variant}
        color={color}
        style={inheritColor ? { color: 'inherit' } : undefined}
        disabled={disabled}
        loading={loading}
        onClick={(e) => {
          e.stopPropagation()
          void onTrigger()
        }}
        onDoubleClick={stop}
        onKeyDown={stop}
      >
        <Icon name={icon} size={14} />
      </TipIconButton>
    ) : (
      <Button
        size="compact-sm"
        variant={variant}
        color={color}
        // The card's own text colour stands on the card's own background, not on the button's.
        style={
          inheritColor
            ? ({ color: 'inherit', '--button-bg': 'transparent' } as CSSProperties)
            : undefined
        }
        leftSection={icon ? <Icon name={icon} size={14} /> : undefined}
        disabled={disabled}
        loading={loading}
        onClick={(e) => {
          e.stopPropagation()
          void onTrigger()
        }}
        onDoubleClick={stop}
        onKeyDown={stop}
      >
        {label}
      </Button>
    )
  // An icon-only button shows no name, so its tooltip starts with it.
  const hint = iconOnly && tooltip && tooltip !== label ? label + '（' + tooltip + '）' : tooltip
  return hint ? (
    <Tooltip label={hint} withArrow disabled={preview}>
      <span>{button}</span>
    </Tooltip>
  ) : (
    button
  )
}

// R-571, R-572, R-575: renders all 7 card action button cells.
export function CardActionCell({
  cell,
  row,
  project,
  preview,
  open,
}: {
  cell: Cell
  row?: FolderRow
  project?: Project
  preview?: boolean
  open?: () => void
}) {
  const [linkError, setLinkError] = useState('')
  const [loading, setLoading] = useState(false)
  const spinning = useSteadyLoading(loading)
  const content = usePanelContent()
  const playback = usePlayback()
  const videoPlaces = useVideoPlaces()
  const custom = cell.text?.trim() || undefined

  if (cell.kind === 'open-folder') {
    const label = custom || tr('開啟資料夾')
    return (
      <CardActionButton
        label={label}
        icon="folder-go"
        iconOnly={cell.iconOnly}
        tooltip={cell.iconOnly ? label : undefined}
        // R-758: a plain action.
        variant={cell.iconOnly ? 'subtle' : 'default'}
        inheritColor
        disabled={!row || preview}
        preview={preview}
        onTrigger={() => open?.()}
      />
    )
  }

  if (cell.kind === 'game-launch') {
    const template = launchChoice(
      project ?? {},
      cell.actionId,
      cell.fallbackActionIds,
      row?.record?.details?.targets
    )
    const target = template ? row?.record?.details?.targets?.[template.id] : undefined
    const ready = !!template && !!target && target.kind === template.kind
    const defaultLabel =
      template && template.id !== 'default-launch-game' ? template.label : tr('啟動遊戲')
    const label = custom || defaultLabel
    const tooltip = !template
      ? tr('還沒有可用的動作，請先在版面編輯器的「啟動遊戲」新增')
      : ready
        ? target.path
        : tr('尚未設定')
    const trigger = async () => {
      if (!row || !template) return
      if (
        ['exe', 'file-app', 'shortcut'].includes(template.kind) &&
        !window.confirm(tr('啟動「{0}」？', tr(template.label)))
      ) {
        return
      }
      try {
        await window.explorer.request({
          action: 'runTarget',
          rowId: row.rowId,
          templateId: template.id,
        })
        setLinkError('')
      } catch (reason) {
        setLinkError(describeError(reason).message)
      }
    }
    return (
      <span className="cell-launch">
        <CardActionButton
          label={label}
          icon={cell.iconOnly ? 'play' : undefined}
          iconOnly={cell.iconOnly}
          tooltip={tooltip}
          color={template?.color}
          variant="filled"
          disabled={!row || preview || !ready}
          preview={preview}
          onTrigger={trigger}
        />
        {linkError && <small role="alert">{linkError}</small>}
      </span>
    )
  }

  if (cell.kind === 'game-extra') {
    return (
      <GameExtraCell
        extra={cell.gameExtra ?? 'save'}
        row={row}
        preview={!!preview}
        customLabel={custom}
        iconOnly={cell.iconOnly}
      />
    )
  }

  if (cell.kind === 'album-play' || cell.kind === 'album-shuffle') {
    const isShuffle = cell.kind === 'album-shuffle'
    const label = custom || (isShuffle ? tr('隨機播放') : tr('全部播放'))
    const hasAudio =
      !!row && ((row.contents?.audio ?? 0) > 0 || effectiveKind(row, row.contents) === 'music')
    const canPlay = !preview && !!row && !!project && !!playback && hasAudio
    const tooltip =
      !row || preview ? undefined : !hasAudio ? tr('沒有音檔') : cell.iconOnly ? label : undefined
    return (
      <CardActionButton
        label={label}
        icon={isShuffle ? 'shuffle' : 'play'}
        iconOnly={cell.iconOnly}
        tooltip={tooltip}
        variant={isShuffle ? 'default' : 'filled'}
        disabled={!canPlay}
        loading={spinning}
        preview={preview}
        onTrigger={async () => {
          if (loading || !row || !project || !playback) return
          if (content?.album?.ordered.length) {
            playback.replace({ row, project, entries: content.entries }, content.album.ordered, 0, {
              shuffle: isShuffle,
            })
            return
          }
          setLoading(true)
          try {
            await playCardAlbum(row, project, playback, isShuffle)
          } finally {
            setLoading(false)
          }
        }}
      />
    )
  }

  if (cell.kind === 'video-play') {
    if (content && row && project && !custom && !cell.iconOnly) {
      return <VideoPlayButton row={row} project={project} entries={content.entries} />
    }
    const hasVideo =
      !!row && ((row.contents?.videos ?? 0) > 0 || effectiveKind(row, row.contents) === 'video')
    const hasResume = hasSavedVideoPlace(videoPlaces, row)
    const label = custom || (hasResume ? tr('繼續觀看') : tr('播放影片'))
    const canPlay = !preview && !!row && !!project && !!playback && hasVideo
    const tooltip =
      !row || preview ? undefined : !hasVideo ? tr('沒有影片') : cell.iconOnly ? label : undefined
    return (
      <CardActionButton
        label={label}
        icon="play"
        iconOnly={cell.iconOnly}
        tooltip={tooltip}
        variant="filled"
        disabled={!canPlay}
        loading={spinning}
        preview={preview}
        onTrigger={async () => {
          if (loading || !row || !project || !playback) return
          setLoading(true)
          try {
            await playCardVideo(row, project, playback, videoPlaces)
          } finally {
            setLoading(false)
          }
        }}
      />
    )
  }

  if (cell.kind === 'book-continue') {
    if (content?.readOn && !custom && !cell.iconOnly) {
      return (
        <span className="book-actions">
          <Button size="compact-sm" onClick={content.readOn.open}>
            {content.readOn.label}
          </Button>
          {content.readOn.detail && <small>{content.readOn.detail}</small>}
        </span>
      )
    }
    const c = row?.contents
    const hasBook =
      !!row &&
      ((c?.images ?? 0) > 0 ||
        (c?.texts ?? 0) > 0 ||
        (c?.comics ?? 0) > 0 ||
        (c?.epubs ?? 0) > 0 ||
        effectiveKind(row, row.contents) === 'book')
    const hasProgress =
      !!row &&
      ((row.record?.details?.reading?.page ?? 0) > 0 ||
        Object.keys(row.record?.details?.volumes ?? {}).length > 0 ||
        !!latestNovel(row.record?.details?.novels))
    const label = custom || (hasProgress ? tr('繼續閱讀') : tr('開始閱讀'))
    const canRead = !preview && !!row && (content ? !!content.readOn : hasBook)
    const tooltip =
      !row || preview
        ? undefined
        : !hasBook
          ? tr('沒有可閱讀的檔案')
          : cell.iconOnly
            ? label
            : undefined
    return (
      <CardActionButton
        label={label}
        icon="book"
        iconOnly={cell.iconOnly}
        tooltip={tooltip}
        variant="filled"
        disabled={!canRead}
        preview={preview}
        onTrigger={() => {
          if (content?.readOn) {
            content.readOn.open()
            return
          }
          if (row) {
            window.dispatchEvent(
              new CustomEvent('morph:card-read', { detail: { rowId: row.rowId } })
            )
          }
        }}
      />
    )
  }

  return null
}
