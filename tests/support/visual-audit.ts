// R-753, R-754, R-757: what tests/visual-standard-ui.ts measures on whatever the window shows. Each function runs
// inside the page (page.evaluate), so it uses nothing from outside its own body.

export interface Finding {
  kind:
    | 'contrast'
    | 'icon'
    | 'centre'
    | 'name'
    | 'focus'
    | 'overflow'
    | 'overlap'
    | 'tooltip'
    | 'missing'
  selector: string
  value: string
  text: string
}

export interface Audit {
  findings: Finding[]
  checked: { texts: number; icons: number; names: number; focus: number }
  focused: { selectedCard: boolean; treeNode: boolean; segmented: boolean }
}

// Contrast, accessible names and keyboard focus of the topmost dialog, or of the whole page without one.
export function auditPage(): Audit {
  type Rgba = [number, number, number, number]

  const findings: Finding[] = []
  const checked = { texts: 0, icons: 0, names: 0, focus: 0 }
  const focused = { selectedCard: false, treeNode: false, segmented: false }

  // The end state is what counts; without this a focus ring or a new theme would still be fading in.
  const still = document.createElement('style')
  still.textContent = '*, *::before, *::after { transition: none !important; }'
  document.head.append(still)

  const shown = (el: Element) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getBoundingClientRect().width > 1 &&
    el.getBoundingClientRect().height > 1
  const dialogs = [...document.querySelectorAll('[role=dialog]')].filter(shown)
  const scope = dialogs.at(-1) ?? document.body
  const inert = (el: Element) => !!el.closest('[inert]')

  const short = (el: Element) => {
    const one = (node: Element) =>
      node.tagName.toLowerCase() +
      [...node.classList]
        .filter((name) => !/^m_|^mantine-(active|focus)/.test(name))
        .slice(0, 2)
        .map((name) => '.' + name)
        .join('')
    let outer = el.parentElement
    while (outer && ![...outer.classList].some((name) => !/^(m_|mantine-)/.test(name))) {
      outer = outer.parentElement
    }
    return (outer ? one(outer) + ' ' : '') + one(el)
  }
  const words = (text: string | null | undefined) =>
    (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)

  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  const colours = new Map<string, Rgba>()
  // Any CSS colour (color-mix and color() included) as the page would paint it.
  const rgba = (css: string): Rgba => {
    let known = colours.get(css)
    if (!known) {
      canvas.clearRect(0, 0, 1, 1)
      canvas.fillStyle = '#0000'
      canvas.fillStyle = css
      canvas.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
      known = [r, g, b, a / 255]
      colours.set(css, known)
    }
    return known
  }
  const over = (under: Rgba, top: Rgba, opacity = 1): Rgba => {
    const a = top[3] * opacity
    const part = (i: number) => top[i] * a + under[i] * (1 - a)
    return [part(0), part(1), part(2), 1]
  }
  const luminance = (colour: Rgba) => {
    const [r, g, b] = colour.slice(0, 3).map((value) => {
      const v = value / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (a: Rgba, b: Rgba) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
    return (high + 0.05) / (low + 0.05)
  }
  const appBg = rgba(getComputedStyle(document.documentElement).getPropertyValue('--app-bg').trim())

  // The colour under `el` and the colour `ink` ends up as on it, through every translucent ancestor.
  const paint = (el: Element, ink: string) => {
    const chain: Element[] = []
    for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node)
    let back: Rgba = appBg
    const groups: { under: Rgba; opacity: number }[] = []
    for (const node of chain) {
      const style = getComputedStyle(node)
      // A dialog lies on a dimmed page: the dimming is a sibling, not an ancestor.
      if (node.matches('.mantine-Modal-inner, .mantine-Drawer-inner')) {
        const dim = node.parentElement?.querySelector(
          ':scope > .mantine-Modal-overlay, :scope > .mantine-Drawer-overlay'
        )
        if (dim) back = over(back, rgba(getComputedStyle(dim).backgroundColor))
      }
      const opacity = Number(style.opacity)
      if (opacity < 1) groups.push({ under: back, opacity })
      back = over(back, rgba(style.backgroundColor))
      // The chosen segment or tab is marked by an element of its own under the text.
      const mark = node.querySelector(':scope > .ui-mark')
      if (mark) back = over(back, rgba(getComputedStyle(mark).backgroundColor))
      for (const pseudo of ['::before', '::after']) {
        const part = getComputedStyle(node, pseudo)
        if (part.content === 'none' || part.position !== 'absolute') continue
        const box = node.getBoundingClientRect()
        if (parseFloat(part.width) < box.width * 0.9) continue
        if (parseFloat(part.height) < box.height * 0.9) continue
        back = over(back, rgba(part.backgroundColor), Number(part.opacity))
      }
    }
    let front = over(back, rgba(ink))
    for (const { under, opacity } of groups.reverse()) {
      back = over(under, back, opacity)
      front = over(under, front, opacity)
    }
    return { back, front }
  }

  const isPicture = (el: Element) =>
    el.matches('img, video, canvas, iframe') ||
    getComputedStyle(el).backgroundImage.includes('url(')
  // What lies at the middle of `box`: nothing to measure when it is out of view, covered or on a picture.
  const measurable = (el: Element, box: DOMRect) => {
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false
    const stack = document.elementsFromPoint(x, y)
    const at = stack.findIndex((node) => node === el || el.contains(node))
    // Scrolled or clipped out of sight, unless the pointer just passes through it.
    if (at < 0 && getComputedStyle(el).pointerEvents !== 'none') return false
    const above = stack.slice(0, Math.max(at, 0))
    const hides = (node: Element) =>
      !node.contains(el) &&
      !el.contains(node) &&
      (isPicture(node) || rgba(getComputedStyle(node).backgroundColor)[3] > 0.5)
    if (above.some(hides)) return false
    for (const node of stack.slice(Math.max(at, 0))) {
      if (node !== el && !el.contains(node) && isPicture(node)) return false
      if (node.contains(el) && rgba(getComputedStyle(node).backgroundColor)[3] >= 0.99) break
    }
    return true
  }

  const off = (el: Element) => {
    if (el.closest(':disabled, [data-disabled], [aria-disabled=true]')) return true
    const label = el.closest('label')
    return !!label?.control?.matches(':disabled')
  }
  // The card's own cells keep the colours of its layout, and so does anything with a colour the person chose
  // (Mantine writes a custom colour into the element's style).
  const chosen = /(^|;)\s*(color|background(-color)?|--[\w-]*(bg|color))\s*:\s*(#|rgb)/i
  const own = (el: Element) => {
    if (el.closest('.folder-card .card-cell')) return true
    for (let node: Element | null = el; node; node = node.parentElement) {
      if (chosen.test(node.getAttribute('style') ?? '')) return true
    }
    return false
  }

  const measure = (el: Element, box: DOMRect, ink: string, text: string, need?: number) => {
    if (off(el) || own(el) || !measurable(el, box)) return
    if (rgba(ink)[3] === 0) return
    const size = parseFloat(getComputedStyle(el).fontSize)
    const wanted = need ?? (size >= 18 ? 3 : 4.5)
    const { back, front } = paint(el, ink)
    const found = ratio(back, front)
    if (need) checked.icons++
    else checked.texts++
    if (found >= wanted) return
    const hex = (c: Rgba) =>
      '#' +
      c
        .slice(0, 3)
        .map((v) => Math.round(v).toString(16).padStart(2, '0'))
        .join('')
    findings.push({
      kind: need ? 'icon' : 'contrast',
      selector: short(el),
      value: `${(Math.floor(found * 100) / 100).toFixed(2)} < ${wanted} (${hex(front)} on ${hex(back)})`,
      text: words(text),
    })
  }

  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement!
    if (!node.textContent?.trim() || el.closest('script, style, option, svg')) continue
    if (!shown(el) || inert(el)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const box = range.getClientRects()[0]
    if (!box || box.width <= 1 || box.height <= 1) continue
    measure(el, box, getComputedStyle(el).color, node.textContent)
  }
  for (const field of scope.querySelectorAll<HTMLInputElement>('input, textarea')) {
    if (!['text', 'search', 'number', 'url', 'password', 'textarea'].includes(field.type)) continue
    if (!shown(field) || inert(field) || (!field.value && !field.placeholder)) continue
    const style = getComputedStyle(field, field.value ? null : '::placeholder')
    measure(field, field.getBoundingClientRect(), style.color, field.value || field.placeholder)
  }

  const spoken = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
    if (!(node instanceof Element)) return ''
    if (node.getAttribute('aria-hidden') === 'true') return ''
    if (getComputedStyle(node).display === 'none') return ''
    const label = node.getAttribute('aria-label')
    if (label) return label
    if (node instanceof HTMLImageElement) return node.alt
    if (node.tagName.toLowerCase() === 'svg') {
      return node.querySelector('title')?.textContent ?? ''
    }
    return [...node.childNodes].map(spoken).join(' ')
  }
  const nameOf = (el: Element): string => {
    const by = (el.getAttribute('aria-labelledby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim()
    if (by) return by
    const label = el.getAttribute('aria-label')?.trim()
    if (label) return label
    const title = el.getAttribute('title')?.trim() ?? ''
    if (el.matches('input, textarea, select')) {
      const field = el as HTMLInputElement
      const labels = [...(field.labels ?? [])].map(spoken).join(' ').trim()
      const value = ['button', 'submit', 'reset'].includes(field.type) ? field.value : ''
      return labels || value || title || field.placeholder || ''
    }
    return [...el.childNodes].map(spoken).join(' ').trim() || title
  }

  const controls = [
    ...scope.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type=hidden]), textarea, select, [role=button], [role=link], [tabindex]'
    ),
  ].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !inert(el) &&
      !el.matches(':disabled, [data-disabled], [aria-disabled=true]') &&
      !el.closest('[aria-hidden=true]')
  )
  for (const el of controls) {
    if (!el.matches('button, a[href], input, textarea, select, [role=button], [role=link]')) {
      continue
    }
    // A radio or a switch is drawn by its label; the input itself is invisible.
    if (!shown(el) && !(el instanceof HTMLInputElement && el.labels?.[0] && shown(el.labels[0]))) {
      continue
    }
    checked.names++
    if (nameOf(el)) continue
    findings.push({
      kind: 'name',
      selector: short(el),
      value: 'no accessible name',
      text: words(el.textContent),
    })
  }

  for (const icon of scope.querySelectorAll('button svg, a[href] svg, [role=button] svg')) {
    const button = icon.closest<HTMLElement>('button, a[href], [role=button]')!
    // Only buttons that show nothing but the icon: with a caption the caption says what it is.
    if (button.innerText.trim()) continue
    if (!shown(icon) || inert(icon)) continue
    measure(icon, icon.getBoundingClientRect(), getComputedStyle(icon).color, nameOf(button), 3)
  }

  // Outline, border, shadow and background of the control, the label drawn for it and its two nearest ancestors.
  const look = (el: Element) => {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return ''
    return [null, '::before', '::after']
      .map((pseudo) => {
        const s = getComputedStyle(el, pseudo)
        if (pseudo && s.content === 'none') return ''
        const outline =
          s.outlineStyle === 'none' || !parseFloat(s.outlineWidth)
            ? ''
            : [s.outlineStyle, s.outlineWidth, s.outlineColor].join(' ')
        const border = [s.borderTop, s.borderRight, s.borderBottom, s.borderLeft].join()
        return [outline, border, s.boxShadow, s.backgroundColor, s.backgroundImage].join('|')
      })
      .join('~')
  }
  ;(document.activeElement as HTMLElement | null)?.blur()
  const active = document.activeElement
  for (const el of controls) {
    // Reading and playing surfaces take the keyboard as a whole and show no ring.
    if (el.matches('.reader-viewport, .reader-stage, .audio-viewer')) continue
    // A line of the tree takes the focus but does nothing; it only changes its stroke.
    if (el.matches('.react-flow__edge')) continue
    const around = [
      el,
      el.nextElementSibling,
      el.parentElement,
      el.parentElement?.parentElement,
    ].filter((node): node is Element => !!node)
    const before = around.map(look)
    el.focus({ preventScroll: true })
    if (document.activeElement !== el || document.activeElement === active) continue
    checked.focus++
    if (el.matches('.folder-card.selected')) focused.selectedCard = true
    if (el.closest('.react-flow__node')) focused.treeNode = true
    if (el.closest('.ui-segments')) focused.segmented = true
    const changed = around.some((node, i) => look(node) !== before[i])
    const ring = el.matches(':focus-visible')
    el.blur()
    if (changed) continue
    findings.push({
      kind: 'focus',
      selector: short(el) + (el.matches('.selected, [aria-pressed=true]') ? '.selected' : ''),
      value: ring ? 'keyboard focus looks the same' : 'not :focus-visible (measuring problem)',
      text: words(nameOf(el) || el.textContent),
    })
  }

  still.remove()
  return { findings, checked, focused }
}

// R-787: an icon that is all its button or segment shows lies in the middle of it.
export function iconCentres(): { checked: number; findings: Finding[] } {
  const findings: Finding[] = []
  let checked = 0
  const shown = (el: Element) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  const controls = 'button, [role=button], .ui-segment, .mantine-SegmentedControl-label'
  for (const icon of document.querySelectorAll('svg')) {
    const control = icon.closest<HTMLElement>(controls)
    if (!control || !shown(icon) || icon.closest('[inert]')) continue
    // A name that is only there for screen readers lies over the whole control or takes no place.
    const showsText = [...control.querySelectorAll('span, small, strong')].some(
      (part) => part.textContent?.trim() && !part.querySelector('svg') && shown(part)
    )
    const ownText = [...control.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
    )
    if (showsText || ownText || control.querySelectorAll('svg, img').length > 1) continue
    checked++
    const box = control.getBoundingClientRect()
    const at = icon.getBoundingClientRect()
    const x = at.left + at.width / 2 - (box.left + box.width / 2)
    const y = at.top + at.height / 2 - (box.top + box.height / 2)
    if (Math.max(Math.abs(x), Math.abs(y)) <= 1) continue
    findings.push({
      kind: 'centre',
      selector: [control.tagName.toLowerCase(), ...control.classList].slice(0, 3).join('.'),
      value: `icon ${x.toFixed(1)} px, ${y.toFixed(1)} px off the middle`,
      text: (control.getAttribute('aria-label') ?? control.textContent ?? '').trim().slice(0, 40),
    })
  }
  return { checked, findings }
}

// Sideways overflow of the page, the app and the topmost dialog.
export function overflowPage(): Finding[] {
  const shown = (el: Element) => el.checkVisibility({ checkOpacity: true })
  const dialog = [...document.querySelectorAll('[role=dialog]')].filter(shown).at(-1)
  const boxes: [string, Element | null | undefined][] = [
    ['html', document.documentElement],
    ['body', document.body],
    ['.desktop-shell', document.querySelector('.desktop-shell')],
    ['dialog', dialog],
    ['dialog body', dialog?.querySelector('.mantine-Modal-body')],
  ]
  return boxes.flatMap(([selector, el]) =>
    el && el.scrollWidth > el.clientWidth + 1
      ? [
          {
            kind: 'overflow' as const,
            selector,
            value: `${el.scrollWidth}px in ${el.clientWidth}px`,
            text: '',
          },
        ]
      : []
  )
}

// What the queue of the big player lies over. The queue is the largest part holding its tab but not the play button;
// a slider is measured with its track, not only its thumb.
export function queueOverlap(player: Element): Finding[] {
  const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? ''
  const shown = (el: Element) =>
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  const tab = [...player.querySelectorAll('[role=tab]')].find((el) => nameOf(el) === '播放佇列')
  const buttons = [...player.querySelectorAll('button')].filter(shown)
  const play = buttons.find((el) => ['播放', '暫停'].includes(nameOf(el)))
  const missing = (text: string): Finding[] => [
    { kind: 'missing', selector: 'player', value: 'not found', text },
  ]
  if (!tab || !play) return missing(tab ? '播放／暫停' : '播放佇列')
  let queue: Element = tab
  while (queue.parentElement && !queue.parentElement.contains(play)) queue = queue.parentElement
  const controls = buttons
    .filter((el) => ['播放', '暫停', '上一首', '下一首'].includes(nameOf(el)))
    .map((el) => ({ label: nameOf(el), el: el as Element }))
  let sliders = 0
  for (const thumb of player.querySelectorAll('[role=slider], input[type=range]')) {
    let whole: Element = thumb
    while (
      whole.parentElement &&
      // A slider's own wrappers are flat; a taller one also holds the cover or the title.
      whole.parentElement.getBoundingClientRect().height <= 48 &&
      !whole.parentElement.querySelector('button') &&
      whole.parentElement.querySelectorAll('[role=slider], input[type=range]').length === 1
    ) {
      whole = whole.parentElement
    }
    const label = nameOf(thumb) || whole.getAttribute('aria-label') || '播放進度'
    if (label === '音量' || !shown(whole)) continue
    sliders++
    controls.push({ label, el: whole })
  }
  if (!sliders) return missing('the slider in the player')
  const panel = queue.getBoundingClientRect()
  return controls.flatMap(({ label, el }) => {
    if (queue.contains(el)) return []
    const box = el.getBoundingClientRect()
    const width = Math.min(box.right, panel.right) - Math.max(box.left, panel.left)
    const height = Math.min(box.bottom, panel.bottom) - Math.max(box.top, panel.top)
    return width > 1 && height > 1
      ? [
          {
            kind: 'overlap' as const,
            selector: 'queue over control',
            value: `${Math.round(width)}×${Math.round(height)}px of ${Math.round(box.width)}×${Math.round(box.height)}px`,
            text: label,
          },
        ]
      : []
  })
}
