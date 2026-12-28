// The rows of the play queue, the same in the large player, the small window and the bar (R-763): play, drag to
// reorder and remove. What the queue holds belongs to Playback.tsx.
import { Button } from '@mantine/core'
import { type KeyboardEvent, type MouseEvent, useMemo } from 'react'

import type { MediaEntry } from '../../shared/explorer'
import { mediaUrl } from '../../shared/mediaUrl'
import type { FolderRow, Project } from '../../shared/model'

import { folderCoverAsset } from '../cells/folderCover'
import { Icon } from '../common/icons'
import { ItemMoves } from '../common/moveItems'
import { TipIconButton } from '../common/TipIconButton'
import { useListDrag } from '../common/useListDrag'
import { t as tr } from '../i18n'
import { MediaThumb } from './MediaThumb'
import type { PlayingFile, PlayingNames } from './PlaybackTags'
import { VideoPlaceMark, videoPlaceText } from './VideoPlaceMark'

export type Source = { row: FolderRow; project: Project; entries: MediaEntry[] }
export type Item = Source & { id: string; file: MediaEntry }

// Tooltips of the player lie above it.
export const tip = { zIndex: 'var(--layer-viewer-menu)' }

// The whole name on hover, for lines that may be cut off.
export const fullName = ({ title, artist }: PlayingNames) =>
  artist ? title + '\n' + artist : title

export const rowPriorityCover = (row?: FolderRow) => {
  const asset = folderCoverAsset(row)
  return row && asset ? mediaUrl(`asset/${row.rowId}/${asset.assetId}`) : undefined
}

export const rowFallbackCover = (row?: FolderRow, full = false) =>
  row ? mediaUrl(`cover/${row.rowId}${full ? '?full=1' : ''}`) : undefined

export interface PlaybackQueueProps {
  items: Item[]
  currentId: string
  isPaused: boolean
  isPending: boolean
  isGrid?: boolean
  namesOf: (file: PlayingFile) => PlayingNames
  play: (item: Item) => void
  move: (from: number, to: number) => void
  remove: (position: number) => void
}

export function PlaybackQueue({
  items,
  currentId,
  isPaused,
  isPending,
  isGrid = false,
  namesOf,
  play,
  move,
  remove,
}: PlaybackQueueProps) {
  const dnd = useListDrag<HTMLDivElement>(move)
  const ids = useMemo(() => items.map((item) => item.id), [items])

  const moveByKey = (event: KeyboardEvent<HTMLElement>, position: number) => {
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    const to = position + (event.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= items.length) return
    const row = event.currentTarget
    move(position, to)
    requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }))
  }
  const removeRow = (event: MouseEvent<HTMLElement>, position: number) => {
    // Pressed with the keyboard: the focus goes on to the row beside it instead of getting lost.
    if (!event.detail) {
      const row = event.currentTarget.closest('.playback-item')!
      // Not a row that is still fading out.
      const near = [row.nextElementSibling, row.previousElementSibling].find((other) =>
        other?.matches('[data-move]')
      )
      near?.querySelector<HTMLElement>('.playback-item-remove')?.focus()
    }
    remove(position)
  }

  return (
    <div className={'playback-items' + (isGrid ? ' playback-items-images' : '')} {...dnd.list}>
      <ItemMoves list={dnd.ref} order={ids} selector="[data-move]" fades />
      {items.map((item, position) => {
        const isPlaying = item.id === currentId
        const num = String(position + 1).padStart(2, '0')
        const named = namesOf(item)
        const { className: dropMark, ...dropPlace } = dnd.row(position)
        return (
          <div
            key={item.id}
            className={'playback-item' + (isPlaying ? ' playing' : '') + dropMark}
            data-alt-arrows
            data-move={item.id}
            {...dropPlace}
            {...dnd.grip(position)}
          >
            <Button
              variant="subtle"
              disabled={isPending}
              aria-label={named.label}
              aria-current={isPlaying ? 'true' : undefined}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              onClick={() => play(item)}
              onKeyDown={(event) => moveByKey(event, position)}
              title={isGrid ? fullName(named) : item.row.path}
            >
              <span className="playback-item-slot" aria-hidden="true">
                {isPlaying ? (
                  <span className={'playback-eq' + (isPaused ? ' paused' : '')}>
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  <>
                    <span className="playback-item-index">{num}</span>
                    <span className="playback-item-grip" title={tr('拖曳或 Alt+↑／↓ 調整順序')}>
                      <Icon name="grip" size={14} />
                    </span>
                  </>
                )}
              </span>
              <span className="playback-item-preview" data-kind={item.file.kind}>
                <VideoPlaceMark row={item.row} file={item.file} />
                <MediaThumb
                  entry={item.file}
                  size={18}
                  priorityCover={rowPriorityCover(item.row)}
                  fallbackCover={rowFallbackCover(item.row)}
                  icon={isPlaying ? (isPaused ? 'pause' : 'play') : undefined}
                />
              </span>
              <span className="playback-item-text" data-reading={named.isReading || undefined}>
                <small className="playback-item-order">{num}</small>
                <strong title={named.title}>{named.title}</strong>
                <small className="playback-item-sub">
                  {[
                    videoPlaceText(item.row, item.file),
                    named.artist || item.project.name + ' · ' + item.row.name,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
            </Button>
            <TipIconButton
              className="playback-item-remove"
              label={tr('移除')}
              tooltipProps={tip}
              size="sm"
              variant="subtle"
              color="gray"
              disabled={isPending}
              aria-label={tr('移除') + ' ' + named.label}
              onClick={(event) => removeRow(event, position)}
            >
              <Icon name="close" size={14} />
            </TipIconButton>
          </div>
        )
      })}
    </div>
  )
}
