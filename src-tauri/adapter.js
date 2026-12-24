// R-628 / R-660..R-663: runs in the page before the app (Tauri initialization script) and provides
// window.media, window.desktop, window.explorer directly over Tauri commands and the Rust HTTP media server.
// The host sets window.__MORPH_HOST__ = { mediaToken, mediaPort, decodePort, viewPort, test } just above this script;
// the window opens while startup scans run (R-633), so backend_ready resolves once the stores are open.
;(() => {
  if (window.top !== window) return
  const { mediaToken, mediaPort, decodePort, viewPort, test } = window.__MORPH_HOST__
  delete window.__MORPH_HOST__
  const media = `http://127.0.0.1:${mediaPort}`
  const decodeOrigin = `http://127.0.0.1:${decodePort}`
  const mediaBase = `${media}/m/${mediaToken}/`
  const viewBase = viewPort ? `http://127.0.0.1:${viewPort}/m/${mediaToken}/` : mediaBase
  Object.defineProperty(window, '__MORPH_MEDIA_BASE__', {
    value: mediaBase,
    writable: false,
    configurable: false,
    enumerable: true,
  })
  Object.defineProperty(window, '__MORPH_VIEW_BASE__', {
    value: viewBase,
    writable: false,
    configurable: false,
    enumerable: true,
  })
  let backendReady = false
  const tauri = () => window.__TAURI__
  const invoke = (command, args) => tauri().core.invoke(command, args)
  async function invokeCommand(command, args) {
    try {
      return await invoke(command, args)
    } catch (error) {
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  // The packed page allows frames from any local port, as the port is only known now; narrow that to the media port.
  // The host also cancels other frame addresses (keep_frames_local), but only after the request has started.
  const limitFrames = () => {
    const policy = document.createElement('meta')
    policy.httpEquiv = 'Content-Security-Policy'
    policy.content = `frame-src ${media}; object-src ${media}`
    document.head.append(policy)
  }

  const loaded = new Promise((done) => window.addEventListener('DOMContentLoaded', done))
  const ready = loaded
    .then(() => {
      limitFrames()
      return Promise.all([listenTauri(), invokeCommand('backend_ready')])
    })
    .then(() => {
      backendReady = true
    })

  const listeners = new Map()
  const on = (event, callback) => {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event).add(callback)
    return () => listeners.get(event).delete(callback)
  }
  const fire = (event, data) => listeners.get(event)?.forEach((callback) => callback(data))

  // The window decoder : the picture at url as JPEG, at most edge on its
  // longer side, never enlarged.
  async function decodeImage({ url, edge }) {
    if (typeof url !== 'string' || !url.startsWith(mediaBase)) throw new Error('invalid')
    const rest = url.slice(mediaBase.length)
    if (!rest.startsWith('file/') && !rest.startsWith('audio-cover/')) throw new Error('invalid')
    // A thumbnail is waiting for this; the media port may be full of such thumbnails.
    const response = await fetch(decodeOrigin + url.slice(media.length))
    if (!response.ok) throw new Error('找不到圖片來源')
    const blob = await response.blob()
    const link = URL.createObjectURL(blob)
    let width = 0
    let height = 0
    let bitmap
    try {
      const image = new Image()
      image.src = link
      await new Promise((done) => {
        image.onload = image.onerror = done
      })
      width = image.naturalWidth
      height = image.naturalHeight
      if (!width || !height) throw new Error('undecodable')
      if (width * height > 100000000) throw new Error('圖片尺寸過大')
      const scale = Math.min(1, edge / Math.max(width, height))
      // Pass the already EXIF-oriented HTMLImageElement (not raw blob) so rotated images are never squashed.
      bitmap = await createImageBitmap(image, {
        resizeWidth: Math.max(1, Math.round(width * scale)),
        resizeHeight: Math.max(1, Math.round(height * scale)),
        resizeQuality: 'high',
      })
    } finally {
      URL.revokeObjectURL(link)
    }
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      canvas.getContext('2d').drawImage(bitmap, 0, 0)
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer())
      let text = ''
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return btoa(text)
    } finally {
      bitmap.close()
    }
  }

  function listenTauri() {
    const registrations = []
    for (const name of ['library:progress', 'explorer:subtitleProgress', 'window:closeWhenIdle', 'media:key']) {
      registrations.push(tauri().event.listen(name, (event) => fire(name, event.payload)))
    }
    registrations.push(
      tauri().event.listen('page:decodeImage', async (event) => {
        const { id, url, edge } = event.payload
        let value = null
        let error = null
        try {
          value = await decodeImage({ url, edge })
        } catch (err) {
          error = String(err?.message ?? err)
        }
        await invoke('page_decode_reply', { id, value, error }).catch(() => {})
      })
    )
    return Promise.all(registrations)
  }

  const appWindow = () => tauri().window.getCurrentWindow()
  async function windowState() {
    const win = appWindow()
    return { maximized: await win.isMaximized(), visible: (await win.isVisible()) && !(await win.isMinimized()) }
  }

  // The host asks before the window closes (src-tauri/src/window.rs): busy work and unsaved changes may keep it.
  let closing = false
  window.__MORPH_CLOSE_REQUESTED__ = async () => {
    void invoke('close_seen')
    if (closing) return
    closing = true
    try {
      // Just reloaded, ready resolves at once. If not, the backend still starts: nothing is open yet that could be
      // lost, and RunEvent::Exit finishes/cancels the startup scan cleanly.
      if (!backendReady) await Promise.race([ready, new Promise((done) => setTimeout(done, 300))])
      if (!backendReady) {
        await invoke('close_window', { allow: true })
        return
      }
      const check = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(check)
      await invoke('close_window', {
        allow: await invokeCommand('window_close', { unsaved: check.defaultPrevented }),
      })
    } catch (error) {
      console.error(error)
      await invoke('close_window', { allow: true })
    } finally {
      closing = false
    }
  }

  // R-699: the host tells only what is new since the version of the collection this page holds: of each list, [from, to]
  // for a run of the old one and anything else for a new item. Whoever asked gets the whole snapshot.
  let held
  function takeNews(news) {
    if (held && news.generation <= held.snapshot.generation) return held.snapshot
    const whole = news.from === null
    if (!whole && news.from !== held?.version) return undefined
    const after = (parts, old) => parts.flatMap((part) => (Array.isArray(part) ? old.slice(...part) : [part]))
    const projects = after(news.projects, whole ? [] : held.projects)
    const structure = after(news.structure, whole ? [] : held.structure)
    const snapshot = {
      projects: projects.map((item) => item.project),
      rows: structure.filter((item) => item.listed).map((item) => item.row),
      structure: structure.map((item) => item.row),
      problems: news.problems ?? held.snapshot.problems,
      progress: news.progress,
      generation: news.generation,
    }
    held = { version: news.version, projects, structure, snapshot }
    return snapshot
  }
  async function ask(command, args) {
    await ready
    const answer = await invokeCommand(command, { ...args, since: held?.version ?? null })
    if (!answer?.snapshot) return answer
    const snapshot = takeNews(answer.snapshot)
    if (snapshot) return { ...answer, snapshot }
    const whole = await invokeCommand('library_request', { request: { action: 'snapshot' }, since: null })
    return { ...whole, ...answer, snapshot: takeNews(whole.snapshot) }
  }

  // A dropped file carries no path, and the page does not get one: WebView2 hands the file to the host, which keeps
  // the path under this id.
  function handOver(file) {
    const id = crypto.randomUUID()
    try {
      window.chrome.webview.postMessageWithAdditionalObjects(`morph-drop:${id}`, [file])
      return id
    } catch {
      throw new Error('需由檔案總管拖入實際字幕檔')
    }
  }

  // UI tests (tests/support/tauri.ts): answer the host's dialogs and read what it was asked.
  if (test) {
    window.__MORPH_TEST_HOST__ = async (answers) => {
      await ready
      return invokeCommand('test_host', { answers: answers ?? null })
    }
  }

  window.media = {
    request: (request) => ask('library_request', { request }),
    onProgress: (callback) => on('library:progress', callback),
  }
  window.explorer = {
    request: (request) => ask('explorer_request', { request }),
    onSubtitleProgress: (callback) => on('explorer:subtitleProgress', callback),
    dropSubtitle: async (rowId, file) => {
      await ready
      return ask('explorer_subtitle_drop', { rowId, dropId: handOver(file) })
    },
  }
  window.desktop = {
    // The mouse's back and forward buttons reach the page as buttons 3 and 4.
    onFolderNavigation(callback) {
      const mouse = (event) => {
        if (event.button !== 3 && event.button !== 4) return
        event.preventDefault()
        // A side press must not dismiss a menu.
        event.stopPropagation()
        if (event.type === 'mouseup') {
          callback({ delta: event.button === 3 ? -1 : 1, x: event.clientX, y: event.clientY })
        }
      }
      for (const type of ['mousedown', 'mouseup', 'auxclick']) window.addEventListener(type, mouse, true)
      return () => {
        for (const type of ['mousedown', 'mouseup', 'auxclick']) window.removeEventListener(type, mouse, true)
      }
    },
    workspace: async () => {
      await ready
      return invokeCommand('workspace_read')
    },
    updateWorkspace: async (command) => {
      await ready
      return invokeCommand('workspace_update', { command })
    },
    async windowAction(action) {
      if (!['state', 'minimize', 'toggleMaximize', 'close'].includes(action)) throw new Error('不支援的視窗操作')
      const win = appWindow()
      if (action === 'minimize') await win.minimize()
      if (action === 'toggleMaximize') await win.toggleMaximize()
      const state = await windowState()
      if (action === 'close') await win.close()
      return state
    },
    onWindowState(callback) {
      const stops = []
      const publish = async () => callback(await windowState())
      const win = appWindow()
      for (const listen of [win.onResized, win.onFocusChanged]) {
        listen.call(win, publish).then((stop) => stops.push(stop))
      }
      return () => stops.forEach((stop) => stop())
    },
    onCloseWhenIdle: (callback) => on('window:closeWhenIdle', callback),
    memoryLevel(mode) {
      if (mode !== 'normal' && mode !== 'low') return
      void invoke('memory_level', { low: mode === 'low' }).catch(() => {})
    },
    nowPlaying: (playing) => invokeCommand('now_playing', { playing }),
    onMediaKey: (callback) => on('media:key', callback),
    noteError(message) {
      void invoke('note_error', { message: String(message).slice(0, 2000) }).catch(() => {})
    },
    showErrorLog: () => invokeCommand('show_error_log'),
    checkUpdate: () => invokeCommand('check_update'),
    openReleasesPage: () => invokeCommand('open_releases_page'),
  }

  // No browser menu on right click.
  window.addEventListener('contextmenu', (event) => event.preventDefault())

  // The frameless window is dragged where the CSS says --drags-window: yes (inherited). Not with app-region (R-715):
  // WebView2 makes a native window of every rectangle of such a region, some 30 for the title bar, and moving them about
  // kept the app's main thread busy until the whole window stopped answering.
  window.addEventListener('mousedown', (event) => {
    // A window that fills the screen (immersive reading) stays where it is.
    if (event.button !== 0 || !(event.target instanceof Element) || document.fullscreenElement) return
    if (getComputedStyle(event.target).getPropertyValue('--drags-window').trim() !== 'yes') return
    if (event.detail === 2) appWindow().toggleMaximize()
    else appWindow().startDragging()
  })
})()
