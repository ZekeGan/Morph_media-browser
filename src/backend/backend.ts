// R-628: everything the backend does that does not depend on the window host. src/backend/sidecar/sidecar.ts (the Node
// sidecar of the Tauri host) starts the app through startBackend and gives it a NativeHost for what only the host can
// do: dialogs, clipboard, the shell, encryption and the window.
import { spawn } from 'node:child_process'
import path from 'node:path'

import type { LocaleId } from '../shared/locales'
import { mediaUrl } from '../shared/mediaUrl'
import type { Response } from '../shared/model'
import { nativeText } from '../shared/native-messages'

import { coreOperation } from './core'
import { type DesktopOperations, Explorer } from './explorer'
import { isExplorerRequest, isLibraryRequest, isWorkspaceCommand, ref } from './ipc-requests'
import { KeyStore } from './keys'
import { Library } from './library'
import { libraryDispatcher } from './library-dispatch'
import { THUMB_EDGE } from './media-files'
import { searchSources } from './sources'
import { WorkspaceStore } from './workspace'

export interface FileFilter {
  name: string
  extensions: string[]
}

export interface NativeHost {
  version(): string
  // The system's preferred languages, first choice first.
  languages(): string[]
  chooseFolder(options: {
    title?: string
    defaultPath?: string
    create?: boolean
  }): Promise<string | undefined>
  chooseFile(options: { defaultPath?: string; filters?: FileFilter[] }): Promise<string | undefined>
  writeClipboard(text: string): void
  // Resolves to an error message, '' when the file opened.
  openPath(file: string): Promise<string>
  reveal(file: string): void
  openExternal(url: string): Promise<void>
  protocolReady(scheme: string): boolean
  // The shell's thumbnail of a video, as a JPEG.
  videoThumbnail(file: string): Promise<Buffer>
  // A picture the window decodes (AVIF, BMP, ICO, an audio file's cover): a JPEG at most THUMB_EDGE on its longer side.
  decodeImage(url: string): Promise<Buffer>
  // The served bytes of a project asset (an image the user added).
  fileResponse(file: string, request: Request): Promise<globalThis.Response>
  // Events for the page: library:progress, explorer:subtitleProgress, window:closeWhenIdle.
  send(channel: string, payload?: unknown): void
}

const THUMBNAIL_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

export type Channel =
  | 'library:request'
  | 'explorer:request'
  | 'explorer:subtitleDrop'
  | 'workspace:read'
  | 'workspace:update'

export type CloseDecision = 'close' | 'wait' | 'busy'

export interface Backend {
  explorer: Explorer
  channels: Record<Channel, (...args: unknown[]) => Promise<unknown>>
  // What the address <media base><host>/<parts> serves.
  media(host: string, parts: string[], request: Request): Promise<globalThis.Response>
  text: (source: Parameters<typeof nativeText>[0]) => string
  busy(): boolean
  // R-618: closing during a scan cancels it and closes once every request has ended; during other work it waits.
  closeRequest(): CloseDecision
  close(): void
}

export function launchProgram(
  file: string,
  args: string[],
  onExit?: (started: number, ended: number) => void
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: path.dirname(file),
      shell: false,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      // R-308: only this process is followed; if M:orph closes first, the session is not counted.
      const started = Date.now()
      if (onExit) child.once('exit', () => onExit(started, Date.now()))
      child.unref()
      resolve()
    })
  })
}

export async function startBackend(
  userData: string,
  host: NativeHost,
  // signal: the window is gone before the start is done; stop the first scan.
  options: { testData?: boolean; signal?: AbortSignal } = {}
): Promise<Backend> {
  let pendingRequests = 0
  let pendingScans = 0
  let closeWhenIdle = false
  let nativeLocale: LocaleId = 'zh-TW'
  const nt = (source: Parameters<typeof nativeText>[0]) => nativeText(source, nativeLocale)

  const library = new Library(userData, (progress) => host.send('library:progress', progress))
  options.signal?.addEventListener('abort', () => library.end())
  let startupError = ''
  try {
    await library.init()
  } catch (error) {
    startupError = String(error)
    console.error(error)
  }

  const workspace = new WorkspaceStore(userData, options.testData ? ['zh-TW'] : host.languages())
  await workspace.init()

  const dispatch = libraryDispatcher({ library, workspace, host, text: nt })
  const projectIds = () => library.snapshot().projects.map((link) => link.projectId)
  nativeLocale = (await workspace.read(projectIds())).prefs.locale ?? 'zh-TW'

  const desktop: DesktopOperations = {
    external: (url) => host.openExternal(url),
    choose: (kind, initialPath) =>
      kind === 'folder'
        ? host.chooseFolder({ defaultPath: initialPath })
        : host.chooseFile({
            defaultPath: initialPath,
            ...(kind === 'file'
              ? {}
              : {
                  filters: [
                    {
                      name: nt(kind === 'subtitle' ? '字幕' : '程式'),
                      extensions:
                        kind === 'game'
                          ? ['exe', 'swf']
                          : kind === 'exe'
                            ? ['exe']
                            : ['srt', 'vtt', 'ass', 'ssa'],
                    },
                  ],
                }),
          }),
    open: async (file) => {
      const error = await host.openPath(file)
      if (error) throw new Error(error)
    },
    reveal: (file) => host.reveal(file),
    launch: launchProgram,
    protocolReady: (scheme) => host.protocolReady(scheme),
    localeEmulator: () => workspace.program('localeEmulator'),
    setLocaleEmulator: async (file) => {
      await workspace.setProgram('localeEmulator', file)
    },
    sourceLanguages: () => workspace.sourceLanguages(),
    subtitleProgress: (progress) => host.send('explorer:subtitleProgress', progress),
    flashPlayer: () => workspace.program('flashPlayer'),
    setFlashPlayer: async (file) => {
      await workspace.setProgram('flashPlayer', file)
    },
    videoPlayer: () => workspace.program('videoPlayer'),
    setVideoPlayer: async (file) => {
      await workspace.setProgram('videoPlayer', file)
    },
    keyStore: new KeyStore(userData),
    played: (folderId, started, ended) => {
      void workspace.recordPlay(folderId, started, ended).catch(() => {})
    },
    thumbnail: async (file, mime, url) => {
      // A box, not a fixed size: the shell keeps the aspect ratio. 160x90 looked blurry in tiles.
      if (mime?.startsWith('video/')) return host.videoThumbnail(file)
      const picture = !!url?.startsWith(mediaUrl('file/'))
      // R-639: Rust decodes the checked file; an audio file's embedded cover, other formats and files the host
      // cannot read go to the page.
      if (picture && mime && THUMBNAIL_TYPES.has(mime)) {
        try {
          return await coreOperation<Buffer>('pictureThumbnail', { path: file, edge: THUMB_EDGE })
        } catch {
          // The page's decoder below tries the same file.
        }
      }
      if (!url || !(picture || url.startsWith(mediaUrl('audio-cover/')))) {
        throw new Error('圖片解碼器尚未就緒')
      }
      return host.decodeImage(url)
    },
  }

  const explorer = new Explorer(library, userData, desktop)

  function requestEnded() {
    pendingRequests--
    if (closeWhenIdle && !pendingRequests) host.send('window:closeWhenIdle')
  }

  async function counted<T>(work: () => Promise<T>): Promise<T> {
    pendingRequests++
    try {
      return await work()
    } finally {
      requestEnded()
    }
  }

  const channels: Backend['channels'] = {
    'explorer:request': async (request) => {
      if (!isExplorerRequest(request)) throw new Error('無效的操作')
      return counted(() =>
        // R-418: a name search only asks websites; it needs neither the library nor the explorer.
        request.action === 'metadataSearch'
          ? searchSources(request.query, workspace.sourceLanguages(), {
              sources: request.sources,
              keyFor: (site) => explorer.desktop.keyStore?.get(site) ?? Promise.resolve(undefined),
            })
          : library.run(async () => {
              await library.sync()
              return explorer.request(request)
            })
      )
    },
    'explorer:subtitleDrop': async (rowId, file) => {
      if (!ref(rowId) || !ref(file)) throw new Error('無效的操作')
      return counted(() =>
        library.run(async () => {
          await library.sync()
          return explorer.droppedSubtitle(rowId, file)
        })
      )
    },
    'workspace:read': async () =>
      counted(async () => {
        await library.sync()
        return workspace.read(projectIds())
      }),
    'workspace:update': async (command) => {
      if (!isWorkspaceCommand(command)) throw new Error('無效的操作')
      return counted(async () => {
        await library.sync()
        const state = await workspace.update(command, projectIds())
        nativeLocale = state.prefs.locale ?? 'zh-TW'
        return state
      })
    },
    'library:request': async (request) => {
      if (!isLibraryRequest(request)) throw new Error('無效的操作')
      if (request.action === 'cancelScan') {
        library.cancelScan()
        return { snapshot: library.snapshot() }
      }
      if (request.action === 'snapshot' && startupError) {
        return {
          snapshot: library.snapshot(),
          notice: { level: 'error', message: startupError },
        } satisfies Response
      }
      // What the start put back after a change that was cut off is told once, with the first look at the collection.
      if (request.action === 'snapshot' && library.recovered.length) {
        return {
          snapshot: library.snapshot(),
          notice: { level: 'warning', message: library.recovered.splice(0).join('\n') },
        } satisfies Response
      }
      // A scan started after the close would reset the cancellation and keep the window open.
      if (request.action === 'scan' && closeWhenIdle) return { snapshot: library.snapshot() }
      const scan = request.action === 'scan'
      if (scan) pendingScans++
      try {
        // A scan still queued when the close came would clear the cancellation as it starts: skip it.
        return await counted(() =>
          library.run(() =>
            scan && closeWhenIdle
              ? Promise.resolve<Response>({ snapshot: library.snapshot() })
              : dispatch(request)
          )
        )
      } finally {
        if (scan) pendingScans--
      }
    },
  }

  async function media(hostname: string, parts: string[], request: Request) {
    if (hostname === 'audio-cover' && parts.length === 2) {
      return explorer.audioCover(parts[0], parts[1], request.signal)
    }
    if ((hostname === 'file' || hostname === 'thumb') && parts.length === 2) {
      return explorer.stream(parts[0], parts[1], request, hostname === 'thumb')
    }
    if (hostname === 'cover' && parts.length === 1) return explorer.folderCover(parts[0], request)
    if (hostname === 'nth' && parts.length === 2) {
      return explorer.nthImage(parts[0], Number(parts[1]), request)
    }
    if (hostname === 'archive' && parts.length === 4) {
      return explorer.archiveStream(parts[0], parts[1], parts[2], parts[3])
    }
    if (hostname !== 'asset' || parts.length !== 2) return new Response(null, { status: 403 })
    const asset = await library.asset(parts[0], parts[1])
    return host.fileResponse(asset.file, request)
  }

  return {
    explorer,
    channels,
    media,
    text: nt,
    busy: () => pendingRequests > 0,
    closeRequest() {
      if (!pendingRequests) {
        // The page may still keep the window open for unsaved changes; a later close starts over.
        closeWhenIdle = false
        return 'close'
      }
      if (closeWhenIdle) return 'wait'
      if (pendingScans) {
        // R-618: stop the scan, let writes already under way and queued requests end, then close.
        closeWhenIdle = true
        library.cancelScan()
        return 'wait'
      }
      return 'busy'
    },
    close: () => explorer.close(),
  }
}
