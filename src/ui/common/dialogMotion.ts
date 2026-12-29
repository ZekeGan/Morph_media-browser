import { EASE, MOTION } from './motion'
import { isReducedMotion } from './moveItems'

// R-798: a dialog grows out of the button it was opened with and shrinks back into it. A dialog opened with the
// keyboard, or whose button is gone, only fades (the transition Mantine gives it).
const CONTROL = 'button, a, summary, [role=button], [role=menuitem], [role=option], label'
// R-820: a dialog that belongs to a field of the title bar comes out of that field however it is opened.
const FIELDS = [{ content: '.folder-search-dialog', field: '.search-launcher' }]
// Leaves room for the shadow around the dialog.
const UNCUT = 'inset(-60px -60px -60px -60px round 0px)'
// A click that had to load something first still counts as what opened the dialog.
const RECENT = 1500
// R-807: how far into closing, as a part of the duration, the dialog stays fully seen.
const SEEN = 0.4

let pressed: { control: Element; at: number } | undefined
const openers = new Map<HTMLElement, Element | undefined>()
// Dialogs whose way is played here, with the transition property that was switched off for that.
const ownTransitions = new WeakMap<HTMLElement, string>()

export function watchDialogOpeners(): () => void {
  const press = (event: PointerEvent) => {
    let control = (event.target as Element | null)?.closest?.(CONTROL) ?? undefined
    // The item goes with its menu; what stays is the button of the menu.
    const menu = control?.closest('[role=menu]')
    if (menu) {
      control = document.getElementById(menu.getAttribute('aria-labelledby') ?? '') ?? control
    }
    pressed = control && { control, at: performance.now() }
  }
  const forget = (event: KeyboardEvent) => {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) pressed = undefined
  }
  window.addEventListener('pointerdown', press, true)
  window.addEventListener('keydown', forget, true)
  return () => {
    window.removeEventListener('pointerdown', press, true)
    window.removeEventListener('keydown', forget, true)
  }
}

const dialogsInPage = () => [...document.querySelectorAll<HTMLElement>('.mantine-Modal-content')]

const fieldOf = (dialog: HTMLElement) => {
  const own = FIELDS.find(({ content }) => dialog.querySelector(content))
  return own && (document.querySelector(own.field) ?? undefined)
}

// Where the dialog is small enough to lie in its button. One that has a field is cut down to it, not made smaller: the
// field is nearly as wide as the dialog, and at the very top of the window.
function inOpener(dialog: HTMLElement, opener: Element | undefined): Keyframe | undefined {
  const button = opener?.isConnected ? opener.getBoundingClientRect() : undefined
  const isInView =
    !!button?.width &&
    button.bottom > 0 &&
    button.top < innerHeight &&
    opener!.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  if (!isInView) return undefined
  // Where the dialog lies without a transform of its own. That is read off and taken out of the numbers: writing to
  // the inline style would lose what its own transition is made of (R-807).
  const box = dialog.getBoundingClientRect()
  const own = new DOMMatrixReadOnly(getComputedStyle(dialog).transform)
  const x = button.left + button.width / 2 - (box.left + box.width / 2 - own.m41)
  const middle = box.top + box.height / 2 - own.m42
  if (opener === fieldOf(dialog)) {
    const { offsetWidth: width, offsetHeight: height } = dialog
    const sides = Math.max(0, (width - button.width) / 2)
    const below = Math.max(0, height - button.height)
    return {
      transform: `translate(${x}px, ${button.top - (middle - height / 2)}px)`,
      clipPath: `inset(0px ${sides}px ${below}px ${sides}px round ${getComputedStyle(opener!).borderRadius})`,
    }
  }
  const y = button.top + button.height / 2 - middle
  const scale = Math.min(0.5, Math.max(0.05, button.width / dialog.offsetWidth))
  return { transform: `translate(${x}px, ${y}px) scale(${scale})` }
}

function seenNow(dialog: HTMLElement): Keyframe {
  const { transform, opacity, clipPath } = getComputedStyle(dialog)
  if (!fieldOf(dialog)) return { transform, opacity }
  return { transform, opacity, clipPath: clipPath === 'none' ? UNCUT : clipPath }
}

// The way, and how much is seen on it. It stays at its end, over what Mantine writes to the dialog from then on.
function play(dialog: HTMLElement, frames: Keyframe[], easing = 'linear') {
  dialog.animate(
    frames.map((frame) => ({ ...frame, transformOrigin: 'center' })),
    { duration: MOTION, easing, fill: 'forwards' }
  )
}

export function dialogEnters() {
  const known = dialogsInPage()
  for (const dialog of openers.keys()) if (!dialog.isConnected) openers.delete(dialog)
  const dialog = known.filter((one) => !openers.has(one)).at(-1)
  if (!dialog) return
  const opener =
    fieldOf(dialog) ??
    (pressed && performance.now() - pressed.at < RECENT && !dialog.contains(pressed.control)
      ? pressed.control
      : undefined)
  pressed = undefined
  openers.set(dialog, opener)
  // A dialog that is opened again while it closes goes on from where it is.
  const ways = dialog.getAnimations().filter((one) => !(one instanceof CSSTransition))
  const from = ways.length ? seenNow(dialog) : undefined
  for (const old of ways) old.cancel()
  const transition = ownTransitions.get(dialog)
  if (transition !== undefined) dialog.style.transitionProperty = transition
  ownTransitions.delete(dialog)
  if (isReducedMotion()) return
  const away = inOpener(dialog, opener)
  // Without a button it only fades, by the transition Mantine gave it.
  if (!away) return
  // A CSS transition wins over an animation, so it is off for as long as the dialog is in the page.
  ownTransitions.set(dialog, dialog.style.transitionProperty)
  dialog.style.transitionProperty = 'none'
  const there = { transform: 'none', opacity: 1, ...(away.clipPath && { clipPath: UNCUT }) }
  play(dialog, [from ?? { ...away, opacity: 1 }, there], EASE)
}

// The one that closes: its own transition has just put its opacity to 0. The order in the page does not tell, as a dialog
// opened later can lie before the one it was opened from.
export function dialogLeaves() {
  const dialog = dialogsInPage().find((one) => openers.has(one) && one.style.opacity === '0')
  if (!dialog) return
  const opener = openers.get(dialog)
  openers.delete(dialog)
  // One that was left to its own transition is on its way already.
  if (!ownTransitions.has(dialog) || isReducedMotion()) return
  const from = seenNow(dialog)
  const away = inOpener(dialog, opener)
  if (!away) {
    // The button is gone: the way out of its own transition, which Mantine has just written to it.
    play(dialog, [from, { transform: dialog.style.transform, opacity: 0 }], 'ease')
    return
  }
  // The easing is that of the way alone, which is nearly done while the dialog is still fully seen (R-807).
  play(dialog, [
    { ...from, easing: EASE },
    { opacity: from.opacity, offset: SEEN },
    { ...away, opacity: 0 },
  ])
}
