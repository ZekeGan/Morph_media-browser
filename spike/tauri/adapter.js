// R-626 spike: runs in the page before the app (Tauri initialization script) and provides what
// electron/preload.ts provides - window.media, window.desktop, window.explorer - by talking to the
// Node sidecar over HTTP. window.__MORPH_SIDECAR__ = { port, token } is set by the host just above.
;(() => {
  const { port, token } = window.__MORPH_SIDECAR__
  const base = `http://127.0.0.1:${port}`
  const tauri = () => window.__TAURI__

  // media://<host>/<path> -> the sidecar's /m/<token>/<host>/<path>; the app writes media:// in many places.
  const rewrite = (value) =>
    typeof value === 'string' && value.startsWith('media://')
      ? `${base}/m/${token}/${value.slice('media://'.length)}`
      : value
  const setAttribute = Element.prototype.setAttribute
  Element.prototype.setAttribute = function (name, value) {
    return setAttribute.call(this, name, /^(src|href|poster|data)$/i.test(name) ? rewrite(value) : value)
  }
  for (const [type, props] of [
    [HTMLImageElement, ['src']],
    [HTMLMediaElement, ['src']],
    [HTMLVideoElement, ['poster']],
    [HTMLSourceElement, ['src']],
    [HTMLTrackElement, ['src']],
    [HTMLIFrameElement, ['src']],
    [HTMLEmbedElement, ['src']],
    [HTMLObjectElement, ['data']],
    [HTMLAnchorElement, ['href']],
  ]) {
    for (const prop of props) {
      const descriptor = Object.getOwnPropertyDescriptor(type.prototype, prop)
      if (!descriptor?.set) continue
      Object.defineProperty(type.prototype, prop, {
        ...descriptor,
        set(value) {
          descriptor.set.call(this, rewrite(value))
        },
      })
    }
  }
  const originalFetch = window.fetch
  window.fetch = (input, init) =>
    originalFetch(typeof input === 'string' ? rewrite(input) : input instanceof URL ? rewrite(input.href) : input, init)

  async function call(channel, ...args) {
    const response = await originalFetch(`${base}/ipc/${channel}`, {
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

  // Native work the sidecar asks for (see spike/sidecar/host.ts).
  async function host({ op, args }) {
    const { dialog, clipboardManager, opener } = tauri()
    switch (op) {
      case 'choose':
        return (
          (await dialog.open({
            directory: args.directory,
            defaultPath: args.defaultPath,
            filters: args.filters,
          })) ?? null
        )
      case 'save':
        return (await dialog.save({ defaultPath: args.defaultPath, filters: args.filters })) ?? null
      case 'clipboard':
        return clipboardManager.writeText(args.text)
      case 'openPath':
        try {
          await opener.openPath(args.path)
          return ''
        } catch (error) {
          return String(error)
        }
      case 'reveal':
        return opener.revealItemInDir(args.path)
      case 'openUrl':
        return opener.openUrl(args.url)
    }
    return null
  }
  const events = new EventSource(`${base}/events?t=${token}`)
  for (const name of ['library:progress', 'explorer:subtitleProgress']) {
    events.addEventListener(name, (event) => fire(name, JSON.parse(event.data)))
  }
  events.addEventListener('host', async (event) => {
    const request = JSON.parse(event.data)
    let value = null
    try {
      value = await host(request)
    } catch (error) {
      console.error('host operation failed', request.op, error)
    }
    await originalFetch(`${base}/host-reply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-morph-token': token },
      body: JSON.stringify({ id: request.id, value: value ?? null }),
    })
  })

  const appWindow = () => tauri().window.getCurrentWindow()
  async function windowState() {
    const win = appWindow()
    return { maximized: await win.isMaximized(), visible: (await win.isVisible()) && !(await win.isMinimized()) }
  }

  window.media = {
    request: (request) => call('library', request),
    onProgress: (callback) => on('library:progress', callback),
  }
  window.explorer = {
    request: (request) => call('explorer', request),
    onSubtitleProgress: (callback) => on('explorer:subtitleProgress', callback),
    dropSubtitle: () => Promise.reject(new Error('試點版不支援拖入字幕')),
  }
  window.desktop = {
    onFolderNavigation(callback) {
      const mouse = (event) => {
        if (event.button !== 3 && event.button !== 4) return
        event.preventDefault()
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
    workspace: () => call('workspaceRead'),
    updateWorkspace: (command) => call('workspaceUpdate', command),
    async windowAction(action) {
      const win = appWindow()
      if (action === 'minimize') await win.minimize()
      if (action === 'toggleMaximize') await win.toggleMaximize()
      const state = await windowState()
      if (action === 'close') await win.close()
      return state
    },
    onWindowState(callback) {
      let stop
      appWindow()
        .onResized(async () => callback(await windowState()))
        .then((unlisten) => (stop = unlisten))
      return () => stop?.()
    },
    onCloseWhenIdle: () => () => {},
  }

  // Electron drags the frameless window by CSS -webkit-app-region; WebView2 needs startDragging().
  window.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    for (let node = event.target; node instanceof Element; node = node.parentElement) {
      const region = getComputedStyle(node).getPropertyValue('-webkit-app-region') || getComputedStyle(node).appRegion
      if (region === 'no-drag') return
      if (region === 'drag') {
        if (event.detail === 2) appWindow().toggleMaximize()
        else appWindow().startDragging()
        return
      }
    }
  })
})()
