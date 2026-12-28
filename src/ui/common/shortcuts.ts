import { useEffect, useRef, useSyncExternalStore } from 'react'

import { t as tr } from '../i18n'

// R-712: every shortcut of the app in one list. The places that answer keys, the tooltips and the shortcuts window all
// read it, so a key the person changes is changed everywhere. Changed keys are kept on this computer only (browser
// storage of the app window).

// A key is written as the page reports it: "Ctrl+K", "Alt+ArrowLeft", "F5", "Space", "+".
export type ShortcutKey = string

// Where a shortcut is answered. Two shortcuts may share a key when no such place is shared.
export type Layer = 'main' | 'editor' | 'player' | 'reader' | 'novel'

export type ShortcutChapter = 'browse' | 'play' | 'read' | 'edit'

export interface Shortcut {
  id: string
  chapter: ShortcutChapter
  layers: Layer[]
  name: string
  // One sentence: what it does.
  about: string
  keys: ShortcutKey[]
  // Cannot be changed: it depends on the reading direction, or is a key every program uses this way.
  fixed?: true
}

const everywhere: Layer[] = ['main', 'editor', 'player', 'reader', 'novel']

const list = [
  {
    id: 'app.help',
    chapter: 'browse',
    layers: everywhere,
    name: '快捷鍵',
    about: '開啟或關閉這個視窗',
    keys: ['F1'],
  },
  {
    id: 'app.search',
    chapter: 'browse',
    layers: ['main', 'editor'],
    name: '搜尋資料夾',
    about: '用名稱尋找資料夾',
    keys: ['Ctrl+K'],
  },
  {
    id: 'app.refresh',
    chapter: 'browse',
    layers: ['main'],
    name: '重新整理',
    about: '重新讀取專案裡的資料夾',
    keys: ['F5'],
  },
  {
    id: 'browse.back',
    chapter: 'browse',
    layers: ['main'],
    name: '返回',
    about: '回到剛才看的地方',
    keys: ['Alt+ArrowLeft'],
  },
  {
    id: 'browse.forward',
    chapter: 'browse',
    layers: ['main'],
    name: '前進',
    about: '返回之後，再往前一步',
    keys: ['Alt+ArrowRight'],
  },
  {
    id: 'browse.up',
    chapter: 'browse',
    layers: ['main'],
    name: '上一層資料夾',
    about: '到外面一層的資料夾',
    keys: ['Alt+ArrowUp'],
  },
  {
    id: 'browse.move',
    chapter: 'browse',
    layers: ['main'],
    name: '移動選取',
    about: '選取旁邊的資料夾',
    keys: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'],
    fixed: true,
  },
  {
    id: 'browse.open',
    chapter: 'browse',
    layers: ['main'],
    name: '進入資料夾',
    about: '打開選取的資料夾',
    keys: ['Enter'],
    fixed: true,
  },
  {
    id: 'browse.menu',
    chapter: 'browse',
    layers: ['main'],
    name: '資料夾選單',
    about: '和按滑鼠右鍵相同',
    keys: ['Shift+F10'],
    fixed: true,
  },
  {
    id: 'browse.cards',
    chapter: 'browse',
    layers: ['main'],
    name: '卡片',
    about: '用卡片顯示資料夾',
    keys: ['Ctrl+1'],
  },
  {
    id: 'browse.table',
    chapter: 'browse',
    layers: ['main'],
    name: '表格',
    about: '用表格顯示資料夾',
    keys: ['Ctrl+2'],
  },
  {
    id: 'browse.tree',
    chapter: 'browse',
    layers: ['main'],
    name: '樹狀圖',
    about: '用樹狀圖顯示資料夾',
    keys: ['Ctrl+3'],
  },
  {
    id: 'browse.files',
    chapter: 'browse',
    layers: ['main'],
    name: '檔案總覽',
    about: '列出這裡的所有檔案',
    keys: ['Ctrl+4'],
  },
  {
    id: 'app.sidebar',
    chapter: 'browse',
    layers: ['main', 'editor'],
    name: '專案欄',
    about: '顯示或隱藏左邊的專案',
    keys: ['Ctrl+B'],
  },
  {
    id: 'browse.panel',
    chapter: 'browse',
    layers: ['main'],
    name: '詳情',
    about: '顯示或隱藏右邊的詳情',
    keys: ['Ctrl+I'],
  },
  {
    id: 'browse.explorer',
    chapter: 'browse',
    layers: ['main'],
    name: '在檔案總管開啟',
    about: '用 Windows 開啟選取的資料夾',
    keys: ['Ctrl+E'],
  },
  {
    id: 'browse.settings',
    chapter: 'browse',
    layers: ['main'],
    name: '資料夾設定',
    about: '修改目前這個資料夾的設定',
    keys: ['Alt+Enter'],
  },
  {
    id: 'app.close',
    chapter: 'browse',
    layers: everywhere,
    name: '關閉',
    about: '關閉目前的視窗，或退回一步',
    keys: ['Escape'],
    fixed: true,
  },
  {
    id: 'play.toggle',
    chapter: 'play',
    layers: ['main', 'player'],
    name: '播放／暫停',
    about: '有音樂或影片時，在哪裡按都可以',
    keys: ['Space', 'K'],
  },
  {
    id: 'play.previous',
    chapter: 'play',
    layers: ['player'],
    name: '上一個',
    about: '歌曲超過 3 秒時，先回到開頭',
    keys: ['Shift+P'],
  },
  {
    id: 'play.next',
    chapter: 'play',
    layers: ['player'],
    name: '下一個',
    about: '播放佇列裡的下一個',
    keys: ['Shift+N'],
  },
  {
    id: 'play.back5',
    chapter: 'play',
    layers: ['player'],
    name: '倒退 5 秒',
    about: '往回聽或看一小段',
    keys: ['ArrowLeft'],
  },
  {
    id: 'play.forward5',
    chapter: 'play',
    layers: ['player'],
    name: '快轉 5 秒',
    about: '往後跳一小段',
    keys: ['ArrowRight'],
  },
  {
    id: 'play.back10',
    chapter: 'play',
    layers: ['player'],
    name: '倒退 10 秒',
    about: '往回聽或看一段',
    keys: ['J'],
  },
  {
    id: 'play.forward10',
    chapter: 'play',
    layers: ['player'],
    name: '快轉 10 秒',
    about: '往後跳一段',
    keys: ['L'],
  },
  {
    id: 'play.louder',
    chapter: 'play',
    layers: ['player'],
    name: '大聲一點',
    about: '音量增加 5%',
    keys: ['ArrowUp'],
  },
  {
    id: 'play.quieter',
    chapter: 'play',
    layers: ['player'],
    name: '小聲一點',
    about: '音量減少 5%',
    keys: ['ArrowDown'],
  },
  {
    id: 'play.mute',
    chapter: 'play',
    layers: ['player'],
    name: '靜音',
    about: '關掉聲音，再按一次恢復',
    keys: ['M'],
  },
  {
    id: 'play.captions',
    chapter: 'play',
    layers: ['player'],
    name: '字幕',
    about: '顯示或隱藏影片的字幕',
    keys: ['C'],
  },
  {
    id: 'play.fullscreen',
    chapter: 'play',
    layers: ['player'],
    name: '全螢幕',
    about: '影片占滿整個螢幕',
    keys: ['F'],
  },
  {
    id: 'read.turn',
    chapter: 'read',
    layers: ['reader', 'novel'],
    name: '翻頁',
    about: '依閱讀方向翻頁，也可以點畫面左邊或右邊',
    keys: ['ArrowLeft', 'ArrowRight'],
    fixed: true,
  },
  {
    id: 'read.onward',
    chapter: 'read',
    layers: ['reader', 'novel'],
    name: '往下讀',
    about: '先往下捲，到底再翻頁',
    keys: ['Space', 'PageDown'],
    fixed: true,
  },
  {
    id: 'read.backward',
    chapter: 'read',
    layers: ['reader', 'novel'],
    name: '往回讀',
    about: '先往上捲，到頂再翻頁',
    keys: ['Shift+Space', 'PageUp'],
    fixed: true,
  },
  {
    id: 'read.move',
    chapter: 'read',
    layers: ['reader', 'novel'],
    name: '上下移動',
    about: '看圖片與漫畫時只移動，不翻頁',
    keys: ['ArrowUp', 'ArrowDown'],
    fixed: true,
  },
  {
    id: 'read.edges',
    chapter: 'read',
    layers: ['reader', 'novel'],
    name: '最前／最後',
    about: '條漫與小說：跳到開頭或結尾',
    keys: ['Home', 'End'],
    fixed: true,
  },
  {
    id: 'read.immersive',
    chapter: 'read',
    layers: ['reader', 'novel'],
    name: '沉浸閱讀',
    about: '占滿整個螢幕，看圖片與漫畫時按右鍵顯示工具列',
    keys: ['F'],
  },
  {
    id: 'read.page',
    chapter: 'read',
    layers: ['reader'],
    name: '跳到某一頁',
    about: '漫畫：輸入頁碼，按 Enter',
    keys: ['G'],
  },
  {
    id: 'read.spread',
    chapter: 'read',
    layers: ['reader'],
    name: '單頁／雙頁',
    about: '漫畫：一次看一頁或兩頁',
    keys: ['D'],
  },
  {
    id: 'read.webtoon',
    chapter: 'read',
    layers: ['reader'],
    name: '條漫',
    about: '漫畫：所有頁面上下接在一起',
    keys: ['V'],
  },
  {
    id: 'read.queue',
    chapter: 'read',
    layers: ['reader'],
    name: '佇列',
    about: '圖片與漫畫：顯示或隱藏佇列',
    keys: ['Q'],
  },
  {
    id: 'read.zoomIn',
    chapter: 'read',
    layers: ['reader'],
    name: '放大',
    about: '也可以用滾輪，條漫要按住 Ctrl',
    keys: ['+', '='],
  },
  {
    id: 'read.zoomOut',
    chapter: 'read',
    layers: ['reader'],
    name: '縮小',
    about: '也可以用滾輪，條漫要按住 Ctrl',
    keys: ['-'],
  },
  {
    id: 'read.zoomReset',
    chapter: 'read',
    layers: ['reader'],
    name: '重設縮放',
    about: '回到原本的大小',
    keys: ['R', 'Ctrl+0'],
  },
  {
    id: 'read.fitWidth',
    chapter: 'read',
    layers: ['reader'],
    name: '寬度適應',
    about: '圖片：和視窗一樣寬',
    keys: ['W'],
  },
  {
    id: 'read.fitHeight',
    chapter: 'read',
    layers: ['reader'],
    name: '高度適應',
    about: '圖片：和視窗一樣高',
    keys: ['H'],
  },
  {
    id: 'read.search',
    chapter: 'read',
    layers: ['novel'],
    name: '搜尋全文',
    about: '小說與文件：尋找文字',
    keys: ['Ctrl+F'],
  },
  {
    id: 'read.bookmark',
    chapter: 'read',
    layers: ['novel'],
    name: '加入書籤',
    about: '小說：記住目前的位置',
    keys: ['B'],
  },
  {
    id: 'edit.save',
    chapter: 'edit',
    layers: ['main', 'editor'],
    name: '保存',
    about: '存下修改，留在原本的畫面',
    keys: ['Ctrl+S'],
  },
  {
    id: 'edit.undo',
    chapter: 'edit',
    layers: ['editor'],
    name: '復原',
    about: '取消版面的上一個修改',
    keys: ['Ctrl+Z'],
  },
  {
    id: 'edit.redo',
    chapter: 'edit',
    layers: ['editor'],
    name: '重做',
    about: '把復原的修改加回來',
    keys: ['Ctrl+Y', 'Ctrl+Shift+Z'],
  },
  {
    id: 'edit.copy',
    chapter: 'edit',
    layers: ['editor'],
    name: '複製組件',
    about: '在版面上多放一個相同的',
    keys: ['Ctrl+D'],
  },
  {
    id: 'edit.remove',
    chapter: 'edit',
    layers: ['editor'],
    name: '移除組件',
    about: '從版面拿掉選取的組件',
    keys: ['Delete'],
  },
] as const satisfies Shortcut[]

export type ShortcutId = (typeof list)[number]['id']
export const shortcuts: readonly (Shortcut & { id: ShortcutId })[] = list
const byId = new Map(shortcuts.map((shortcut) => [shortcut.id as string, shortcut]))

export type ChangedKeys = Partial<Record<ShortcutId, ShortcutKey[]>>

const storageKey = 'morph.shortcuts'
let changed: ChangedKeys | undefined
const listeners = new Set<() => void>()

// Only what the list knows is taken from the storage, which may be from another version.
export function readChanged(text: string | null): ChangedKeys {
  let value: unknown
  try {
    value = JSON.parse(text ?? 'null')
  } catch {
    return {}
  }
  if (!value || typeof value !== 'object') return {}
  const keys: ChangedKeys = {}
  for (const [id, own] of Object.entries(value)) {
    const shortcut = byId.get(id)
    if (!shortcut || shortcut.fixed || !Array.isArray(own)) continue
    const known = own.filter(
      (key): key is string => typeof key === 'string' && key.length > 0 && key.length <= 30
    )
    keys[shortcut.id] = known.slice(0, shortcut.keys.length)
  }
  return keys
}

function load(): ChangedKeys {
  if (changed) return changed
  try {
    changed = readChanged(localStorage.getItem(storageKey))
  } catch {
    changed = {}
  }
  return changed
}

export function saveChanged(next: ChangedKeys) {
  changed = next
  try {
    if (Object.keys(next).length) localStorage.setItem(storageKey, JSON.stringify(next))
    else localStorage.removeItem(storageKey)
  } catch {
    // Without storage the change lasts until the app closes.
  }
  for (const listener of listeners) listener()
}

export const keysOf = (id: ShortcutId, keys: ChangedKeys = load()): readonly ShortcutKey[] =>
  keys[id] ?? byId.get(id)!.keys

// Rerenders when a key is changed.
export function useChangedKeys() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, load)
}

type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

const notKeys = ['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'Process', 'Dead', 'Unidentified']

export function pressedKey(event: KeyPress): ShortcutKey | undefined {
  if (notKeys.includes(event.key)) return undefined
  const key =
    event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key
  // Shift is part of a sign already: "+" is pressed with Shift on many keyboards.
  const sign = key.length === 1 && !/[A-Z0-9]/.test(key)
  return (
    (event.ctrlKey || event.metaKey ? 'Ctrl+' : '') +
    (event.altKey ? 'Alt+' : '') +
    (event.shiftKey && !sign ? 'Shift+' : '') +
    key
  )
}

export const isShortcut = (event: KeyPress, id: ShortcutId) => {
  const key = pressedKey(event)
  return key !== undefined && keysOf(id).includes(key)
}

// Which shortcut of this place the key is.
export function shortcutIn(event: KeyPress, layer: Layer): ShortcutId | undefined {
  const key = pressedKey(event)
  if (key === undefined) return undefined
  return shortcuts.find(
    (shortcut) => shortcut.layers.includes(layer) && keysOf(shortcut.id).includes(key)
  )?.id
}

// The parts drawn as single keys: "Ctrl+ArrowLeft" is Ctrl and ←. The last part of "Ctrl++" is the plus sign.
export const keyParts = (key: ShortcutKey) => key.split(/\+(?=.)/)

const partNames: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  '-': '−',
}

export const partName = (part: string) =>
  part === 'Space' ? tr('空白鍵') : (partNames[part] ?? part)

export const keyText = (key: ShortcutKey) => keyParts(key).map(partName).join('+')

// The first key as text; empty when the shortcut has none.
export const keyName = (id: ShortcutId) => keysOf(id).slice(0, 1).map(keyText).join('')

// For a tooltip: the button's name and its first key.
export const withKey = (label: string, id: ShortcutId) => {
  const key = keyName(id)
  return key ? label + ' · ' + key : label
}

// Why a key cannot be used for this shortcut, as a sentence for the window; undefined when it can.
export function refusedKey(id: ShortcutId, key: ShortcutKey): string | undefined {
  if (
    /^(Shift\+)?(Tab|Enter|Escape)$|^(Ctrl\+)?(CapsLock|NumLock|ScrollLock|ContextMenu)$/.test(
      key
    ) ||
    /^(Alt\+F4|Alt\+Space|Ctrl\+[ACVX]|(Shift\+)?F10)$/.test(key)
  ) {
    return '這個按鍵有其他用途，請換一個'
  }
  // Letters would be taken while someone types on a page with text, or by an input method.
  const typed = keyParts(key).at(-1)!.length === 1 && !/^(Ctrl|Alt)\+/.test(key)
  const { layers } = byId.get(id)!
  if (typed && id !== 'play.toggle' && (layers.includes('main') || layers.includes('editor'))) {
    return '請加上 Ctrl 或 Alt，或用 F1～F12'
  }
  return undefined
}

// The other shortcut that has this key in a place both are answered in; one that cannot give it up comes first.
export const keyOwner = (id: ShortcutId, key: ShortcutKey, keys: ChangedKeys = load()) => {
  const { layers } = byId.get(id)!
  const owners = shortcuts.filter(
    (other) =>
      other.id !== id &&
      other.layers.some((layer) => (layers as Layer[]).includes(layer)) &&
      keysOf(other.id, keys).includes(key)
  )
  return owners.find((other) => other.fixed) ?? owners[0]
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index])

const withKeys = (keys: ChangedKeys, id: ShortcutId, own: ShortcutKey[]): ChangedKeys => {
  const { [id]: _, ...others } = keys
  return same(own, byId.get(id)!.keys) ? others : { ...others, [id]: own }
}

// Two shortcuts of different places may have the same key, so it is taken from every one that shares a place.
function freeKey(keys: ChangedKeys, id: ShortcutId, key: ShortcutKey): ChangedKeys {
  const owner = keyOwner(id, key, keys)
  if (!owner || owner.fixed) return keys
  const others = keysOf(owner.id, keys).filter((own) => own !== key)
  return freeKey(withKeys(keys, owner.id, others), id, key)
}

// Gives the shortcut this key in place of its own, and takes it from the shortcut that had it.
export function giveKey(keys: ChangedKeys, id: ShortcutId, key: ShortcutKey): ChangedKeys {
  return withKeys(freeKey(keys, id, key), id, [key])
}

// Back to the keys the app came with. Another shortcut that was given one of them loses it.
export function resetKeys(keys: ChangedKeys, id: ShortcutId): ChangedKeys {
  const { [id]: _, ...others } = keys
  return byId.get(id)!.keys.reduce((next, key) => freeKey(next, id, key), others as ChangedKeys)
}

// True while the shortcuts window is open: the page under it leaves the keys alone.
let helpOpen = false

export const setHelpOpen = (open: boolean) => {
  helpOpen = open
}

export const isHelpOpen = () => helpOpen

export const openHelp = (chapter?: ShortcutChapter) =>
  window.dispatchEvent(new CustomEvent('morph:open-shortcuts', { detail: chapter }))

const overlays =
  '.reader,.media-viewer-shell,.document-viewer,.mantine-Drawer-content,.mantine-Modal-content,.mantine-Menu-dropdown,.mantine-Select-dropdown,.mantine-Popover-dropdown,[role="dialog"]'

// Closed selects and menus keep an invisible box in the page, so only what can be seen counts.
const visible = (selector: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
    (node) => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
  )

// Also one that is still fading out, for Esc and Back: pressed twice quickly they must not go on to the page under it.
export const overlayInPage = (selector: string) => visible(selector).length > 0

// One that was just closed is still fading out (its own style already says 0) and no longer takes the keys.
export const overlayShown = (selector = overlays) =>
  visible(selector).some((node) => node.style.opacity !== '0')

// Boxes to type in. The view switches are radio inputs, which take no text.
const typing =
  'input:not([type="radio"],[type="checkbox"],[type="button"],[type="range"]),textarea,select,[role="combobox"],[contenteditable="true"]'

export const isTyping = (event: KeyboardEvent) =>
  event.isComposing || !!(event.target as HTMLElement | null)?.closest?.(typing)

// Shortcuts of the page itself. They wait while something lies over it or someone is typing; `evenTyping` are those
// that no text box uses. A column header and a group title move with Alt and an arrow (data-alt-arrows).
export function usePageShortcuts(
  layer: 'main' | 'editor',
  actions: Partial<Record<ShortcutId, (() => unknown) | undefined>>,
  evenTyping: ShortcutId[] = []
) {
  const latest = useRef(actions)
  latest.current = actions
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || isHelpOpen()) return
      const id = shortcutIn(event, layer)
      const action = id && latest.current[id]
      if (!action || (isTyping(event) && !evenTyping.includes(id)) || overlayShown()) return
      const target = event.target as HTMLElement
      if (event.altKey && event.key.startsWith('Arrow') && target.closest('[data-alt-arrows]')) {
        return
      }
      event.preventDefault()
      if (!event.repeat || id === 'edit.undo' || id === 'edit.redo') action()
    }
    // Captured: the buttons on a card keep their keys from the card, and so from the window.
    window.addEventListener('keydown', press, true)
    return () => window.removeEventListener('keydown', press, true)
  }, [layer])
}
