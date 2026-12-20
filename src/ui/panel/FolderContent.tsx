import { Button } from '@mantine/core'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  builtinPanel,
  type ContentResult,
  type ExplorerRequest,
  type ExplorerResponse,
  type MediaPrefs,
  type ReadingPrefs,
  withBookCard,
} from '../../shared/explorer'
import { effectiveKind, markdownAsBook, sampleOf, templateKind } from '../../shared/kind'
import { isGameFolder, visibleFile } from '../../shared/media'
import { type FolderRow, type Project, type Request, type Response } from '../../shared/model'
import { savedPlace, sortVolumes } from '../../shared/reader'

import { useParentKind } from '../browse/folderKind'
import { cacheFolderStats } from '../browse/folderStats'
import { useRefreshNonce } from '../browse/refresh'
import { PanelCard } from '../cells/PanelContent'
import { requestMemoryTrim } from '../common/memoryTrim'
import { Gallery } from '../gallery/Gallery'
import { GamePage } from '../game/GamePage'
import { t as tr, useLocale } from '../i18n'
import { MediaBrowser } from '../media/MediaBrowser'
import { MediaViewer } from '../media/MediaViewer'
import { BookShelf, FilePage } from './FilePage'
import { FolderPage, folderPageKind } from './FolderPage'
import { PanelSkeleton } from './PanelSkeleton'

const Reader = lazy(() => import('../reader/Reader').then((module) => ({ default: module.Reader })))
// R-503: the document viewer comes with the first document opened (it was bundled here although lazy elsewhere).
const DocumentViewer = lazy(() =>
  import('../documents/DocumentViewer').then((m) => ({ default: m.DocumentViewer }))
)
const VideoViewer = lazy(() =>
  import('../video/VideoViewer').then((m) => ({ default: m.VideoViewer }))
)
// The last folders' listings, so opening the panel on a folder seen a moment ago shows it at once while a fresh
// listing loads behind it.
const contentCache = new Map<string, ContentResult>()
const rememberContent = (rowId: string, value: ContentResult) => {
  contentCache.delete(rowId)
  contentCache.set(rowId, value)
  if (contentCache.size > 24) contentCache.delete(contentCache.keys().next().value!)
}

export function FolderContent({
  row,
  project,
  run,
  onChild,
  act,
  busy,
  configure,
  selectedFileId,
  selectedEntry,
  childNames,
  sourceRows,
  onSource,
  mediaPrefs,
  onMediaPrefs,
  nextBook,
  autoRead,
  autoReadSettings,
  onAutoRead,
  readerOnly,
  onReaderClose,
}: {
  row: FolderRow
  project: Project
  run: (r: ExplorerRequest) => Promise<ExplorerResponse | undefined>
  onChild: (name: string) => void
  act: (r: Request) => Promise<Response | undefined>
  busy: boolean
  configure: (tab?: 'game' | 'images') => void
  sourceRows: FolderRow[]
  onSource: (id: string) => void
  childNames?: string[]
  mediaPrefs?: MediaPrefs
  onMediaPrefs?: (prefs: MediaPrefs) => void
  selectedFileId?: string
  selectedEntry?: ContentResult['entries'][number]
  // R-255: the next folder in the browse list, and whether this folder was opened as that next book.
  nextBook?: { name: string; open: (keepImmersive: boolean, settings?: ReadingPrefs) => void }
  // 'immersive' carries over from next-book (R-275); 'resume' opens from saved place (R-572 card button).
  autoRead?: 'normal' | 'immersive' | 'resume'
  // R-430: the reading settings of the previous book, used by this one while it has none of its own.
  autoReadSettings?: ReadingPrefs
  onAutoRead?: () => void
  // R-615: render only the reader/document overlay without mounting the right panel UI.
  readerOnly?: boolean
  onReaderClose?: () => void
}) {
  useLocale()
  const parentKind = useParentKind(row)
  const contentRow = useRef(row.rowId)
  const [galleryFile, setGalleryFile] = useState<ContentResult['entries'][number]>()
  // R-517: true when the reader was opened by "繼續閱讀" (continue at the saved page), false for a picked picture.
  const [galleryResume, setGalleryResume] = useState(false)
  const [galleryImmersive, setGalleryImmersive] = useState(false)

  const [loadedContent, setContent] = useState<ContentResult | undefined>(() =>
    contentCache.get(row.rowId)
  )
  const content = contentRow.current === row.rowId ? loadedContent : contentCache.get(row.rowId)
  const [fetching, setFetching] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const refresh = useRefreshNonce()
  const loadToken = useRef(0)
  const cursorRef = useRef<string | undefined>(undefined)
  const accumulatedRef = useRef<ContentResult | undefined>(undefined)
  const inFlight = useRef(false)
  const drainAll = useRef(false)
  const [, setReader] = useState(false)
  const [fileReader, setFileReader] = useState(false)
  const [documentFile, setDocumentFile] = useState<ContentResult['entries'][number]>()
  // What the folder holds decides its kind; counted once per listing, not on every render (R-479 reads names).
  // R-494: the main process counts the whole folder with the first batch, so the kind does not change as the rest
  // comes in.
  const sample = useMemo(
    () => (content ? (content.sample ?? sampleOf(content.entries)) : undefined),
    [content?.entries, content?.sample]
  )
  // R-492: the file list asks for its batches in the order it shows; the other pages read files by name.
  const listOrder = useRef({ parentKind, sort: mediaPrefs?.sort })
  listOrder.current = { parentKind, sort: mediaPrefs?.sort }
  // R-282: after the last page of a text book, the next text book in this folder. R-415: a comic archive (CBZ) goes on
  // to the next archive the same way.
  // R-624: a Markdown note in a folder that is not a Markdown book opens as a document, so it is not one of the books.
  const shelfOf = (file: ContentResult['entries'][number]) =>
    sortVolumes(
      (content?.entries ?? []).filter(
        (entry) =>
          entry.kind === file.kind &&
          (entry.kind !== 'text' || !/\.md$/i.test(entry.name) || markdownAsBook(row))
      )
    )
  const nextText = (file: ContentResult['entries'][number]) => {
    const books = shelfOf(file)
    const following = books[books.findIndex((entry) => entry.id === file.id) + 1]
    return following && following.id !== file.id
      ? {
          id: following.id,
          name: following.name,
          size: following.size,
          modified: following.modified,
          open: () => setDocumentFile(following),
        }
      : undefined
  }
  // R-624: the text books the novel reader's contents lists around the open one.
  const textBooks = (file: ContentResult['entries'][number]) =>
    file.kind === 'text'
      ? shelfOf(file).map((entry) => ({
          id: entry.id,
          name: entry.name,
          size: entry.size,
          modified: entry.modified,
          open: () => setDocumentFile(entry),
        }))
      : undefined
  const loadMore = useCallback(() => {
    const token = loadToken.current
    const cursor = cursorRef.current
    if (!cursor || inFlight.current) return
    inFlight.current = true
    setFetching(true)
    void (async () => {
      let next: string | undefined = cursor
      do {
        const response = await window.explorer.request({
          action: 'content',
          rowId: row.rowId,
          limit: 256,
          cursor: next,
        })
        if (loadToken.current !== token) return
        const chunk = response.content
        if (!chunk) throw new Error(tr('無法取得資料夾內容'))
        const prev = accumulatedRef.current
        const merged: ContentResult = prev
          ? {
              ...chunk,
              entries: [...prev.entries, ...chunk.entries],
              notices: [...prev.notices, ...chunk.notices],
            }
          : chunk
        accumulatedRef.current = merged
        cursorRef.current = chunk.nextCursor
        setContent(merged)
        next = chunk.nextCursor
        if (!next) {
          cacheFolderStats(row.rowId, merged.entries)
          rememberContent(row.rowId, merged)
        } else if (drainAll.current) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
      } while (loadToken.current === token && next && drainAll.current)
    })()
      .catch((e) => {
        if (loadToken.current !== token) return
        const expired = String(e).includes('已過期') // i18n-ignore
        if (expired) {
          cursorRef.current = undefined
          setReload((value) => value + 1)
        } else {
          setError(String(e))
        }
      })
      .finally(() => {
        if (loadToken.current === token) {
          inFlight.current = false
          setFetching(false)
        }
      })
  }, [row.rowId])
  const loadAll = useCallback(() => {
    drainAll.current = true
    loadMore()
  }, [loadMore])
  useEffect(() => {
    const token = ++loadToken.current
    inFlight.current = true
    drainAll.current = false
    cursorRef.current = undefined
    accumulatedRef.current = undefined
    if (contentRow.current !== row.rowId) {
      setContent(contentCache.get(row.rowId))
      contentRow.current = row.rowId
    }
    setError('')
    setFetching(true)
    const paged = !isGameFolder(row)
    const { sort, parentKind: parent } = listOrder.current
    const isList = (counts?: ContentResult['sample']) =>
      folderPageKind(templateKind(effectiveKind(row, counts, parent)), row) === 'media'
    let sorted = !!sort && isList(contentCache.get(row.rowId)?.sample ?? row.contents)
    void (async () => {
      // R-601: fetch only the first batch (96 entries) on open; subsequent batches load on demand on scroll or viewer open.
      let again = false
      do {
        again = false
        const response = await window.explorer.request({
          action: 'content',
          rowId: row.rowId,
          ...(paged ? { limit: 96 } : {}),
          ...(paged && sorted ? { sort } : {}),
        })
        if (loadToken.current !== token) return
        const chunk = response.content
        if (!chunk) throw new Error(tr('無法取得資料夾內容'))
        // The guess was wrong: read again from the start in the order that page uses (once, the kind is now known).
        if (paged && sort && chunk.sample && isList(chunk.sample) !== sorted) {
          sorted = !sorted
          again = true
          continue
        }
        accumulatedRef.current = chunk
        cursorRef.current = chunk.nextCursor
        setContent(chunk)
        if (!chunk.nextCursor) {
          cacheFolderStats(row.rowId, chunk.entries)
          rememberContent(row.rowId, chunk)
        }
      } while (loadToken.current === token && again)
    })()
      .catch((e) => {
        if (loadToken.current === token) setError(String(e))
      })
      .finally(() => {
        if (loadToken.current === token) {
          inFlight.current = false
          setFetching(false)
          if (drainAll.current && cursorRef.current) loadMore()
        }
      })
    return () => {
      loadToken.current++
    }
  }, [row.rowId, row.path, reload, refresh, loadMore])
  useEffect(() => {
    if ((galleryFile || fileReader || autoRead || selectedFileId) && content?.nextCursor) {
      loadAll()
    }
  }, [galleryFile, fileReader, autoRead, selectedFileId, content?.nextCursor, loadAll])
  useEffect(() => () => requestMemoryTrim(500), [])
  useEffect(() => {
    setFileReader(false)
    setDocumentFile(undefined)
  }, [row.rowId, selectedFileId])
  // Opened as the next book (or from a card's read button, R-615): go straight to reading once content is ready.
  const readFirst = useRef(autoRead)
  const inherited = useRef(autoReadSettings)
  useEffect(() => {
    if (autoRead) {
      readFirst.current = autoRead
      inherited.current = autoReadSettings
    }
  }, [autoRead, autoReadSettings])
  useEffect(() => {
    if (!readFirst.current || !content) return
    const mode = readFirst.current
    readFirst.current = undefined
    const visible = content.entries.filter((entry) => visibleFile(entry))
    const first = visible.find((entry) => entry.kind === 'image')
    if (mode === 'resume') {
      const books = content.entries.filter((entry) => entry.kind === 'text')
      const novels = row.record?.details?.novels ?? {}
      const lastDoc = books
        .filter((entry) => {
          const saved = novels[entry.name]
          return saved && saved.percent > 0 && saved.percent < 1
        })
        .sort((a, b) => (novels[b.name]!.updated > novels[a.name]!.updated ? 1 : -1))[0]
      const firstDoc = sortVolumes(
        content.entries.filter((entry) => ['archive', 'pdf', 'text'].includes(entry.kind))
      )[0]
      if (!first && (lastDoc || firstDoc)) {
        setDocumentFile(lastDoc ?? firstDoc)
      } else if (first) {
        setGalleryImmersive(false)
        setGalleryResume(true)
        setGalleryFile(first)
      } else if (readerOnly) {
        onReaderClose?.()
      }
      onAutoRead?.()
      return
    }
    const immersive = mode === 'immersive'
    if (first) {
      setGalleryImmersive(immersive)
      setGalleryResume(false)
      setGalleryFile(first)
    } else {
      if (immersive && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      if (readerOnly) onReaderClose?.()
    }
    onAutoRead?.()
  }, [content, autoRead])
  if (readerOnly) {
    if (!content) return null
    const visibleEntries = content.entries.filter((entry) => visibleFile(entry))
    const kind = templateKind(
      effectiveKind(row, content.sample ?? sampleOf(content.entries), parentKind)
    )
    return (
      <>
        {galleryFile && (
          <MediaViewer
            row={row}
            project={project}
            file={galleryFile}
            entries={visibleEntries}
            loading={!!content.nextCursor}
            run={run}
            act={act}
            busy={busy}
            manga={kind === 'book'}
            close={() => {
              setGalleryFile(undefined)
              setGalleryImmersive(false)
              onReaderClose?.()
            }}
            nextBook={nextBook}
            startImmersive={galleryImmersive}
            inheritedPrefs={inherited.current}
            resume={galleryResume}
          />
        )}
        {documentFile && (
          <Suspense fallback={null}>
            <DocumentViewer
              rowId={row.rowId}
              file={documentFile}
              close={() => {
                setDocumentFile(undefined)
                onReaderClose?.()
              }}
              row={row}
              run={run}
              next={nextText(documentFile)}
              books={textBooks(documentFile)}
            />
          </Suspense>
        )}
      </>
    )
  }
  if (error && !content) {
    return (
      <p role="alert" className="media-content-error">
        {error}
        <Button size="compact-xs" variant="subtle" onClick={() => setReload((value) => value + 1)}>
          {tr('重新載入')}
        </Button>
      </p>
    )
  }
  if (!content) return <PanelSkeleton />
  const visibleEntries = content.entries.filter((entry) => visibleFile(entry))
  const selectedFile = visibleEntries.find((entry) => entry.id === selectedFileId) ?? selectedEntry
  // Music and video folders share one page and one content template (R-387).
  const folderKind = effectiveKind(row, sample, parentKind)
  const kind = templateKind(folderKind)
  // R-389: every kind is drawn by the same skeleton (FolderPage); the kind only picks its page. Everything that is
  // not a game main folder or a book uses the unified file page.
  const page = folderPageKind(kind, row)
  if (page === 'media' && (!selectedFile || ['audio', 'video'].includes(selectedFile.kind))) {
    return (
      <MediaBrowser
        prefs={mediaPrefs}
        onPrefs={onMediaPrefs}
        row={row}
        project={project}
        album={folderKind === 'music'}
        video={folderKind === 'video'}
        kind={folderKind}
        entries={visibleEntries}
        sample={sample}
        loading={fetching && !error}
        hasMore={!!content.nextCursor && !error}
        onLoadMore={loadMore}
        onLoadAll={loadAll}
        error={[error, ...new Set(content.notices)].filter(Boolean).join('\n')}
        onChild={onChild}
        run={run}
        act={act}
        busy={busy}
        configure={configure}
        childNames={childNames}
        sourceRows={sourceRows}
        onSource={onSource}
      />
    )
  }
  if (selectedFile && selectedFile.kind !== 'video') {
    return (
      <FilePage
        row={row}
        file={selectedFile}
        openFolder={() => void act({ action: 'open', rowId: row.rowId })}
        open={
          ['pdf', 'archive', 'text'].includes(selectedFile.kind)
            ? () => setDocumentFile(selectedFile)
            : selectedFile.kind === 'image'
              ? () => setFileReader(true)
              : undefined
        }
      >
        {documentFile && (
          <Suspense fallback={null}>
            <DocumentViewer
              rowId={row.rowId}
              file={documentFile}
              close={() => setDocumentFile(undefined)}
              row={row}
              run={run}
              next={nextText(documentFile)}
              books={textBooks(documentFile)}
            />
          </Suspense>
        )}
        {selectedFile.kind === 'image' && fileReader && (
          <Suspense fallback={<PanelSkeleton />}>
            <Reader
              images={content.entries.filter((entry) => entry.kind === 'image')}
              start={content.entries
                .filter((entry) => entry.kind === 'image')
                .findIndex((entry) => entry.id === selectedFile.id)}
              manga={kind === 'book'}
              // R-322: an image picked by hand opens at that image, never at the book's saved page.
              resume={false}
              prefs={row.record?.details?.reading}
              close={() => setFileReader(false)}
              save={(prefs) => {
                if (row.record && !row.readonly && !row.stopped && !row.error) {
                  void run({
                    action: 'reading',
                    rowId: row.rowId,
                    prefs,
                  })
                }
              }}
            />
          </Suspense>
        )}
      </FilePage>
    )
  }
  if (selectedFile?.kind === 'video') {
    return (
      <Suspense fallback={<p>{tr('載入播放器…')}</p>}>
        <VideoViewer
          initialFileId={selectedFile?.id}
          key={row.rowId}
          row={row}
          entries={visibleEntries}
          run={run}
          busy={busy}
          autoplay
          autoNext={false}
          changeAutoplay={async () => false}
          changeAutoNext={async () => false}
        />
      </Suspense>
    )
  }
  if (page === 'game') {
    return (
      <GamePage row={row} project={project} run={run} act={act} busy={busy} configure={configure} />
    )
  }
  // The pictures the reader will show, and the saved place among them once the whole folder is listed.
  const pages = visibleEntries.filter((entry) => entry.kind === 'image')
  const firstPage = pages[0]
  const place = content.nextCursor
    ? undefined
    : savedPlace(row.record?.details?.reading, pages.length)
  // R-390: a folder of text books: one EPUB gets a book card; 繼續閱讀 goes back to the book read most recently.
  const books = content.entries.filter((entry) => entry.kind === 'text')
  const epubs = books.filter((entry) => /\.epub$/i.test(entry.name))
  const bookCard = !firstPage && epubs.length === 1 ? epubs[0] : undefined
  const novels = row.record?.details?.novels ?? {}
  const lastRead = books
    .filter((entry) => {
      const saved = novels[entry.name]
      return saved && saved.percent > 0 && saved.percent < 1
    })
    .sort((a, b) => (novels[b.name]!.updated > novels[a.name]!.updated ? 1 : -1))[0]
  // R-572: unread novel/document folders also offer "開始閱讀" for the first book.
  const firstDoc =
    !firstPage && !lastRead
      ? sortVolumes(
          content.entries.filter((entry) => ['archive', 'pdf', 'text'].includes(entry.kind))
        )[0]
      : undefined
  // The book page (R-389: the fill-ins of the shared folder page).
  return (
    <FolderPage
      page={page}
      row={row}
      project={project}
      openFolder={() => void act({ action: 'open', rowId: row.rowId })}
      folders={content.entries.filter((e) => e.kind === 'folder')}
      childNames={childNames}
      busy={busy}
      onChild={onChild}
      overlay={
        <>
          {galleryFile && (
            <MediaViewer
              row={row}
              project={project}
              file={galleryFile}
              entries={visibleEntries}
              loading={!!content.nextCursor}
              run={run}
              act={act}
              busy={busy}
              manga={kind === 'book'}
              close={() => {
                setGalleryFile(undefined)
                setGalleryImmersive(false)
              }}
              nextBook={nextBook}
              startImmersive={galleryImmersive}
              inheritedPrefs={inherited.current}
              resume={galleryResume}
            />
          )}
          {documentFile && (
            <Suspense fallback={null}>
              <DocumentViewer
                rowId={row.rowId}
                file={documentFile}
                close={() => setDocumentFile(undefined)}
                row={row}
                run={run}
                next={nextText(documentFile)}
                books={textBooks(documentFile)}
              />
            </Suspense>
          )}
        </>
      }
      notice={
        error && (
          <p role="alert" className="media-content-error">
            {tr('部分內容讀取未完成，已載入的圖片仍可查看。')}
            {error}
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => setReload((value) => value + 1)}
            >
              {tr('重新載入')}
            </Button>
          </p>
        )
      }
      visual={
        // R-409: the right panel's layout, else the built-in one; a folder of text books with one EPUB starts with
        // its book card.
        <PanelCard
          project={project}
          row={row}
          kind={folderKind}
          content={{
            entries: content.entries,
            epub: bookCard,
            // The same button and place the actions row below shows (R-438).
            readPlace: place && { page: place.page, total: place.total },
            readOn:
              !firstPage && (lastRead || firstDoc)
                ? {
                    label: lastRead ? tr('繼續閱讀') : tr('開始閱讀'),
                    detail: (lastRead ?? firstDoc)!.name.replace(/\.(txt|epub|md)$/i, ''),
                    open: () => setDocumentFile((lastRead ?? firstDoc)!),
                  }
                : firstPage
                  ? {
                      label:
                        (place?.resumes ??
                        (!!content.nextCursor && (row.record?.details?.reading?.page ?? 0) > 0))
                          ? tr('繼續閱讀')
                          : tr('開始閱讀'),
                      detail: place ? tr('讀到 {0} / {1} 頁', place.page, place.total) : undefined,
                      open: () => {
                        setGalleryResume(true)
                        setGalleryFile(firstPage)
                      },
                    }
                  : undefined,
          }}
          builtin={(k) =>
            bookCard ? withBookCard(builtinPanel(project, k)) : builtinPanel(project, k)
          }
          open={() => void window.media.request({ action: 'open', rowId: row.rowId })}
        />
      }
      actions={
        // R-390: where the manga was left and the button to read on. It opens the first picture with resume on, so the
        // reader goes to the saved page (R-253); a click on a thumbnail opens that page instead (R-517).
        !firstPage && (lastRead || firstDoc) ? (
          <div className="book-actions">
            <Button size="compact-sm" onClick={() => setDocumentFile((lastRead ?? firstDoc)!)}>
              {lastRead ? tr('繼續閱讀') : tr('開始閱讀')}
            </Button>
            <small>{(lastRead ?? firstDoc)!.name.replace(/\.(txt|epub|md)$/i, '')}</small>
          </div>
        ) : (
          firstPage && (
            <div className="book-actions">
              <Button
                size="compact-sm"
                onClick={() => {
                  setGalleryResume(true)
                  setGalleryFile(firstPage)
                }}
              >
                {(place?.resumes ??
                (!!content.nextCursor && (row.record?.details?.reading?.page ?? 0) > 0))
                  ? tr('繼續閱讀')
                  : tr('開始閱讀')}
              </Button>
              {place && <small>{tr('讀到 {0} / {1} 頁', place.page, place.total)}</small>}
            </div>
          )
        )
      }
      list={
        <>
          {/* R-407, R-429: the book files, right under the actions like every page's content. */}
          <BookShelf
            row={row}
            entries={content.entries.filter((entry) =>
              ['archive', 'pdf', 'text'].includes(entry.kind)
            )}
            open={setDocumentFile}
          />
          {
            // R-338: a folder of books only has no picture list to show.
            (content.entries.some((entry) => entry.kind === 'image') ||
              !content.entries.some((entry) =>
                ['archive', 'pdf', 'text'].includes(entry.kind)
              )) && (
              <Gallery
                entries={content.entries}
                loading={fetching && !error}
                hasMore={!!content.nextCursor && !error}
                onLoadMore={loadMore}
                totalCount={sample?.images}
                manga={kind === 'book'}
                prefs={row.record?.details?.reading}
                onReader={setReader}
                suspended={!!galleryFile}
                onOpen={(entry) => {
                  setGalleryResume(false)
                  setGalleryFile(entry)
                }}
                save={(prefs) => {
                  if (row.record && !row.readonly && !row.stopped && !row.error) {
                    void run({
                      action: 'reading',
                      rowId: row.rowId,
                      prefs,
                    })
                  }
                }}
              />
            )
          }
        </>
      }
    />
  )
}
