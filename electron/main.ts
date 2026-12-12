// Electron main-process entry: enforces single-instance startup, registers trusted app:// and
// media:// protocols, guards IPC channels, and owns BrowserWindow security and lifecycle hooks.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  net,
  protocol,
  safeStorage,
  screen,
  shell,
} from 'electron'

import type { LocaleId } from '../shared/locales'
import { nativeText } from '../shared/native-messages'
import type { WindowAction } from '../shared/workspace'

import { type Backend, type Channel, type NativeHost, startBackend } from './backend'
import { safePath } from './files'
import { THUMB_EDGE } from './media-files'
import { resolveUserDataDir } from './userdata'

const directory = path.dirname(fileURLToPath(import.meta.url))
// Taskbar and Alt+Tab icon; a build without the build/ folder simply keeps the default icon.
const appIcon = path.join(directory, '../../build/icon.ico')
const rendererRoot = path.resolve(directory, '../renderer')
const devUrl = process.env.ELECTRON_RENDERER_URL

protocol.registerSchemesAsPrivileged(
  ['app', 'media'].map((scheme) => ({
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  }))
)

let win: BrowserWindow | undefined
let backend: Backend | undefined
// Until the backend has read the settings (a startup failure is reported in the system language's default).
const startupLocale: LocaleId = 'zh-TW'

const nt = (source: Parameters<typeof nativeText>[0]) =>
  backend ? backend.text(source) : nativeText(source, startupLocale)

function isTrustedOrigin(url: string): boolean {
  try {
    return devUrl
      ? new URL(url).origin === new URL(devUrl).origin
      : new URL(url).protocol === 'app:' && new URL(url).hostname === 'ui'
  } catch {
    return false
  }
}

function allowedRendererOrigin(): string {
  return devUrl ? new URL(devUrl).origin : 'app://ui'
}

function assertTrustedSender(event: Electron.IpcMainInvokeEvent): void {
  if (
    event.sender !== win?.webContents ||
    event.senderFrame !== win.webContents.mainFrame ||
    !isTrustedOrigin(event.senderFrame.url)
  ) {
    throw new Error('拒絕未授權的操作')
  }
}

// Automated UI tests run the real app. Unless MEDIA_VIEWER_TEST_VISIBLE=1 their window stays out of the way:
// fully transparent, click-through, never activated and not in the taskbar. It is still a normal visible window to
// Chromium, so rendering and screenshots keep their normal speed (an off-screen window was ten times slower). Real use and `pnpm dev` are unaffected.
// R-604: MEDIA_VIEWER_TEST_INTERACTIVE=1 isolates userData for manual stress testing while keeping a normal window.
const interactiveTest =
  !!process.env.MEDIA_VIEWER_TEST_DATA && process.env.MEDIA_VIEWER_TEST_INTERACTIVE === '1'
const quietTest =
  !!process.env.MEDIA_VIEWER_TEST_DATA &&
  !interactiveTest &&
  process.env.MEDIA_VIEWER_TEST_VISIBLE !== '1'
// MEDIA_VIEWER_TEST_VISIBLE=1 lets you watch: half transparent, click-through and never activated, so the window
// you are working in keeps the focus and the clicks.
const watchTest = !!process.env.MEDIA_VIEWER_TEST_DATA && !interactiveTest && !quietTest

if (quietTest || watchTest) {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

// C-149, Beta only: security software that does not know the unsigned Morph.exe (Kaspersky injects klhkum.dll) puts
// its own DLL into Chromium's sandboxed page process, which then stops at once and the window never loads. Until the
// releases are signed (R-SIGN, before 1.0.0) a -beta version runs without the process sandbox. Context isolation,
// no Node in the page and the sandboxed preload (webPreferences below) stay as they are. The version number ends this
// on its own: 1.0.0 has no -beta, so the sandbox is back.
if (/-beta\.\d+$/.test(app.getVersion())) app.commandLine.appendSwitch('no-sandbox')

// R-587: store local app data in %APPDATA%/morph, migrating %APPDATA%/media-viewer on first launch.
if (process.env.MEDIA_VIEWER_TEST_DATA) {
  app.setPath('userData', path.resolve(process.env.MEDIA_VIEWER_TEST_DATA))
} else {
  const resolved = resolveUserDataDir(app.getPath('appData'))
  if (resolved.conflict) {
    console.warn('Both morph and legacy media-viewer userData folders exist; using morph.')
  } else if (resolved.fallbackReason) {
    console.warn(
      'Failed to migrate legacy media-viewer userData folder; falling back to legacy:',
      resolved.fallbackReason
    )
  }
  app.setPath('userData', resolved.dir)
}

// The window decoder: run in the page, it reads the picture at url and returns JPEG bytes.
const decodeImageScript = (url: string) =>
  // i18n-ignore: script source run in the hidden window; its two messages have their own keys
  `(async()=>{const response=await fetch(${JSON.stringify(url)});if(!response.ok)throw new Error('找不到圖片來源');const blob=await response.blob(),link=URL.createObjectURL(blob);let width=0,height=0;try{const image=new Image();image.src=link;await new Promise((done)=>{image.onload=image.onerror=done});width=image.naturalWidth;height=image.naturalHeight}finally{URL.revokeObjectURL(link)}if(!width||!height)throw new DOMException('undecodable','EncodingError');if(width*height>100000000)throw new Error('圖片尺寸過大');const scale=Math.min(1,${THUMB_EDGE}/Math.max(width,height));const bitmap=await createImageBitmap(blob,{resizeWidth:Math.max(1,Math.round(width*scale)),resizeHeight:Math.max(1,Math.round(height*scale)),resizeQuality:'high'});try{const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);canvas.getContext('2d').drawImage(bitmap,0,0);return Array.from(new Uint8Array(await(await canvas.convertToBlob({type:'image/jpeg',quality:.85})).arrayBuffer()))}finally{bitmap.close()}})()`

function electronHost(): NativeHost {
  return {
    version: () => app.getVersion(),
    languages: () => app.getPreferredSystemLanguages(),
    chooseFolder: async ({ title, defaultPath, create }) => {
      const result = await dialog.showOpenDialog(win!, {
        ...(title ? { title } : {}),
        defaultPath,
        properties: create ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
      })
      return result.canceled ? undefined : result.filePaths[0]
    },
    chooseFile: async ({ defaultPath, filters }) => {
      const result = await dialog.showOpenDialog(win!, {
        defaultPath,
        properties: ['openFile'],
        ...(filters ? { filters } : {}),
      })
      return result.canceled ? undefined : result.filePaths[0]
    },
    writeClipboard: (text) => clipboard.writeText(text),
    openPath: (file) => shell.openPath(file),
    reveal: (file) => shell.showItemInFolder(file),
    openExternal: (url) => shell.openExternal(url),
    protocolReady: (scheme) => !!app.getApplicationNameForProtocol(scheme + '://'),
    cipher: {
      // Linux without a keyring falls back to plain text; keys are not stored then.
      available: () =>
        safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' ||
          safeStorage.getSelectedStorageBackend?.() !== 'basic_text'),
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (data) => safeStorage.decryptString(data),
    },
    videoThumbnail: async (file) => {
      const image = await nativeImage.createThumbnailFromPath(file, { width: 480, height: 480 })
      if (image.isEmpty()) throw new Error('無影片縮圖')
      return image.toJPEG(85)
    },
    decodeImage: async (url) => {
      if (!win || win.isDestroyed() || !isTrustedOrigin(win.webContents.getURL())) {
        throw new Error('圖片解碼器尚未就緒')
      }
      // Decode asynchronously from the already-scoped stream. No original image
      // buffer/base64 crosses IPC, and full bitmap decoding stays off main.
      // R-498: the picture's size is read first (loading an <img> reads the header, it does not draw), so it is
      // scaled once, with high quality, to THUMB_EDGE on its longer side; never enlarged.
      const bytes = await win.webContents.executeJavaScript(decodeImageScript(url))
      return Buffer.from(bytes)
    },
    fileResponse: (file) => net.fetch(pathToFileURL(file).toString()),
    send: (channel, payload) => win?.webContents.send(channel, payload),
  }
}

function registerIpcHandlers(backend: Backend): void {
  for (const [channel, handle] of Object.entries(backend.channels) as [
    Channel,
    Backend['channels'][Channel],
  ][]) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      assertTrustedSender(event)
      return handle(...args)
    })
  }

  ipcMain.handle('window:action', (event, action: WindowAction) => {
    assertTrustedSender(event)
    if (!['state', 'minimize', 'toggleMaximize', 'close'].includes(action)) {
      throw new Error('不支援的視窗操作')
    }
    if (action === 'minimize') win!.minimize()
    if (action === 'toggleMaximize') {
      if (win!.isMaximized()) win!.unmaximize()
      else win!.maximize()
    }
    const state = {
      maximized: win!.isMaximized(),
      visible: win!.isVisible() && !win!.isMinimized(),
    }
    if (action === 'close') win!.close()
    return state
  })
}

function registerProtocols(backend: Backend): void {
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname !== 'ui') return new Response(null, { status: 403 })
      const file = path.resolve(rendererRoot, '.' + decodeURIComponent(url.pathname))
      await safePath(rendererRoot, file)
      return net.fetch(pathToFileURL(file).toString())
    } catch {
      return new Response(null, { status: 404 })
    }
  })

  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url)
      const parts = url.pathname.split('/').filter(Boolean)
      const response = await backend.media(url.hostname, parts, request)
      if (['audio-cover', 'file', 'thumb', 'cover', 'nth'].includes(url.hostname)) {
        response.headers.set('Access-Control-Allow-Origin', allowedRendererOrigin())
      }
      if (['file', 'thumb'].includes(url.hostname)) {
        response.headers.set('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges')
      }
      return response
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}

function createMainWindow(): BrowserWindow {
  const browserWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 760,
    minHeight: 580,
    frame: false,
    backgroundColor: '#202124',
    ...(existsSync(appIcon) ? { icon: appIcon } : {}),
    ...(quietTest ? { opacity: 0, skipTaskbar: true } : watchTest ? { opacity: 0.6 } : {}),
    show: false,
    webPreferences: {
      preload: path.join(directory, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      plugins: true,
      ...(quietTest || watchTest ? { backgroundThrottling: false } : {}),
    },
  })
  browserWindow.setMenu(null)
  // UI tests play test tones; the window is silent then (the players' own volume and mute still work and are
  // what the tests check).
  if (quietTest || watchTest) browserWindow.webContents.setAudioMuted(true)

  browserWindow.on('app-command', (event, command) => {
    if (command !== 'browser-backward' && command !== 'browser-forward') return
    event.preventDefault()
    if (!browserWindow.isFocused() || !browserWindow.isVisible() || browserWindow.isMinimized()) {
      return
    }
    const cursor = screen.getCursorScreenPoint()
    const bounds = browserWindow.getContentBounds()
    const zoom = browserWindow.webContents.getZoomFactor()
    browserWindow.webContents.send('folder:navigate', {
      delta: command === 'browser-backward' ? -1 : 1,
      x: (cursor.x - bounds.x) / zoom,
      y: (cursor.y - bounds.y) / zoom,
    })
  })

  const contents = browserWindow.webContents
  contents.on('before-input-event', (event, input) => {
    if (input.key !== 'F12') return
    event.preventDefault()
    if (input.type === 'keyDown' && !input.isAutoRepeat) contents.toggleDevTools()
  })

  const publishWindowState = () =>
    browserWindow.webContents.send('window:state', {
      maximized: browserWindow.isMaximized(),
      visible: browserWindow.isVisible() && !browserWindow.isMinimized(),
    })
  browserWindow.on('maximize', publishWindowState)
  browserWindow.on('unmaximize', publishWindowState)
  browserWindow.on('hide', publishWindowState)
  browserWindow.on('show', publishWindowState)
  browserWindow.on('minimize', publishWindowState)
  browserWindow.on('restore', publishWindowState)

  contents.setWindowOpenHandler(() => ({ action: 'deny' }))

  browserWindow.on('close', (event) => {
    const decision = backend!.closeRequest()
    if (decision === 'close') return
    event.preventDefault()
    if (decision === 'wait') return
    dialog.showMessageBoxSync(browserWindow, {
      type: 'info',
      message: nt('操作仍在進行'),
      detail: nt('請等候目前的操作完成，再關閉程式。'),
      buttons: [nt('繼續等待')],
    })
  })

  contents.on('will-prevent-unload', (event) => {
    if (backend!.busy()) return
    const choice = dialog.showMessageBoxSync(browserWindow, {
      type: 'question',
      message: nt('要放棄尚未保存的變更嗎？'),
      detail: nt('返回可繼續編輯；放棄後會關閉或重新載入畫面。'),
      buttons: [nt('返回編輯'), nt('放棄變更')],
      defaultId: 0,
      cancelId: 0,
    })
    if (choice === 1) event.preventDefault()
  })

  contents.on('will-navigate', (event, url) => {
    if (!isTrustedOrigin(url)) event.preventDefault()
  })

  // C-149: with the process sandbox off in Beta, a redirect of the page or a frame (the PDF viewer's media://
  // frame) may not lead to a web or file address either.
  contents.on('will-redirect', (details) => {
    if (
      details.isMainFrame ? !isTrustedOrigin(details.url) : /^(https?|file|ftp):/i.test(details.url)
    ) {
      details.preventDefault()
    }
  })

  contents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame && /^(https?|file|ftp):/i.test(details.url)) {
      details.preventDefault()
    }
  })

  const allowFullscreen = (
    requestContents: Electron.WebContents | null,
    permission: string,
    details: { isMainFrame?: boolean; requestingUrl?: string }
  ) =>
    permission === 'fullscreen' &&
    !!requestContents &&
    requestContents === browserWindow.webContents &&
    details.isMainFrame === true &&
    isTrustedOrigin(details.requestingUrl ?? '') &&
    isTrustedOrigin(requestContents.getURL())

  contents.session.setPermissionCheckHandler((requestContents, permission, _origin, details) =>
    allowFullscreen(requestContents, permission, details)
  )
  contents.session.setPermissionRequestHandler((requestContents, permission, callback, details) =>
    callback(allowFullscreen(requestContents, permission, details))
  )

  // A crashed renderer would leave a blank window; reload it (the data on disk is untouched).
  contents.on('render-process-gone', (_event, details) => {
    console.error('Renderer process gone:', details.reason)
    if (details.reason === 'clean-exit') return
    setTimeout(() => {
      if (!browserWindow.isDestroyed()) browserWindow.webContents.reload()
    }, 300)
  })

  browserWindow.once('ready-to-show', () => {
    if (!quietTest && !watchTest) return browserWindow.show()
    browserWindow.setIgnoreMouseEvents(true)
    browserWindow.showInactive()
  })

  return browserWindow
}

async function bootstrap(): Promise<void> {
  backend = await startBackend(app.getPath('userData'), electronHost(), {
    testData: !!process.env.MEDIA_VIEWER_TEST_DATA,
  })
  const ready = backend
  app.on('will-quit', () => ready.close())

  registerIpcHandlers(ready)
  registerProtocols(ready)

  win = createMainWindow()
  await win.loadURL(devUrl ?? 'app://ui/index.html')
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    win?.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(bootstrap)
    .catch((error) => {
      console.error(error)
      dialog.showErrorBox(nt('啟動失敗'), String(error))
      app.quit()
    })
}
