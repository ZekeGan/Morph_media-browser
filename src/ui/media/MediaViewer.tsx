import { FocusTrap } from '@mantine/core'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type {
  ExplorerRequest,
  ExplorerResponse,
  MediaEntry,
  ReadingPrefs,
} from '../../shared/explorer'
import { effectiveKind } from '../../shared/kind'
import { canPreviewMedia, mediaIdentity, mediaQueue } from '../../shared/media'
import { mediaUrl } from '../../shared/mediaUrl'
import type { FolderRow, Project, Request, Response } from '../../shared/model'
import type { ShownPages } from '../../shared/reader'

import { folderCoverAsset } from '../cells/folderCover'
import { Icon } from '../common/icons'
import { loadable } from '../common/loadable'
import { LoadingMark } from '../common/LoadingMark'
import { consume, useCapturedKeys } from '../common/readerInput'
import { isShortcut, isTyping, overlayShown, withKey } from '../common/shortcuts'
import { useThumbMotion } from '../common/thumbMotion'
import { TipIconButton } from '../common/TipIconButton'
import { t as tr } from '../i18n'
import { MediaQueue } from './MediaQueue'

import './media-workspace.css'

const Reader = loadable(async () => (await import('../reader/Reader')).Reader, LoadingMark)
const VideoViewer = loadable(
  async () => (await import('../video/VideoViewer')).VideoViewer,
  LoadingMark
)
const AudioViewer = loadable(async () => (await import('./AudioViewer')).AudioViewer, LoadingMark)
const DocumentViewer = loadable(
  async () => (await import('../documents/DocumentViewer')).DocumentViewer,
  LoadingMark
)

export function MediaViewer({
  row,
  project,
  file,
  entries,
  coverEntries = entries,
  loading,
  close,
  run,
  act,
  busy,
  manga: mangaHint,
  nextBook,
  startImmersive,
  inheritedPrefs,
  resume = false,
}: {
  row: FolderRow
  project: Project
  file: MediaEntry
  entries: MediaEntry[]
  coverEntries?: MediaEntry[]
  loading: boolean
  close: () => void
  run: (request: ExplorerRequest) => Promise<ExplorerResponse | undefined>
  act: (request: Request) => Promise<Response | undefined>
  busy: boolean
  // The folder page already knows the folder's type (it looked at the files); without it only the record is used.
  manga?: boolean
  nextBook?: { name: string; open: (keepImmersive: boolean, settings?: ReadingPrefs) => void }
  // Opened as the next book while reading immersively: continue in immersive mode.
  startImmersive?: boolean
  // R-430: the previous book's reading settings, for a folder that has none of its own yet.
  inheritedPrefs?: ReadingPrefs
  // R-517: opened by "繼續閱讀": a manga opens at its saved page. Anything else opens the picture picked.
  resume?: boolean
}) {
  const [queueView, setQueueView] = useState<'list' | 'images'>('images')
  const [shownPages, setShownPages] = useState<ShownPages>()
  const [selected, setSelected] = useState(() => mediaIdentity(file))
  const [showQueue, setShowQueue] = useState(false)
  const [immersive, setImmersive] = useState(false)
  // R-741: the queue brought out by its key in immersive reading, where everything starts hidden.
  const [immersiveQueue, setImmersiveQueue] = useState(false)
  useEffect(() => setImmersiveQueue(false), [immersive])
  const [queueMounted, setQueueMounted] = useState(false)
  // R-411: the folder's type decides the mode (a book reads as manga); it is changed only in the folder settings.
  const manga = mangaHint ?? effectiveKind(row) === 'book'
  const shell = useRef<HTMLDivElement>(null)
  useThumbMotion(shell, selected)
  const queueSlot = useRef<HTMLDivElement>(null)
  const queueToggle = useRef<HTMLButtonElement>(null)
  const supported = canPreviewMedia(file)
  const returnFocus = useRef(document.activeElement as HTMLElement)
  const closing = useRef(close)
  closing.current = close
  // Kept while the list is the same: the reader works out its page groups again for a new one.
  const queue = useMemo(() => mediaQueue(entries, file), [entries, file])
  const current = queue.find((entry) => mediaIdentity(entry) === selected)
  const index = queue.findIndex((entry) => mediaIdentity(entry) === selected)
  const currentRowId =
    (current && 'rowId' in current ? String(current.rowId) : undefined) ?? row.rowId
  const unavailable = !loading && !current
  // A layout effect: Escape works from the first frame.
  useLayoutEffect(() => {
    if (!supported) return
    const key = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !overlayShown('.mantine-Menu-dropdown,.mantine-Select-dropdown')
      ) {
        event.preventDefault()
        closing.current()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [supported])
  useEffect(() => {
    if (!supported) return
    return () => {
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
    }
  }, [supported])
  useLayoutEffect(() => {
    const slot = queueSlot.current
    if (!slot) return
    if (!showQueue && slot.contains(document.activeElement)) {
      queueToggle.current?.focus({ preventScroll: true })
    }
    slot.inert = !showQueue && !immersive
  }, [showQueue, supported, immersive])
  const image = current?.kind === 'image' && !unavailable
  const toggleQueue = () => {
    setQueueMounted(true)
    setShowQueue((value) => !value)
  }
  useCapturedKeys((event) => {
    if (!supported || !image || isTyping(event) || !isShortcut(event, 'read.queue')) return
    consume(event)
    if (event.repeat) return
    if (!immersive) return toggleQueue()
    // With the panels out the queue is already on screen.
    if (document.querySelector('.reader-bars')) return
    if (immersiveQueue && queueSlot.current?.contains(document.activeElement)) {
      document.querySelector<HTMLElement>('.reader-stage')?.focus({ preventScroll: true })
    }
    setImmersiveQueue(!immersiveQueue)
  })
  const queueLabel = showQueue ? tr('隱藏佇列') : tr('顯示佇列')
  const queueButton = (
    <TipIconButton
      label={image ? withKey(queueLabel, 'read.queue') : queueLabel}
      tooltipProps={{ zIndex: 'var(--layer-viewer-menu)' }}
      ref={queueToggle}
      size="lg"
      variant={showQueue ? 'light' : 'subtle'}
      color={showQueue ? undefined : 'gray'}
      aria-label={tr('切換媒體佇列')}
      aria-controls="media-viewer-queue"
      aria-pressed={showQueue}
      onClick={toggleQueue}
    >
      <Icon name="list" />
    </TipIconButton>
  )
  const cover = folderCoverAsset(row)
  const coverUrl = cover ? mediaUrl(`asset/${row.rowId}/${cover.assetId}`) : undefined
  const fallbackCoverUrl = mediaUrl(`cover/${row.rowId}?full=1`)
  const thumbFallbackUrl = mediaUrl(`cover/${row.rowId}`)
  if (!supported) return null
  return createPortal(
    <FocusTrap innerRef={shell}>
      <div
        className="media-viewer-shell overlay-frame"
        role="dialog"
        aria-modal="true"
        aria-label={tr('媒體檢視器')}
      >
        {!image && (
          <header>
            <strong title={current?.name ?? file.name}>{current?.name ?? file.name}</strong>
            <small className="media-viewer-source" title={row.path}>
              {row.name}
            </small>
            <TipIconButton
              label={tr('開啟所在資料夾')}
              tooltipProps={{ zIndex: 'var(--layer-viewer-menu)' }}
              variant="subtle"
              onClick={() => void act({ action: 'open', rowId: currentRowId })}
            >
              <Icon name="folder-go" />
            </TipIconButton>
            {queueButton}
            <TipIconButton
              label={tr('關閉媒體檢視器')}
              tooltipProps={{ zIndex: 'var(--layer-viewer-menu)' }}
              data-autofocus
              variant="subtle"
              onClick={close}
            >
              <Icon name="close" />
            </TipIconButton>
          </header>
        )}
        <div className="media-viewer-layout">
          <main className="media-viewer-content">
            {unavailable ? (
              <p role="alert">{tr('檔案已不存在於目前清單，請關閉後重新整理。')}</p>
            ) : current?.kind === 'image' ? (
              <Reader
                openFolder={() => void act({ action: 'open', rowId: currentRowId })}
                embedded
                images={queue}
                start={index}
                selectedId={selected}
                onActive={setSelected}
                onImmersive={(value) => {
                  setImmersive(value)
                  if (value) setQueueMounted(true)
                }}
                onShownPages={setShownPages}
                manga={manga}
                nextBook={nextBook}
                startImmersive={startImmersive}
                resume={resume}
                prefs={row.record?.details?.reading ?? inheritedPrefs}
                close={close}
                save={(prefs) => {
                  if (row.record && !row.readonly && !row.stopped && !row.error) {
                    void run({
                      action: 'reading',
                      rowId: row.rowId,
                      prefs,
                    })
                  }
                }}
                extraTools={queueButton}
              />
            ) : current?.kind === 'video' ? (
              <VideoViewer
                row={row}
                entries={[...queue, ...entries.filter((entry) => entry.kind === 'subtitle')]}
                listing={loading}
                run={run}
                busy={busy}
                autoplay={true}
                autoNext={false}
                changeAutoNext={async () => false}
                changeAutoplay={async () => false}
                initialFileId={current?.id ?? file.id}
                hideStrip
                onSelected={(id) => {
                  const found = queue.find((entry) => entry.id === id)
                  if (found) setSelected(mediaIdentity(found))
                }}
              />
            ) : current?.kind === 'audio' ? (
              <AudioViewer
                key={mediaIdentity(current)}
                file={current}
                cover={coverUrl}
                fallbackCover={fallbackCoverUrl}
                covers={coverEntries.filter((entry) => entry.kind === 'image')}
                previous={
                  index > 0 ? () => setSelected(mediaIdentity(queue[index - 1])) : undefined
                }
                next={
                  index >= 0 && index + 1 < queue.length
                    ? () => setSelected(mediaIdentity(queue[index + 1]))
                    : undefined
                }
                first={index > 0 ? () => setSelected(mediaIdentity(queue[0])) : undefined}
              />
            ) : current && ['pdf', 'archive', 'text'].includes(current.kind) ? (
              <DocumentViewer
                key={mediaIdentity(current)}
                embedded
                rowId={row.rowId}
                file={current}
                close={close}
                row={row}
                run={run}
                next={
                  index >= 0 && index + 1 < queue.length
                    ? {
                        id: queue[index + 1].id,
                        name: queue[index + 1].name,
                        size: queue[index + 1].size,
                        modified: queue[index + 1].modified,
                        open: () => setSelected(mediaIdentity(queue[index + 1])),
                      }
                    : undefined
                }
              />
            ) : (
              <LoadingMark />
            )}
          </main>
          <div
            ref={queueSlot}
            id="media-viewer-queue"
            className={
              'media-queue-slot' +
              (showQueue ? ' queue-open' : '') +
              (immersive ? ' queue-edge' : '') +
              (immersive && immersiveQueue ? ' queue-shown' : '')
            }
            aria-hidden={!showQueue && !immersive}
          >
            {queueMounted && (
              <MediaQueue
                entries={queue}
                selected={selected}
                choose={(entry) => setSelected(mediaIdentity(entry))}
                loading={loading}
                pages={file.kind === 'image'}
                shown={shownPages}
                view={queueView}
                changeView={setQueueView}
                priorityCover={coverUrl}
                fallbackCover={thumbFallbackUrl}
              />
            )}
          </div>
        </div>
      </div>
    </FocusTrap>,
    document.body
  )
}
