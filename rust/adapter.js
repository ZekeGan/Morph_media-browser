// R-628: runs in the page before the app (Tauri initialization script) and provides
// window.media, window.desktop, window.explorer - by talking to the Node sidecar (src/backend/sidecar) over
// HTTP. The host sets window.__MORPH_SIDECAR__ = { token, mediaToken } just above this script; the window opens while
// the sidecar still starts (R-633), so its ports come later and every call waits for them.
;(() => {
  if (window.top !== window) return
  const { token, mediaToken, mediaPort, decodePort, test } = window.__MORPH_SIDECAR__
  delete window.__MORPH_SIDECAR__
  // R-662: media and decode ports are served directly by Rust from startup; channels and control stay on sidecar until R-664.
  const media = `http://127.0.0.1:${mediaPort}`
  const decodeOrigin = `http://127.0.0.1:${decodePort}`
  const mediaBase = `${media}/m/${mediaToken}/`
  Object.defineProperty(window, '__MORPH_MEDIA_BASE__', {
    value: mediaBase,
    writable: false,
    configurable: false,
    enumerable: true,
  })
  let channels, control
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
      listenTauri()
      return invoke('sidecar_ports')
    })
    .then((ports) => {
      ;[, channels, control] = ports.map((port) => `http://127.0.0.1:${port}`)
      listenSidecar()
    })

  async function call(channel, ...args) {
    await ready
    const urgent = channel === 'window:close' || args[0]?.action === 'cancelScan'
    const response = await fetch(`${urgent ? control : channels}/ipc/${encodeURIComponent(channel)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-morph-token': token },
      body: JSON.stringify(args),
    })
    const reply = await response.json()
    if (!reply.ok) throw new Error(reply.error)
    return reply.result
  }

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
    try {
      const image = new Image()
      image.src = link
      await new Promise((done) => {
        image.onload = image.onerror = done
      })
      width = image.naturalWidth
      height = image.naturalHeight
    } finally {
      URL.revokeObjectURL(link)
    }
    if (!width || !height) throw new Error('undecodable')
    if (width * height > 100000000) throw new Error('圖片尺寸過大')
    const scale = Math.min(1, edge / Math.max(width, height))
    const bitmap = await createImageBitmap(blob, {
      resizeWidth: Math.max(1, Math.round(width * scale)),
      resizeHeight: Math.max(1, Math.round(height * scale)),
      resizeQuality: 'high',
    })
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
    for (const name of ['library:progress', 'explorer:subtitleProgress', 'window:closeWhenIdle']) {
      void tauri().event.listen(name, (event) => fire(name, event.payload))
    }
    void tauri().event.listen('page:decodeImage', async (event) => {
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
  }

  function listenSidecar() {
    const events = new EventSource(`${control}/events?t=${token}`)
    for (const name of ['library:progress', 'explorer:subtitleProgress', 'window:closeWhenIdle']) {
      events.addEventListener(name, (event) => fire(name, JSON.parse(event.data)))
    }
    events.addEventListener('page', async (event) => {
      const { id, op, args } = JSON.parse(event.data)
      let reply
      try {
        if (op !== 'decodeImage') throw new Error('unknown')
        reply = { id, value: await decodeImage(args) }
      } catch (error) {
        reply = { id, error: String(error?.message ?? error) }
      }
      await fetch(`${control}/page-reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-morph-token': token },
        body: JSON.stringify(reply),
      })
    })
  }

  const appWindow = () => tauri().window.getCurrentWindow()
  async function windowState() {
    const win = appWindow()
    return { maximized: await win.isMaximized(), visible: (await win.isVisible()) && !(await win.isMinimized()) }
  }

  // The host asks before the window closes (rust/src/main.rs): busy work and unsaved changes may keep it.
  let closing = false
  window.__MORPH_CLOSE_REQUESTED__ = async () => {
    void invoke('close_seen')
    if (closing) return
    closing = true
    // Just reloaded, the ports come at once. If not, the backend still starts: nothing is open yet that could be
    // lost, and the sidecar gives up its start by itself.
    if (!control) await Promise.race([ready, new Promise((done) => setTimeout(done, 300))])
    if (!control) return void invoke('close_window', { allow: true })
    try {
      const check = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(check)
      await invoke('close_window', { allow: await call('window:close', check.defaultPrevented) })
    } catch (error) {
      console.error(error)
      await invoke('close_window', { allow: true })
    } finally {
      closing = false
    }
  }

  // A dropped file carries no path, and the page does not get one: WebView2 hands the file to the host, which tells
  // the sidecar the path under this id.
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
    request: async (request) => {
      await ready
      return invokeCommand('library_request', { request })
    },
    onProgress: (callback) => on('library:progress', callback),
  }
  window.explorer = {
    request: async (request) => {
      await ready
      // Idle thumbnail warming moves to Rust in R-663; keep forwarding it to sidecar until then.
      if (request?.action === 'warmThumbnails') return call('explorer:request', request)
      return invokeCommand('explorer_request', { request })
    },
    onSubtitleProgress: (callback) => on('explorer:subtitleProgress', callback),
    dropSubtitle: async (rowId, file) => {
      await ready
      return invokeCommand('explorer_subtitle_drop', { rowId, dropId: handOver(file) })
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
    workspace: () => call('workspace:read'),
    updateWorkspace: (command) => call('workspace:update', command),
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
  }

  // No browser menu on right click.
  window.addEventListener('contextmenu', (event) => event.preventDefault())

  // The frameless window is dragged where the CSS says -webkit-app-region: drag; WebView2 needs startDragging().
  window.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    for (let node = event.target; node instanceof Element; node = node.parentElement) {
      const style = getComputedStyle(node)
      const region = style.getPropertyValue('-webkit-app-region') || style.appRegion
      if (region === 'no-drag') return
      if (region === 'drag') {
        if (event.detail === 2) appWindow().toggleMaximize()
        else appWindow().startDragging()
        return
      }
    }
  })
})()
