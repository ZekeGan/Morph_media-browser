// The panel beside the large player: its queue, and the playable files of the folder it was opened from.
import { Button } from '@mantine/core'
import { type MouseEvent, useEffect, useRef, useState } from 'react'

import type { MediaEntry } from '../../shared/explorer'

import { Banner } from '../common/Banner'
import { ConfirmBar } from '../common/ConfirmBar'
import { EmptyState } from '../common/EmptyState'
import { FoldIn } from '../common/Fold'
import { Icon } from '../common/icons'
import { SlidingTabs } from '../common/SlidingTabs'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { FileMenu } from './FileMenu'
import { MediaThumb } from './MediaThumb'
import { ShuffleButton } from './PlaybackControls'
import {
  fullName,
  type Item,
  PlaybackQueue,
  type PlaybackQueueProps,
  rowFallbackCover,
  rowPriorityCover,
  type Source,
  tip,
} from './PlaybackQueue'
import { PlayOrderButton } from './playOrder'
import { type QueueView, QueueViewSwitch } from './QueueViewSwitch'
import type { Player } from './usePlayer'
import { VideoPlaceMark, videoPlaceText } from './VideoPlaceMark'

interface PlayerQueuePanelProps {
  player: Player
  current: Item
  queue: PlaybackQueueProps
  // The files of its folder this player can play.
  folderFiles: MediaEntry[]
  view: QueueView
  changeView: (view: QueueView) => void
}

export function PlayerQueuePanel({
  player,
  current,
  queue,
  folderFiles,
  view,
  changeView,
}: PlayerQueuePanelProps) {
  const { items, index, folder, isPending, isQueueOpen } = player
  const { namesOf } = queue
  const isVideo = player.kind === 'video'
  const [tab, setTab] = useState<'queue' | 'folder'>('queue')
  const [isAskingClear, setAskingClear] = useState(false)
  useEffect(() => {
    if (!items.length || !isQueueOpen) setAskingClear(false)
  }, [items.length, isQueueOpen])
  const names = namesOf(current)
  const views = <QueueViewSwitch view={view} change={changeView} />

  const queueTab = () => (
    <>
      <div className="playback-queue-head">
        <span className="playback-queue-summary">
          {index < 0
            ? tr('共 {0} 項', String(items.length))
            : tr('第 {0} / {1} 首', String(index + 1), String(items.length))}
        </span>
        <div className="playback-tools">
          {/* Music has them among its controls; the video player has no room of its own. */}
          {isVideo && <ShuffleButton shuffle={player.shuffle} />}
          {isVideo && <PlayOrderButton />}
          {views}
          {items.length > 0 && (
            <TipIconButton
              label={tr('清空佇列')}
              size="sm"
              variant={isAskingClear ? 'light' : 'subtle'}
              color={isAskingClear ? 'red' : 'gray'}
              tooltipProps={tip}
              disabled={isPending}
              onClick={() => setAskingClear((value) => !value)}
            >
              <Icon name="trash" size={14} />
            </TipIconButton>
          )}
        </div>
      </div>
      <FoldIn>
        {isAskingClear && items.length > 0 && (
          <ConfirmBar
            className="playback-clear-confirm"
            role="region"
            aria-label={tr('清空佇列')}
            question={tr('確定清空目前佇列（{0} 項）？', String(items.length))}
            action={tr('清空')}
            color="red"
            onCancel={() => setAskingClear(false)}
            onConfirm={() => {
              player.clearQueue()
              setAskingClear(false)
            }}
          />
        )}
      </FoldIn>
      <FoldIn>
        {index < 0 && (
          <Banner
            className="playback-trial"
            kind="info"
            icon={isVideo ? 'video' : 'music'}
            role="status"
            action={
              <Button
                size="compact-xs"
                variant="light"
                leftSection={<Icon name="plus" size={12} />}
                onClick={() => player.add(current, [current.file])}
              >
                {tr('加入')}
              </Button>
            }
          >
            <span className="playback-trial-text" title={names.title}>
              {tr('試播中（未加入佇列）')} · {names.title}
            </span>
          </Banner>
        )}
      </FoldIn>
      {!items.length && (
        <EmptyState
          isCompact
          icon={isVideo ? 'video' : 'music'}
          text={tr('佇列是空的，在檔案上按右鍵可加入')}
        />
      )}
      <PlaybackQueue {...queue} isGrid={view === 'images'} />
    </>
  )

  return (
    <SlidingTabs
      className="playback-tabs"
      grow
      value={tab}
      onChange={setTab}
      tabs={[
        {
          value: 'queue',
          ariaLabel: tr('播放佇列'),
          label: (
            <>
              <span className="playback-tab-label">{tr('播放佇列')}</span>
              {items.length > 0 && (
                <span className="playback-tab-badge" aria-hidden="true">
                  {items.length}
                </span>
              )}
            </>
          ),
          panel: queueTab,
        },
        {
          value: 'folder',
          label: (
            <>
              <span className="playback-tab-label">{tr('目前資料夾')}</span>
              {folder?.row.name && <span className="playback-tab-sub"> · {folder.row.name}</span>}
            </>
          ),
          panel: () => (
            <>
              <div className="playback-queue-head">
                <span className="playback-queue-summary">
                  {tr('{0} 個檔案', String(folderFiles.length))}
                </span>
                <div className="playback-tools">{views}</div>
              </div>
              {folder && (
                <FolderFiles
                  folder={folder}
                  files={folderFiles}
                  current={current}
                  isPaused={player.isPaused}
                  isGrid={view === 'images'}
                  namesOf={namesOf}
                  play={(file) => void player.play(folder, file)}
                  add={(files) => player.add(folder, files)}
                />
              )}
            </>
          ),
        },
      ]}
    />
  )
}

interface FolderFilesProps extends Pick<PlaybackQueueProps, 'isPaused' | 'isGrid' | 'namesOf'> {
  folder: Source
  files: MediaEntry[]
  current: Item
  play: (file: MediaEntry) => void
  add: (files: MediaEntry[]) => void
}

function FolderFiles({
  folder,
  files,
  current,
  isPaused,
  isGrid,
  namesOf,
  play,
  add,
}: FolderFilesProps) {
  const [picked, setPicked] = useState<string[]>([])
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const pickAnchor = useRef<number>(undefined)

  const pick = (file: MediaEntry, mode: 'toggle' | 'range') => {
    const at = files.findIndex((value) => value.id === file.id)
    if (mode === 'range') {
      const from = pickAnchor.current ?? at
      setPicked(files.slice(Math.min(from, at), Math.max(from, at) + 1).map((value) => value.id))
    } else {
      pickAnchor.current = at
      setPicked((list) =>
        list.includes(file.id) ? list.filter((id) => id !== file.id) : [...list, file.id]
      )
    }
  }
  const openMenu = (event: MouseEvent, file: MediaEntry) => {
    event.preventDefault()
    const box = event.currentTarget.getBoundingClientRect()
    pickAnchor.current ??= files.findIndex((value) => value.id === file.id)
    if (!picked.includes(file.id)) setPicked([file.id])
    setMenu({ x: event.clientX || box.left + 8, y: event.clientY || box.top + 8 })
  }

  return (
    <div className={'playback-items' + (isGrid ? ' playback-items-images' : '')}>
      {files.map((file, position) => {
        const isPlaying = folder.row.rowId === current.row.rowId && file.id === current.file.id
        const num = String(position + 1).padStart(2, '0')
        const named = namesOf({ row: folder.row, file })
        const watched = videoPlaceText(folder.row, file)
        return (
          <div
            key={file.id}
            className={
              'playback-item' +
              (isPlaying ? ' playing' : '') +
              (picked.includes(file.id) ? ' picked' : '')
            }
            onContextMenu={(event) => openMenu(event, file)}
          >
            <Button
              variant="subtle"
              aria-label={named.label}
              aria-pressed={picked.includes(file.id)}
              title={fullName(named)}
              onClick={(event) =>
                event.ctrlKey || event.metaKey
                  ? pick(file, 'toggle')
                  : event.shiftKey
                    ? pick(file, 'range')
                    : play(file)
              }
            >
              <span className="playback-item-slot" aria-hidden="true">
                {isPlaying ? (
                  <span className={'playback-eq' + (isPaused ? ' paused' : '')}>
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  <span className="playback-item-index">{num}</span>
                )}
              </span>
              <span className="playback-item-preview" data-kind={file.kind}>
                <VideoPlaceMark row={folder.row} file={file} />
                <MediaThumb
                  entry={file}
                  size={18}
                  priorityCover={rowPriorityCover(folder.row)}
                  fallbackCover={rowFallbackCover(folder.row)}
                  icon={isPlaying ? (isPaused ? 'pause' : 'play') : undefined}
                />
              </span>
              <span className="playback-item-text" data-reading={named.isReading || undefined}>
                <small className="playback-item-order">{num}</small>
                <strong>{named.title}</strong>
                {watched && <small className="playback-item-sub">{watched}</small>}
              </span>
            </Button>
          </div>
        )
      })}
      {menu && (
        <FileMenu
          x={menu.x}
          y={menu.y}
          count={picked.length}
          onClose={() => setMenu(undefined)}
          onAdd={() => {
            add(files.filter((file) => picked.includes(file.id)))
            setPicked([])
            setMenu(undefined)
          }}
        />
      )}
    </div>
  )
}
