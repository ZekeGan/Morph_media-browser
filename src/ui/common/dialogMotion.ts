import { EASE, MOTION } from './motion'
import { isReducedMotion } from './moveItems'

// R-798: a dialog grows out of the button it was opened with and shrinks back into it. A dialog opened with the
// keyboard, or whose button is gone, only fades (the transition Mantine gives it).
const CONTROL = 'button, a, summary, [role=button], [role=menuitem], [role=option], label'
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

// Where the dialog is small enough to lie in its button.
function inOpener(dialog: HTMLElement, opener: Element | undefined): string | undefined {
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
  const y = button.top + button.height / 2 - (box.top + box.height / 2 - own.m42)
  const scale = Math.min(0.5, Math.max(0.05, button.width / dialog.offsetWidth))
  return `translate(${x}px, ${y}px) scale(${scale})`
}

function seenNow(dialog: HTMLElement) {
  const { transform, opacity } = getComputedStyle(dialog)
  return { transform, opacity }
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
    pressed && performance.now() - pressed.at < RECENT && !dialog.contains(pressed.control)
      ? pressed.control
      : undefined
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
  play(dialog, [from ?? { transform: away, opacity: 1 }, { transform: 'none', opacity: 1 }], EASE)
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
    { transform: away, opacity: 0 },
  ])
}
